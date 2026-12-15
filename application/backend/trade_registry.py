"""Private, explicitly requested SIRET consultations for the UCP beta.

The result never confers approval, a subscription or a professional credential.
API contract: https://recherche-entreprises.api.gouv.fr/openapi.json
"""
from datetime import datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from email.utils import parsedate_to_datetime
from http.client import HTTPSConnection, HTTPException
import json
import re
import secrets
import ssl
import time
from typing import Literal
from urllib.parse import urlencode

import certifi
from fastapi import Depends
from pydantic import BaseModel, Field, StrictBool

HOST = 'recherche-entreprises.api.gouv.fr'
MAX_BYTES = 256 * 1024
FRESH_SECONDS = 30 * 86400

class Check(BaseModel):
    siret: str = Field(pattern=r'^[0-9]{14}$')
    consent: StrictBool

class Correction(BaseModel):
    revision: str = Field(pattern=r'^[a-f0-9]{32}$')
    reason: Literal['siret', 'insurance', 'both', 'clear']


def classify(data, siret):
    """Match only the exact establishment and its parent. Discard all other data."""
    if not isinstance(data, dict) or not isinstance(data.get('results'), list):
        return 'unavailable'
    results = data['results']
    if not results:
        return 'not_found' if data.get('total_results') == 0 else 'inconclusive'
    if len(results) != 1 or not isinstance(results[0], dict):
        return 'inconclusive'
    company = results[0]
    if company.get('siren') != siret[:9]:
        return 'inconclusive'
    matches = company.get('matching_etablissements') or []
    if not isinstance(matches, list):
        return 'inconclusive'
    exact = [e for e in [*matches, company.get('siege')]
             if isinstance(e, dict) and e.get('siret') == siret]
    if not exact:
        return 'inconclusive'
    if company.get('statut_diffusion') != 'O' or any(
            e.get('statut_diffusion_etablissement') != 'O' for e in exact):
        return 'restricted'
    company_state = company.get('etat_administratif')
    states = [e.get('etat_administratif') for e in exact]
    if any(v != states[0] for v in states) or states[0] not in ('A','F'):
        return 'inconclusive'
    if company_state == 'C':
        return 'ceased'
    if company_state != 'A':
        return 'inconclusive'
    return 'active' if states[0] == 'A' else 'closed'


def retry_delay(value):
    try:
        delay = int(value) if value.isdigit() else int(parsedate_to_datetime(value).timestamp()-time.time())+1
        return min(86400, max(60, delay))
    except (ValueError, TypeError, AttributeError, OverflowError):
        return 60


def fetch(siret):
    if not re.fullmatch(r'[0-9]{14}', siret):
        return 'inconclusive', 0
    query = urlencode({'q':siret, 'minimal':'true', 'include':'siege,matching_etablissements'})
    conn = HTTPSConnection(HOST, timeout=5, context=ssl.create_default_context(cafile=certifi.where()))
    try:
        conn.request('GET', '/search?'+query, headers={
            'User-Agent':'UnCoupDePouce-PrivateBeta/1.0', 'Accept':'application/json'})
        response = conn.getresponse()
        if response.status == 429:
            return 'unavailable', retry_delay(response.getheader('Retry-After',''))
        if response.status != 200:
            return 'unavailable', 0
        raw = response.read(MAX_BYTES+1)
        if len(raw) > MAX_BYTES:
            return 'unavailable', 0
        return classify(json.loads(raw), siret), 0
    except (OSError, HTTPException, ValueError, RecursionError):
        return 'unavailable', 0
    finally:
        conn.close()


def setup(m):
    with m.connect() as c:
        c.executescript("""
        CREATE TABLE IF NOT EXISTS registry_checks(
            owner_id BIGINT PRIMARY KEY REFERENCES trade_declarations(owner_id) ON DELETE CASCADE,
            revision TEXT NOT NULL, result TEXT, checked BIGINT, last_failure BIGINT,
            request_id TEXT, correction TEXT, requested TEXT);
        CREATE TABLE IF NOT EXISTS registry_limits(
            scope TEXT PRIMARY KEY, until_ms BIGINT NOT NULL);
        """)
        for row in c.execute("""SELECT d.owner_id FROM trade_declarations d
                LEFT JOIN registry_checks r ON r.owner_id=d.owner_id WHERE r.owner_id IS NULL""").fetchall():
            renew(c,row['owner_id'])


