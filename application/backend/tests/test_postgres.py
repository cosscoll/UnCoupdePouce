"""Real SQL integration. Set UCP_TEST_POSTGRES_URL for an EMPTY test database.

Every test uses a fresh private schema and removes only that schema afterwards.
Never point this variable at a production database.
"""
import importlib.util
import os
from pathlib import Path
import secrets
import sqlite3
import sys
import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).parents[1]
sys.path.insert(0, str(ROOT))

@pytest.fixture
def pg(monkeypatch):
    url=os.getenv('UCP_TEST_POSTGRES_URL')
    if not url: pytest.skip('UCP_TEST_POSTGRES_URL not configured')
    import psycopg
    from psycopg import sql
    schema='ucp_test_'+secrets.token_hex(8)
    monkeypatch.setenv('UCP_DATABASE_URL',url)
    monkeypatch.setenv('UCP_DATABASE_SCHEMA',schema)
    monkeypatch.setenv('UCP_ENV','local')
    monkeypatch.setenv('UCP_LOCAL_ADMIN_BOOTSTRAP','test-bootstrap-only-0123456789')
    spec=importlib.util.spec_from_file_location('ucp_pg_'+schema,ROOT/'app.py')
    mod=importlib.util.module_from_spec(spec); sys.modules[spec.name]=mod
    try:
        spec.loader.exec_module(mod)
        yield mod
    finally:
        with psycopg.connect(url,autocommit=True) as c:
            c.execute(sql.SQL('DROP SCHEMA IF EXISTS {} CASCADE').format(sql.Identifier(schema)))
        sys.modules.pop(spec.name,None)


def client_for(mod,email,role):
    c=TestClient(mod.app)
    data={'email':email,'name':'Compte fictif','role':role,'password':'Fictif-Long-Test!9326'}
    assert c.post('/api/register',json=data).status_code==201
    r=c.post('/api/login',json={'email':email,'password':data['password']})
    assert r.status_code==200,r.text
    c.headers['x-ucp-csrf']=r.json()['csrf']
    return c,r.json()['user_id']


