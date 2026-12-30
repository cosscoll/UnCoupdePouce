"""UCP: local SQLite lab or explicitly configured, gated PostgreSQL staging.
Fictional accounts only. No payments or commercial signup. Generic device notifications require opt-in.
"""
from __future__ import annotations
import os, sqlite3, hashlib, hmac, secrets, re, time, json, unicodedata
from contextlib import contextmanager, nullcontext
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal, Annotated

from fastapi import Header, Path as PathParam
from fastapi import FastAPI, Request, Response, HTTPException, Depends, Query
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from fastapi.exceptions import RequestValidationError
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from pydantic import BaseModel, EmailStr, Field, SecretStr, StrictInt, ValidationError, field_validator

ROOT = Path(__file__).parent
import sys
sys.path.insert(0, str(ROOT))
from demo_access import DEMO_ROLES
import trade_registry
import insurance_proof
import chat_photos
import subscriptions
from hosting import Hosting, database_url
from project_budget import Budget, MAX_BUDGET
from project_dimensions import MeasuredBudget
HOSTING = Hosting.from_env()
DATABASE_URL = database_url()
DATABASE_SCHEMA = os.getenv('UCP_DATABASE_SCHEMA', 'ucp_private')
DB = Path(os.getenv('UCP_LOCAL_DB', str(ROOT / 'ucp_local.sqlite3')))
ROLES = {'requester', 'professional'}
TRADES = {row['id'] for row in json.loads((ROOT/'taxonomy.json').read_text())}
def project_trades(row):
    return set(json.loads(row['trades_json'] or '[]') or [row['trade']])
def active_trade(value, connection=None):
    # Reuse the publication transaction when supplied by model validation.
    if connection is not None:
        return bool(connection.execute('SELECT 1 FROM taxonomy WHERE id=? AND active=1',(value,)).fetchone())
    # Read the live catalog so additions work across processes and restarts.
    with connect() as c:
        return bool(c.execute('SELECT 1 FROM taxonomy WHERE id=? AND active=1',(value,)).fetchone())
SESSION_SECONDS = 12*3600
SINGLE_ACCEPT = True  # Demo rule; founder to arbitrate multiple acceptance in real MVP.
from application_rate import load_limits, enforce as enforce_application_rate
APPLICATION_LIMITS = load_limits()

app = FastAPI(title='UCP LAB — API locale non publique', docs_url=None, redoc_url=None, openapi_url=None)

@app.exception_handler(RequestValidationError)
async def protected_validation(request:Request,exc:RequestValidationError):
    # Never echo credential fields or raw request bodies in validation errors.
    if request.url.path in ('/api/account/push-device','/api/register','/api/login','/api/team/join','/api/admin/bootstrap'):
        messages=[{'msg':err['msg'],'loc':err['loc'],'type':err['type']} for err in exc.errors()]
        return JSONResponse(status_code=422,content={'detail':messages})
    return await request_validation_exception_handler(request,exc)

@app.middleware('http')
async def security_headers(request: Request, call_next):
    denied = HOSTING.reject(request)
    if denied is not None:
        return denied
    response = await call_next(request)
    response.headers['X-Robots-Tag'] = 'noindex, nofollow'
    if HOSTING.staging:
        response.headers['Strict-Transport-Security'] = 'max-age=31536000'
    response.headers['X-Content-Type-Options'] = 'nosniff'
    response.headers['X-Frame-Options'] = 'DENY'
    response.headers['Referrer-Policy'] = 'no-referrer'
    response.headers['Cache-Control'] = 'no-store'
    response.headers['Content-Security-Policy'] = "default-src 'self'; script-src 'self' https://esm.run https://cdn.jsdelivr.net 'wasm-unsafe-eval'; style-src 'self'; connect-src 'self' https://esm.run https://cdn.jsdelivr.net https://huggingface.co https://*.huggingface.co https://*.hf.co https://*.xethub.hf.co https://raw.githubusercontent.com; img-src 'self' data:; base-uri 'none'; form-action 'self'; object-src 'none'; worker-src 'self' blob:; manifest-src 'self'"
    return response

@contextmanager
def connect():
    if DATABASE_URL:
        from postgres import Connection
        conn = Connection(DATABASE_URL, DATABASE_SCHEMA)
        try:
            yield conn
        finally:
            conn.close()
        return
    DB.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB), timeout=10, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA foreign_keys=ON')
    conn.execute('PRAGMA busy_timeout=5000')
    try:
        yield conn
    finally:
        conn.close()

def init_db():
    with connect() as c:
        c.executescript('''
          PRAGMA journal_mode=WAL;
          CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('requester','professional','admin')),
            pw_salt TEXT NOT NULL, pw_hash TEXT NOT NULL, created_at TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS login_aliases(alias TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE);
          CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            csrf_hash TEXT NOT NULL, expires INTEGER NOT NULL);
          CREATE TABLE IF NOT EXISTS session_devices(
            session_key TEXT PRIMARY KEY REFERENCES sessions(token_hash) ON DELETE CASCADE,
            family TEXT NOT NULL, started BIGINT NOT NULL);
          CREATE INDEX IF NOT EXISTS idx_sessions_owner_expiry ON sessions(user_id,expires);
          CREATE TABLE IF NOT EXISTS auth_failures(email TEXT PRIMARY KEY,
            attempts INTEGER NOT NULL DEFAULT 0, last_attempt INTEGER NOT NULL DEFAULT 0,
            locked_until INTEGER NOT NULL DEFAULT 0);
          CREATE TABLE IF NOT EXISTS password_change_attempts(
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            attempts INTEGER NOT NULL, last_attempt INTEGER NOT NULL, locked_until INTEGER NOT NULL, PRIMARY KEY(user_id));
          CREATE TABLE IF NOT EXISTS profiles(user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            trade TEXT NOT NULL, town TEXT NOT NULL, siren TEXT, approved INTEGER NOT NULL DEFAULT 0,
            subscription_active INTEGER NOT NULL DEFAULT 0, approved_at TEXT);
          CREATE TABLE IF NOT EXISTS projects(id INTEGER PRIMARY KEY, requester_id INTEGER NOT NULL REFERENCES users(id),
            title TEXT NOT NULL, description TEXT NOT NULL, trade TEXT NOT NULL, town TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','selected','closed')),
            created_at TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS applications(id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id),
            professional_id INTEGER NOT NULL REFERENCES users(id), status TEXT NOT NULL DEFAULT 'pending'
            CHECK(status IN ('pending','accepted','rejected','withdrawn')),
            created_at TEXT NOT NULL, UNIQUE(project_id, professional_id));
          CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, application_id INTEGER NOT NULL REFERENCES applications(id),
            sender_id INTEGER NOT NULL REFERENCES users(id), body TEXT NOT NULL, created_at TEXT NOT NULL);
          CREATE INDEX IF NOT EXISTS idx_messages_sender ON messages(sender_id);
          CREATE TABLE IF NOT EXISTS beta_interest(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
            wants_interview TEXT NOT NULL CHECK(wants_interview IN ('yes','maybe','no')),
            consent INTEGER NOT NULL CHECK(consent=1), consent_version TEXT NOT NULL, consent_at TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, actor_id INTEGER NOT NULL REFERENCES users(id),
            action TEXT NOT NULL, target_type TEXT NOT NULL, target_id INTEGER NOT NULL, created_at TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS notification_views(
            user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            topic TEXT NOT NULL, unread_only INTEGER NOT NULL CHECK(unread_only IN (0,1)));
          CREATE TABLE IF NOT EXISTS notifications(id INTEGER PRIMARY KEY,
            recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            event_type TEXT NOT NULL, entity_id INTEGER NOT NULL, created_at TEXT NOT NULL,
            read_at TEXT);
          CREATE TABLE IF NOT EXISTS enterprise_accounts(id INTEGER PRIMARY KEY,
            owner_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
            label TEXT NOT NULL, created_at TEXT NOT NULL,
            manager_artisan_active INTEGER NOT NULL DEFAULT 0 CHECK(manager_artisan_active IN (0,1)));
          CREATE TABLE IF NOT EXISTS enterprise_artisans(id INTEGER PRIMARY KEY,
            enterprise_id INTEGER NOT NULL REFERENCES enterprise_accounts(id) ON DELETE CASCADE,
            alias TEXT NOT NULL, service_trades TEXT NOT NULL, service_areas TEXT NOT NULL,
            is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
            created_at TEXT NOT NULL);
          CREATE INDEX IF NOT EXISTS idx_linked_artisans_parent ON enterprise_artisans(enterprise_id);
          CREATE INDEX IF NOT EXISTS idx_notifications_owner ON notifications(recipient_id,id DESC);
          CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications(recipient_id,id DESC) WHERE read_at IS NULL;
          CREATE INDEX IF NOT EXISTS idx_project_matching ON projects(trade,town,status);
          CREATE INDEX IF NOT EXISTS idx_applications_pid ON applications(project_id);
          CREATE INDEX IF NOT EXISTS idx_applications_professional_created ON applications(professional_id,created_at);
          CREATE INDEX IF NOT EXISTS idx_messages_app ON messages(application_id);
        ''')
        c.executescript(subscriptions.SCHEMA)
        c.executescript(chat_photos.SCHEMA)
        c.executescript("""
        CREATE TABLE IF NOT EXISTS candidate_tracking(
            application_id BIGINT PRIMARY KEY REFERENCES applications(id) ON DELETE CASCADE,
            reviewed_at TEXT, saved INTEGER NOT NULL DEFAULT 0, revision BIGINT NOT NULL);
        CREATE INDEX IF NOT EXISTS idx_notification_progress ON notifications(recipient_id,entity_id,event_type);
        """)
        cols=[r['name'] for r in c.execute('PRAGMA table_info(profiles)').fetchall()]
        if 'service_areas' not in cols:
            c.execute("ALTER TABLE profiles ADD COLUMN service_areas TEXT NOT NULL DEFAULT '[]'")
        if 'service_trades' not in cols:
            c.execute("ALTER TABLE profiles ADD COLUMN service_trades TEXT NOT NULL DEFAULT '[]'")
        project_cols=[r['name'] for r in c.execute('PRAGMA table_info(projects)').fetchall()]
        for column in ('budget_min','budget_max'):
            if column not in project_cols:c.execute(f'ALTER TABLE projects ADD COLUMN {column} INTEGER CHECK ({column}>=0)')
        if 'dimensions_json' not in project_cols:c.execute("ALTER TABLE projects ADD COLUMN dimensions_json TEXT NOT NULL DEFAULT '{}'")
        if 'applications_paused' not in project_cols:c.execute('ALTER TABLE projects ADD COLUMN applications_paused INTEGER NOT NULL DEFAULT 0 CHECK (applications_paused IN (0,1))')
        if 'intake_version' not in project_cols:c.execute('ALTER TABLE projects ADD COLUMN intake_version INTEGER NOT NULL DEFAULT 0 CHECK (intake_version>=0)')
        if 'suspended' not in project_cols:
            c.execute("ALTER TABLE projects ADD COLUMN suspended INTEGER NOT NULL DEFAULT 0 CHECK (suspended=0 OR (suspended=1 AND status!='closed'))")
        if 'cancelled' not in project_cols:
            c.execute("ALTER TABLE projects ADD COLUMN cancelled INTEGER NOT NULL DEFAULT 0 CHECK (cancelled=0 OR (cancelled=1 AND status='closed'))")
        if 'content_version' not in project_cols:
            c.execute('ALTER TABLE projects ADD COLUMN content_version INTEGER NOT NULL DEFAULT 0 CHECK (content_version>=0)')
        application_cols=[r['name'] for r in c.execute('PRAGMA table_info(applications)').fetchall()]
        if 'linked_profile_id' not in application_cols:
            c.execute('ALTER TABLE applications ADD COLUMN linked_profile_id INTEGER REFERENCES enterprise_artisans(id)')
        c.execute('CREATE INDEX IF NOT EXISTS idx_applications_linked_status ON applications(linked_profile_id,status)')
        # Existing v3.5 lab databases are migrated in place; no deletion or production migration.
        enterprise_cols=[r['name'] for r in c.execute('PRAGMA table_info(enterprise_accounts)').fetchall()]
        if 'manager_artisan_active' not in enterprise_cols:
            c.execute('ALTER TABLE enterprise_accounts ADD COLUMN manager_artisan_active INTEGER NOT NULL DEFAULT 0 CHECK(manager_artisan_active IN (0,1))')


def demo_email(value: str) -> str:
    """Require RFC 2606 / RFC 6761 reserved test domains. No real prospects in this lab."""
    value = value.strip().lower()
    if not re.fullmatch(r'[^@\s]+@[^@\s]+\.[^@\s]+', value):
        raise ValueError('Email de laboratoire non valide')
    domain = value.rsplit('@', 1)[1]
    if not domain.endswith(('.example', '.test', '.invalid')):
        raise ValueError('Utilisez un email fictif en .example, .test ou .invalid ; jamais un email réel')
    return value



# Conservative local guard: block obvious direct contact details and street addresses
# in pre-selection project fields. Not a substitute for moderation, DLP or human review.
_EMAIL_CONTACT = re.compile(r"(?<![\w.])[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}")
_WEB_CONTACT = re.compile(r"(?i)(?:https?://|www\.|(?:wa\.me|t\.me|instagram\.com|facebook\.com)/)")
_PHONE_CONTACT = re.compile(r"(?<!\d)(?:(?:\+33|0033)[\s.\-]?[1-9]|0[1-9])(?:[\s.\-]?\d{2}){4}(?!\d)")
_STREET_ADDRESS = re.compile(r"(?i)(?<!\w)\d{1,4}\s*(?:bis|ter)?\s+(?:rue|avenue|av\.?|boulevard|bd\.?|impasse|chemin|route|all[ée]e|place)\b")


def precontact_safe(value: str) -> str:
    # Lab-only protection in addition to existing role gating; intentionally fail closed.
    normal = ''.join(char for char in value if unicodedata.category(char) != 'Cf').strip()
    if not normal:
        raise ValueError('Ce champ doit contenir du texte, et non uniquement des espaces')
    # Inspect compatibility forms and Unicode spacing without rewriting safe prose.
    inspection = ' '.join(unicodedata.normalize('NFKC', normal).split())
    if any(rule.search(inspection) for rule in (_EMAIL_CONTACT, _WEB_CONTACT, _PHONE_CONTACT, _STREET_ADDRESS)):
        raise ValueError("Avant la sélection, ne renseignez ni téléphone, ni email, ni URL, ni adresse postale précise")
    return normal


def public_profile_text(value,fallback):
    """Read-time guard for legacy public text; never modifies the stored record."""
    try:return precontact_safe(value),False
    except (ValueError,TypeError):return fallback,True


def restrict_public_fields(item,fields):
    restricted=False
    for field,fallback in fields.items():
        value=item[field]
        if value is None:continue  # Optional linked-profile alias.
        if isinstance(value,list):
            cleaned=[]
            for entry in value:
                safe,blocked=public_profile_text(entry,None)
                restricted|=blocked
                if safe is not None:cleaned.append(safe)
            item[field]=cleaned
        else:
            item[field],blocked=public_profile_text(value,fallback)
            restricted|=blocked
    if restricted:item['public_details_restricted']=True
    return item


def siren_checksum_ok(value: str) -> bool:
    """Only validate the checksum. This is not an official registration lookup."""
    if not re.fullmatch(r'\d{9}', value):
        return False
    total = 0
    for pos, character in enumerate(reversed(value)):
        digit = int(character)
        if pos % 2:
            digit *= 2
            if digit > 9:
                digit -= 9
        total += digit
    return total % 10 == 0


def now(): return datetime.now(timezone.utc).isoformat(timespec='seconds')
def pw(password,salt): return hashlib.pbkdf2_hmac('sha256',password.encode(), bytes.fromhex(salt), 350_000).hex()
def hash_token(t): return hashlib.sha256(t.encode()).hexdigest()
def error(status,detail): raise HTTPException(status_code=status,detail=detail)

def session_csrf(session_token, csrf_seed):
    # Keep the CSRF token stable across tabs without exposing the HttpOnly cookie or its hash.
    return hmac.new(session_token.encode(), b'ucp:csrf:v1:' + csrf_seed.encode(), 'sha256').hexdigest()

NOTIFICATION_TYPES = {
    'declaration_siret': 'Vérifiez votre SIRET dans Mon profil. Une correction a été demandée.',
    'declaration_insurance': 'Vérifiez la date de fin de votre assurance dans Mon profil.',
    'declaration_both': 'Vérifiez votre SIRET et votre échéance d’assurance dans Mon profil.',
    'declaration_clear': 'La demande de correction a été levée. Cela ne vaut pas certification.',

    'session_removed':'Une ou plusieurs autres sessions ont été déconnectées depuis Mon compte.',
    'recovery_created': 'Un code de secours a été créé. Si vous ne reconnaissez pas cette action, modifiez votre mot de passe.',
    'recovery_revoked': 'Votre code de secours a été révoqué.',
    'password_recovered': 'Votre mot de passe a été réinitialisé avec un code. Les anciennes sessions ont été fermées.',
    'password_changed': 'Votre mot de passe a été modifié. Les anciennes sessions ont été fermées.',

    'team_requested': 'Un compte demande à rejoindre votre équipe. Confirmez son identité dans Entreprise.',
    'team_paused': 'Le gestionnaire a suspendu votre accès aux missions de ce profil.',
    'team_resumed': 'Le gestionnaire a rétabli votre accès aux missions de ce profil.',
    'team_left': 'Un salarié a quitté un profil de votre équipe.',
    'team_cancelled': 'Un salarié a retiré sa demande d’accès.',
    'team_removed': 'Votre accès au profil lié a été retiré.',
    'team_granted': 'Vos missions sont disponibles dans Entreprise.',
    'review_published': 'Votre avis de test a été publié dans le comparatif.',
    'review_rejected': 'Votre avis de test a été écarté par la modération.',

    'new_application': 'Une candidature a été reçue sur votre projet fictif.',
    'application_reviewed': 'Le demandeur confirme avoir examiné votre candidature. Sa décision reste en attente.',
    'application_accepted': 'Votre candidature de test a été acceptée.',
    'application_rejected': 'Une de vos candidatures de test a été refusée.',
    'application_withdrawn': 'Une candidature sur votre projet a été retirée.',
    'project_closed': 'Un projet auquel vous avez candidaté a été clôturé.',
    'project_cancelled': 'Le demandeur a annulé un projet auquel vous avez candidaté.',
    'project_suspended': 'Le demandeur a suspendu le projet. Votre candidature est conservée et les échanges sont interrompus.',
    'project_resumed': 'Le demandeur a repris le projet. Retrouvez le statut de votre candidature et de vos échanges.',
    'project_updated': 'Une annonce pour laquelle vous avez une candidature en attente a été modifiée.',
    'project_intake_paused': 'Le demandeur a mis les nouvelles candidatures en pause. Votre candidature est conservée ; les échanges restent soumis aux droits en cours.',
    'project_intake_resumed': 'Le demandeur reçoit de nouveau des candidatures. Votre candidature conserve son état ; les échanges restent soumis aux droits en cours.',
    'new_message': 'Un nouveau message fictif vous attend dans une conversation.',
    'proof_accepted': 'Votre attestation fictive a été examinée et acceptée pour la simulation.',
    'proof_rejected': 'Votre attestation fictive doit être remplacée. Consultez le motif dans Mon profil.',
    'support_question': 'Le support attend des précisions de votre part. Répondez dans Assistance.',
    'support_resolved': 'Une réponse à votre demande d’assistance est disponible dans Assistance.',
    'report_resolved': 'Une réponse à votre signalement est disponible dans Assistance.',
    'profile_test_authorized': 'Votre profil a été autorisé pour les tests. Cette autorisation ne vérifie ni votre entreprise ni vos assurances.',
    'profile_review_required': 'Après modification de votre profil, une nouvelle revue est nécessaire. Votre autorisation et votre accès de test ont été désactivés.',
    'profile_test_suspended': 'Votre autorisation professionnelle de test a été désactivée, ainsi que votre accès de test aux conversations.',
    'subscription_declined': 'Votre demande d’accès de test a été refusée. Vous pouvez contacter l’assistance.',
    'subscription_changed': 'Votre formule a changé. Vérifiez le nouveau montant simulé avant de renouveler votre demande.',
    'test_access_activated': 'Votre accès de test aux conversations a été activé. Les autres conditions d’accès restent applicables. Aucun paiement ni abonnement réel.',
    'test_access_revoked': 'Votre accès de test aux conversations a été retiré par l’équipe UCP. Votre profil professionnel reste autorisé ; aucun paiement réel.',
    'account_suspended': 'Votre compte a été suspendu et ses sessions révoquées. Cet événement reste dans votre historique après réactivation.',
    'account_restored': 'La suspension de votre compte a été levée. Reconnectez-vous ; les autorisations professionnelles et les autres conditions d’accès restent applicables.',
    'linked_profile_paused': 'Un profil lié a été désactivé : ses candidatures en attente sont retirées et ses échanges sélectionnés sont bloqués.',
    'linked_profile_resumed': 'Un profil lié a été réactivé. Les candidatures retirées ne sont pas rétablies ; les autres conditions du chat restent applicables.',
    'linked_conversation_paused': 'Le profil professionnel lié à votre échange a été désactivé. La sélection reste dans le suivi, mais la messagerie est bloquée.',
    'linked_conversation_changed': 'Le profil lié à votre échange a été réactivé. La disponibilité du chat dépend encore des autres autorisations et de l’état du projet.',
}

