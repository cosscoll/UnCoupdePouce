"""Opt-in session-scoped, payload-free Web Push. Delivery never blocks a database write."""
import base64
import hashlib
import json
import os
import re
import secrets
import ssl
import time
from contextvars import ContextVar
from datetime import datetime, timezone
from http.client import HTTPSConnection

import certifi
from fastapi import Depends
from pydantic import BaseModel, ConfigDict, Field
from starlette.background import BackgroundTask

import notification_signal

pending=ContextVar('ucp_pending_notices',default=None)
ROUTES={
    'fcm.googleapis.com':r'/(?:fcm/send|wp)/[A-Za-z0-9_:\-]{15,1800}',
    'updates.push.services.mozilla.com':r'/wpush/v[12]/[A-Za-z0-9_\-=]{15,1800}',
    'web.push.apple.com':r'/[A-Za-z0-9_\-=]{15,1800}',
}


def encode(raw):
    return base64.urlsafe_b64encode(raw).decode().rstrip('=')


def decode(value):
    return base64.urlsafe_b64decode(value+'='*(-len(value)%4))


def route(endpoint):
    for host,path in ROUTES.items():
        prefix='https://'+host
        if endpoint.startswith(prefix) and re.fullmatch(path,endpoint[len(prefix):]):
            return host,endpoint[len(prefix):]
    raise ValueError('Service non compatible')


class Sender:
    def __init__(self,seed):
        from cryptography.hazmat.primitives.asymmetric import ec
        from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
        if len(seed)!=32:raise ValueError()
        self.key=ec.derive_private_key(int.from_bytes(seed,'big'),ec.SECP256R1())
        self.public=encode(self.key.public_key().public_bytes(Encoding.X962,PublicFormat.UncompressedPoint))
        self.box=AESGCM(hashlib.sha256(b'UCP-push-storage-v1'+seed).digest())

    def seal(self,endpoint,sid):
        nonce=secrets.token_bytes(12)
        return encode(nonce+self.box.encrypt(nonce,endpoint.encode(),sid.encode()))

    def unseal(self,record):
        raw=decode(record['sealed'])
        return self.box.decrypt(raw[:12],raw[12:],record['sid'].encode()).decode()

    def authorization(self,host):
        from cryptography.hazmat.primitives.asymmetric import ec,utils
        from cryptography.hazmat.primitives import hashes
        claims=dict(aud='https://'+host,exp=int(time.time())+3600,sub='https://ucp-preproduction.vercel.app/')
        head=encode(b'{"typ":"JWT","alg":"ES256"}')+'.'+encode(json.dumps(claims).encode())
        r,s=utils.decode_dss_signature(self.key.sign(head.encode(),ec.ECDSA(hashes.SHA256())))
        return 'vapid t='+head+'.'+encode(r.to_bytes(32,'big')+s.to_bytes(32,'big'))+', k='+self.public

    def send(self,record):
        host,path=route(self.unseal(record))
        conn=HTTPSConnection(host,timeout=4,context=ssl.create_default_context(cafile=certifi.where()))
        try:
            conn.request('POST',path,body=b'',headers={'Authorization':self.authorization(host),
                         'TTL':'300','Urgency':'normal','Topic':'ucp-inbox'})
            return conn.getresponse().status
        finally:
            conn.close()


def configured():
    key=os.environ.get('UCP_WEB_PUSH_SECRET','')
    if not key:return None
    try:return Sender(decode(key))
    except (ImportError,ValueError,TypeError):return None


def collect(recipient,nid):
    batch=pending.get()
    if batch is not None:batch.setdefault(recipient,[]).append(nid)


class Registration(BaseModel):
    model_config=ConfigDict(extra='forbid')
    endpoint:str=Field(min_length=30,max_length=2048)
    key:str=Field(max_length=100)


def status(c,user,sender):
    row=c.execute('SELECT last_status FROM push_devices WHERE sid=?',(user['session_token_hash'],)).fetchone()
    count=c.execute('''SELECT COUNT(*) FROM push_devices d JOIN sessions s ON s.token_hash=d.sid
                       WHERE s.user_id=? AND s.expires>?''',(user['id'],int(time.time()))).fetchone()[0]
    history=[dict(r) for r in c.execute('''SELECT outcome,kind,created_at FROM push_history
                WHERE sid=? ORDER BY created_at DESC,token DESC LIMIT 10''',(user['session_token_hash'],))]
    return dict(history=history,public_key=sender.public if sender else None,enabled=bool(row),devices=count,
                delivery=row['last_status'] if row else None)