def test_postgres_full_journey_persistence_and_confidentiality(pg):
    admin=TestClient(pg.app)
    assert admin.post('/api/admin/bootstrap',json={'secret':'test-bootstrap-only-0123456789','email':'admin@ucp.test','password':'Fictif-Long-Test!9326'}).status_code==200
    r=admin.post('/api/login',json={'email':'admin@ucp.test','password':'Fictif-Long-Test!9326'})
    admin.headers['x-ucp-csrf']=r.json()['csrf']
    requester,rid=client_for(pg,'requester@ucp.test','requester')
    pro,pid=client_for(pg,'artisan@ucp.test','professional')
    other,_=client_for(pg,'other@ucp.test','requester')
    assert pro.post('/api/profile',json={'trade':'plomberie','town':'Toulouse','siren':'123456782'}).status_code==200
    r=requester.post('/api/projects',json={'title':'Salle de bain fictive','description':'Remplacer un lavabo dans une salle de bain fictive.','trade':'plomberie','town':'Toulouse','budget_min':1200,'budget_max':2500})
    assert r.status_code==201,r.text
    project_id=r.json()['id']
    assert pro.get('/api/projects').json()['items']==[]
    assert admin.post(f'/api/admin/professionals/{pid}/approve').status_code==200
    assert pro.get('/api/projects').json()['items'][0]['id']==project_id
    listing=pro.get('/api/projects',params={'q':'SALLE bain','town':'Toulouse','trade':'plomberie','timing':'flexible','published_within':7,'sort':'oldest'}).json()['items']
    assert listing[0]['id']==project_id and listing[0]['match']['trades']==['plomberie']
    assert (listing[0]['budget_min'],listing[0]['budget_max'])==(1200,2500)
    assert pro.get('/api/projects',params={'budget_from':3000}).json()['items']==[]
    assert pro.get('/api/projects',params={'town':'Paris'}).json()['items']==[]
    r=pro.post(f'/api/projects/{project_id}/apply');assert r.status_code==201,r.text
    aid=r.json()['id']
    assert pro.get(f'/api/v4/projects/{project_id}').json()['own_application']=={'id':aid,'status':'pending'}
    assert 'own_application' not in requester.get(f'/api/v4/projects/{project_id}').json()
    assert pro.post(f'/api/projects/{project_id}/apply').status_code==409
    path=f'/api/conversations/{aid}/messages'
    assert pro.get(path).status_code==403
    assert other.post(f'/api/applications/{aid}/accept').status_code==403
    assert requester.post(f'/api/applications/{aid}/accept').status_code==200
    assert pro.get(path).status_code==403
    assert pro.get('/api/my-applications').json()['items'][0]['conversation_state']=='test_access_required'
    assert admin.post(f'/api/admin/professionals/{pid}/activate-test-subscription').status_code==200
    assert pro.get('/api/my-applications').json()['items'][0]['conversation_state']=='available'
    for _ in range(2):
        r=pro.post(path,json={'body':'Bonjour, échange fictif.'},headers={'Idempotency-Key':'test-retry-1234567890'})
        assert r.status_code==201,r.text
    assert len(requester.get(path).json()['items'])==1
    found=requester.post(path+'/search',json={'text':'BONJOUR'}).json()
    assert [row['body'] for row in found['items']]==['Bonjour, échange fictif.']
    assert pro.post(path+'/search',json={'text':'%'}).json()['items']==[]
    assert other.post(path+'/search',json={'text':'Bonjour'}).status_code==403
    assert other.get(path).status_code==403
    # Separate SQL connection sees committed records and hashed sessions.
    with pg.connect() as db:
        assert db.execute('SELECT COUNT(*) FROM messages').fetchone()[0]==1
        assert len(db.execute('SELECT token_hash FROM sessions').fetchone()[0])==64
    # Reinitialization does not erase data or reset the catalog.
    pg.init_db()
    assert len(requester.get(path).json()['items'])==1
    assert requester.post('/api/projects',json={'title':'Autre demande fictive','description':'Une demande fictive suffisamment longue.','trade':'plomberie','town':'Toulouse'}).status_code==201
    assert requester.post('/api/account/sessions/revoke-others').status_code==200
    assert pro.post('/api/enterprise',json={'label':'Entreprise fictive'}).status_code==201
    linked=pro.post('/api/enterprise/artisans',json={'alias':'Equipe fictive','trades':['plomberie'],'zones':['Toulouse']})
    assert linked.status_code==201,linked.text
    assert pro.get('/api/enterprise').json()['members'][0]['id']==linked.json()['id']
    second=next(p['id'] for p in requester.get('/api/projects').json()['items'] if p['status']=='open')
    assert pro.post(f'/api/projects/{second}/apply-linked/{linked.json()["id"]}').status_code==201
    assert pro.post(f'/api/projects/{second}/apply-linked/{linked.json()["id"]}').status_code==409
    assert pro.post(f'/api/enterprise/artisans/{linked.json()["id"]}/set-active',json={'active':False}).status_code==200
    candidate=requester.get(f'/api/projects/{project_id}/applications').json()['items'][0]
    assert candidate['trades']==['plomberie'] and candidate['verification_status']=='test_authorized'
    assert 'siren' not in candidate and 'subscription_active' not in candidate
    from test_reports import exercise_report_flow
    exercise_report_flow(pg,admin,requester,pro,other,aid)
    from test_support_cases import exercise_support_flow
    exercise_support_flow(pg,requester,other,admin)
    assert admin.post(f'/api/admin/professionals/{pid}/suspend').status_code==200
    assert requester.get(path).status_code==403
    assert next(x for x in pro.get('/api/my-applications').json()['items'] if x['id']==aid)['conversation_state']=='unavailable'