NoticeTopic = Literal['projects','messages','support','account']
NOTICE_TOPICS = {
    'projects': ('new_application','application_reviewed','application_accepted','application_rejected','application_withdrawn',
                 'project_closed','project_cancelled','project_suspended','project_resumed','project_updated',
                 'project_intake_paused','project_intake_resumed'),
    'messages': ('new_message','linked_conversation_paused','linked_conversation_changed'),
    'support': ('support_resolved','support_question','report_resolved'),
    'account': ('proof_accepted','proof_rejected','declaration_siret','declaration_insurance','declaration_both','declaration_clear','session_removed','recovery_created','recovery_revoked','password_recovered','password_changed','team_requested','team_removed','team_granted','team_paused','team_resumed','team_left','team_cancelled','review_published','review_rejected','profile_test_authorized','profile_review_required','profile_test_suspended',
                'test_access_activated','test_access_revoked','subscription_declined','subscription_changed','account_suspended','account_restored',
                'linked_profile_paused','linked_profile_resumed'),
}


def notification_scope(owner,topic):
    if topic is None:
        return 'recipient_id=?',[owner]
    events=NOTICE_TOPICS[topic]
    placeholders=','.join('?' for _ in events)
    return f'recipient_id=? AND event_type IN ({placeholders})',[owner,*events]


def queue_notice(connection, recipient_id, event_type, entity_id):
    """Store the private inbox event before optional post-commit delivery."""
    if event_type not in NOTIFICATION_TYPES:
        raise ValueError('Unknown internal notification')
    nid=connection.execute('INSERT INTO notifications(recipient_id,event_type,entity_id,created_at) VALUES(?,?,?,?)',
                       (recipient_id,event_type,entity_id,now())).lastrowid

    device_push.collect(recipient_id,nid)
    return nid

def get_user(request:Request):
    t = request.cookies.get('ucp_lab_sid','')
    if not t: error(401,'Connexion requise')
    with connect() as c:
        user=c.execute('''SELECT users.id,users.name,users.email,users.role,users.suspended,(SELECT alias FROM login_aliases WHERE user_id=users.id) AS login_alias,sessions.csrf_hash,sessions.expires,sessions.token_hash AS session_token_hash
               FROM sessions JOIN users ON users.id=sessions.user_id WHERE token_hash=?''',(hash_token(t),)).fetchone()
    if user and user['suspended']: error(403,'Compte suspendu')
    if not user or user['expires'] <= int(time.time()): error(401,'Session expirée')
    if request.method not in ('GET','HEAD','OPTIONS'):
        csrf=request.headers.get('x-ucp-csrf','')
        # Existing sessions may still have a tab using the token issued by the previous release.
        if not csrf or not (hmac.compare_digest(csrf.encode(),session_csrf(t,user['csrf_hash']).encode())
                            or hmac.compare_digest(hash_token(csrf),user['csrf_hash'])):
            error(403,'Protection CSRF : jeton invalide')
        origin=request.headers.get('origin')
        if origin and origin.rstrip('/') != str(request.base_url).rstrip('/'):
            error(403,'Origine non autorisée')
    return user

@contextmanager
def authenticated_db(user,write=False):
    """Recheck the authenticated session within the operation's SQL transaction.

    A revocation committed while an operation waits for the write lock must win.
    Read operations use a consistent snapshot for permission and data reads.
    """
    with connect() as c:
        c.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
        try:
            current=c.execute('''SELECT users.role,users.suspended,sessions.csrf_hash,sessions.expires
                FROM sessions JOIN users ON users.id=sessions.user_id
                WHERE sessions.token_hash=? AND users.id=?''',(user['session_token_hash'],user['id'])).fetchone()
            if not current or current['expires']<=int(time.time()):error(401,'Session expirée ou révoquée')
            if current['suspended'] or current['role']!=user['role']:error(403,'Accès au compte modifié')
            if write and not hmac.compare_digest(current['csrf_hash'],user['csrf_hash']):error(403,'Session modifiée, rechargez cette page')
            yield c
            if c.in_transaction:c.commit()
        except BaseException:
            c.rollback()
            raise

def notification_counts(c,owner,topic):
    total=c.execute('SELECT COUNT(*) FROM notifications WHERE recipient_id=? AND read_at IS NULL',(owner,)).fetchone()[0]
    if topic is None:
        return {'unread':total}
    where,params=notification_scope(owner,topic)
    scoped=c.execute('SELECT COUNT(*) FROM notifications WHERE '+where+' AND read_at IS NULL',params).fetchone()[0]
    return {'unread':total,'topic_unread':scoped}


class NoticeView(BaseModel):
    topic: NoticeTopic | Literal['all']
    unread_only: bool = Field(strict=True)

def notification_view(c,uid):
    row=c.execute('SELECT topic,unread_only FROM notification_views WHERE user_id=?',(uid,)).fetchone()
    if not row:return {'topic':'all','unread_only':False}
    return {'topic':row['topic'],'unread_only':bool(row['unread_only'])}

@app.put('/api/account/notification-view')
def save_notification_view(body:NoticeView,user=Depends(get_user)):
    with authenticated_db(user,write=True) as c:
        c.execute('''INSERT INTO notification_views(user_id,topic,unread_only) VALUES(?,?,?)
            ON CONFLICT(user_id) DO UPDATE SET topic=excluded.topic,unread_only=excluded.unread_only''',
            (user['id'],body.topic,int(body.unread_only)))
        return notification_view(c,user['id'])

@app.get('/api/notifications')
def list_notifications(user=Depends(get_user),before_id:Annotated[int|None,Query(ge=1)]=None,unread_only:bool=False,topic:NoticeTopic|None=None):
    with authenticated_db(user,write=False) as c:
        where,params=notification_scope(user['id'],topic)
        if before_id is not None:where+=' AND id<?';params.append(before_id)
        if unread_only:where+=' AND read_at IS NULL'
        # Some historical events store a project ID, others an application ID.
        # Resolve against the recipient's own records before offering a shortcut.
        target = "NULL AS target_application_id, NULL AS target_project_id"
        if user['role']=='requester':
            target = """NULL AS target_application_id,
                CASE WHEN n.event_type IN ('new_application','application_withdrawn','review_published','review_rejected') THEN
                    (SELECT p.id FROM applications a JOIN projects p ON p.id=a.project_id
                     WHERE a.id=n.entity_id AND p.requester_id=n.recipient_id)
                END AS target_project_id"""
        elif user['role']=='professional':
            target = """CASE
                WHEN n.event_type IN ('project_closed','project_intake_paused','project_intake_resumed') THEN
                    (SELECT a.id FROM applications a WHERE a.project_id=n.entity_id AND a.professional_id=n.recipient_id)
                WHEN n.event_type IN ('application_reviewed','application_accepted','application_rejected','project_updated',
                                      'project_cancelled','project_suspended','project_resumed') THEN
                    (SELECT a.id FROM applications a WHERE a.id=n.entity_id AND a.professional_id=n.recipient_id)
                END AS target_application_id, NULL AS target_project_id"""
        records=c.execute('SELECT id,event_type,entity_id,created_at,read_at,'+target+
                          ' FROM notifications n WHERE '+where+' ORDER BY id DESC LIMIT 51',tuple(params)).fetchall()
        counts=notification_counts(c,user['id'],topic)
        page=[dict(r) for r in records[:50]]
        key='target_project_id' if user['role']=='requester' else 'target_application_id'
        ids=list({r[key] for r in page if r[key]})
        if ids:
            placeholders=','.join('?' for _ in ids)
            if user['role']=='requester':
                query=f"SELECT id,title FROM projects WHERE requester_id=? AND hidden=0 AND id IN ({placeholders})"
            else:
                query=f"""SELECT a.id,p.title FROM applications a JOIN projects p ON p.id=a.project_id
                    WHERE a.professional_id=? AND p.hidden=0 AND a.id IN ({placeholders})"""
            titles={r['id']:public_profile_text(r['title'],'Chantier')[0] for r in c.execute(query,(user['id'],*ids))}
            for r in page:
                if r[key] in titles:r['project_title']=titles[r[key]]
        extra={}
        if user['role']=='professional' and before_id is None and topic in (None,'projects'):
            from saved_searches import alert_feed
            extra=alert_feed(sys.modules[__name__],c,user)
        if before_id is None:extra['signal_settings']=notification_signal.preferences(c,user['id'])
    return {**counts,**extra,'items':[r|{'message':NOTIFICATION_TYPES[r['event_type']]} for r in page],
            'next_before_id':page[-1]['id'] if len(records)>50 else None,
            'channel':'LAB_LOCAL_ONLY'}  # Historical API label; delivery is internal only, also on staging.

@app.get('/api/notifications/{notification_id}/reply')
def notification_reply(notification_id:Annotated[int,PathParam(gt=0,le=9223372036854775807)],user=Depends(get_user)):
    with authenticated_db(user,write=False) as c:
        note=c.execute('SELECT event_type,entity_id FROM notifications WHERE id=? AND recipient_id=?',
                       (notification_id,user['id'])).fetchone()
        params=(note['entity_id'],user['id']) if note else None
        row=None
        if note and note['event_type'] in ('support_resolved','support_question'):
            row=c.execute('''SELECT t.id,t.subject,t.body AS request,e.message AS reply FROM support_tickets t
                JOIN support_entries e ON e.ticket_id=t.id WHERE t.id=? AND t.owner_id=? AND e.notice_id=?''',
                (*params,notification_id)).fetchone()
            if not row and note['event_type']=='support_resolved':
                row=c.execute('''SELECT id,subject,body AS request,response AS reply FROM support_tickets
                                 WHERE id=? AND owner_id=? AND status='resolved' AND NOT EXISTS
                                 (SELECT 1 FROM support_entries e WHERE e.ticket_id=support_tickets.id)''',params).fetchone()
        elif note and note['event_type']=='report_resolved':
            row=c.execute('''SELECT id,kind,target_id,reason AS request,resolution AS reply FROM reports
                             WHERE id=? AND reporter_id=? AND status='resolved' ''',params).fetchone()
        if row is None:error(404,'Cette réponse est indisponible.')
        return dict(row)

@app.post('/api/notifications/{notification_id}/read')
def mark_notification_read(notification_id:int,user=Depends(get_user),topic:NoticeTopic|None=None):
    with authenticated_db(user,write=True) as c:
        row=c.execute('SELECT read_at FROM notifications WHERE id=? AND recipient_id=?',(notification_id,user['id'])).fetchone()
        if row is None:error(404,'Notification introuvable')
        read_at=row['read_at'] or now()
        if row['read_at'] is None:c.execute('UPDATE notifications SET read_at=? WHERE id=? AND recipient_id=?',(read_at,notification_id,user['id']))
        counts=notification_counts(c,user['id'],topic)
    return {'ok':True,'read_at':read_at,**counts}

@app.post('/api/notifications/read-all')
def mark_all_notifications_read(user=Depends(get_user),topic:NoticeTopic|None=None,
                                through_id:Annotated[int|None,Query(ge=1,le=9223372036854775807)]=None):
    with authenticated_db(user,write=True) as c:
        where,params=notification_scope(user['id'],topic)
        if through_id is not None:
            where+=' AND id<=?'
            params.append(through_id)
        result=c.execute('UPDATE notifications SET read_at=? WHERE '+where+' AND read_at IS NULL',(now(),*params))
        counts=notification_counts(c,user['id'],topic)
    return {'ok':True,'count':result.rowcount,**counts}


def require(role):
    def dep(user=Depends(get_user)):
        if user['role'] != role: error(403,'Rôle interdit')
        return user
    return dep

class Register(BaseModel):
    email: str = Field(min_length=5,max_length=254)
    name: str = Field(min_length=2,max_length=100)
    password: str = Field(min_length=12,max_length=128)
    role: Literal['requester','professional']
    @field_validator('name')
    @classmethod
    def public_name_without_contact(cls,v):
        clean=precontact_safe(v)
        if len(clean)<2:raise ValueError('Nom fictif trop court')
        return clean
    @field_validator('email')
    @classmethod
    def email_validation(cls,v):
        return demo_email(v)

class Login(BaseModel):
    email: str = Field(min_length=5,max_length=254)
    password: str = Field(min_length=1,max_length=128)

class PasswordChange(BaseModel):
    current_password: SecretStr = Field(min_length=1,max_length=128)
    new_password: SecretStr = Field(min_length=12,max_length=128)

class Profile(BaseModel):
    trade: str
    town: str = Field(min_length=2,max_length=90)
    siren: str = Field(pattern=r'^\d{9}$')
    service_zones: list[str] = Field(default_factory=list, max_length=20)
    additional_trades: list[str] = Field(default_factory=list, max_length=5)
    @field_validator('town')
    @classmethod
    def town_not_a_contact(cls,v):
        clean=precontact_safe(v)
        if len(clean)<2:raise ValueError('Commune trop courte')
        return clean
    @field_validator('additional_trades')
    @classmethod
    def additional_trades_valid(cls,trades):
        if any(not active_trade(t) or t=="inconnu" for t in trades): raise ValueError('Métier secondaire inconnu ou désactivé')
        return trades
    @field_validator('service_zones')
    @classmethod
    def service_zones_valid(cls,zones):
        if any(not z.strip() or len(z)>90 for z in zones): raise ValueError('Commune non valide')
        clean=[precontact_safe(z) for z in zones]
        if any(len(z)<2 for z in clean):raise ValueError('Commune trop courte')
        return clean
    @field_validator('siren')
    @classmethod
    def siren_valid(cls,v):
        if not siren_checksum_ok(v): raise ValueError('SIREN fictif invalide : clé de contrôle incorrecte')
        return v

    @field_validator('trade')
    @classmethod
    def trade_valid(cls,v):
        if not active_trade(v) or v=="inconnu": raise ValueError('métier inconnu ou désactivé')
        return v

class BetaInterest(BaseModel):
    wants_interview: Literal['yes','maybe','no']
    consent: Literal[True]

class Project(MeasuredBudget):
    title: str = Field(min_length=5,max_length=120)
    description: str = Field(min_length=20,max_length=5000)
    trade: str
    town: str = Field(min_length=2,max_length=90)
    @field_validator('title','description','town')
    @classmethod
    def block_precontact(cls,v,info):
        clean=precontact_safe(v)
        required={'title':5,'description':20,'town':2}[info.field_name]
        if len(clean)<required:raise ValueError('Texte trop court après suppression des espaces')
        return clean
    @field_validator('trade')
    @classmethod
    def trade_valid(cls,v,info):
        connection = (info.context or {}).get('connection')
        if not active_trade(v,connection): raise ValueError('métier inconnu ou désactivé')
        return v

class Message(BaseModel):
    photo: str | None = Field(default=None,min_length=8,max_length=4000000)
    body: str = Field(min_length=1,max_length=2000)

class EditProject(MeasuredBudget):
    content_version: StrictInt = Field(ge=0)
    title: str = Field(min_length=5,max_length=120)
    description: str = Field(min_length=20,max_length=5000)
    trade: str
    town: str = Field(min_length=2,max_length=90)
    @field_validator('title','description','town')
    @classmethod
    def block_precontact(cls,v,info):
        clean=precontact_safe(v)
        required={'title':5,'description':20,'town':2}[info.field_name]
        if len(clean)<required:raise ValueError('Texte trop court après suppression des espaces')
        return clean


class EnterpriseAccountCreate(BaseModel):
    revision: StrictInt | None = Field(default=None,ge=0)
    label: str = Field(min_length=3,max_length=100)
    @field_validator('label')
    @classmethod
    def safe_label(cls,v):
        clean=precontact_safe(v)
        if len(clean)<3:raise ValueError('Nom de société fictive trop court')
        return clean

class ManagerArtisanMode(BaseModel):
    revision: StrictInt | None = Field(default=None,ge=0)
    active: bool


class LinkedArtisanCreate(BaseModel):
    revision: StrictInt | None = Field(default=None,ge=0)
    alias: str = Field(min_length=3,max_length=70)
    trades: list[str] = Field(min_length=1,max_length=5)
    zones: list[str] = Field(min_length=1,max_length=20)
    @field_validator('trades')
    @classmethod
    def valid_trades(cls,items):
        if len(set(items))!=len(items) or any(not active_trade(t) or t=="inconnu" for t in items):
            raise ValueError('Métiers non reconnus ou répétés')
        return items
    @field_validator('zones')
    @classmethod
    def valid_zones(cls,items):
        if any(len(z.strip())<2 or len(z)>90 for z in items):raise ValueError('Zone invalide')
        clean=[precontact_safe(z) for z in items]
        if any(len(z)<2 for z in clean):raise ValueError('Commune trop courte')
        if len({z.casefold() for z in clean})!=len(clean):raise ValueError('Zone répétée')
        return clean
    @field_validator('alias')
    @classmethod
    def safe_alias(cls,v):
        clean=precontact_safe(v)
        if len(clean)<3:raise ValueError('Alias trop court')
        return clean

