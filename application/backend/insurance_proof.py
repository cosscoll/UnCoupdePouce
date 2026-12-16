"""One private, fictional insurance sample per declared establishment."""
import base64
import binascii
import io
import secrets
from typing import Literal
from fastapi import Depends
from pydantic import BaseModel, Field, StrictBool
from PIL import Image, ImageOps
import trade_registry

SCHEMA="""
CREATE TABLE IF NOT EXISTS insurance_proofs(
 owner_id BIGINT PRIMARY KEY REFERENCES trade_declarations(owner_id) ON DELETE CASCADE,
 revision TEXT NOT NULL UNIQUE, photo BLOB NOT NULL, submitted TEXT NOT NULL,
 share INTEGER NOT NULL, state TEXT NOT NULL, decided TEXT, reason TEXT);
CREATE TABLE IF NOT EXISTS proof_openings(
 owner_id BIGINT NOT NULL REFERENCES insurance_proofs(owner_id) ON DELETE CASCADE,
 actor_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 revision TEXT NOT NULL, PRIMARY KEY(owner_id,actor_id));
"""
class Revision(BaseModel):
    revision:str=Field(pattern='^[0-9a-f]{32}$')

class Upload(BaseModel):
    declaration:str=Field(pattern='^[0-9a-f]{32}$')
    revision:str=Field(default='',pattern='^([0-9a-f]{32})?$')
    image:str=Field(min_length=8,max_length=4000000)
    fictional:StrictBool
    share:StrictBool

class Decision(Revision):
    result:Literal['accepted','unreadable','identity','date','other']


def image(value):
    data=base64.b64decode(value,validate=True)
    with Image.open(io.BytesIO(data),formats=['JPEG','PNG']) as im:
        if im.width*im.height>12000000 or getattr(im,'n_frames',1)!=1:
            raise ValueError()
        clean=ImageOps.exif_transpose(im).convert('RGB')
        clean.thumbnail((2000,2000))
        out=io.BytesIO()
        clean.save(out,'JPEG',quality=88)
        return out.getvalue()


def info(c,uid):
    row=c.execute('SELECT revision,submitted,state,decided,reason,share FROM insurance_proofs WHERE owner_id=?',(uid,)).fetchone()
    return dict(row) if row else None


def permitted(d):
    return bool(d and d['insurance_state'] in ('soon','declared') and not d['correction'])


def candidate(c,uid):
    proof=info(c,uid)
    if proof and proof['state']=='accepted' and proof['share']:
        d=trade_registry.describe(trade_registry.lookup(c,uid))
        if permitted(d):
            return proof['decided']
    return None


def install(m):
    def audit(c,user,event,uid):
        c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                  (user['id'],event,'insurance_sample',uid,m.now()))

    def current(c,uid,revision):
        proof=info(c,uid)
        if not proof or proof['revision']!=revision:
            m.error(409,'Le justificatif a changé. Actualisez le dossier.')
        return proof

    @m.app.get('/api/insurance')
    def own(user=Depends(m.require('professional'))):
        with m.authenticated_db(user) as c:
            uid=user['id']
            d=trade_registry.describe(trade_registry.lookup(c,uid))
            return {'proof':info(c,uid),'declaration':d,'eligible':permitted(d)}

    @m.app.post('/api/insurance')
    def submit(body:Upload,user=Depends(m.require('professional'))):
        if not body.fictional:m.error(422,'Utilisez uniquement une attestation fictive.')
        try:
            photo=image(body.image)
        except (ValueError,OSError,binascii.Error,Image.DecompressionBombError,SyntaxError,OverflowError):
            m.error(422,'Utilisez une image JPEG ou PNG lisible, de 3 Mo et 12 mégapixels maximum.')
        uid=user['id']
        with m.authenticated_db(user,write=True) as c:
            d=trade_registry.describe(trade_registry.lookup(c,uid))
            previous=info(c,uid)
            if not permitted(d) or d['revision']!=body.declaration or (previous['revision'] if previous else '')!=body.revision:
                m.error(409,'Vérifiez votre déclaration et actualisez le dossier.')
            c.execute('DELETE FROM insurance_proofs WHERE owner_id=?',(uid,))
            c.execute("""INSERT INTO insurance_proofs(owner_id,revision,photo,submitted,share,state)
                         VALUES(?,?,?,?,?,'pending')""",(uid,secrets.token_hex(16),photo,m.now(),int(body.share)))
            audit(c,user,'proof_submitted',uid)
            return {'ok':True}

    @m.app.post('/api/insurance/preview')
    def preview(body:Revision,user=Depends(m.require('professional'))):
        with m.authenticated_db(user) as c:
            current(c,user['id'],body.revision)
            photo=c.execute('SELECT photo FROM insurance_proofs WHERE owner_id=?',(user['id'],)).fetchone()[0]
            return {'image':base64.b64encode(photo).decode()}

    @m.app.post('/api/insurance/remove')
    def remove(body:Revision,user=Depends(m.require('professional'))):
        with m.authenticated_db(user,write=True) as c:
            current(c,user['id'],body.revision)
            c.execute('DELETE FROM insurance_proofs WHERE owner_id=?',(user['id'],))
            audit(c,user,'proof_removed',user['id'])
            return {'ok':True}

    @m.app.post('/api/admin/insurance/{uid}/open')
    def examine(uid:int,body:Revision,user=Depends(m.require('admin'))):
        with m.authenticated_db(user,write=True) as c:
            proof=current(c,uid,body.revision)
            d=trade_registry.describe(trade_registry.lookup(c,uid))
            if not permitted(d) or proof['state']!='pending':
                m.error(409,'Ce document ne peut plus être examiné.')
            photo=c.execute('SELECT photo FROM insurance_proofs WHERE owner_id=?',(uid,)).fetchone()[0]
            c.execute("""INSERT INTO proof_openings(owner_id,actor_id,revision) VALUES(?,?,?)
                ON CONFLICT(owner_id,actor_id) DO UPDATE SET revision=excluded.revision""",(uid,user['id'],body.revision))
            audit(c,user,'proof_opened',uid)
            return {'image':base64.b64encode(photo).decode(),'siret':d['siret'],'until':d['insurance_until']}

    @m.app.post('/api/admin/insurance/{uid}/decide')
    def decide(uid:int,body:Decision,user=Depends(m.require('admin'))):
        with m.authenticated_db(user,write=True) as c:
            proof=current(c,uid,body.revision)
            if proof['state']!='pending' or not permitted(trade_registry.describe(trade_registry.lookup(c,uid))):
                m.error(409,'Ce document ne peut plus être examiné.')
            if not c.execute('SELECT 1 FROM proof_openings WHERE owner_id=? AND actor_id=? AND revision=?',
                             (uid,user['id'],body.revision)).fetchone():
                m.error(409,'Consultez la pièce avant de statuer.')
            accepted=body.result=='accepted'
            state='accepted' if accepted else 'rejected'
            c.execute('UPDATE insurance_proofs SET state=?,reason=?,decided=?,revision=? WHERE owner_id=?',
                      (state,None if accepted else body.result,m.now(),secrets.token_hex(16),uid))
            audit(c,user,'proof_'+state,uid)
            m.queue_notice(c,uid,'proof_'+state,uid)
            return {'ok':True}