def test_postgres_drafts_and_private_photos(pg):
    from PIL import Image
    import base64,io
    requester,_=client_for(pg,'draft@ucp.test','requester')
    body={'title':'Peinture fictive','description':'Repeindre un mur dans un logement fictif.','town':'Toulouse','trades':['peinture'],'timing':'month','version':0}
    r=requester.post('/api/v4/drafts',json=body);assert r.status_code==201,r.text
    did=r.json()['id']
    b=io.BytesIO();Image.new('RGB',(20,20),'orange').save(b,'PNG')
    r=requester.post(f'/api/v4/drafts/{did}/photos',json={'data':base64.b64encode(b.getvalue()).decode()})
    assert r.status_code==201,r.text
    photo=r.json()['id']
    assert requester.get(f'/api/v4/photos/{photo}').status_code==200
    assert TestClient(pg.app).get(f'/api/v4/photos/{photo}').status_code==401
    body['version']=2
    r=requester.post(f'/api/v4/drafts/{did}/publish',json={'version':2})
    assert r.status_code==201,r.text
    assert requester.post(f'/api/v4/drafts/{did}/publish',json={'version':2}).json()['id']==r.json()['id']


def test_postgres_constraints_rollback_and_schema_protection(pg):
    from postgres import Connection
    with pg.connect() as db:
        db.execute('BEGIN IMMEDIATE')
        db.execute("INSERT INTO taxonomy VALUES(?,?,?,?,?)",('duplicate','Test','Test','[]',1))
        with pytest.raises(sqlite3.IntegrityError):
            db.execute("INSERT INTO taxonomy VALUES(?,?,?,?,?)",('duplicate','Test','Test','[]',1))
        db.rollback()
        assert db.execute('SELECT id FROM taxonomy WHERE id=?',('duplicate',)).fetchone() is None
        tables=db.raw.execute('SELECT relrowsecurity FROM pg_class JOIN pg_namespace n ON n.oid=relnamespace WHERE n.nspname=%s AND relkind=\'r\'',(pg.DATABASE_SCHEMA,)).fetchall()
        assert tables and all(r['relrowsecurity'] for r in tables)
        assert db.raw.execute("SELECT count(*) FROM pg_namespace n, LATERAL aclexplode(n.nspacl) a WHERE n.nspname=%s AND a.grantee=0",(pg.DATABASE_SCHEMA,)).fetchone()[0] == 0
    with pytest.raises(ValueError): Connection(os.environ['UCP_DATABASE_URL'],'public')


def test_staging_https_gate_cookies_and_origin(pg,monkeypatch):
    from hosting import Hosting
    monkeypatch.setattr(pg,'HOSTING',Hosting(True,frozenset({'ucp.example'}),'fictif-staging-password-0123456789'))
    guest=TestClient(pg.app,base_url='https://ucp.example')
    assert guest.get('/').status_code==401
    assert guest.get('/assets/app.js').status_code==401
    guest.auth=('ucp','fictif-staging-password-0123456789')
    assert guest.get('/api/health').json()['storage']=='postgresql'
    assert guest.post('/api/register',json={'name':'Staging fictif','email':'staging@ucp.test','role':'requester','password':'Fictif-Long-Test!9326'}).status_code==201
    r=guest.post('/api/login',json={'email':'staging@ucp.test','password':'Fictif-Long-Test!9326'})
    assert r.status_code==200
    assert 'Secure' in r.headers['set-cookie'] and 'HttpOnly' in r.headers['set-cookie']
    assert guest.get('/api/me').status_code==200
    assert guest.post('/api/logout',headers={'x-ucp-csrf':r.json()['csrf'],'origin':'https://attacker.example'}).status_code==403
    assert guest.get('/',headers={'host':'attacker.example'}).status_code==403