@app.post('/api/enterprise',status_code=201)
def create_enterprise(body:EnterpriseAccountCreate,user=Depends(require('professional'))):
    with authenticated_db(user,write=True) as c:
        subscriptions.check(sys.modules[__name__],c,user['id'],body.revision)
        profile=c.execute('SELECT approved FROM profiles WHERE user_id=?',(user['id'],)).fetchone()
        if not profile or not profile['approved']:
            error(403,'Seul un gestionnaire de test approuvé peut créer un compte Entreprise fictif')
        try:
            cur=c.execute('INSERT INTO enterprise_accounts(owner_id,label,created_at) VALUES(?,?,?)',
                          (user['id'],body.label,now()))
        except sqlite3.IntegrityError as exc:
            c.execute('ROLLBACK')
            if exc.sqlite_errorcode != sqlite3.SQLITE_CONSTRAINT_UNIQUE:raise
            error(409,'Un compte Entreprise de test existe déjà pour ce gestionnaire')
        c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                  (user['id'],'create_lab_enterprise','enterprise',cur.lastrowid,now()))
        subscriptions.record(sys.modules[__name__],c,user['id'],'enterprise')
        c.execute('COMMIT')
    return {'id':cur.lastrowid,'label':body.label,'simulation':True}

@app.get('/api/enterprise')
def my_enterprise(user=Depends(require('professional'))):
    with authenticated_db(user,write=False) as c:
        account=c.execute('SELECT id,label,manager_artisan_active FROM enterprise_accounts WHERE owner_id=?',(user['id'],)).fetchone()
        if not account:
            current=subscriptions.summary(c,user['id'])
            return {'enterprise':None,'members':[],'pricing':None,'revision':current['revision'],
                    'request_pending':current['state']=='pending',
                    'preview':{'individual':subscriptions.INDIVIDUAL,'base':subscriptions.BASE,'unit':subscriptions.UNIT}}
        items=c.execute('''SELECT e.id,e.alias,e.service_trades,e.service_areas,e.is_active,
                   COUNT(a.id) AS application_count,
                   COUNT(CASE WHEN a.status='pending' THEN 1 END) AS pending_count,
                   COUNT(CASE WHEN a.status='accepted' AND p.status!='closed' THEN 1 END) AS selected_count
                   FROM enterprise_artisans e
                   LEFT JOIN applications a ON a.linked_profile_id=e.id AND a.professional_id=?
                   LEFT JOIN projects p ON p.id=a.project_id
                   WHERE e.enterprise_id=? GROUP BY e.id,e.alias,e.service_trades,e.service_areas,e.is_active ORDER BY e.id''',(user['id'],account['id'])).fetchall()
        event=subscriptions.last(c,user['id'])
        manager=c.execute('SELECT approved FROM profiles WHERE user_id=?',(user['id'],)).fetchone()
    members=[]
    for r in items:
        item=dict(r)
        item['trades']=json.loads(item.pop('service_trades'))
        item['zones']=json.loads(item.pop('service_areas'))
        members.append(item)
    manager_active=bool(account['manager_artisan_active']) and bool(manager and manager['approved'])
    linked_count=sum(int(x['is_active']) for x in members)
    return {'enterprise':dict(account),'members':members,
            'revision':event['revision'] if event else 0,
            'request_pending':bool(event and event['kind']=='requested'),
            'pricing':subscriptions.pricing(True,linked_count,manager_active)}

@app.post('/api/enterprise/manager-profile')
def set_enterprise_manager_artisan(body:ManagerArtisanMode,user=Depends(require('professional'))):
    # Explicit opt-in to an ACTIVE artisan seat; an administrative login alone is free.
    with authenticated_db(user,write=True) as c:
        subscriptions.check(sys.modules[__name__],c,user['id'],body.revision)
        row=c.execute('''SELECT e.id,e.manager_artisan_active,p.approved
            FROM enterprise_accounts e JOIN profiles p ON p.user_id=e.owner_id
            WHERE e.owner_id=?''',(user['id'],)).fetchone()
        if not row:error(404,'Compte Entreprise de laboratoire absent')
        if body.active and not row['approved']:error(403,'Profil artisan gestionnaire non approuvé')
        if bool(row['manager_artisan_active'])==body.active:error(409,'Profil gestionnaire déjà dans cet état')
        c.execute('UPDATE enterprise_accounts SET manager_artisan_active=? WHERE id=?',
                  (int(body.active),row['id']))
        c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                  (user['id'],'toggle_manager_lab_artisan','enterprise',row['id'],now()))
        subscriptions.record(sys.modules[__name__],c,user['id'],'manager_on' if body.active else 'manager_off')
        c.execute('COMMIT')
    return {'ok':True,'manager_counted_as_artisan':body.active,
            'note':'Simulation du nombre de sièges sans facturation Stripe, TVA ou prorata'}

@app.post('/api/enterprise/artisans',status_code=201)
def create_linked_artisan(body:LinkedArtisanCreate,user=Depends(require('professional'))):
    with authenticated_db(user,write=True) as c:
        subscriptions.check(sys.modules[__name__],c,user['id'],body.revision)
        owner=c.execute('''SELECT e.id, p.approved FROM enterprise_accounts e
            JOIN profiles p ON p.user_id=e.owner_id WHERE e.owner_id=?''',(user['id'],)).fetchone()
        if not owner or not owner['approved']:error(403,'Compte gestionnaire de test non approuvé')
        count=c.execute('SELECT COUNT(*) FROM enterprise_artisans WHERE enterprise_id=?',(owner['id'],)).fetchone()[0]
        if count>=25:error(409,'Maximum 25 artisans de démonstration')
        cur=c.execute('''INSERT INTO enterprise_artisans(enterprise_id,alias,service_trades,service_areas,created_at)
            VALUES(?,?,?,?,?)''',(owner['id'],body.alias,json.dumps(body.trades),json.dumps(body.zones,ensure_ascii=False),now()))
        c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                  (user['id'],'create_linked_lab_artisan','linked_artisan',cur.lastrowid,now()))
        subscriptions.record(sys.modules[__name__],c,user['id'],'added')
        c.execute('COMMIT')
    return {'id':cur.lastrowid,'active':True,'note':'Profil d’artisan fictif, aucun login individuel'}

@app.post('/api/enterprise/artisans/{linked_id}/set-active')
def set_linked_artisan_active(linked_id:int,body:dict,user=Depends(require('professional'))):
    if type(body.get('active')) is not bool:error(422,'Paramètre booléen active obligatoire')
    with authenticated_db(user,write=True) as c:
        subscriptions.check(sys.modules[__name__],c,user['id'],body.get('revision'))
        row=c.execute('''SELECT a.id,a.is_active,e.owner_id FROM enterprise_artisans a
             JOIN enterprise_accounts e ON e.id=a.enterprise_id WHERE a.id=?''',(linked_id,)).fetchone()
        if not row:error(404,'Profil lié introuvable')
        if row['owner_id']!=user['id']:error(403,'Un autre compte Entreprise possède ce profil')
        if bool(row['is_active'])==body['active']:error(409,'Ce profil est déjà dans cet état')
        pending=c.execute("SELECT a.id,p.requester_id FROM applications a JOIN projects p ON p.id=a.project_id WHERE a.linked_profile_id=? AND a.status='pending'",(linked_id,)).fetchall() if not body['active'] else []
        selected=c.execute("SELECT a.id,p.requester_id FROM applications a JOIN projects p ON p.id=a.project_id WHERE a.linked_profile_id=? AND a.status='accepted' AND p.status!='closed'",(linked_id,)).fetchall()
        c.execute('UPDATE enterprise_artisans SET is_active=? WHERE id=?',(int(body['active']),linked_id))
        if not body['active']:
            remove_access(c,linked_id,user['id'])
            c.execute("UPDATE applications SET status='withdrawn' WHERE linked_profile_id=? AND status='pending'",(linked_id,))
            for application in pending:queue_notice(c,application['requester_id'],'application_withdrawn',application['id'])
        queue_notice(c,user['id'],'linked_profile_resumed' if body['active'] else 'linked_profile_paused',linked_id)
        for application in selected:
            queue_notice(c,application['requester_id'],'linked_conversation_changed' if body['active'] else 'linked_conversation_paused',application['id'])
        c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                  (user['id'],'toggle_linked_lab_artisan','linked_artisan',linked_id,now()))
        subscriptions.record(sys.modules[__name__],c,user['id'],'enabled' if body['active'] else 'disabled')
        c.execute('COMMIT')
    return {'ok':True,'active':body['active'],'note':'Aucune facture réelle et aucun prélèvement Stripe'}

@app.post('/api/projects/{project_id}/apply-linked/{linked_id}',status_code=201)
def apply_with_enterprise_profile(project_id:int,linked_id:int,user=Depends(require('professional'))):
    with authenticated_db(user,write=True) as c:
        profile=c.execute('SELECT approved FROM profiles WHERE user_id=?',(user['id'],)).fetchone()
        if not profile or not profile['approved']:error(403,'Gestionnaire non approuvé')
        linked=c.execute('''SELECT a.*,e.owner_id FROM enterprise_artisans a JOIN enterprise_accounts e
            ON e.id=a.enterprise_id WHERE a.id=?''',(linked_id,)).fetchone()
        if not linked:error(404,'Profil artisan lié introuvable')
        if linked['owner_id']!=user['id']:error(403,'Profil lié à un autre gestionnaire')
        if not linked['is_active']:error(403,'Profil artisan lié inactif')
        proj=c.execute('SELECT * FROM projects WHERE id=?',(project_id,)).fetchone()
        if not proj:error(404,'Projet inconnu')
        if c.execute('SELECT suspended FROM users WHERE id=?',(proj['requester_id'],)).fetchone()[0]:error(403,'Projet indisponible')
        try:
            precontact_safe(' '.join(str(proj[key]) for key in ('title','description','town')))
        except ValueError:
            error(403,'Ancien projet fictif bloqué : données de contact directes')
        trades=json.loads(linked['service_trades']);zones={z.casefold() for z in json.loads(linked['service_areas'])}
        if proj['hidden'] or proj['suspended'] or proj['applications_paused'] or proj['status']!='open' or not (project_trades(proj) & set(trades)) or proj['town'].casefold() not in zones:
            error(403,'Projet hors métier, hors zone ou clos')
        created=now()
        enforce_application_rate(c,user['id'],project_id,created,APPLICATION_LIMITS)
        try:
            cur=c.execute('''INSERT INTO applications(project_id,professional_id,linked_profile_id,created_at)
                     VALUES(?,?,?,?)''',(project_id,user['id'],linked_id,created))
        except sqlite3.IntegrityError as exc:
            c.execute('ROLLBACK')
            if exc.sqlite_errorcode != sqlite3.SQLITE_CONSTRAINT_UNIQUE:raise
            error(409,'Une entreprise ne candidate qu’une fois par projet dans cette simulation')
        queue_notice(c,proj['requester_id'],'new_application',cur.lastrowid)
        c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                  (user['id'],'apply_enterprise','application',cur.lastrowid,now()))
        c.execute('COMMIT')
    return {'id':cur.lastrowid,'status':'pending','linked_profile_id':linked_id}

@app.get('/api/health')
def health():
    with connect() as c:
        c.execute('SELECT 1').fetchone()
    return {'ok':True,'mode':'staging' if HOSTING.staging else 'local_only',
            'storage':'postgresql' if DATABASE_URL else 'sqlite',
            'production':False,'release':'v4.1-preproduction'}

@app.post('/api/register',status_code=201)
def register(body:Register):
    salt=secrets.token_hex(16)
    with connect() as c:
        try:
            c.execute('BEGIN IMMEDIATE')
            cur=c.execute('INSERT INTO users(email,name,role,pw_salt,pw_hash,created_at) VALUES(?,?,?,?,?,?)',
                     (body.email,body.name.strip(),body.role,salt,pw(body.password,salt),now()))
            c.execute('COMMIT')
            return {'user_id':cur.lastrowid,'message':'Compte local créé, aucune publication sur internet'}
        except sqlite3.IntegrityError:
            c.execute('ROLLBACK')
            error(409,'Cet email existe déjà')

@app.post('/api/login')
def login(body:Login,response:Response,request:Request):
    identifier=body.email.strip().lower()
    stamp=int(time.time())
    with connect() as c:
        user=c.execute('SELECT users.* FROM users LEFT JOIN login_aliases ON login_aliases.user_id=users.id WHERE users.email=? OR login_aliases.alias=?',(identifier,identifier)).fetchone()
        # Alias and email share the same throttle bucket.
        email=user['email'] if user else identifier
        attempts=c.execute('SELECT attempts,last_attempt,locked_until FROM auth_failures WHERE email=?',(email,)).fetchone()
        if attempts and attempts['locked_until']>stamp:
            error(429,'Trop de tentatives de démonstration. Réessayez plus tard.')
        # Same KDF for known and unknown accounts: avoids trivial email enumeration.
        digest=pw(body.password,user['pw_salt'] if user else '00'*16)
        if not user or user['suspended'] or not hmac.compare_digest(digest,user['pw_hash']):
            c.execute('BEGIN IMMEDIATE')
            # Time-boxed lab guard only; a real preproduction also needs network-level rate limiting.
            old=c.execute('SELECT attempts,last_attempt,locked_until FROM auth_failures WHERE email=?',(email,)).fetchone()
            if old and old['locked_until']>stamp:
                c.execute('ROLLBACK');error(429,'Trop de tentatives de démonstration. Réessayez plus tard.')
            attempts_count=old['attempts']+1 if old and old['last_attempt']>=stamp-900 else 1
            lock=stamp+900 if attempts_count>=5 else 0
            c.execute('''INSERT INTO auth_failures(email,attempts,last_attempt,locked_until) VALUES(?,?,?,?)
               ON CONFLICT(email) DO UPDATE SET attempts=excluded.attempts,last_attempt=excluded.last_attempt,
               locked_until=excluded.locked_until''',(email,attempts_count,stamp,lock))
            c.execute('COMMIT')
            if lock:error(429,'Trop de tentatives de démonstration. Réessayez plus tard.')
            error(401,'Identifiants invalides')
        c.execute('BEGIN IMMEDIATE')
        current=c.execute('SELECT * FROM users WHERE email=?',(email,)).fetchone()
        # Password work happens before the write lock; reset/suspension must not
        # let an earlier credential snapshot mint a fresh session afterwards.
        if not current or current['suspended'] or not hmac.compare_digest(current['pw_hash'],digest) or current['pw_salt']!=user['pw_salt']:
            error(401,'Identifiants invalides')
        locked=c.execute('SELECT locked_until FROM auth_failures WHERE email=?',(email,)).fetchone()
        stamp=int(time.time())
        if locked and locked['locked_until']>stamp:error(429,'Trop de tentatives de démonstration. Réessayez plus tard.')
        user=current
        preference=notification_view(c,user['id'])
        c.execute('DELETE FROM auth_failures WHERE email=?',(email,))
        t=secrets.token_urlsafe(32); csrf_seed=hash_token(secrets.token_urlsafe(32))
        c.execute('DELETE FROM sessions WHERE user_id=? AND expires<=?',(user['id'],stamp))
        c.execute('INSERT INTO sessions(token_hash,user_id,csrf_hash,expires) VALUES(?,?,?,?)',
                  (hash_token(t),user['id'],csrf_seed,stamp+SESSION_SECONDS))
        c.execute('INSERT INTO session_devices(session_key,family,started) VALUES(?,?,?)',
                  (hash_token(t),device_family(request.headers.get('user-agent','')),stamp))
        c.execute('COMMIT')
    response.set_cookie('ucp_lab_sid',t,max_age=SESSION_SECONDS,httponly=True,samesite='strict',secure=HOSTING.staging,path='/')
    return {'user_id':user['id'],'role':user['role'],'name':user['name'],'csrf':session_csrf(t,csrf_seed),'notification_view':preference}

@app.get('/api/me')
def me(user=Depends(get_user)):
    with authenticated_db(user) as c:
        current=c.execute('SELECT id,email,name,role FROM users WHERE id=?',(user['id'],)).fetchone()
        return dict(current)

@app.get('/api/account/sessions')
def own_sessions(request:Request,user=Depends(get_user)):
    # Only counts are shared; session tokens, hashes, IP addresses are never returned.
    with authenticated_db(user) as c:
        return session_summary(c,user)

def device_family(agent):
    # Display hints only. Never persist raw user agents or use them to grant access.
    agent=agent.lower()
    device=next((label for key,label in (('iphone','iPhone'),('ipad','iPad'),('android','Android'),
        ('windows','Windows'),('macintosh','Mac'),('linux','Linux')) if key in agent),'Appareil inconnu')
    browser=next((label for key,label in (('edg/','Edge'),('edga/','Edge'),('edgios/','Edge'),
        ('firefox/','Firefox'),('fxios/','Firefox'),('opr/','Opera'),('crios/','Chrome'),
        ('chrome/','Chrome'),('safari/','Safari')) if key in agent),None)
    return device+(' · '+browser if browser else '')

def other_session_ref(user,target):
    # Scoped to this signed-in session. Not a credential, stable across refreshes.
    return hmac.new(user['session_token_hash'].encode(),
                    ('ucp:manage-session:v1:'+target).encode(),hashlib.sha256).hexdigest()[:32]

def active_devices(c,user):
    rows=c.execute("""SELECT s.token_hash,s.expires,d.family,d.started
        FROM sessions s LEFT JOIN session_devices d ON d.session_key=s.token_hash
        WHERE s.user_id=? AND s.expires>? ORDER BY s.expires DESC,s.token_hash""",
        (user['id'],int(time.time()))).fetchall()
    result=[]
    for row in rows:
        current=row['token_hash']==user['session_token_hash']
        result.append({'current':current,'family':row['family'] or 'Appareil non renseigné',
                       'started':row['started'],'expires':row['expires'],
                       'reference':None if current else other_session_ref(user,row['token_hash'])})
    return sorted(result,key=lambda d:not d['current'])

@app.post('/api/account/sessions/{reference}/revoke')
def revoke_device(reference:Annotated[str,PathParam(pattern=r'^[0-9a-f]{32}$')],user=Depends(get_user)):
    with authenticated_db(user,write=True) as c:
        candidates=c.execute("""SELECT token_hash FROM sessions
            WHERE user_id=? AND token_hash<>? AND expires>?""",
            (user['id'],user['session_token_hash'],int(time.time()))).fetchall()
        for row in candidates:
            if hmac.compare_digest(other_session_ref(user,row['token_hash']),reference):
                c.execute('DELETE FROM sessions WHERE token_hash=? AND user_id=?',(row['token_hash'],user['id']))
                account_event(c,user['id'],'session_removed')
                return {'ok':True}
        error(404,'Cette session n’est plus disponible. Actualisez votre compte.')


def session_summary(c,user):
    devices=active_devices(c,user)
    recovery=c.execute('SELECT MAX(expires) FROM resets WHERE user_id=? AND expires>?',(user['id'],int(time.time()))).fetchone()[0]
    return {'recovery_available':recovery_allowed(user),'recovery_expires':recovery,
            'devices':devices,'active_sessions':len(devices),'current':True,'laboratory':True,
            'password_change_available':user['email'] not in DEMO_ROLES}

