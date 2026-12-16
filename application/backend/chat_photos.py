"""Private beta photos. Never expose a file URL or embed bytes in chat history."""
import base64
from PIL import Image
from fastapi import Depends
from features_v4 import Reason
from insurance_proof import image

SCHEMA="""
CREATE TABLE IF NOT EXISTS chat_photos(
 message_id BIGINT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
 photo BLOB NOT NULL, hidden INTEGER NOT NULL DEFAULT 0);
"""


def decorate(c,rows):
    items=[dict(r) for r in rows]
    for start in range(0,len(items),100):
        batch=items[start:start+100]
        query='SELECT message_id,hidden FROM chat_photos WHERE message_id IN ('+','.join('?' for _ in batch)+')'
        flags={r['message_id']:r['hidden'] for r in c.execute(query,[r['id'] for r in batch])}
        for item in batch:
            if item['id'] in flags:
                item['photo_state']='hidden' if flags[item['id']] else 'available'
    return items


def prepare(m,user,aid,data):
    if data is None:return None
    with m.authenticated_db(user) as c:
        m.check_conversation(c,aid,user['id'])
    try:
        return image(data)
    except (ValueError,OSError,SyntaxError,OverflowError,Image.DecompressionBombError):
        m.error(422,'Image illisible. Utilisez un JPEG ou PNG de 3 Mo et 12 mégapixels maximum.')




def hidden_ids(c,aid):
    return [r[0] for r in c.execute("""SELECT p.message_id FROM chat_photos p
        JOIN messages x ON x.id=p.message_id WHERE x.application_id=? AND p.hidden=1""",(aid,))]


def install(m):
    @m.app.get('/api/conversations/{aid}/photos')
    def gallery(aid:int,user=Depends(m.get_user)):
        with m.authenticated_db(user) as c:
            m.check_conversation(c,aid,user['id'])
            rows=c.execute("""SELECT x.id,x.sender_id,x.created_at,x.body FROM messages x
                JOIN chat_photos p ON p.message_id=x.id WHERE x.application_id=? AND p.hidden=0
                ORDER BY x.id DESC LIMIT 40""",(aid,))
            return {'items':[dict(row)|{'photo_state':'available'} for row in rows]}


    @m.app.post('/api/conversations/{aid}/messages/{mid}/photo')
    def view(aid:int,mid:int,user=Depends(m.get_user)):
        with m.authenticated_db(user) as c:
            m.check_conversation(c,aid,user['id'])
            row=c.execute("""SELECT p.photo FROM chat_photos p JOIN messages x ON x.id=p.message_id
                WHERE x.application_id=? AND p.message_id=? AND p.hidden=0""",(aid,mid)).fetchone()
            if not row:m.error(404,'Cette photo est indisponible.')
            return {'image':base64.b64encode(row['photo']).decode()}

    def reported(c,user,rid,mid,action):
        row=c.execute("""SELECT p.hidden FROM reports r JOIN chat_photos p ON p.message_id=r.target_id
            WHERE r.id=? AND r.kind='message' AND r.target_id=? AND r.status='open'
            AND EXISTS(SELECT 1 FROM admin_decisions d WHERE d.actor_id=? AND d.kind='review_report'
                       AND d.target_id=r.id)""",(rid,mid,user['id'])).fetchone()
        if not row:m.error(403,'Examinez le signalement ouvert pour ce message.')
        if row['hidden']:m.error(409,'Photo déjà masquée.')
        if action=='hide' and not c.execute("""SELECT 1 FROM audit WHERE actor_id=? AND action='view_report_photo'
                AND target_type='report' AND target_id=?""",(user['id'],rid)).fetchone():
            m.error(409,'Consultez la photo avant de la masquer.')
        c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                  (user['id'],action+'_report_photo','report',rid,m.now()))

    @m.app.post('/api/v4/admin/reports/{rid}/messages/{mid}/photo')
    def review(rid:int,mid:int,user=Depends(m.require('admin'))):
        with m.authenticated_db(user,write=True) as c:
            reported(c,user,rid,mid,'view')
            photo=c.execute('SELECT photo FROM chat_photos WHERE message_id=?',(mid,)).fetchone()[0]
            return {'image':base64.b64encode(photo).decode()}

    @m.app.post('/api/v4/admin/reports/{rid}/messages/{mid}/hide')
    def hide(rid:int,mid:int,body:Reason,user=Depends(m.require('admin'))):
        with m.authenticated_db(user,write=True) as c:
            reported(c,user,rid,mid,'hide')
            c.execute('UPDATE chat_photos SET hidden=1 WHERE message_id=?',(mid,))
            c.execute('INSERT INTO admin_decisions(actor_id,kind,target_id,reason,created_at) VALUES(?,?,?,?,?)',
                      (user['id'],'hide_report_photo',rid,body.reason,m.now()))
            return {'ok':True}