def test_staging_demo_seed_uses_private_gate(pg,monkeypatch):
    from hosting import Hosting
    monkeypatch.setattr(pg,'HOSTING',Hosting(True,frozenset({'ucp.example'}),'fictif-staging-password-0123456789'))
    monkeypatch.setitem(sys.modules,'app',pg)
    spec=importlib.util.spec_from_file_location('ucp_demo_test',ROOT/'demo.py')
    demo=importlib.util.module_from_spec(spec);spec.loader.exec_module(demo)
    password=demo.seed()
    assert len(password)>=24
    with pg.connect() as c:
        assert c.execute('SELECT COUNT(*) FROM users').fetchone()[0]==3
        assert c.execute('SELECT COUNT(*) FROM messages').fetchone()[0]==1
    with pytest.raises(ValueError,match='Base non vide'): demo.seed()


def test_first_staging_start_seeds_once_and_preserves_accounts(pg,monkeypatch):
    from hosting import Hosting
    monkeypatch.setenv('UCP_DEMO_SEED_PASSWORD','Fictional-bootstrap-only!0123456789')
    monkeypatch.setattr(Hosting,'from_env',classmethod(lambda cls: Hosting(True,frozenset({'ucp.example'}),'fictif-staging-password-0123456789')))
    for i in range(2):
        name='ucp_bootstrap_test_'+str(i)
        spec=importlib.util.spec_from_file_location(name,ROOT/'app.py')
        mod=importlib.util.module_from_spec(spec);sys.modules[name]=mod
        try:
            spec.loader.exec_module(mod)
            with mod.connect() as c:
                assert c.execute('SELECT COUNT(*) FROM users').fetchone()[0]==3
                assert c.execute('SELECT COUNT(*) FROM messages').fetchone()[0]==1
        finally:
            sys.modules.pop(name,None)


def test_hosted_ipv4_keeps_tls_hostname(monkeypatch):
    import postgres
    seen={}
    class Raw:
        def execute(self,*a,**k): pass
    def connect(url,**options):
        seen.update(url=url,options=options)
        return Raw()
    monkeypatch.setenv('VERCEL','1')
    monkeypatch.setattr(postgres.socket,'getaddrinfo',lambda *args:[(2,1,6,'',('192.0.2.15',5432)),(2,1,6,'',('192.0.2.16',5432))])
    monkeypatch.setattr(postgres.psycopg,'connect',connect)
    original='postgresql://fictional:unused@db.example/test?sslmode=verify-full'
    postgres.Connection(original,'ucp_test_transport')
    assert seen['url']==original  # DNS host remains available for TLS certificate verification.
    assert seen['options']['hostaddr']=='192.0.2.15'


def test_database_diagnostic_never_exposes_credentials(monkeypatch):
    import postgres
    monkeypatch.delenv('VERCEL',raising=False)
    password='Fictional-secret-should-not-be-logged'
    def fail(*args,**kwargs):
        raise postgres.psycopg.OperationalError('connection rejected for fictional-user password='+password)
    monkeypatch.setattr(postgres.psycopg,'connect',fail)
    with pytest.raises(RuntimeError) as exc:
        postgres.Connection('postgresql://fictional-user:'+password+'@db.example/test','ucp_test_diagnostic')
    assert password not in str(exc.value)
    assert 'fictional-user' not in str(exc.value)
    assert '[redacted]' in str(exc.value)


def test_postgres_declared_showcase_privacy_and_versions(pg):
    from test_professional_showcase import exercise_showcase
    admin=TestClient(pg.app)
    assert admin.post('/api/admin/bootstrap',json={'secret':'test-bootstrap-only-0123456789','email':'admin@ucp.test','password':'Fictif-Long-Test!9326'}).status_code==200
    admin.headers['x-ucp-csrf']=admin.post('/api/login',json={'email':'admin@ucp.test','password':'Fictif-Long-Test!9326'}).json()['csrf']
    requester,_=client_for(pg,'showcase-requester@ucp.test','requester')
    pro,pid=client_for(pg,'showcase-professional@ucp.test','professional')
    other,_=client_for(pg,'showcase-other@ucp.test','requester')
    assert pro.post('/api/profile',json={'trade':'plomberie','town':'Toulouse','siren':'123456782'}).status_code==200
    assert admin.post(f'/api/admin/professionals/{pid}/approve').status_code==200
    exercise_showcase(pro,requester,other)
    with pg.connect() as db:assert db.execute('SELECT COUNT(*) FROM professional_showcases').fetchone()[0]==1