class RecoveryRequest(BaseModel):
    current_password: SecretStr = Field(min_length=1,max_length=128)
    operation: Literal['create','revoke']

def recovery_allowed(user):
    return user['role'] in ('professional','requester') and user['email'] not in DEMO_ROLES

def account_event(c,uid,event):
    c.execute("INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)",
              (uid,event,'user',uid,now()))
    queue_notice(c,uid,event,uid)

def replace_credentials(c,uid,email,salt,digest,event):
    c.execute('UPDATE users SET pw_salt=?,pw_hash=? WHERE id=?',(salt,digest,uid))
    for table in ('resets','sessions','password_change_attempts'):
        c.execute('DELETE FROM '+table+' WHERE user_id=?',(uid,))
    c.execute('DELETE FROM auth_failures WHERE email=?',(email,))
    account_event(c,uid,event)

def change_recovery(c,uid,operation):
    c.execute('DELETE FROM resets WHERE user_id=?',(uid,))
    if operation=='revoke':
        account_event(c,uid,'recovery_revoked')
        return {'ok':True,'expires':None}
    code=secrets.token_urlsafe(32)
    expires=int(time.time())+90*86400
    c.execute('INSERT INTO resets(token_hash,user_id,expires) VALUES(?,?,?)',(hash_token(code),uid,expires))
    account_event(c,uid,'recovery_created')
    return {'ok':True,'code':code,'expires':expires}

@app.post('/api/account/recovery')
async def manage_recovery(request:Request,user=Depends(get_user)):
    if not recovery_allowed(user):error(403,'Gestion indisponible pour ce compte.')
    try:body=RecoveryRequest.model_validate(await request.json())
    except (ValidationError,ValueError,TypeError):
        error(422,'Indiquez votre mot de passe actuel et l’action souhaitée.')
    return await run_in_threadpool(change_password,user,body)


def change_password(user, body):
    if user['email'] in DEMO_ROLES:
        error(403,'Le mot de passe de ce compte de démonstration est géré par l’opérateur.')

    uid=user['id']
    credentials='SELECT pw_salt,pw_hash FROM users WHERE id=?'
    attempts='SELECT attempts,last_attempt,locked_until FROM password_change_attempts WHERE user_id=?'
    throttle_message='Trop de tentatives. Réessayez dans quelques minutes.'
    with authenticated_db(user) as c:
        previous=c.execute(credentials,(uid,)).fetchone()
        failures=c.execute(attempts,(uid,)).fetchone()
        if failures and failures['locked_until']>int(time.time()):
            error(429,throttle_message)

    current_password=body.current_password.get_secret_value()
    management=isinstance(body,RecoveryRequest)
    new_password=None if management else body.new_password.get_secret_value()
    correct=hmac.compare_digest(pw(current_password,previous['pw_salt']),previous['pw_hash'])
    if correct and current_password==new_password:
        error(422,'Choisissez un mot de passe différent du mot de passe actuel.')
    if correct and not management:
        salt=secrets.token_hex(16)
        digest=pw(new_password,salt)

    with authenticated_db(user,write=True) as c:
        current=c.execute(credentials,(uid,)).fetchone()
        if current['pw_salt']!=previous['pw_salt'] or not hmac.compare_digest(current['pw_hash'],previous['pw_hash']):
            error(409,'Les identifiants ont changé. Reconnectez-vous.')
        failures=c.execute(attempts,(uid,)).fetchone()
        stamp=int(time.time())
        if failures and failures['locked_until']>stamp:
            error(429,throttle_message)
        if correct:
            if management:return change_recovery(c,uid,body.operation)
            replace_credentials(c,uid,user['email'],salt,digest,'password_changed')
            return

        count=failures['attempts']+1 if failures and failures['last_attempt']>=stamp-900 else 1
        locked_until=stamp+900 if count>=5 else 0
        c.execute('''INSERT INTO password_change_attempts(user_id,attempts,last_attempt,locked_until) VALUES(?,?,?,?)
                     ON CONFLICT(user_id) DO UPDATE SET attempts=excluded.attempts,
                     last_attempt=excluded.last_attempt,locked_until=excluded.locked_until''',(uid,count,stamp,locked_until))
    if locked_until:
        error(429,throttle_message)
    error(403,'Mot de passe actuel incorrect.')


@app.post('/api/account/password')
async def update_password(request:Request,response:Response,user=Depends(get_user)):
    # FastAPI validation errors can include submitted values; return only a fixed message.
    try:
        body=PasswordChange.model_validate(await request.json())
    except (ValidationError,ValueError,TypeError):
        error(422,'Saisissez le mot de passe actuel et un nouveau mot de passe de 12 à 128 caractères.')
    await run_in_threadpool(change_password,user,body)
    response.delete_cookie('ucp_lab_sid',path='/',httponly=True,secure=HOSTING.staging,samesite='strict')
    return {'ok':True}


@app.post('/api/account/sessions/revoke-others')
def revoke_other_sessions(request:Request,user=Depends(get_user)):
    current=hash_token(request.cookies['ucp_lab_sid'])
    with authenticated_db(user,write=True) as c:
        deleted=c.execute('DELETE FROM sessions WHERE user_id=? AND token_hash!=?',
                          (user['id'],current)).rowcount
        if deleted:account_event(c,user['id'],'session_removed')
    return {'ok':True,'revoked':deleted,'current_session_preserved':True}

@app.get('/api/account/activity')
def own_activity(user=Depends(get_user)):
    # No cross-account audit visibility: only actions actually performed by this user.
    with authenticated_db(user,write=False) as c:
        records=c.execute('''SELECT action,target_type,target_id,created_at FROM audit
            WHERE actor_id=? ORDER BY id DESC LIMIT 50''',(user['id'],)).fetchall()
    return {'laboratory':True,'items':[dict(r) for r in records]}

@app.get('/api/admin/audit')
def admin_audit(user=Depends(require('admin'))):
    with authenticated_db(user,write=False) as c:
        records=c.execute('''SELECT id,actor_id,action,target_type,target_id,created_at
            FROM audit ORDER BY id DESC LIMIT 100''').fetchall()
    return {'laboratory':True,'items':[dict(r) for r in records]}


@app.get('/api/session')
def read_session(request:Request,user=Depends(get_user)):
    with authenticated_db(user) as c:
        preference=notification_view(c,user['id'])
        seed=c.execute('SELECT csrf_hash FROM sessions WHERE token_hash=?',(user['session_token_hash'],)).fetchone()['csrf_hash']
    return {'id':user['id'],'name':user['name'],'email':user['email'],'role':user['role'],
            'csrf':session_csrf(request.cookies['ucp_lab_sid'],seed),'notification_view':preference}

@app.post('/api/logout')
def logout(response:Response,request:Request,user=Depends(get_user)):
    with authenticated_db(user,write=True) as c:c.execute('DELETE FROM sessions WHERE token_hash=?',(hash_token(request.cookies['ucp_lab_sid']),))
    response.delete_cookie('ucp_lab_sid',path='/')
    return {'ok':True}

@app.post('/api/profile')
def save_profile(body:Profile,user=Depends(require('professional'))):
    zones=[];seen=set()
    for z in [body.town,*body.service_zones]:
        z=z.strip()
        if z.casefold() not in seen: zones.append(z); seen.add(z.casefold())
    if len(zones)>20:error(422,'Maximum 20 communes couvertes')
    secondary=[]
    for trade in body.additional_trades:
        if trade!=body.trade and trade not in secondary: secondary.append(trade)
    if len(secondary)>4:error(422,'Maximum 5 métiers avec métier principal')
    with authenticated_db(user,write=True) as c:
        previous=c.execute('''SELECT approved,subscription_active,trade,town,siren,service_areas,service_trades
                              FROM profiles WHERE user_id=?''',(user['id'],)).fetchone()
        if previous and previous['siren']==body.siren and previous['trade']==body.trade:
            old_zones=json.loads(previous['service_areas'] or '[]') or [previous['town']]
            old_trades=json.loads(previous['service_trades'] or '[]')
            if (previous['town'].casefold()==body.town.strip().casefold()
                    and {z.strip().casefold() for z in old_zones}==seen and set(old_trades)==set(secondary)):
                return {'ok':True,'unchanged':True,'approved':bool(previous['approved'])}
        if previous and previous['town']!=body.town.strip():
            c.execute('DELETE FROM commune_centres WHERE owner_id=? AND target=0',(user['id'],))
        c.execute('DELETE FROM trade_declarations WHERE owner_id=? AND substr(siret,1,9)<>?',(user['id'],body.siren))
        c.execute('''INSERT INTO profiles(user_id,trade,town,siren,service_areas,service_trades,approved,subscription_active)
               VALUES(?,?,?,?,?,?,0,0) ON CONFLICT(user_id) DO UPDATE SET
               trade=excluded.trade,town=excluded.town,siren=excluded.siren,service_areas=excluded.service_areas,
               service_trades=excluded.service_trades,approved=0,subscription_active=0,approved_at=NULL''',
               (user['id'],body.trade,body.town.strip(),body.siren,json.dumps(zones,ensure_ascii=False),json.dumps(secondary)))
        # A changed or unapproved manager is not considered an active paid artisan seat.
        c.execute('UPDATE enterprise_accounts SET manager_artisan_active=0 WHERE owner_id=?',(user['id'],))
        # A change of professional scope invalidates pending proposals on earlier terms.
        c.execute("UPDATE applications SET status='rejected' WHERE professional_id=? AND status='pending'",(user['id'],))
        if previous and (previous['approved'] or previous['subscription_active']):
            subscriptions.record(sys.modules[__name__],c,user['id'],'review')
            queue_notice(c,user['id'],'profile_review_required',user['id'])
        c.execute('COMMIT')
    return {'ok':True,'approved':False,'note':'SIREN saisi non vérifié — revue admin obligatoire'}

@app.post('/api/beta-interest')
def record_interest(body:BetaInterest,user=Depends(require('professional'))):
    with authenticated_db(user,write=True) as c:
        profile=c.execute('SELECT 1 FROM profiles WHERE user_id=?',(user['id'],)).fetchone()
        if not profile:error(409,'Complétez le profil professionnel')
        c.execute('''INSERT INTO beta_interest(user_id,wants_interview,consent,consent_version,consent_at)
           VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET wants_interview=excluded.wants_interview,
           consent=excluded.consent,consent_version=excluded.consent_version,consent_at=excluded.consent_at''',
           (user['id'],body.wants_interview,1,'LAB-2026-10-12',now()))
        return {'ok':True,'message':'Intérêt enregistré uniquement dans la base locale de test'}

@app.get('/api/my-profile')
def my_profile(user=Depends(require('professional'))):
    with authenticated_db(user,write=False) as c:
        p=c.execute('SELECT trade,town,siren,service_areas,service_trades,approved,subscription_active FROM profiles WHERE user_id=?',(user['id'],)).fetchone()
        declaration=trade_registry.describe(trade_registry.lookup(c,user['id'])) if p else None
        b=c.execute('SELECT wants_interview,consent_at FROM beta_interest WHERE user_id=?',(user['id'],)).fetchone()
    profile=dict(p) if p else None
    if profile:
        profile['service_zones']=json.loads(profile.pop('service_areas') or '[]')
        profile['additional_trades']=json.loads(profile.pop('service_trades') or '[]')
    return {'profile':profile,'beta':dict(b) if b else None,'declaration':declaration}

@app.post('/api/projects',status_code=201)
def create_project(body:Project,user=Depends(require('requester'))):
    with authenticated_db(user,write=True) as c:
        cur=c.execute('INSERT INTO projects(requester_id,title,description,trade,town,created_at,budget_min,budget_max,dimensions_json) VALUES(?,?,?,?,?,?,?,?,?)',
                  (user['id'],body.title.strip(),body.description.strip(),body.trade,body.town.strip(),now(),body.budget_min,body.budget_max,json.dumps(body.dimensions.populated())))
        c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                  (user['id'],'create_project','project',cur.lastrowid,now()))
        c.execute('COMMIT')
    device_push.published(cur.lastrowid)
    return {'id':cur.lastrowid,'status':'open'}

def project_edit_applications(c, project_id):
    return c.execute('SELECT id,professional_id,status FROM applications WHERE project_id=?',(project_id,)).fetchall()


def project_content_editable(project, applications):
    return project['status']=='open' and not project['suspended'] and not any(a['status']=='accepted' for a in applications)


@app.put('/api/projects/{project_id}')
def edit_project(project_id:int,body:EditProject,user=Depends(require('requester'))):
    with authenticated_db(user,write=True) as c:
        project=c.execute('SELECT * FROM projects WHERE id=?',(project_id,)).fetchone()
        if not project:error(404,'Projet inconnu')
        if project['requester_id']!=user['id']:error(403,'Projet appartenant à un autre demandeur')
        if project['suspended']:error(409,'Reprenez le projet avant de modifier l’annonce.')
        applications=project_edit_applications(c,project_id)
        if not project_content_editable(project,applications):
            error(409,'Projet non modifiable après sélection d’un professionnel ou clôture')
        if body.content_version != project['content_version']:
            error(409, {'code': 'project_content_conflict', 'message': 'Cette annonce a été modifiée ailleurs. Votre saisie est conservée.'})
        trade_changed=body.trade!=project['trade']
        town_changed=body.town!=project['town']
        if applications and (trade_changed or town_changed):
            error(409, {'code': 'project_scope_locked', 'message': 'Une candidature a été reçue. La commune et les métiers sont figés. Rechargez l’annonce pour continuer.'})
        if trade_changed:
            if not active_trade(body.trade,c):error(422,'Métier inconnu ou désactivé')
            if len(project_trades(project))>1:error(409,'Les métiers d’un projet multi-métiers ne peuvent être modifiés ici')
        values={k:getattr(body,k) if k in body.model_fields_set else project[k] for k in ('budget_min','budget_max')}
        try:Budget.model_validate(values)
        except ValueError:error(422,'Le budget minimum ne peut pas dépasser le maximum')
        original_dimensions=json.loads(project['dimensions_json'] or '{}')
        dimensions=body.dimensions.populated() if 'dimensions' in body.model_fields_set else original_dimensions
        changed=any(value!=project[key] for key,value in {'title':body.title,'description':body.description,**values}.items()) or dimensions!=original_dimensions
        if not (changed or trade_changed or town_changed):
            return {'ok':True,'status':'open','content_version':body.content_version,'notified':0,'changed':False}
        if town_changed:c.execute('DELETE FROM commune_centres WHERE owner_id=? AND target=?',(user['id'],project_id))
        if trade_changed:c.execute('UPDATE projects SET trades_json=? WHERE id=?',(json.dumps([body.trade]),project_id))
        c.execute('UPDATE projects SET title=?,description=?,trade=?,town=?,budget_min=?,budget_max=?,dimensions_json=?,content_version=content_version+1 WHERE id=?',
                  (body.title,body.description,body.trade,body.town,values['budget_min'],values['budget_max'],json.dumps(dimensions),project_id))
        c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                  (user['id'],'edit_project','project',project_id,now()))
        pending=[a for a in applications if a['status']=='pending']
        for a in pending:
            queue_notice(c,a['professional_id'],'project_updated',a['id'])
        c.execute('COMMIT')
    return {'ok':True,'status':'open','content_version':body.content_version+1,'notified':len(pending),'changed':True}

def end_project(project_id, user, *, cancelled):
    with authenticated_db(user,write=True) as c:
        project=c.execute('SELECT requester_id,status FROM projects WHERE id=?',(project_id,)).fetchone()
        if not project:error(404,'Projet inconnu')
        if project['requester_id']!=user['id']:error(403,'Projet appartenant à un autre demandeur')
        if project['status']=='closed':
            error(409,'Projet déjà terminé' if cancelled else 'Projet déjà clôturé')
        targets=c.execute("""SELECT id,professional_id FROM applications
                             WHERE project_id=? AND status IN ('pending','accepted')""",(project_id,)).fetchall()
        c.execute("""UPDATE projects SET status='closed',cancelled=?,suspended=0,applications_paused=0,intake_version=intake_version+1
                     WHERE id=?""",(int(cancelled),project_id))
        c.execute("UPDATE applications SET status='rejected' WHERE project_id=? AND status='pending'",(project_id,))
        event='project_cancelled' if cancelled else 'project_closed'
        for target in targets:
            queue_notice(c,target['professional_id'],event,target['id'] if cancelled else project_id)
        c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                  (user['id'],'cancel_project' if cancelled else 'close_project','project',project_id,now()))


@app.post('/api/projects/{project_id}/close')
def close_project(project_id:int,user=Depends(require('requester'))):
    end_project(project_id,user,cancelled=False)
    return {'ok':True,'status':'closed','chat_access':False}


@app.post('/api/projects/{project_id}/cancel')
def cancel_project(project_id:int,user=Depends(require('requester'))):
    end_project(project_id,user,cancelled=True)
    return {'ok':True,'status':'closed','cancelled':True,'chat_access':False}


def linked_application_profiles(c, professional_id):
    return c.execute("""SELECT a.id,a.alias,a.service_trades,a.service_areas FROM enterprise_artisans a
        JOIN enterprise_accounts e ON e.id=a.enterprise_id
        WHERE e.owner_id=? AND a.is_active=1 ORDER BY a.id""", (professional_id,)).fetchall()


def project_profile_matches(project, profile, members):
    if not profile or not profile['approved'] or project['status']!='open' or project['hidden'] or project['suspended'] or project['applications_paused']:
        return []
    try:
        precontact_safe(' '.join(str(project[key]) for key in ('title','description','town')))
    except ValueError:
        return []

    scope = project_trades(project)
    town = project['town'].casefold()
    matches = []
    individual_trades = scope & {profile['trade'], *json.loads(profile['service_trades'] or '[]')}
    individual_zones = {profile['town'].casefold(), *(zone.casefold() for zone in json.loads(profile['service_areas'] or '[]'))}
    if individual_trades and town in individual_zones:
        matches.append(dict(profile='individual', linked_profile_id=None, alias=None, trades=sorted(individual_trades)))
    for member in members:
        linked_trades = scope & set(json.loads(member['service_trades']))
        if linked_trades and town in {zone.casefold() for zone in json.loads(member['service_areas'])}:
            matches.append(dict(profile='linked', linked_profile_id=member['id'], alias=member['alias'], trades=sorted(linked_trades)))
    return matches