def attempt(m,sender,record,kind='notice'):
    args=(record['sid'],record['sealed'])
    with m.connect() as c:
        active=c.execute("""SELECT 1 FROM push_devices d JOIN sessions s ON s.token_hash=d.sid
            JOIN users u ON u.id=s.user_id WHERE d.sid=? AND d.sealed=? AND s.expires>? AND u.suspended=0""",
            (*args,int(time.time()))).fetchone()
        if not active:return False
    try:code=sender.send(record)
    except Exception:code=0
    delivered=200<=code<300
    reason=('accepted' if delivered else 'expired' if code in (404,410) else 'limited' if code==429
            else 'authorization' if code in (401,403) else 'network' if not code else 'temporary' if code>=500 else 'rejected')
    with m.connect() as c:
        c.execute('BEGIN IMMEDIATE')
        try:
            if not c.execute('SELECT 1 FROM push_devices WHERE sid=? AND sealed=?',args).fetchone():return delivered
            if reason=='expired':
                c.execute('DELETE FROM push_devices WHERE sid=? AND sealed=?',args)
            else:
                c.execute('UPDATE push_devices SET last_status=? WHERE sid=? AND sealed=?',
                          ('accepted' if delivered else 'failed',*args))
            sid=record['sid']
            c.execute('INSERT INTO push_history(token,sid,kind,outcome,created_at) VALUES(?,?,?,?,?)',
                      (secrets.token_hex(16),sid,kind,reason,datetime.now(timezone.utc).isoformat()))
            c.execute("""DELETE FROM push_history WHERE sid=? AND token NOT IN
                (SELECT token FROM push_history WHERE sid=? ORDER BY created_at DESC,token DESC LIMIT 10)""",(sid,sid))
            c.commit()
        finally:
            if c.in_transaction:c.rollback()
    return delivered


def recipients(m,uid,ids):
    with m.connect() as c:
        devices=c.execute('''SELECT d.* FROM push_devices d JOIN sessions s ON s.token_hash=d.sid
                    JOIN users u ON u.id=s.user_id WHERE s.user_id=? AND s.expires>? AND u.suspended=0
                    ORDER BY d.enabled_at DESC LIMIT 5''',(uid,int(time.time()))).fetchall()
        if not devices:return []
        pref=notification_signal.preferences(c,uid)
        if notification_signal.quiet(pref,datetime.now(timezone.utc)):return []
        events={e for k in pref['topics'] for e in m.NOTICE_TOPICS[k]}
        if not events:return []
        ids=ids[-200:]
        markers=','.join('?' for _ in ids)
        rows=c.execute(f'''SELECT id,event_type,created_at FROM notifications WHERE recipient_id=?
                AND read_at IS NULL AND id IN ({markers})''',(uid,*ids))
        last=max((r['id'] for r in rows if r['event_type'] in events and not notification_signal.quiet(
            pref,datetime.fromisoformat(r['created_at']))),default=0)
        return [r for r in devices if last>r['since_id']]


def published(pid,radius_only=False):
    batch=pending.get()
    if batch is not None:batch.setdefault('missions',[]).append((pid,radius_only))


def matching_devices(m,uid,pid,radius_only):
    from saved_searches import alert_feed
    with m.connect() as c:
        c.execute('BEGIN IMMEDIATE')
        try:
            pref=notification_signal.preferences(c,uid)
            if 'projects' not in pref['topics'] or notification_signal.quiet(pref,datetime.now(timezone.utc)):return []
            devices=c.execute("""SELECT d.* FROM push_devices d JOIN sessions s ON s.token_hash=d.sid
                JOIN users u ON u.id=s.user_id WHERE s.user_id=? AND s.expires>? AND u.suspended=0
                AND u.role='professional' LIMIT 5""",(uid,int(time.time()))).fetchall()
            if not devices:return []
            feed=alert_feed(m,c,{'id':uid,'role':'professional'},project_id=pid,radius_only=radius_only)
            if not feed.get('search_alerts',{}).get('total'):return []
            claimed=[d for d in devices if c.execute(
                'INSERT OR IGNORE INTO push_project_receipts(sid,project_id) VALUES(?,?)',(d['sid'],pid)).rowcount]
            c.commit()
            return claimed
        finally:
            if c.in_transaction:c.rollback()


def dispatch(m,sender,batch):
    deadline=time.monotonic()+22
    missions=batch.pop('missions',[])
    for uid,ids in batch.items():
        try:
            for record in recipients(m,uid,ids):
                if time.monotonic()>=deadline:return
                attempt(m,sender,record)
        except Exception:
            # Delivery is best effort. Never log private endpoint paths.
            continue


    for pid,radius_only in missions:
        try:
            with m.connect() as c:
                owners=c.execute("""SELECT DISTINCT s.user_id AS uid FROM push_devices d
                    JOIN sessions s ON d.sid=s.token_hash JOIN saved_searches r ON r.owner_id=s.user_id
                    JOIN search_alerts a ON a.search_id=r.id WHERE a.since_id<? AND s.expires>?""",
                    (pid,int(time.time()))).fetchall()
            for row in owners:
                if time.monotonic()>=deadline:return
                for device in matching_devices(m,row['uid'],pid,radius_only):
                    if time.monotonic()>=deadline:return
                    attempt(m,sender,device,"mission")
        except Exception:
            continue