def test_postgres_notification_history_and_unread_pagination(pg):
    from test_notification_center import exercise_notification_history
    owner,owner_id=client_for(pg,'notification-owner@ucp.test','requester')
    other,other_id=client_for(pg,'notification-other@ucp.test','requester')
    exercise_notification_history(pg,owner,owner_id,other,other_id)


def test_postgres_lifecycle_notifications_are_owner_scoped_and_not_duplicated(pg):
    from test_notification_events import exercise_lifecycle_notices
    admin=TestClient(pg.app)
    assert admin.post('/api/admin/bootstrap',json={'secret':'test-bootstrap-only-0123456789','email':'admin@ucp.test','password':'Fictif-Long-Test!9326'}).status_code==200
    admin.headers['x-ucp-csrf']=admin.post('/api/login',json={'email':'admin@ucp.test','password':'Fictif-Long-Test!9326'}).json()['csrf']
    pro,pid=client_for(pg,'events-professional@ucp.test','professional')
    other,_=client_for(pg,'events-other@ucp.test','requester')
    assert pro.post('/api/profile',json={'trade':'plomberie','town':'Toulouse','siren':'123456782'}).status_code==200
    exercise_lifecycle_notices(pg,admin,pro,pid,other)


def test_postgres_saved_searches_are_private_exportable_and_deletable(pg):
    from test_saved_searches import exercise_private_saved_searches
    owner,_=client_for(pg,'saved-owner@ucp.test','professional')
    other,_=client_for(pg,'saved-other@ucp.test','professional')
    exercise_private_saved_searches(pg,owner,other)


def test_postgres_project_favorites_obey_privacy_and_closure(pg):
    from test_project_favorites import exercise_favorites
    owner,pid=client_for(pg,'favorite-owner@ucp.test','professional')
    other,_=client_for(pg,'favorite-other@ucp.test','professional')
    requester,_=client_for(pg,'favorite-requester@ucp.test','requester')
    assert owner.post('/api/profile',json={'trade':'plomberie','town':'Toulouse','siren':'123456782'}).status_code==200
    with pg.connect() as db:db.execute('UPDATE profiles SET approved=1 WHERE user_id=?',(pid,))
    result=requester.post('/api/projects',json={'title':'Favori fictif','description':'Travaux de plomberie pour une recette fictive.','trade':'plomberie','town':'Toulouse'})
    assert result.status_code==201,result.text
    exercise_favorites(pg,owner,other,requester,result.json()['id'])


def test_postgres_unicode_contacts_are_blocked_in_existing_project_discovery(pg):
    from test_contact_normalization import exercise_legacy_contact_discovery
    pro,pid=client_for(pg,'contact-pro@ucp.test','professional')
    owner,_=client_for(pg,'contact-owner@ucp.test','requester')
    assert pro.post('/api/profile',json={'trade':'plomberie','town':'Toulouse','siren':'123456782'}).status_code==200
    with pg.connect() as db:db.execute('UPDATE profiles SET approved=1 WHERE user_id=?',(pid,))
    project=owner.post('/api/projects',json={'title':'Projet fictif','description':'Travaux fictifs de plomberie à étudier.','trade':'plomberie','town':'Toulouse'})
    assert project.status_code==201,project.text
    exercise_legacy_contact_discovery(pg,owner,pro,project.json()['id'])


@pytest.mark.parametrize('parallel',[False,True])
def test_postgres_application_rate_is_shared_and_atomic(pg,parallel):
    from test_application_rate import exercise_shared_rate,exercise_parallel_rate
    pro,pid=client_for(pg,'rate-pro@ucp.test','professional')
    requester,_=client_for(pg,'rate-requester@ucp.test','requester')
    assert pro.post('/api/profile',json={'trade':'plomberie','town':'Toulouse','siren':'123456782'}).status_code==200
    with pg.connect() as db:db.execute('UPDATE profiles SET approved=1 WHERE user_id=?',(pid,))
    (exercise_parallel_rate if parallel else exercise_shared_rate)(pg,pro,requester)