_REQUESTER_COUNTS = """, CASE WHEN p.status='open' AND p.hidden=0 AND p.suspended=0 THEN
            (SELECT COUNT(*) FROM applications a WHERE a.project_id=p.id AND a.status='pending')
            ELSE 0 END AS pending_review_count,
            CASE WHEN p.status='open' AND p.hidden=0 AND p.suspended=0 THEN
                (SELECT COUNT(*) FROM applications a JOIN candidate_tracking t ON t.application_id=a.id
                 WHERE a.project_id=p.id AND a.status='pending' AND t.saved=1)
                ELSE 0 END AS saved_count,
            CASE WHEN p.status='open' AND p.hidden=0 AND p.suspended=0 THEN
                (SELECT COUNT(*) FROM applications a LEFT JOIN candidate_tracking t ON t.application_id=a.id
                 WHERE a.project_id=p.id AND a.status='pending' AND t.reviewed_at IS NULL)
                ELSE 0 END AS unreviewed_count,
            CASE WHEN p.status='closed' AND p.cancelled=0 THEN
                CASE WHEN EXISTS (SELECT 1 FROM project_feedback f WHERE f.project_id=p.id AND f.requester_id=p.requester_id) THEN 'saved'
                     WHEN p.hidden=0 AND EXISTS (SELECT 1 FROM applications a WHERE a.project_id=p.id AND a.status='accepted') THEN 'available'
                END
            END AS feedback_state"""


def requester_home_projects(c, uid):
    """Keep the exact actions for older projects without transferring descriptions."""
    query = 'SELECT p.id,p.title,p.town,p.status,p.suspended,p.hidden,p.applications_paused' + _REQUESTER_COUNTS
    rows = c.execute(query + ' FROM projects p WHERE p.requester_id=? ORDER BY p.id DESC', (uid,))
    counts = dict(active_count=0, waiting_count=0, pending_total=0, unreviewed_total=0, feedback_count=0)
    cards = []
    waiting = feedback = opened = None
    selected = False
    for row in rows:
        if row['status'] != 'closed':
            counts['active_count'] += 1
            if len(cards) < 3:
                cards.append(dict(row))
        if row['status'] == 'selected':
            selected = True
        if opened is None and row['status'] == 'open' and not row['suspended'] and not row['hidden']:
            opened = row['id']
        if row['pending_review_count']:
            counts['waiting_count'] += 1
            counts['pending_total'] += row['pending_review_count']
            counts['unreviewed_total'] += row['unreviewed_count']
            waiting = dict(id=row['id'], title=row['title'])
        if row['feedback_state'] == 'available':
            counts['feedback_count'] += 1
            feedback = dict(id=row['id'], title=row['title'])
    return dict(counts, items=cards, has_selected=selected, open_id=opened,
                only_waiting=waiting if counts['waiting_count']==1 else None,
                only_feedback=feedback if counts['feedback_count']==1 else None)


def discover_projects(c,user,*,only_applied=False,after_id=0):
    """Authorized project discovery, reused by lists and private favorites."""
    from project_search import decorate
    columns='''p.id,p.title,p.description,p.trade,p.town,p.status,p.trades_json,p.hidden,p.created_at,p.budget_min,p.budget_max,p.applications_paused,p.intake_version,p.cancelled,p.suspended,
    (SELECT payload FROM drafts WHERE project_id=p.id ORDER BY id LIMIT 1) AS draft_payload'''
    discovery='not_applicable'
    if user['role']=='requester':
        columns += _REQUESTER_COUNTS
        rs=[decorate(r) for r in c.execute('SELECT '+columns+' FROM projects p WHERE p.requester_id=? ORDER BY p.id DESC',(user['id'],))]
    elif user['role']=='professional':
        p=c.execute('SELECT * FROM profiles WHERE user_id=?',(user['id'],)).fetchone()
        discovery='profile_required' if not p else 'pending_review' if not p['approved'] else 'ready'
        # Authorization precedes all filters. No requester identity or outside counts.
        ownership_filter=' AND own.id IS NOT NULL' if only_applied else ''
        possible=c.execute('SELECT '+columns+''', own.id AS own_id,own.status AS own_status
            FROM projects p JOIN users u ON u.id=p.requester_id
            LEFT JOIN applications own ON own.project_id=p.id AND own.professional_id=?
            WHERE p.status=? AND p.hidden=0 AND p.suspended=0 AND p.applications_paused=0 AND u.suspended=0 AND p.id>?'''+ownership_filter+' ORDER BY p.id DESC',(user['id'],'open',after_id)).fetchall() if p and p['approved'] else []
        members = linked_application_profiles(c, user['id']) if possible else []
        rs=[]
        for pr in possible:
            matches = project_profile_matches(pr, p, members)
            if matches:
                first = matches[0]
                row = decorate(pr)
                own_id,own_status=row.pop('own_id'),row.pop('own_status')
                row['own_application']={'id':own_id,'status':own_status} if own_id else None
                row['matching_linked_profile_id'] = next((match['linked_profile_id'] for match in matches if match['profile']=='linked'), None)
                row['matching_individual_profile'] = first['profile']=='individual'
                row['match'] = dict(profile=first['profile'], alias=first['alias'], trades=first['trades'], town=pr['town'])
                row['matching_profile_count'] = len(matches)
                row['coverage'] = dict(covered=max(len(match['trades']) for match in matches),requested=len(project_trades(pr)))
                rs.append(row)
        if rs:commune_distance.attach(c,p,rs)
    else:rs=[]
    return rs,discovery

@app.get('/api/projects')
def projects(user=Depends(get_user),
             mode:Annotated[Literal['page','home','requester-home']|None,Header(alias='X-UCP-Projects')]=None,
             page:Annotated[int,Query(ge=1,le=1000000)]=1,
             snapshot_id:Annotated[int|None,Query(ge=1,le=9223372036854775807)]=None,
             q:Annotated[str,Query(max_length=120)]='',
             trade:Annotated[str,Query(max_length=61)]='',town:Annotated[str,Query(max_length=90)]='',
             category:Annotated[str,Query(max_length=80)]='',
             timing:Literal['flexible','month','quarter','urgent']|None=None,
             status:Literal['open','selected','closed','cancelled','suspended','awaiting_review','unreviewed','saved_candidates','feedback_available','feedback_saved']|None=None,
             application_scope:Literal['unapplied','applied']|None=None,
             published_within:Annotated[int|None,Query(ge=1,le=365)]=None,
             sort:Literal['newest','oldest','best_fit','nearest']='newest',
             radius_km:Annotated[int|None,Query(ge=1,le=500)]=None,
             budget_from:Annotated[int|None,Query(ge=0,le=MAX_BUDGET)]=None,
             budget_to:Annotated[int|None,Query(ge=0,le=MAX_BUDGET)]=None):
    if budget_from is not None and budget_to is not None and budget_from>budget_to:error(422,'Le budget minimum ne peut pas dépasser le maximum')
    from project_search import filter_projects
    with authenticated_db(user,write=False) as c:
        if mode=='requester-home':
            if user['role']!='requester':error(422,'Vue réservée aux particuliers.')
            if page!=1 or sort!='newest' or any((q,trade,town,category)) or any(x is not None for x in
                    (snapshot_id,timing,status,application_scope,published_within,radius_km,budget_from,budget_to)):
                error(422,'Les filtres sont réservés à la liste des projets.')
            return requester_home_projects(c,user['id'])
        if mode and user['role']!='professional':error(422,'Vue réservée aux professionnels.')
        if mode!='page' and (page!=1 or snapshot_id is not None):error(422,'Pagination inactive.')
        if page>1 and snapshot_id is None:error(422,'Actualisez la recherche avant de changer de page.')
        rs,discovery=discover_projects(c,user)
        extra={}
        if mode=='page' and snapshot_id is not None:
            rs=[r for r in rs if r['id']<=snapshot_id]
        if user['role']!='professional' and (radius_km or sort=='nearest'):error(422,'Distance réservée aux professionnels.')
        if user['role']=='requester':
            centres={r['target']:r for r in c.execute('SELECT target,town,insee FROM commune_centres WHERE owner_id=?',(user['id'],))}
            for item in rs:
                centre=centres.get(item['id'])
                if centre and centre['town']==item['town']:item['confirmed_commune']=centre['insee']
        if user['role']=='professional' and discovery=='ready':
            profile=c.execute('SELECT town,service_areas FROM profiles WHERE user_id=?',(user['id'],)).fetchone()
            centre=commune_distance.point_for(c,user['id'],0,profile['town'])
            extra['distance_origin']={'town':profile['town'],'insee':centre['insee'] if centre else None}
            towns=[profile['town'],*json.loads(profile['service_areas'] or '[]')]
            for member in linked_application_profiles(c,user['id']):
                towns.extend(json.loads(member['service_areas']))
            extra['service_towns']=list({town.casefold():town for town in towns if town}.values())
        if user['role']=='professional':
            saved={r['project_id'] for r in c.execute('SELECT project_id FROM project_favorites WHERE owner_id=?',(user['id'],))}
            for row in rs:row['is_favorite']=row['id'] in saved
        if application_scope:
            if user['role']!='professional':error(422,'Filtre réservé aux professionnels')
            rs=[row for row in rs if bool(row['own_application'])==(application_scope=='applied')]
        taxonomy=[dict(r) for r in c.execute('SELECT id,label,group_name,synonyms FROM taxonomy')]
        filtered=filter_projects(rs,taxonomy,q=q,trade=trade,town=town,category=category,timing=timing,status=status,
                                 published_within=published_within,sort=sort,budget_from=budget_from,budget_to=budget_to)
        if radius_km:
            extra['unknown_distance']=sum('distance_km' not in row for row in filtered)
            filtered=[row for row in filtered if row.get('distance_km',float('inf'))<=radius_km]
        if discovery=='ready' and not any((q,trade,town,category,timing,status,application_scope,published_within,radius_km,budget_from is not None,budget_to is not None)):
            from project_search import fit_key
            import heapq
            picks=heapq.nlargest(3,(row for row in filtered if not row['own_application']),key=fit_key)
            extra['recommended_ids']=[row['id'] for row in picks]
        if mode=='home':
            extra['total']=len(filtered)
            extra['unapplied_count']=sum(not row['own_application'] for row in filtered)
            keep=set(extra.get('recommended_ids',[]))
            filtered=filtered[:3]+[row for row in filtered[3:] if row['id'] in keep]
        elif mode=='page':
            total=len(filtered)
            pages=max(1,(total+19)//20)
            current=min(page,pages)
            start=(current-1)*20
            extra['pagination']=dict(page=current,pages=pages,total=total,
                snapshot_id=snapshot_id or max((r['id'] for r in filtered),default=None),
                first=start+1 if total else 0,last=min(total,start+20))
            extra.pop('recommended_ids',None)
            filtered=filtered[start:start+20]
        for row in filtered:
            if 'distance_km' in row:row['distance_km']=round(row['distance_km'],1)
    return {'items':filtered,'search_scope':discovery,**extra}

@app.post('/api/projects/{project_id}/apply',status_code=201)
def apply(project_id:int,user=Depends(require('professional'))):
    with authenticated_db(user,write=True) as c:
        p=c.execute('SELECT * FROM profiles WHERE user_id=?',(user['id'],)).fetchone()
        if not p or not p['approved']:error(403,'Profil professionnel non autorisé pour les tests')
        project=c.execute('SELECT * FROM projects WHERE id=?',(project_id,)).fetchone()
        if not project:error(404,'Projet inconnu')
        if c.execute('SELECT suspended FROM users WHERE id=?',(project['requester_id'],)).fetchone()[0]:error(403,'Projet indisponible')
        try:
            precontact_safe(' '.join(str(project[key]) for key in ('title','description','town')))
        except ValueError:
            error(403,'Ancien projet fictif bloqué : données de contact directes')
        eligible={zone.casefold() for zone in json.loads(p['service_areas'] or '[]')}
        eligible.add(p['town'].casefold())
        valid_trades={p['trade'],*json.loads(p['service_trades'] or '[]')}
        if project['hidden'] or project['suspended'] or project['applications_paused'] or project['status']!='open' or not (project_trades(project) & valid_trades) or project['town'].casefold() not in eligible:
            error(403,'Projet non éligible au métier, à la zone ou au statut')
        created=now()
        enforce_application_rate(c,user['id'],project_id,created,APPLICATION_LIMITS)
        try:
            cur=c.execute('INSERT INTO applications(project_id,professional_id,created_at) VALUES(?,?,?)',(project_id,user['id'],created))
        except sqlite3.IntegrityError as exc:
            c.execute('ROLLBACK')
            if exc.sqlite_errorcode != sqlite3.SQLITE_CONSTRAINT_UNIQUE:raise
            error(409,'Candidature déjà enregistrée')
        queue_notice(c,project['requester_id'],'new_application',cur.lastrowid)
        c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                  (user['id'],'apply_individual','application',cur.lastrowid,now()))
        c.execute('COMMIT')
        return {'id':cur.lastrowid,'status':'pending'}

@app.post('/api/applications/{application_id}/withdraw')
def withdraw_application(application_id:int,user=Depends(require('professional'))):
    with authenticated_db(user,write=True) as c:
        row=c.execute('''SELECT a.professional_id,a.status,p.requester_id FROM applications a
            JOIN projects p ON p.id=a.project_id WHERE a.id=?''',(application_id,)).fetchone()
        if not row:error(404,'Candidature inconnue')
        if row['professional_id']!=user['id']:error(403,'Candidature non autorisée')
        if row['status']!='pending':error(409,'Une candidature traitée ne peut plus être retirée ici')
        c.execute("UPDATE applications SET status='withdrawn' WHERE id=?",(application_id,))
        queue_notice(c,row['requester_id'],'application_withdrawn',application_id)
        c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                  (user['id'],'withdraw_application','application',application_id,now()))
        c.execute('COMMIT')
    return {'ok':True,'status':'withdrawn'}

class TrackingChange(BaseModel):
    operation: Literal['review','save','unsave']
    revision: StrictInt = Field(ge=0)


@app.post('/api/applications/{application_id}/tracking')
def track_candidate(application_id:int,body:TrackingChange,user=Depends(require('requester'))):
    with authenticated_db(user,write=True) as c:
        row=c.execute("""SELECT a.professional_id,a.status,p.status AS project_status,p.suspended,p.hidden,
            t.reviewed_at,t.saved,COALESCE(t.revision,0) AS revision
            FROM applications a JOIN projects p ON p.id=a.project_id
            LEFT JOIN candidate_tracking t ON t.application_id=a.id
            WHERE a.id=? AND p.requester_id=?""",(application_id,user['id'])).fetchone()
        if not row:error(404,'Candidature introuvable.')
        if row['status']!='pending' or row['project_status']!='open' or row['hidden'] or row['suspended']:
            error(409,'Cette candidature ne peut plus être examinée pour le moment.')
        if row['revision']!=body.revision:error(409,'Le suivi a changé. Actualisez les candidatures.')
        reviewed=row['reviewed_at']
        saved=bool(row['saved'])
        if body.operation=='review':
            if reviewed:error(409,'Examen déjà confirmé.')
            reviewed=now()
            queue_notice(c,row['professional_id'],'application_reviewed',application_id)
        else:
            if saved==(body.operation=='save'):error(409,'Choix déjà enregistré.')
            saved=body.operation=='save'
        c.execute("""INSERT INTO candidate_tracking(application_id,reviewed_at,saved,revision) VALUES(?,?,?,?)
            ON CONFLICT(application_id) DO UPDATE SET reviewed_at=excluded.reviewed_at,
            saved=excluded.saved,revision=excluded.revision""",(application_id,reviewed,int(saved),body.revision+1))
        c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                  (user['id'],'candidate_'+body.operation,'application',application_id,now()))
        return {'reviewed_at':reviewed,'saved':saved,'tracking_revision':body.revision+1}


@app.post('/api/applications/{application_id}/reject')
def reject_application(application_id:int,user=Depends(require('requester'))):
    with authenticated_db(user,write=True) as c:
        row=c.execute('''SELECT applications.status,applications.professional_id,projects.requester_id,projects.suspended FROM applications
          JOIN projects ON projects.id=applications.project_id WHERE applications.id=?''',(application_id,)).fetchone()
        if not row:error(404,'Candidature inconnue')
        if row['requester_id']!=user['id']:error(403,'Candidature non autorisée')
        if row['suspended']:error(409,'Reprenez le projet avant de traiter les candidatures.')
        if row['status']!='pending':error(409,'Candidature déjà traitée')
        c.execute("UPDATE applications SET status='rejected' WHERE id=?",(application_id,))
        queue_notice(c,row['professional_id'],'application_rejected',application_id)
        c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                  (user['id'],'reject_application','application',application_id,now()))
        c.execute('COMMIT')
    return {'ok':True,'status':'rejected'}

@app.get('/api/projects/{project_id}/my-application')
def own_application_for_project(project_id:Annotated[int,PathParam(ge=1,le=9223372036854775807)],user=Depends(require('professional'))):
    with authenticated_db(user,write=False) as c:
        row=c.execute('SELECT id,status FROM applications WHERE professional_id=? AND project_id=?',
                      (user['id'],project_id)).fetchone()
        return {'application':dict(row) if row else None}

# Both summaries enforce the same participant/moderation rules as
# check_conversation(..., allow_locked=True). Never serialize these internal flags.
_CHAT_PARTICIPANTS = """
    JOIN users applicant ON applicant.id=applications.professional_id
    JOIN users requester ON requester.id=projects.requester_id
    LEFT JOIN profiles ON profiles.user_id=applications.professional_id
    LEFT JOIN enterprise_artisans linked ON linked.id=applications.linked_profile_id"""
_CHAT_VISIBLE = """
    applications.status='accepted' AND projects.status!='closed'
    AND applicant.suspended=0 AND requester.suspended=0
    AND projects.hidden=0 AND projects.suspended=0 AND profiles.approved=1"""