def renew(c, uid):
    c.execute("""INSERT INTO registry_checks(owner_id,revision) VALUES(?,?)
                 ON CONFLICT(owner_id) DO NOTHING""",(uid,secrets.token_hex(16)))


def lookup(c, uid):
    return c.execute("""SELECT d.siret,d.insurance_until,d.submitted,r.revision,r.result,
        r.checked,r.last_failure,r.correction,r.requested FROM trade_declarations d
        JOIN profiles p ON p.user_id=d.owner_id JOIN registry_checks r ON r.owner_id=d.owner_id
        WHERE d.owner_id=? AND substr(d.siret,1,9)=p.siren""",(uid,)).fetchone()


def describe(row):
    if not row:
        return None
    d = dict(row)
    try:
        day = datetime.now(ZoneInfo("Europe/Paris")).date()
    except ZoneInfoNotFoundError:
        day = datetime.now(timezone.utc).date()
    if not d['insurance_until']:
        d['insurance_state']='missing'
    else:
        days = (datetime.fromisoformat(d['insurance_until']).date() - day).days
        d['insurance_state']='expired' if days < 0 else 'soon' if days <= 30 else 'declared'
    d['stale']=bool(d['checked'] and d['checked']+FRESH_SECONDS <= time.time())
    return d


def reserve(c, uid, m):
    now = int(time.time()*1000)
    for scope,delay in [('global',500),('user:'+str(uid),60000)]:
        row=c.execute('SELECT until_ms FROM registry_limits WHERE scope=?',(scope,)).fetchone()
        if row and row[0]>now:
            wait=(row[0]-now+999)//1000
            m.error(429,f'Nouvelle consultation possible dans {wait} s.')
        c.execute("""INSERT INTO registry_limits(scope,until_ms) VALUES(?,?)
            ON CONFLICT(scope) DO UPDATE SET until_ms=excluded.until_ms""",(scope,now+delay))


def install(m):

    @m.app.post('/api/trade-declaration/check')
    def check(body:Check,user=Depends(m.require('professional'))):
        if not body.consent:
            m.error(422,'Confirmez l’envoi du SIRET au service public.')
        uid=user['id']
        request_id=secrets.token_hex(16)
        with m.authenticated_db(user,write=True) as c:
            row=lookup(c,uid)
            if not row or body.siret!=row['siret']:
                m.error(409,'Enregistrez votre déclaration avant la consultation.')
            reserve(c,uid,m)
            c.execute('UPDATE registry_checks SET request_id=? WHERE owner_id=?',(request_id,uid))
        # Never hold the write lock while waiting for the external service.
        result,delay=fetch(body.siret)
        stamp=int(time.time())
        with m.authenticated_db(user,write=True) as c:
            if delay:
                c.execute("""UPDATE registry_limits SET until_ms=? WHERE scope='global' AND until_ms<?""",
                          ((stamp+delay+1)*1000,(stamp+delay+1)*1000))
            if result=='unavailable':
                update=c.execute("""UPDATE registry_checks SET last_failure=?,request_id=NULL,revision=?
                      WHERE owner_id=? AND request_id=?""",(stamp,secrets.token_hex(16),uid,request_id))
            else:
                update=c.execute("""UPDATE registry_checks SET result=?,checked=?,last_failure=NULL,
                      request_id=NULL,revision=? WHERE owner_id=? AND request_id=?""",
                      (result,stamp,secrets.token_hex(16),uid,request_id))
            if update.rowcount!=1:
                m.error(409,'Déclaration modifiée. Actualisez le profil.')
            c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                      (uid,'registry_'+result,'user',uid,m.now()))
            return {'declaration':describe(lookup(c,uid)),'retry_after':max(60,delay)}

    @m.app.post('/api/admin/professionals/{uid}/declaration')
    def request_correction(uid:int,body:Correction,user=Depends(m.require('admin'))):
        with m.authenticated_db(user,write=True) as c:
            row=lookup(c,uid)
            reason=None if body.reason=='clear' else body.reason
            if not row or body.revision!=row['revision'] or reason==row['correction']:
                m.error(409,'Ce dossier a changé ou la demande existe déjà. Actualisez la liste.')
            stamp=m.now()
            c.execute('UPDATE registry_checks SET correction=?,requested=?,revision=? WHERE owner_id=?',
                      (reason,stamp if reason else None,secrets.token_hex(16),uid))
            event='declaration_'+body.reason
            m.queue_notice(c,uid,event,uid)
            c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                      (user['id'],event,'user',uid,stamp))
            return {'ok':True}