def test_postgres_legacy_public_names_and_headers_are_filtered(pg):
    from test_legacy_public_profiles import exercise_legacy_headers
    pro,pid=client_for(pg,'legacy-public-pro@ucp.test','professional')
    requester,rid=client_for(pg,'legacy-public-owner@ucp.test','requester')
    assert pro.post('/api/profile',json={'trade':'plomberie','town':'Toulouse','siren':'123456782'}).status_code==200
    with pg.connect() as db:db.execute('UPDATE profiles SET approved=1 WHERE user_id=?',(pid,))
    result=requester.post('/api/projects',json={'title':'Projet fictif','description':'Travaux fictifs de plomberie à étudier.','trade':'plomberie','town':'Toulouse'})
    assert result.status_code==201,result.text
    exercise_legacy_headers(pg,requester,pro,result.json()['id'],pid,rid)


@pytest.mark.parametrize('parallel',[False,True])
def test_postgres_enterprise_profile_effects_and_notifications_are_consistent(pg,parallel):
    from test_enterprise_effects import exercise_enterprise_effects,exercise_parallel_pause
    owner,oid=client_for(pg,'enterprise-effects-owner@ucp.test','professional')
    requester,_=client_for(pg,'enterprise-effects-requester@ucp.test','requester')
    other,_=client_for(pg,'enterprise-effects-other@ucp.test','requester')
    assert owner.post('/api/profile',json={'trade':'plomberie','town':'Toulouse','siren':'123456782'}).status_code==200
    with pg.connect() as c:c.execute('UPDATE profiles SET approved=1 WHERE user_id=?',(oid,))
    if parallel:
        assert owner.post('/api/enterprise',json={'label':'Entreprise fictive concurrente'}).status_code==201
        lid=owner.post('/api/enterprise/artisans',json={'alias':'Equipe fictive','trades':['plomberie'],'zones':['Toulouse']}).json()['id']
        result=requester.post('/api/projects',json={'title':'Projet fictif','description':'Travaux fictifs de plomberie à étudier.','trade':'plomberie','town':'Toulouse'})
        assert result.status_code==201
        aid=owner.post(f'/api/projects/{result.json()["id"]}/apply-linked/{lid}').json()['id']
        exercise_parallel_pause(pg,owner,requester,lid,aid)
    else:exercise_enterprise_effects(pg,owner,requester,other,lambda aid:requester.post(f'/api/applications/{aid}/accept'))


def test_postgres_initial_draft_retries_preserve_owner_and_version_boundaries(pg):
    from test_draft_autosave import exercise_draft_creation_recovery
    owner,_=client_for(pg,'draft-retry-owner@ucp.test','requester')
    other,_=client_for(pg,'draft-retry-other@ucp.test','requester')
    exercise_draft_creation_recovery(pg,owner,other)


def test_postgres_moderation_photos_require_the_reviewed_open_project_case(pg):
    from test_moderation_photos import exercise_case_scoped_photos
    admin=TestClient(pg.app)
    assert admin.post('/api/admin/bootstrap',json={'secret':'test-bootstrap-only-0123456789','email':'admin@ucp.test','password':'Fictif-Long-Test!9326'}).status_code==200
    admin.headers['x-ucp-csrf']=admin.post('/api/login',json={'email':'admin@ucp.test','password':'Fictif-Long-Test!9326'}).json()['csrf']
    owner,_=client_for(pg,'photo-owner@ucp.test','requester')
    other,_=client_for(pg,'photo-other@ucp.test','requester')
    exercise_case_scoped_photos(pg,owner,admin,other)


def demo_access_setup(pg):
    from test_demo_access import make_demo_setup
    admin = TestClient(pg.app)
    password = 'Fictif-Long-Test!9326'
    assert admin.post('/api/admin/bootstrap', json={'secret':'test-bootstrap-only-0123456789','email':'admin@ucp.test','password':password}).status_code == 200
    r = admin.post('/api/login', json={'email':'admin@ucp.test','password':password})
    return make_demo_setup(pg, admin, r.json()['csrf'])