@app.get('/api/my-applications')
def my_applications(user=Depends(require('professional')),
                    summary:Annotated[Literal['home']|None,Header(alias='X-UCP-Inbox')]=None):
    with authenticated_db(user,write=False) as c:
        query=f'''SELECT applications.id,applications.project_id,applications.linked_profile_id,applications.status,applications.created_at AS submitted_at,
        t.reviewed_at,projects.title,projects.trade,projects.town,projects.status AS project_status,projects.applications_paused AS project_paused,
        projects.cancelled AS project_cancelled,projects.suspended AS project_suspended,
        linked.alias AS linked_artisan_alias,
        CASE WHEN {_CHAT_VISIBLE} THEN
            CASE WHEN applications.linked_profile_id IS NOT NULL AND COALESCE(linked.is_active,0)=0 THEN 'linked_inactive'
                 WHEN profiles.subscription_active=1 THEN 'available' ELSE 'test_access_required' END
            ELSE 'unavailable' END AS chat_access
        FROM applications JOIN projects ON projects.id=applications.project_id
        LEFT JOIN candidate_tracking t ON t.application_id=applications.id
        {_CHAT_PARTICIPANTS}
        WHERE applications.professional_id=?'''

        if summary:
            # One scan of authorized candidates, no timeline or discovery payload.
            rows=c.execute(f'''WITH candidates AS ({query}), ranked AS (
                SELECT id,title,status,project_status,project_cancelled,project_suspended,chat_access,
                ROW_NUMBER() OVER (ORDER BY id DESC) AS position_no,
                COUNT(*) FILTER (WHERE status='pending' AND project_status!='closed') OVER () AS pending_count,
                COUNT(*) FILTER (WHERE status='pending' AND project_status!='closed' AND reviewed_at IS NOT NULL) OVER () AS reviewed_count,
                COUNT(*) FILTER (WHERE status='accepted' AND project_status!='closed') OVER () AS accepted_count,
                COUNT(*) FILTER (WHERE status='accepted' AND project_status!='closed' AND chat_access!='available') OVER () AS blocked_count,
                MAX(id) FILTER (WHERE status='pending' AND project_status!='closed') OVER () AS pending_id,
                MAX(id) FILTER (WHERE status='accepted' AND project_status!='closed' AND chat_access!='available') OVER () AS blocked_id
                FROM candidates)
                SELECT * FROM ranked WHERE position_no<=3
                    OR (pending_count=1 AND id=pending_id) OR (blocked_count=1 AND id=blocked_id)
                ORDER BY position_no''',(user['id'],)).fetchall()
            counts={key:rows[0][key] if rows else 0 for key in
                    ('pending_count','reviewed_count','accepted_count','blocked_count')}
            items=[]
            for row in rows:
                item={key:row[key] for key in ('id','title','status','project_status','project_cancelled')}
                if row['status']=='accepted' and row['project_status']!='closed':
                    item['conversation_state']='project_suspended' if row['project_suspended'] else row['chat_access']
                items.append(restrict_public_fields(item,{'title':'Projet'}))
            return dict(counts,items=items)
        rows=c.execute(query+' ORDER BY applications.id DESC',(user['id'],)).fetchall()
        # Historical notifications use a project ID for closure, an application ID otherwise.
        events={}
        for event in c.execute("""SELECT a.id,n.created_at,n.event_type FROM applications a
            JOIN notifications n ON n.recipient_id=a.professional_id AND n.entity_id=a.id
            WHERE a.professional_id=? AND n.event_type IN
            ('application_accepted','application_rejected','project_cancelled','project_updated','project_suspended','project_resumed')
            UNION ALL SELECT a.id,n.created_at,n.event_type FROM applications a JOIN notifications n
            ON n.recipient_id=a.professional_id AND n.entity_id=a.project_id
            WHERE a.professional_id=? AND n.event_type='project_closed'
            UNION ALL SELECT a.id,u.created_at,'application_withdrawn' FROM applications a JOIN audit u
            ON u.target_id=a.id AND u.actor_id=a.professional_id AND u.target_type='application'
            WHERE a.professional_id=? AND u.action='withdraw_application'
            ORDER BY 2""",(user['id'],user['id'],user['id'])):
            events.setdefault(event['id'],[]).append({'event':event['event_type'],'at':event['created_at']})
        searchable=set()
        if any(row['project_status']=='open' and not row['project_paused'] and not row['project_suspended'] for row in rows):
            matching,_=discover_projects(c,user,only_applied=True)
            searchable={p['id'] for p in matching}
        items=[]
        for row in rows:
            item=restrict_public_fields(dict(row),{'title':'Projet','town':'Commune non affichée','trade':'Métier non affiché'})
            access=item.pop('chat_access')
            state='not_selected'
            if row['project_status']=='closed':state='closed'
            elif row['project_suspended']:state='project_suspended'
            elif row['status']=='accepted':
                state=access
            project_id=item.pop('project_id')
            if project_id in searchable or state=='available':item['viewable_project_id']=project_id
            item['conversation_state']=state
            if row['id'] in events:item['history']=events[row['id']]
            if not item.get('reviewed_at'):item.pop('reviewed_at',None)
            items.append(item)
    return {'items':items}

@app.get('/api/projects/{project_id}/applications')
def get_applications(project_id:int,user=Depends(require('requester'))):
    with authenticated_db(user,write=False) as c:
        pr=c.execute('SELECT requester_id,status,hidden,suspended FROM projects WHERE id=?',(project_id,)).fetchone()
        if not pr:error(404,'Projet inconnu')
        if pr['requester_id']!=user['id']:error(403,'Vous ne possédez pas ce projet')
        rows=c.execute('''SELECT applications.id,applications.status,applications.created_at,
           t.saved,t.revision AS tracking_revision,t.reviewed_at,
           applications.linked_profile_id,applications.professional_id,users.name AS professional_name,users.suspended,
           profiles.trade,profiles.town,profiles.approved,profiles.service_trades,profiles.service_areas,
           linked.alias AS linked_artisan_alias,linked.service_trades AS linked_trades,
           linked.service_areas AS linked_zones,linked.is_active AS linked_active FROM applications
           JOIN users ON applications.professional_id=users.id
           JOIN profiles ON profiles.user_id=users.id
           LEFT JOIN enterprise_artisans linked ON linked.id=applications.linked_profile_id
           LEFT JOIN candidate_tracking t ON t.application_id=applications.id
           WHERE applications.project_id=? ORDER BY applications.id''',(project_id,)).fetchall()
        items=[]
        for row in rows:
            linked=bool(row['linked_profile_id'])
            scope=json.loads(row['linked_trades'] or '[]') if linked else [row['trade'],*json.loads(row['service_trades'] or '[]')]
            zones=json.loads(row['linked_zones'] or '[]') if linked else json.loads(row['service_areas'] or '[]') or [row['town']]
            authorized=bool(row['approved'] and not row['suspended'] and (not linked or row['linked_active']))
            # Public candidate fields only: no email, SIREN, session or billing data.
            item=({k:row[k] for k in ('id','status','professional_name','trade','town','linked_artisan_alias')} |
                         {'trades':list(dict.fromkeys(scope)),'service_zones':zones,'submitted_at':row['created_at'],
                          'verification_status':'test_authorized' if authorized else 'test_unavailable',
                          'eligible_for_selection':authorized and row['status']=='pending' and pr['status']=='open' and not pr['hidden'] and not pr['suspended']})
            if row['reviewed_at']:item['reviewed_at']=row['reviewed_at']
            if row['status']=='pending' and pr['status']=='open' and not pr['hidden'] and not pr['suspended']:
                item.update(saved=bool(row['saved']),tracking_revision=row['tracking_revision'] or 0)
            if authorized and not pr['hidden'] and not pr['suspended']:
                if not linked and row['status'] in ('pending','accepted') and pr['status']!='closed':
                    stamp=insurance_proof.candidate(c,row['professional_id'])
                    if stamp:item['sample_reviewed_at']=stamp
                reviews=candidate_reviews(c,row['id'])
                if reviews:item['shared_reviews']=reviews
            items.append(restrict_public_fields(item,{'professional_name':'Profil professionnel','trade':'Métier non affiché',
                'town':'Commune non affichée','linked_artisan_alias':'Profil lié','trades':None,'service_zones':None}))
    return {'items':items}

@app.post('/api/applications/{application_id}/accept')
def accept(application_id:int,user=Depends(require('requester'))):
    with authenticated_db(user,write=True) as c:
        item=c.execute('''SELECT applications.*,projects.requester_id,projects.status AS project_status,projects.hidden,projects.suspended
              FROM applications JOIN projects ON projects.id=applications.project_id WHERE applications.id=?''',(application_id,)).fetchone()
        if not item:error(404,'Candidature inconnue')
        if item['requester_id']!=user['id']:error(403,'Vous ne possédez pas ce projet')
        if item['hidden']:error(409,'Projet en cours de modération')
        if item['suspended']:error(409,'Reprenez le projet avant de traiter les candidatures.')
        if item['status']!='pending' or item['project_status']!='open':error(409,'Candidature déjà traitée ou projet fermé')
        p=c.execute('SELECT approved FROM profiles WHERE user_id=?',(item['professional_id'],)).fetchone()
        if c.execute('SELECT suspended FROM users WHERE id=?',(item['professional_id'],)).fetchone()[0]:error(409,'Compte professionnel suspendu')
        if not p or not p['approved']:error(409,'Profil professionnel non autorisé pour les tests')
        c.execute('UPDATE applications SET status=? WHERE id=?',('accepted',application_id))
        queue_notice(c,item['professional_id'],'application_accepted',application_id)
        if SINGLE_ACCEPT:
            pending=c.execute("SELECT id,professional_id FROM applications WHERE project_id=? AND id!=? AND status='pending'",
                              (item['project_id'],application_id)).fetchall()
            c.execute('UPDATE projects SET status=?,applications_paused=0,intake_version=intake_version+1 WHERE id=?',('selected',item['project_id']))
            c.execute('UPDATE applications SET status=? WHERE project_id=? AND id!=? AND status=?',('rejected',item['project_id'],application_id,'pending'))
            for other in pending:queue_notice(c,other['professional_id'],'application_rejected',other['id'])
        c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                   (user['id'],'accept_application','application',application_id,now()))
        c.execute('COMMIT')
    return {'ok':True,'status':'accepted','chat_requires_active_subscription':True}

def thread_alerts(c, owner, aid):
    row = c.execute("""SELECT COUNT(*) AS remaining, MAX(id) AS through_id
        FROM notifications WHERE recipient_id=? AND event_type='new_message'
        AND entity_id=? AND read_at IS NULL""", (owner, aid)).fetchone()
    return {'count': row['remaining'], 'through_id': row['through_id']}


@app.post('/api/conversations/{aid}/notifications/read')
def read_thread_notifications(aid: Annotated[int, PathParam(gt=0, le=9223372036854775807)],
                              through_id: Annotated[int, Query(gt=0, le=9223372036854775807)],
                              user=Depends(get_user)):
    with authenticated_db(user, write=True) as c:
        check_conversation(c, aid, user['id'])
        scope = "recipient_id=? AND event_type='new_message' AND entity_id=?"
        args = (user['id'], aid, through_id)
        # A retry may refer to a previously cleared alert, but never to another thread.
        if not c.execute('SELECT 1 FROM notifications WHERE '+scope+' AND id=?', args).fetchone():
            error(404, 'Notification introuvable')
        changed = c.execute('UPDATE notifications SET read_at=? WHERE '+scope+
                            ' AND id<=? AND read_at IS NULL', (now(), *args)).rowcount
        return {'count': changed, 'alerts': thread_alerts(c, user['id'], aid),
                **notification_counts(c, user['id'], 'messages')}


@app.get('/api/conversations')
def conversations(user=Depends(get_user),
                  alerts:Annotated[str|None,Header(alias="X-UCP-Thread-Alerts")]=None,
                  summary:Annotated[Literal['home']|None,Header(alias='X-UCP-Inbox')]=None):
    with authenticated_db(user,write=False) as c:
        if user['role']=='requester':
            peer,owner='applicant','projects.requester_id'
        elif user['role']=='professional':
            peer,owner='requester','applications.professional_id'
        else:
            return {'items':[]}
        query=f"""SELECT applications.id AS application_id,projects.title,{peer}.name AS peer,
                   profiles.subscription_active,applications.linked_profile_id,linked.is_active AS linked_active,
                   linked.alias AS linked_artisan_alias,projects.id AS project_id,recent.created_at AS last_message_at, recent.id AS recent_id
               FROM applications JOIN projects ON applications.project_id=projects.id
               {_CHAT_PARTICIPANTS}
               LEFT JOIN messages recent ON recent.id=(
                   SELECT m.id FROM messages m WHERE m.application_id=applications.id
                   AND profiles.subscription_active=1
                   AND (applications.linked_profile_id IS NULL OR linked.is_active=1)
                   ORDER BY m.id DESC LIMIT 1)
               WHERE {_CHAT_VISIBLE} AND {owner}=?
               """
        order='CASE WHEN recent_id IS NULL THEN 1 ELSE 0 END,recent_id DESC,application_id DESC'
        counts={}
        if summary:
            # Keep the first accessible unread shortcut even outside the preview.
            items=c.execute(f"""WITH threads AS ({query}), unread AS (
                SELECT entity_id,event_type,id FROM notifications
                WHERE recipient_id=? AND read_at IS NULL ORDER BY id DESC LIMIT 50
            ), eligible AS (
                SELECT threads.*,CASE WHEN subscription_active=1 AND
                    (linked_profile_id IS NULL OR linked_active=1) THEN 1 ELSE 0 END AS unlocked
                FROM threads
            ), ranked AS (
                SELECT eligible.*,ROW_NUMBER() OVER (ORDER BY {order}) AS position_no,
                    COUNT(*) OVER () AS total,SUM(unlocked) OVER () AS accessible_count,
                    MAX(application_id) FILTER (WHERE unlocked=1) OVER () AS accessible_id
                FROM eligible
            )
            SELECT * FROM ranked WHERE position_no<=3 OR (accessible_count=1 AND application_id=accessible_id)
                OR application_id=(SELECT u.entity_id FROM unread u JOIN eligible e ON e.application_id=u.entity_id
                    WHERE u.event_type='new_message' AND e.unlocked=1 ORDER BY u.id DESC LIMIT 1)
            ORDER BY position_no""",(user['id'],user['id'])).fetchall()
            counts={key:items[0][key] if items else 0 for key in ('total','accessible_count')}
        else:
            items=c.execute(f'SELECT * FROM ({query}) AS threads ORDER BY {order}',(user['id'],)).fetchall()
        fields=('application_id','title','peer','subscription_active','linked_profile_id',
                'linked_active','linked_artisan_alias','project_id','last_message_at')
        visible=[restrict_public_fields({key:item[key] for key in fields},{'title':'Projet','peer':'Compte participant',
                  'linked_artisan_alias':'Profil artisan'}) for item in items]
        if alerts == '1' and not summary:
            # One grouped query for this account, no per-conversation round trips.
            grouped = c.execute("""SELECT entity_id, COUNT(*) AS remaining FROM notifications
                WHERE recipient_id=? AND event_type='new_message' AND read_at IS NULL
                GROUP BY entity_id""", (user['id'],)).fetchall()
            by_thread = {row['entity_id']: row['remaining'] for row in grouped}
            for item in visible:
                if item['subscription_active'] and (not item['linked_profile_id'] or item['linked_active']):
                    item['unread_alerts'] = by_thread.get(item['application_id'], 0)
    return dict(counts,items=visible)

def check_conversation(c,aid,uid,allow_locked=False,*,allow_project_suspension=False):
    row=c.execute('''SELECT applications.status,applications.professional_id,projects.requester_id,projects.status AS project_status,projects.hidden,projects.suspended,profiles.approved,profiles.subscription_active
      ,applications.linked_profile_id,linked.is_active AS linked_active
      FROM applications JOIN projects ON applications.project_id=projects.id
      JOIN profiles ON profiles.user_id=applications.professional_id
      LEFT JOIN enterprise_artisans linked ON linked.id=applications.linked_profile_id
      WHERE applications.id=?''',(aid,)).fetchone()
    if not row:error(404,'Conversation inconnue')
    if uid not in [row['professional_id'],row['requester_id']]:error(403,'Conversation privée')
    if c.execute('SELECT 1 FROM users WHERE id IN (?,?) AND suspended=1',(row['professional_id'],row['requester_id'])).fetchone():error(403,'Compte participant suspendu')
    if row['hidden'] or not row['approved']:error(403,'Accès suspendu par modération')
    if row['status']!='accepted' or row['project_status']=='closed':error(403,'Conversation fermée')
    if row['suspended'] and not allow_project_suspension:error(403,'Le projet est suspendu. Les échanges reprendront selon les droits en vigueur.')
    if not allow_locked and row['linked_profile_id'] and not row['linked_active']:
        error(403,'Accès chat suspendu : artisan lié inactif')
    if not allow_locked and not row['subscription_active']:error(403,'Accès chat suspendu : abonnement de test inactif')
    return row

@app.get('/api/conversations/{aid}/messages')
def read_messages(aid:int,user=Depends(get_user),
                  alerts:Annotated[str|None,Header(alias='X-UCP-Thread-Alerts')]=None,
                  limit:Annotated[int|None,Query(ge=1,le=100)]=None,
                  before_id:Annotated[int|None,Query(ge=1,le=9223372036854775807)]=None,
                  after_id:Annotated[int|None,Query(ge=1,le=9223372036854775807)]=None):
    with authenticated_db(user,write=False) as c:
        check_conversation(c,aid,user['id'])
        query='SELECT id,sender_id,body,created_at FROM messages WHERE application_id=?'
        if before_id is not None and after_id is not None:error(422,'Choisissez un seul sens de lecture.')
        if limit is None and before_id is None and after_id is None:
            return {'items':chat_photos.decorate(c,c.execute(query+' ORDER BY id',(aid,)))}
        size=limit or 40
        params=[aid]
        if before_id is not None:
            query+=' AND id<?'
            params.append(before_id)
        if after_id is not None:
            query+=' AND id>?'
            params.append(after_id)
        order='ASC' if after_id is not None else 'DESC'
        rows=c.execute(query+' ORDER BY id '+order+' LIMIT ?',(*params,size+1)).fetchall()
        page=rows[:size]
        if after_id is None:page.reverse()
        hidden=chat_photos.hidden_ids(c,aid) if after_id is not None else []
        extra = {}
        if alerts == '1' and before_id is None and (after_id is None or len(rows) <= size):
            extra['alerts'] = thread_alerts(c, user['id'], aid)
        return {**extra,'items':chat_photos.decorate(c,page),**({'hidden_photos':hidden} if hidden else {}),
                'next_before_id':page[0]['id'] if after_id is None and len(rows)>size else None,
                'more_recent':after_id is not None and len(rows)>size}

class MessageSearch(BaseModel):
    text:str=Field(min_length=1,max_length=120)
    before_id:int|None=Field(default=None,ge=1,le=9223372036854775807)

@app.post('/api/conversations/{aid}/messages/search')
def search_messages(aid:int,body:MessageSearch,user=Depends(get_user)):
    term=body.text.strip()
    if not term:error(422,'Saisissez un mot ou une expression.')
    pattern='%'+term.replace('!','!!').replace('%','!%').replace('_','!_')+'%'
    with authenticated_db(user,write=False) as c:
        check_conversation(c,aid,user['id'])
        query="""SELECT id,sender_id,body,created_at FROM messages
                 WHERE application_id=? AND LOWER(body) LIKE LOWER(?) ESCAPE '!'"""
        params=[aid,pattern]
        if body.before_id is not None:
            query+=' AND id<?'
            params.append(body.before_id)
        rows=c.execute(query+' ORDER BY id DESC LIMIT 21',params).fetchall()
        return {'items':chat_photos.decorate(c,rows[:20]),
                'next_before_id':rows[19]['id'] if len(rows)>20 else None}

@app.post('/api/conversations/{aid}/messages',status_code=201)
def send_message(aid:int,body:Message,request:Request,user=Depends(get_user)):
    key=request.headers.get('Idempotency-Key')
    if key is not None and not re.fullmatch(r'[A-Za-z0-9_-]{16,128}',key):error(422,'Clé de réessai invalide')
    content=body.body.strip()
    if not content:error(422,'Le message ne peut pas être vide')
    if body.photo is not None and not key:error(422,'Identifiant d’envoi requis pour une photo.')
    photo=chat_photos.prepare(sys.modules[__name__],user,aid,body.photo)
    payload=content.encode() if photo is None else b'photo:'+hashlib.sha256(content.encode()).digest()+body.photo.encode()
    digest=hashlib.sha256(payload).hexdigest()
    with authenticated_db(user,write=True) as c:
        row=check_conversation(c,aid,user['id'])
        if key:
            previous=c.execute('SELECT message_id,body_hash FROM message_retries WHERE application_id=? AND sender_id=? AND retry_key=?',
                               (aid,user['id'],key)).fetchone()
            if previous:
                if previous['body_hash']!=digest:error(409,'Cette clé a déjà servi pour un autre message')
                c.execute('COMMIT')
                return {'id':previous['message_id'],'ok':True}
        cur=c.execute('INSERT INTO messages(application_id,sender_id,body,created_at) VALUES(?,?,?,?)',
                      (aid,user['id'],content,now()))
        if photo is not None:
            count=c.execute('''SELECT COUNT(*) FROM messages x JOIN chat_photos p ON p.message_id=x.id
                WHERE x.application_id=? AND x.sender_id=?''',(aid,user['id'])).fetchone()[0]
            if count>=20:error(409,'Limite de 20 photos par participant atteinte pour cet échange de test.')
            c.execute('INSERT INTO chat_photos(message_id,photo) VALUES(?,?)',(cur.lastrowid,photo))
        if key:
            c.execute('INSERT INTO message_retries VALUES(?,?,?,?,?)',(aid,user['id'],key,cur.lastrowid,digest))
        other_id=row['requester_id'] if row['professional_id']==user['id'] else row['professional_id']
        queue_notice(c,other_id,'new_message',aid)
        c.execute('COMMIT')
    return {'id':cur.lastrowid,'ok':True}