def install(m):
    sender=configured()
    with m.connect() as c:
        c.executescript('''CREATE TABLE IF NOT EXISTS push_devices(
          sid TEXT PRIMARY KEY REFERENCES sessions(token_hash) ON DELETE CASCADE,
          fingerprint TEXT NOT NULL UNIQUE,sealed TEXT NOT NULL,enabled_at BIGINT NOT NULL,
          since_id BIGINT NOT NULL,last_status TEXT NOT NULL,test_after BIGINT NOT NULL DEFAULT 0);
          CREATE TABLE IF NOT EXISTS push_history(
            token TEXT PRIMARY KEY,sid TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
            kind TEXT NOT NULL,outcome TEXT NOT NULL,created_at TEXT NOT NULL);
          CREATE INDEX IF NOT EXISTS idx_push_history ON push_history(sid,created_at DESC);
          CREATE TABLE IF NOT EXISTS push_project_receipts(
            sid TEXT NOT NULL REFERENCES push_devices(sid) ON DELETE CASCADE,
            project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            PRIMARY KEY(sid,project_id));''')

    if sender:
        @m.app.middleware('http')
        async def deliver(request,call_next):
            if request.method not in ('POST','PATCH','DELETE','PUT'):return await call_next(request)
            batch={};token=pending.set(batch)
            try:response=await call_next(request)
            finally:pending.reset(token)
            if batch and response.status_code<400:
                previous=response.background
                async def after():
                    if previous:await previous()
                    await m.run_in_threadpool(dispatch,m,sender,batch)
                response.background=BackgroundTask(after)
            return response

    @m.app.get('/api/account/push-device')
    def info(user=Depends(m.get_user)):
        with m.authenticated_db(user) as c:return status(c,user,sender)

    @m.app.put('/api/account/push-device')
    def opt_in(body:Registration,user=Depends(m.get_user)):
        if not sender:m.error(503,'Envoi en arrière-plan indisponible.')
        if body.key!=sender.public:m.error(409,'Clé modifiée, rechargez la page.')
        try:route(body.endpoint)
        except ValueError:m.error(422,'Service de notification non compatible.')
        sid=user['session_token_hash'];fingerprint=hashlib.sha256(body.endpoint.encode()).hexdigest()
        with m.authenticated_db(user,write=True) as c:
            existing=c.execute('SELECT sid FROM push_devices WHERE fingerprint=?',(fingerprint,)).fetchone()
            if existing and existing['sid']!=sid:m.error(409,'Cet abonnement appartient à une autre session. Réinitialisez-le sur cet appareil.')
            if existing:return status(c,user,sender)
            state=status(c,user,sender)
            if not state['enabled'] and state['devices']>=5:m.error(409,'Cinq appareils sont déjà actifs. Retirez un appareil.')
            last=c.execute('SELECT COALESCE(MAX(id),0) FROM notifications WHERE recipient_id=?',(user['id'],)).fetchone()[0]
            c.execute("""INSERT INTO push_devices(sid,fingerprint,sealed,enabled_at,since_id,last_status)
                 VALUES(?,?,?,?,?,'new') ON CONFLICT(sid) DO UPDATE SET fingerprint=excluded.fingerprint,
                 sealed=excluded.sealed,enabled_at=excluded.enabled_at,since_id=excluded.since_id,last_status='new'""",
                 (sid,fingerprint,sender.seal(body.endpoint,sid),int(time.time()),last))
            return status(c,user,sender)

    @m.app.delete('/api/account/push-device')
    def opt_out(everywhere:bool=False,user=Depends(m.get_user)):
        with m.authenticated_db(user,write=True) as c:
            if everywhere:c.execute('DELETE FROM push_devices WHERE sid IN (SELECT token_hash FROM sessions WHERE user_id=?)',(user['id'],))
            else:c.execute('DELETE FROM push_devices WHERE sid=?',(user['session_token_hash'],))
            return status(c,user,sender)

    @m.app.delete('/api/account/push-device/history')
    def clear_history(user=Depends(m.get_user)):
        with m.authenticated_db(user,write=True) as c:
            c.execute('DELETE FROM push_history WHERE sid=?',(user['session_token_hash'],))
            return status(c,user,sender)

    @m.app.post('/api/account/push-device/test')
    def test_device(user=Depends(m.get_user)):
        if not sender:m.error(503,'Service indisponible.')
        with m.authenticated_db(user,write=True) as c:
            r=c.execute('SELECT * FROM push_devices WHERE sid=?',(user['session_token_hash'],)).fetchone()
            if not r:m.error(404,'Activez cet appareil.')
            if r['test_after']>int(time.time()):m.error(429,'Attendez une minute avant un nouveau test.')
            c.execute('UPDATE push_devices SET test_after=? WHERE sid=?',(int(time.time())+60,r['sid']))
        if not attempt(m,sender,r,"test"):m.error(503,'Test non accepté. Vérifiez la connexion ou réactivez cet appareil.')
        return {'accepted':True}