def test_postgres_demo_aliases_preserve_roles_and_revoke_old_access(pg):
    from test_demo_access import exercise_alias_access
    exercise_alias_access(demo_access_setup(pg))


def test_postgres_demo_aliases_share_throttle_with_email(pg):
    from test_demo_access import exercise_alias_throttle
    exercise_alias_throttle(demo_access_setup(pg))


def project_intake_setup(pg):
    admin = TestClient(pg.app)
    password = 'Fictif-Long-Test!9326'
    assert admin.post('/api/admin/bootstrap',json={'secret':'test-bootstrap-only-0123456789','email':'admin@ucp.test','password':password}).status_code==200
    admin.headers['x-ucp-csrf']=admin.post('/api/login',json={'email':'admin@ucp.test','password':password}).json()['csrf']
    owner,_=client_for(pg,'intake-owner@ucp.test','requester')
    candidate,cid=client_for(pg,'intake-candidate@ucp.test','professional')
    fresh,fid=client_for(pg,'intake-fresh@ucp.test','professional')
    for client,uid,siren in [(candidate,cid,'123456782'),(fresh,fid,'123456790')]:
        assert client.post('/api/profile',json={'trade':'plomberie','town':'Toulouse','siren':siren}).status_code==200
        assert admin.post(f'/api/admin/professionals/{uid}/approve').status_code==200
    pid=owner.post('/api/projects',json={'title':'Chantier fictif en réception','description':'Une demande fictive de plomberie pour la réception des candidatures.','town':'Toulouse','trade':'plomberie'}).json()['id']
    aid=candidate.post(f'/api/projects/{pid}/apply').json()['id']
    return owner,candidate,fresh,pid,aid


def test_postgres_application_intake_lifecycle_and_visibility(pg):
    from test_project_intake import exercise_intake
    exercise_intake(pg,*project_intake_setup(pg))


def test_postgres_concurrent_application_intake_transition(pg):
    from test_project_intake import exercise_parallel_intake
    owner,candidate,_,pid,_=project_intake_setup(pg)
    exercise_parallel_intake(pg,owner,candidate,pid)


def test_postgres_pause_race_with_new_application(pg):
    from test_project_intake import exercise_apply_pause_race
    owner,_,fresh,pid,_=project_intake_setup(pg)
    exercise_apply_pause_race(pg,owner,fresh,pid)


def test_postgres_project_content_edit_is_versioned_and_serialized_with_application(pg):
    from test_project_edit import EDIT, exercise_concurrent_application, exercise_two_windows

    owner, _ = client_for(pg, 'owner-edit@ucp.test', 'requester')
    candidate, candidate_id = client_for(pg, 'candidate-edit@ucp.test', 'professional')
    assert candidate.post('/api/profile', json={'trade':'plomberie','town':'Toulouse','siren':'123456782'}).status_code == 200
    with pg.connect() as db:
        db.execute('UPDATE profiles SET approved=1 WHERE user_id=?', (candidate_id,))
    first = owner.post('/api/projects', json=EDIT)
    assert first.status_code == 201, first.text
    exercise_two_windows(pg, owner, first.json()['id'])
    second = owner.post('/api/projects', json=EDIT)
    assert second.status_code == 201, second.text
    exercise_concurrent_application(pg, owner, candidate, second.json()['id'])


def test_postgres_password_change_revokes_sessions_and_recovery(pg):
    from test_password_change import exercise_password_change
    exercise_password_change(pg)


def test_postgres_cancellation_lifecycle_and_visibility(pg):
    from test_project_cancellation import exercise_cancellation
    exercise_cancellation(pg,*project_intake_setup(pg))


def test_postgres_suspension_lifecycle_and_visibility(pg):
    from test_project_suspension import exercise_suspension
    exercise_suspension(*project_intake_setup(pg))