@app.get('/api/account/overview')
def account_overview(user=Depends(get_user)):
    # Do not materialize photos, messages or draft contents to show three counts.
    with authenticated_db(user) as c:
        uid=user['id']
        counts=c.execute('''SELECT
            (SELECT COUNT(*) FROM projects WHERE requester_id=?) AS projects,
            (SELECT COUNT(*) FROM applications WHERE professional_id=?) AS applications,
            (SELECT COUNT(*) FROM messages WHERE sender_id=?) AS messages''',(uid,uid,uid)).fetchone()
        history=c.execute('''SELECT action,target_type,target_id,created_at FROM audit
            WHERE actor_id=? ORDER BY id DESC LIMIT 50''',(uid,)).fetchall()
        return {'user':{key:user[key] for key in ('name','email','role','login_alias')},
                'counts':dict(counts),'sessions':session_summary(c,user),
                'activity':[dict(row) for row in history]}

@app.get('/api/account/export')
def account_export(user=Depends(get_user)):
    # Limited lab export: only the authenticated participant's records, never another user's messages.
    with authenticated_db(user,write=False) as c:
        projects_owned=[dict(r)|{'dimensions':json.loads(r['dimensions_json'] or '{}')} for r in c.execute('SELECT id,title,description,trade,trades_json,town,status,created_at,budget_min,budget_max,dimensions_json,applications_paused,intake_version,content_version,cancelled,suspended FROM projects WHERE requester_id=?',(user['id'],))]
        own_drafts=[dict(r) for r in c.execute('SELECT id,payload,version,project_id,updated_at FROM drafts WHERE owner_id=?',(user['id'],))]
        import base64
        own_photos=[{'id':r['id'],'draft_id':r['draft_id'],'jpeg_base64':base64.b64encode(r['body']).decode()} for r in c.execute('SELECT photos.id,draft_id,body FROM photos JOIN drafts ON drafts.id=photos.draft_id WHERE drafts.owner_id=?',(user['id'],))]
        own_showcases=[{'linked_profile_id':r['linked_profile_id'],'version':r['version'],'updated_at':r['updated_at'],**json.loads(r['payload'])} for r in c.execute('SELECT linked_profile_id,version,updated_at,payload FROM professional_showcases WHERE owner_id=?',(user['id'],))]
        own_support=[dict(r) for r in c.execute('SELECT id,subject,category,body,status,response,created_at,resolved_at FROM support_tickets WHERE owner_id=?',(user['id'],))]
        threads={}
        for entry in c.execute('''SELECT e.ticket_id,e.revision,e.kind,e.message,e.created_at FROM support_entries e
            JOIN support_tickets t ON e.ticket_id=t.id WHERE t.owner_id=? ORDER BY e.revision''',(user['id'],)):
            threads.setdefault(entry['ticket_id'],[]).append(dict(entry))
        for ticket in own_support:
            if ticket['id'] in threads:ticket['history']=threads[ticket['id']]
        own_reports=[dict(r) for r in c.execute('SELECT kind,target_id,reason,status,resolution,created_at FROM reports WHERE reporter_id=?',(user['id'],))]
        applications_owned=[dict(r) for r in c.execute('SELECT id,project_id,status,created_at FROM applications WHERE professional_id=?',(user['id'],))]
        profile=c.execute('SELECT trade,town,siren,service_areas,service_trades,approved,subscription_active FROM profiles WHERE user_id=?',(user['id'],)).fetchone()
        interest=c.execute('SELECT wants_interview,consent,consent_version,consent_at FROM beta_interest WHERE user_id=?',(user['id'],)).fetchone()
        messages_owned=[dict(r) for r in c.execute('SELECT application_id,body,created_at FROM messages WHERE sender_id=?',(user['id'],))]
        own_notices=[dict(r) for r in c.execute('SELECT event_type,entity_id,created_at,read_at FROM notifications WHERE recipient_id=?',(user['id'],))]
        subscription_history=[dict(r) for r in c.execute('''SELECT revision,kind,created_at,plan,quantity,monthly_ht,active
            FROM subscription_events WHERE owner_id=? ORDER BY revision DESC''',(user['id'],))]
        sample=insurance_proof.info(c,user['id'])
        if sample:
            sample['jpeg_base64']=base64.b64encode(c.execute('SELECT photo FROM insurance_proofs WHERE owner_id=?',(user['id'],)).fetchone()[0]).decode()
        own_tracking=[dict(r) for r in c.execute('''SELECT a.project_id,t.application_id,t.reviewed_at,t.saved
            FROM candidate_tracking t JOIN applications a ON a.id=t.application_id
            JOIN projects p ON p.id=a.project_id WHERE p.requester_id=?''',(user['id'],))]
        own_activity=[dict(r) for r in c.execute('SELECT action,target_type,target_id,created_at FROM audit WHERE actor_id=? ORDER BY id DESC',(user['id'],))]
        from saved_searches import serialize as serialize_search
        own_centres=[dict(r) for r in c.execute('SELECT target,town,insee,lat,lon FROM commune_centres WHERE owner_id=?',(user['id'],))]
        own_alerts=[dict(r) for r in c.execute('''SELECT a.search_id,v.project_id AS seen_project_id FROM search_alerts a
            JOIN saved_searches s ON s.id=a.search_id LEFT JOIN search_alert_seen v ON v.search_id=a.search_id
            WHERE s.owner_id=? ORDER BY a.search_id,v.project_id''',(user['id'],))]
        own_searches=[serialize_search(r) for r in c.execute('SELECT id,label,payload,created_at FROM saved_searches WHERE owner_id=? ORDER BY id DESC',(user['id'],))]
        own_favorites=[dict(r) for r in c.execute('SELECT project_id,created_at FROM project_favorites WHERE owner_id=? ORDER BY id DESC',(user['id'],))]
        own_feedback=[dict(r) for r in c.execute('SELECT project_id,application_id,rating,comment,created_at FROM project_feedback WHERE requester_id=? ORDER BY created_at DESC',(user['id'],))]
        checks=beta_checks.records(c,user['id'])
        trials=beta_trials.records(c,user['id'])
        own_view=notification_view(c,user['id'])
        own_signal=notification_signal.preferences(c,user['id'])
        own_delivery=[dict(r) for r in c.execute('''SELECT h.kind,h.outcome,h.created_at FROM push_history h
            JOIN sessions s ON s.token_hash=h.sid WHERE s.user_id=? ORDER BY h.created_at DESC''',(user['id'],))]
        own_reviews=[dict(r) for r in c.execute("""SELECT r.application_id,r.body,r.state,r.submitted,r.decided
            FROM shared_reviews r JOIN project_feedback f ON f.application_id=r.application_id
            WHERE f.requester_id=?""",(user['id'],))]
        declaration=trade_registry.describe(trade_registry.lookup(c,user['id']))
        if declaration:declaration.pop('revision',None)
        own_enterprise=c.execute('SELECT id,label,created_at FROM enterprise_accounts WHERE owner_id=?',(user['id'],)).fetchone()
        own_linked_artisans=([dict(r) for r in c.execute('SELECT id,alias,service_trades,service_areas,is_active,created_at FROM enterprise_artisans WHERE enterprise_id=?',(own_enterprise['id'],))]
                              if own_enterprise else [])
    return {'laboratory':True,'user':{'email':user['email'],'name':user['name'],'role':user['role'],'login_alias':user['login_alias']},
            'profile':dict(profile) if profile else None,'beta_interest':dict(interest) if interest else None,
            'own_projects':projects_owned,'own_applications':applications_owned,'own_messages':messages_owned,
            'beta_checks':checks,'beta_trials':trials,'notification_view':own_view,'notification_signal':own_signal,'own_push_history':own_delivery,'own_shared_reviews':own_reviews,'trade_declaration':dict(declaration) if declaration else None,
            'subscription_simulation':subscription_history,'insurance_sample':sample,'candidate_tracking':own_tracking,'own_notifications':own_notices,'own_activity':own_activity,'own_commune_centres':own_centres,'own_search_alerts':own_alerts,'own_saved_searches':own_searches,'own_project_favorites':own_favorites,'own_enterprise':dict(own_enterprise) if own_enterprise else None,
            'own_linked_artisans':own_linked_artisans,'own_drafts':own_drafts,'own_photos':own_photos,'own_reports':own_reports,'own_support':own_support,'own_showcases':own_showcases,'own_feedback':own_feedback}

@app.delete('/api/beta-interest')
def revoke_interest(user=Depends(require('professional'))):
    with authenticated_db(user,write=True) as c:
        c.execute('DELETE FROM beta_interest WHERE user_id=?',(user['id'],))
    return {'ok':True,'recontact_interest':False,'note':'Donnée de bêta laboratoire effacée'}

@app.post('/api/admin/bootstrap')
def bootstrap_admin(payload:dict):
    # Disabled unless operator explicitly sets a one-time local secret in environment.
    secret=os.getenv('UCP_LOCAL_ADMIN_BOOTSTRAP','')
    if len(secret)<24 or not hmac.compare_digest(str(payload.get('secret','')),secret):error(403,'Configuration admin absente')
    if len(str(payload.get('password','')))<12:error(422,'Mot de passe admin trop court')
    name='Administrateur laboratoire';salt=secrets.token_hex(16)
    try: email=demo_email(str(payload.get('email','')))
    except ValueError: error(422,'Email administrateur non fictif ou invalide')
    with connect() as c:
        if c.execute("SELECT id FROM users WHERE role='admin'").fetchone():error(409,'Administrateur déjà créé')
        c.execute('INSERT INTO users(email,name,role,pw_salt,pw_hash,created_at) VALUES(?,?,?,?,?,?)',
                  (email,name,'admin',salt,pw(str(payload['password']),salt),now()))
    return {'ok':True}

@app.get('/api/admin/metrics')
def admin_metrics(user=Depends(require('admin'))):
    """Only aggregated, synthetic laboratory metrics; no personal data."""
    with authenticated_db(user,write=False) as c:
        counts = {
            'requesters': c.execute("SELECT COUNT(*) FROM users WHERE role='requester'").fetchone()[0],
            'professionals': c.execute("SELECT COUNT(*) FROM users WHERE role='professional'").fetchone()[0],
            'approved_professionals': c.execute('SELECT COUNT(*) FROM profiles WHERE approved=1').fetchone()[0],
            'pending_subscriptions':subscriptions.pending_count(c),
            'demo_subscriptions': c.execute('SELECT COUNT(*) FROM profiles WHERE subscription_active=1').fetchone()[0],
            'beta_interests': c.execute('SELECT COUNT(*) FROM beta_interest').fetchone()[0],
            'projects': c.execute('SELECT COUNT(*) FROM projects').fetchone()[0],
            'open_projects': c.execute("SELECT COUNT(*) FROM projects WHERE status='open'").fetchone()[0],
            'applications': c.execute('SELECT COUNT(*) FROM applications').fetchone()[0],
            'accepted_applications': c.execute("SELECT COUNT(*) FROM applications WHERE status='accepted'").fetchone()[0],
            'messages': c.execute('SELECT COUNT(*) FROM messages').fetchone()[0],
            'notifications_local': c.execute('SELECT COUNT(*) FROM notifications').fetchone()[0],
            'enterprise_accounts_simulated': c.execute('SELECT COUNT(*) FROM enterprise_accounts').fetchone()[0],
            'linked_artisans_simulated': c.execute('SELECT COUNT(*) FROM enterprise_artisans WHERE is_active=1').fetchone()[0]
        }
    return {'mode':'LOCAL_TEST_ONLY','real_participants':0,'live_revenue_eur':0,'counts':counts}

@app.get('/api/admin/queue')
def admin_queue(user=Depends(require('admin'))):
    with authenticated_db(user,write=False) as c:
        items=c.execute('''SELECT users.id,users.name,profiles.trade,profiles.town,profiles.siren,
           profiles.approved,profiles.subscription_active,beta_interest.wants_interview,
           beta_interest.consent_at FROM profiles JOIN users ON profiles.user_id=users.id
           LEFT JOIN beta_interest ON beta_interest.user_id=users.id ORDER BY users.id''').fetchall()
        records=c.execute("""SELECT d.owner_id,d.siret,d.insurance_until,d.submitted,
             r.revision,r.result,r.checked,r.last_failure,r.correction,r.requested
             FROM trade_declarations d JOIN registry_checks r ON r.owner_id=d.owner_id
             JOIN profiles p ON p.user_id=d.owner_id AND p.siren=substr(d.siret,1,9)""").fetchall()
        details={r['owner_id']:trade_registry.describe(r) for r in records}
        for proof in c.execute('SELECT owner_id,revision,state,submitted FROM insurance_proofs'):
            d=details.get(proof['owner_id'])
            if d:d['sample']={'revision':proof['revision'],'state':proof['state'],'eligible':insurance_proof.permitted(d)}
    return {'items':[dict(x)|{'declaration':details.get(x['id'])} for x in items]}

@app.post('/api/admin/professionals/{uid}/approve')
def approve(uid:int,user=Depends(require('admin'))):
    with authenticated_db(user,write=True) as c:
        p=c.execute('SELECT * FROM profiles WHERE user_id=?',(uid,)).fetchone()
        if not p:error(404,'Profil introuvable')
        c.execute('UPDATE profiles SET approved=1,approved_at=? WHERE user_id=?',(now(),uid))
        if not p['approved']:queue_notice(c,uid,'profile_test_authorized',uid)
        c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                   (user['id'],'approve_professional','professional',uid,now()))
    return {'ok':True,'note':'Validation de simulation ; aucun contrôle officiel SIREN intégré'}

@app.post('/api/admin/professionals/{uid}/activate-test-subscription')
def activate_subscription(uid:int,user=Depends(require('admin'))):
    with authenticated_db(user,write=True) as c:
        p=c.execute('SELECT approved,subscription_active FROM profiles WHERE user_id=?',(uid,)).fetchone()
        if not p or not p['approved']:error(409,'Artisan non approuvé')
        c.execute('UPDATE profiles SET subscription_active=1 WHERE user_id=?',(uid,))
        if not p['subscription_active']:
            subscriptions.record(sys.modules[__name__],c,uid,'activated')
            queue_notice(c,uid,'test_access_activated',uid)
        c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                   (user['id'],'activate_simulated_subscription','professional',uid,now()))
    return {'ok':True,'payment':'NONE — simulation uniquement'}

@app.post('/api/admin/professionals/{uid}/revoke-test-subscription')
def revoke_test_subscription(uid:int,user=Depends(require('admin'))):
    """Reversible beta access revocation; does not suspend the professional identity."""
    with authenticated_db(user,write=True) as c:
        current=c.execute('SELECT approved,subscription_active FROM profiles WHERE user_id=?',(uid,)).fetchone()
        if not current:error(404,'Profil introuvable')
        if not current['subscription_active']:error(409,'Cet accès aux conversations de test est déjà inactif')
        c.execute('UPDATE profiles SET subscription_active=0 WHERE user_id=?',(uid,))
        subscriptions.record(sys.modules[__name__],c,uid,'revoked')
        queue_notice(c,uid,'test_access_revoked',uid)
        c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                  (user['id'],'revoke_simulated_subscription','professional',uid,now()))
        c.execute('COMMIT')
    return {'ok':True,'test_access_active':False,'profile_approved':bool(current['approved']),
            'payment':'NONE — simulation uniquement'}

@app.post('/api/admin/professionals/{uid}/suspend')
def suspend(uid:int,user=Depends(require('admin'))):
    with authenticated_db(user,write=True) as c:
        previous=c.execute('SELECT approved,subscription_active FROM profiles WHERE user_id=?',(uid,)).fetchone()
        manager=c.execute('SELECT manager_artisan_active FROM enterprise_accounts WHERE owner_id=?',(uid,)).fetchone()
        r=c.execute('UPDATE profiles SET approved=0,subscription_active=0 WHERE user_id=?',(uid,))
        if r.rowcount==0:error(404,'Profil introuvable')
        c.execute('UPDATE enterprise_accounts SET manager_artisan_active=0 WHERE owner_id=?',(uid,))
        if previous and (previous['approved'] or previous['subscription_active'] or (manager and manager['manager_artisan_active'])):
            subscriptions.record(sys.modules[__name__],c,uid,'suspended')
            queue_notice(c,uid,'profile_test_suspended',uid)
        c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                   (user['id'],'suspend_professional','professional',uid,now()))
    return {'ok':True}

@app.delete('/api/account')
def delete_own_account(user=Depends(get_user)):
    # Explicitly not supported while connected projects/messages exist: preserves integrity and requires manual review.
    with authenticated_db(user,write=True) as c:
        children=c.execute('SELECT COUNT(*) FROM projects WHERE requester_id=?',(user['id'],)).fetchone()[0]
        apps=c.execute('SELECT COUNT(*) FROM applications WHERE professional_id=?',(user['id'],)).fetchone()[0]
        msgs=c.execute('SELECT COUNT(*) FROM messages WHERE sender_id=?',(user['id'],)).fetchone()[0]
        audits=c.execute('SELECT COUNT(*) FROM audit WHERE actor_id=?',(user['id'],)).fetchone()[0]
        support=c.execute('SELECT COUNT(*) FROM support_tickets WHERE owner_id=?',(user['id'],)).fetchone()[0]
        if any([children,apps,msgs,audits,support]):error(409,'Suppression liée à des événements : procédure interne manuelle nécessaire dans ce prototype')
        c.execute('DELETE FROM users WHERE id=?',(user['id'],))
    return {'ok':True}

@app.get('/')
@app.get('/particulier')
@app.get('/professionnel')
def root():return FileResponse(ROOT/'static'/'index.html')

@app.get('/manifest.webmanifest')
def web_manifest():
    return FileResponse(ROOT/'static'/'manifest.webmanifest',media_type='application/manifest+json')

@app.get('/ucp-sw.js')
def service_worker():
    return FileResponse(ROOT/'static'/'ucp-sw.js',media_type='application/javascript',
                        headers={'Service-Worker-Allowed':'/'})

# Each grant delegates a single linked profile, never the owner's session.
def install_team():
    with connect() as c:
        c.executescript("""
        CREATE TABLE IF NOT EXISTS team_access(
            linked_id BIGINT PRIMARY KEY REFERENCES enterprise_artisans(id) ON DELETE CASCADE,
            invitation TEXT UNIQUE, expires BIGINT NOT NULL,
            member_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
            confirmed INTEGER NOT NULL DEFAULT 0, version TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS team_pauses(
            linked_id BIGINT PRIMARY KEY REFERENCES team_access(linked_id) ON DELETE CASCADE);
        CREATE INDEX IF NOT EXISTS team_access_member ON team_access(member_id);
        """)

def team_audit(c, actor, event, linked):
    c.execute("INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)",
              (actor,event,'linked_artisan',linked,now()))

def remove_access(c, linked_id, actor):
    grant=c.execute("SELECT member_id FROM team_access WHERE linked_id=?",(linked_id,)).fetchone()
    if grant:
        c.execute("DELETE FROM team_access WHERE linked_id=?",(linked_id,))
        if grant['member_id']:
            queue_notice(c,grant['member_id'],'team_removed',linked_id)
        team_audit(c,actor,'team_removed',linked_id)

class TeamCode(BaseModel):
    code: str = Field(pattern=r'^[A-Za-z0-9_-]{32}$')

class TeamMembership(BaseModel):
    version: str = Field(min_length=1,max_length=40)

class TeamDecision(BaseModel):
    operation: Literal['invite','confirm','remove','pause','resume']
    version: str = Field(default='',max_length=40)

@app.get('/api/team')
def team_status(user=Depends(require('professional'))):
    with authenticated_db(user) as c:
        grants=c.execute("""SELECT g.linked_id,g.version,g.confirmed,g.expires,u.name AS member,
            EXISTS(SELECT 1 FROM team_pauses t WHERE t.linked_id=g.linked_id) AS paused
            FROM team_access g JOIN enterprise_artisans l ON l.id=g.linked_id
            JOIN enterprise_accounts e ON e.id=l.enterprise_id LEFT JOIN users u ON u.id=g.member_id
            WHERE e.owner_id=?""",(user['id'],)).fetchall()
        assignments=c.execute("""SELECT l.id,l.alias,e.label,g.confirmed,g.version,
            EXISTS(SELECT 1 FROM team_pauses t WHERE t.linked_id=g.linked_id) AS paused,
            CASE WHEN u.suspended=0 AND f.approved=1 THEN 1 ELSE 0 END AS available,
            substr(g.version,1,8) AS reference
            FROM team_access g JOIN enterprise_artisans l ON l.id=g.linked_id
            JOIN enterprise_accounts e ON e.id=l.enterprise_id
            JOIN users u ON u.id=e.owner_id JOIN profiles f ON f.user_id=e.owner_id
            WHERE g.member_id=? AND l.is_active=1""",(user['id'],)).fetchall()
        items=[]
        for row in assignments:
            jobs=[]
            if row['confirmed'] and not row['paused'] and row['available']:
                records=c.execute("""SELECT p.title,p.town,a.status FROM applications a
                    JOIN projects p ON p.id=a.project_id JOIN users r ON r.id=p.requester_id
                    JOIN enterprise_artisans l ON l.id=a.linked_profile_id
                    JOIN enterprise_accounts e ON e.id=l.enterprise_id AND e.owner_id=a.professional_id
                    WHERE a.linked_profile_id=? AND a.status IN ('pending','accepted')
                    AND p.hidden=0 AND p.suspended=0 AND p.status!='closed' AND r.suspended=0
                    ORDER BY a.id DESC""",(row['id'],)).fetchall()
                jobs=[restrict_public_fields(dict(j),{'title':'Chantier','town':'Commune masquée'}) for j in records]
            items.append(dict(row)|{'jobs':jobs})
        return {'grants':[dict(g)|{'expired':not g['member'] and g['expires']<=int(time.time())} for g in grants],
                'assignments':items}

@app.post('/api/team/join')
def team_join(body:TeamCode,user=Depends(require('professional'))):
    with authenticated_db(user,write=True) as c:
        digest=hashlib.sha256(body.code.encode()).hexdigest()
        row=c.execute("""SELECT g.linked_id,e.owner_id FROM team_access g
            JOIN enterprise_artisans l ON l.id=g.linked_id JOIN enterprise_accounts e ON e.id=l.enterprise_id
            JOIN users u ON u.id=e.owner_id JOIN profiles f ON f.user_id=e.owner_id
            WHERE g.invitation=? AND g.expires>? AND g.member_id IS NULL AND l.is_active=1
            AND u.suspended=0 AND f.approved=1""",(digest,int(time.time()))).fetchone()
        if not row or row['owner_id']==user['id']:error(409,'Invitation indisponible ou expirée.')
        c.execute("UPDATE team_access SET invitation=NULL,member_id=?,version=? WHERE linked_id=?",
                  (user['id'],secrets.token_hex(12),row['linked_id']))
        queue_notice(c,row['owner_id'],'team_requested',row['linked_id'])
        team_audit(c,user['id'],'team_requested',row['linked_id'])
        return {'ok':True}

@app.post('/api/team/{linked_id}/leave')
def team_leave(linked_id:int,body:TeamMembership,user=Depends(require('professional'))):
    with authenticated_db(user,write=True) as c:
        row=c.execute('''SELECT g.version,g.confirmed,e.owner_id FROM team_access g
            JOIN enterprise_artisans l ON l.id=g.linked_id
            JOIN enterprise_accounts e ON e.id=l.enterprise_id
            WHERE g.linked_id=? AND g.member_id=?''',(linked_id,user['id'])).fetchone()
        if not row:error(404,'Accès introuvable.')
        if row['version']!=body.version:error(409,'Accès modifié. Actualisez les accès.')
        c.execute('DELETE FROM team_access WHERE linked_id=? AND member_id=?',(linked_id,user['id']))
        event='team_left' if row['confirmed'] else 'team_cancelled'
        queue_notice(c,row['owner_id'],event,linked_id)
        team_audit(c,user['id'],event,linked_id)
        return {'ok':True}

@app.post('/api/team/{linked_id}')
def team_change(linked_id:int,body:TeamDecision,user=Depends(require('professional'))):
    with authenticated_db(user,write=True) as c:
        row=c.execute("""SELECT l.is_active,f.approved,g.version,g.member_id,g.confirmed,g.expires,
            EXISTS(SELECT 1 FROM team_pauses t WHERE t.linked_id=l.id) AS paused
            FROM enterprise_artisans l JOIN enterprise_accounts e ON e.id=l.enterprise_id
            LEFT JOIN profiles f ON f.user_id=e.owner_id LEFT JOIN team_access g ON g.linked_id=l.id
            WHERE l.id=? AND e.owner_id=?""",(linked_id,user['id'])).fetchone()
        if not row:error(404,'Profil inaccessible.')
        if (row['version'] or '')!=body.version:error(409,'Accès modifié. Actualisez la page.')
        if body.operation=='remove' and row['version']:
            remove_access(c,linked_id,user['id'])
            return {'ok':True}
        if body.operation in ('pause','resume'):
            pause=body.operation=='pause'
            if not row['confirmed'] or bool(row['paused'])==pause:
                error(409,'Cette action n’est plus disponible.')
            if pause:
                c.execute('INSERT INTO team_pauses(linked_id) VALUES(?)',(linked_id,))
                event='team_paused'
            else:
                if not row['approved'] or not row['is_active']:error(403,'Profil inactif ou non autorisé.')
                c.execute('DELETE FROM team_pauses WHERE linked_id=?',(linked_id,))
                event='team_resumed'
            c.execute('UPDATE team_access SET version=? WHERE linked_id=?',(secrets.token_hex(12),linked_id))
            queue_notice(c,row['member_id'],event,linked_id)
            team_audit(c,user['id'],event,linked_id)
            return {'ok':True}
        if not row['approved'] or not row['is_active']:error(403,'Profil inactif ou non autorisé.')
        if body.operation=='invite' and not row['member_id'] and (not row['version'] or row['expires']<=int(time.time())):
            code=secrets.token_urlsafe(24)
            c.execute("DELETE FROM team_access WHERE linked_id=?",(linked_id,))
            c.execute("INSERT INTO team_access(linked_id,invitation,expires,version) VALUES(?,?,?,?)",
                      (linked_id,hashlib.sha256(code.encode()).hexdigest(),int(time.time())+86400,secrets.token_hex(12)))
            team_audit(c,user['id'],'team_invited',linked_id)
            return {'code':code}
        if body.operation=='confirm' and row['member_id'] and not row['confirmed']:
            c.execute("UPDATE team_access SET confirmed=1,version=? WHERE linked_id=?",(secrets.token_hex(12),linked_id))
            queue_notice(c,row['member_id'],'team_granted',linked_id)
            team_audit(c,user['id'],'team_granted',linked_id)
            return {'ok':True}
        error(409,'Cette action n’est plus disponible.')

def install_reviews():
    with connect() as c:
        c.executescript("""
        CREATE TABLE IF NOT EXISTS shared_reviews(
            application_id BIGINT PRIMARY KEY REFERENCES project_feedback(application_id) ON DELETE CASCADE,
            body TEXT NOT NULL, state TEXT NOT NULL, submitted TEXT NOT NULL, decided TEXT);
        CREATE TABLE IF NOT EXISTS trade_declarations(
            owner_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            siret TEXT NOT NULL, insurance_until TEXT, submitted TEXT NOT NULL);
        """)

    with connect() as c:c.executescript(insurance_proof.SCHEMA)
    trade_registry.setup(sys.modules[__name__])

class TradeDeclaration(BaseModel):
    revision: str | None = Field(default=None,max_length=32)
    siret: str = Field(pattern=r'^[0-9]{14}$')
    insurance_until: str = Field(default='',max_length=10)

@app.get('/api/trade-declaration')
def trade_declaration(user=Depends(require('professional'))):
    with authenticated_db(user) as c:
        return {'declaration':trade_registry.describe(trade_registry.lookup(c,user['id']))}

@app.post('/api/trade-declaration')
def save_declaration(body:TradeDeclaration,user=Depends(require('professional'))):
    digits=[int(n) for n in body.siret]
    if not any(digits) or sum(n if i%2 else 2*n-(9 if n>4 else 0) for i,n in enumerate(digits))%10:
        error(422,'Clé de contrôle du SIRET incorrecte.')
    if body.insurance_until:
        try:date=datetime.strptime(body.insurance_until,'%Y-%m-%d')
        except ValueError:error(422,'Date incorrecte.')
        if date.date().isoformat()!=body.insurance_until:error(422,'Date incorrecte.')
    with authenticated_db(user,write=True) as c:
        if not c.execute("SELECT 1 FROM profiles WHERE user_id=? AND siren=?",(user['id'],body.siret[:9])).fetchone():
            error(409,'Enregistrez d’abord le profil avec le SIREN correspondant.')
        uid=user['id']
        previous=trade_registry.lookup(c,uid)
        if previous and previous['siret']==body.siret and previous['insurance_until']==body.insurance_until:
            return {'ok':True,'declaration':trade_registry.describe(previous)}
        if body.revision is not None and body.revision!=(previous['revision'] if previous else ''):
            error(409,'Déclaration modifiée ailleurs. Actualisez le profil avant de recommencer.')
        same_siret=bool(previous and previous['siret']==body.siret)
        same_insurance=bool(previous and previous['insurance_until']==body.insurance_until)
        if same_siret:
            c.execute('DELETE FROM insurance_proofs WHERE owner_id=?',(uid,))
            c.execute('UPDATE trade_declarations SET insurance_until=?,submitted=? WHERE owner_id=?',
                      (body.insurance_until,now(),uid))
        else:
            c.execute('DELETE FROM trade_declarations WHERE owner_id=?',(uid,))
            c.execute('INSERT INTO trade_declarations(owner_id,siret,insurance_until,submitted) VALUES(?,?,?,?)',
                      (uid,body.siret,body.insurance_until,now()))
            trade_registry.renew(c,uid)
        pending=previous['correction'] if previous else None
        remaining=('siret' if same_siret and pending in ('siret','both') else
                   'insurance' if same_insurance and pending in ('insurance','both') else None)
        c.execute('UPDATE registry_checks SET revision=?,correction=?,requested=?,request_id=NULL WHERE owner_id=?',
                  (secrets.token_hex(16),remaining,previous['requested'] if remaining else None,uid))
        c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                  (user['id'],'trade_declared','user',user['id'],now()))
        return {'ok':True,'declaration':trade_registry.describe(trade_registry.lookup(c,uid))}

class ReviewDraft(BaseModel):
    comment: str = Field(min_length=20,max_length=500)
    consent: Literal[True]

REVIEW_SCOPE=""" FROM shared_reviews r JOIN project_feedback f ON f.application_id=r.application_id
    JOIN projects p ON p.id=f.project_id JOIN applications a ON a.id=f.application_id
    JOIN users author ON author.id=f.requester_id JOIN users pro ON pro.id=f.professional_id
    WHERE a.project_id=p.id AND p.requester_id=f.requester_id AND a.professional_id=f.professional_id
    AND a.status='accepted' AND p.status='closed' AND p.hidden=0 AND p.cancelled=0 AND p.suspended=0
    AND author.suspended=0 AND pro.suspended=0 AND f.collaboration_confirmed=1 """

@app.get('/api/shared-reviews/{aid}')
def review_status(aid:int,user=Depends(require('requester'))):
    with authenticated_db(user) as c:
        row=c.execute("""SELECT r.state,r.body FROM project_feedback f LEFT JOIN shared_reviews r
            ON r.application_id=f.application_id WHERE f.application_id=? AND f.requester_id=?""",(aid,user['id'])).fetchone()
        if not row:error(404,'Retour inconnu.')
        return dict(row)

@app.post('/api/shared-reviews/{aid}')
def propose_review(aid:int,body:ReviewDraft,user=Depends(require('requester'))):
    try:comment=precontact_safe(' '.join(body.comment.split()))
    except ValueError:error(422,'Retirez les coordonnées de votre avis.')
    if len(comment)<20:error(422,'Ajoutez des précisions à votre avis.')
    with authenticated_db(user,write=True) as c:
        if not c.execute('SELECT 1 FROM project_feedback WHERE application_id=? AND requester_id=?',(aid,user['id'])).fetchone():
            error(404,'Retour inconnu.')
        if c.execute('SELECT 1 FROM shared_reviews WHERE application_id=?',(aid,)).fetchone():
            error(409,'Un avis a déjà été proposé.')
        c.execute("INSERT INTO shared_reviews(application_id,body,state,submitted) VALUES(?,?,'pending',?)",(aid,comment,now()))
        if not c.execute('SELECT 1'+REVIEW_SCOPE+' AND r.application_id=?',(aid,)).fetchone():
            error(409,'Projet non éligible.')
        review_event(c,user['id'],'review_submitted',aid)
        return {'ok':True}

def review_event(c,actor,event,aid):
    c.execute("INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)",
              (actor,event,'application',aid,now()))

@app.post('/api/shared-reviews/{aid}/withdraw')
def withdraw_review(aid:int,user=Depends(require('requester'))):
    with authenticated_db(user,write=True) as c:
        change=c.execute("""UPDATE shared_reviews SET state='withdrawn',body='',decided=? WHERE application_id=?
            AND state IN ('pending','published') AND application_id IN
            (SELECT application_id FROM project_feedback WHERE requester_id=?)""",(now(),aid,user['id']))
        if not change.rowcount:error(409,'Avis non disponible.')
        review_event(c,user['id'],'review_withdrawn',aid)
        return {'ok':True}

@app.get('/api/moderation/reviews')
def review_queue(user=Depends(require('admin'))):
    with authenticated_db(user) as c:
        rows=c.execute("SELECT r.application_id,r.body,r.state,f.rating"+REVIEW_SCOPE+
                       " AND r.state IN ('pending','published') ORDER BY r.state,r.submitted").fetchall()
        return {'items':[dict(r) for r in rows]}

@app.post('/api/moderation/reviews/{aid}/{decision}')
def decide_review(aid:int,decision:Literal['publish','reject'],user=Depends(require('admin'))):
    with authenticated_db(user,write=True) as c:
        row=c.execute('SELECT r.state,f.requester_id'+REVIEW_SCOPE+' AND r.application_id=?',(aid,)).fetchone()
        if not row or not (row['state']=='pending' or (row['state']=='published' and decision=='reject')):
            error(409,'Avis non disponible.')
        state='published' if decision=='publish' else 'rejected'
        c.execute('UPDATE shared_reviews SET state=?,decided=? WHERE application_id=?',(state,now(),aid))
        queue_notice(c,row['requester_id'],'review_'+state,aid)
        review_event(c,user['id'],'review_'+state,aid)
        return {'ok':True}

def candidate_reviews(c,aid):
    rows=c.execute('SELECT f.rating,r.body,r.decided'+REVIEW_SCOPE+"""
        AND r.state='published' AND EXISTS (SELECT 1 FROM applications current_app
            WHERE current_app.id=? AND current_app.professional_id=f.professional_id
            AND COALESCE(current_app.linked_profile_id,0)=COALESCE(a.linked_profile_id,0))
        ORDER BY r.decided DESC LIMIT 5""",(aid,)).fetchall()
    return [dict(r) for r in rows]


from features_v4 import install
from support_cases import install as install_support
from professional_showcase import install as install_showcase
import commune_distance
import notification_signal
import device_push
import mail_digest
import beta_trials
import beta_checks
from saved_searches import install as install_saved_searches
from project_favorites import install as install_favorites
from demo_access import install as install_demo_access
from project_intake import install as install_project_intake
from project_feedback import install as install_project_feedback
if DATABASE_URL:
    from postgres import initialize_schema
    initialization = initialize_schema(DATABASE_URL, DATABASE_SCHEMA)
else:
    initialization = nullcontext()
with initialization:
    init_db()
    install(sys.modules[__name__])
    install_support(sys.modules[__name__])
    install_showcase(sys.modules[__name__])
    notification_signal.install(sys.modules[__name__])
    device_push.install(sys.modules[__name__])
    mail_digest.install(sys.modules[__name__])
    beta_trials.install(sys.modules[__name__])
    beta_checks.install(sys.modules[__name__])
    commune_distance.install(sys.modules[__name__])
    install_saved_searches(sys.modules[__name__])
    install_favorites(sys.modules[__name__])
    install_demo_access(sys.modules[__name__])
    install_project_intake(sys.modules[__name__])
    install_project_feedback(sys.modules[__name__])
    install_team()
    install_reviews()
    trade_registry.install(sys.modules[__name__])
    insurance_proof.install(sys.modules[__name__])
    chat_photos.install(sys.modules[__name__])
    subscriptions.install(sys.modules[__name__])
    # Optional, one-time fictional seed under the initialization lock.
    if HOSTING.staging and os.getenv('UCP_DEMO_SEED_PASSWORD'):
        with connect() as c:
            empty_demo = c.execute('SELECT 1 FROM users').fetchone() is None
        if empty_demo:
            from demo import seed
            seed(sys.modules[__name__], os.environ['UCP_DEMO_SEED_PASSWORD'])

app.mount('/assets', StaticFiles(directory=ROOT/'static'),name='static')
