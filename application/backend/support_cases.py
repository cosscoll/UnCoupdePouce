"""Private, authenticated support cases. No external mail or response-time promise."""
from typing import Literal
from fastapi import Depends,Query
from pydantic import BaseModel,Field,field_validator,StrictInt
from features_v4 import Reason

Category=Literal['account','profile','project','application','messaging','enterprise','subscription','other']
CATEGORIES={'account':'Mon compte','profile':'Mon profil professionnel','project':'Un projet',
            'application':'Une candidature','messaging':'La messagerie','enterprise':'Mon entreprise',
            'subscription':'Un abonnement de test','other':'Autre demande'}
class SupportRequest(BaseModel):
    subject:str=Field(min_length=5,max_length=120)
    category:Category
    body:str=Field(min_length=10,max_length=2000)
    @field_validator('subject','body')
    @classmethod
    def meaningful(cls,value,info):
        value=value.strip()
        if len(value)<(5 if info.field_name=='subject' else 10):raise ValueError('Précisez votre demande')
        return value


class FollowUp(BaseModel):
    revision:StrictInt=Field(ge=0)
    message:str=Field(min_length=10,max_length=2000)

    @field_validator('message')
    @classmethod
    def meaningful(cls,value):
        if len(value.strip())<10:raise ValueError('Précisez votre réponse')
        return value.strip()


class SupportAnswer(Reason):
    revision:StrictInt=Field(default=0,ge=0)


Status=Literal['open','resolved','waiting','action','reopened','all']


def history(c,ticket):
    return [dict(r) for r in c.execute('''SELECT revision,kind,message,created_at FROM support_entries
        WHERE ticket_id=? ORDER BY revision''',(ticket,)).fetchall()]


def install(m):
    app,error=m.app,m.error
    with m.connect() as c:
        c.executescript('''CREATE TABLE IF NOT EXISTS support_tickets(
          id INTEGER PRIMARY KEY,owner_id INTEGER NOT NULL REFERENCES users(id),
          subject TEXT NOT NULL,category TEXT NOT NULL,body TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved')),
          response TEXT,created_at TEXT NOT NULL,resolved_at TEXT);
          CREATE INDEX IF NOT EXISTS idx_support_owner ON support_tickets(owner_id,id);
          CREATE INDEX IF NOT EXISTS idx_support_status ON support_tickets(status,id);
          CREATE TABLE IF NOT EXISTS support_entries(
            ticket_id BIGINT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
            revision BIGINT NOT NULL, kind TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL,
            notice_id BIGINT UNIQUE REFERENCES notifications(id) ON DELETE SET NULL,
            PRIMARY KEY(ticket_id,revision));
          CREATE TABLE IF NOT EXISTS support_reviews(
            ticket_id BIGINT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
            actor_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            revision BIGINT NOT NULL, PRIMARY KEY(ticket_id,actor_id));''')
    def audit(c,user,action,id):
        c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                  (user['id'],action,'support',id,m.now()))
    def decision(c,user,kind,id,reason):
        c.execute('INSERT INTO admin_decisions(actor_id,kind,target_id,reason,created_at) VALUES(?,?,?,?,?)',
                  (user['id'],kind,id,reason,m.now()))
    def page(rows):
        items=[dict(r) for r in rows[:50]]
        tracking={}
        for item in items:
            tracking[item['id']]={k:item.pop(k) for k in ('revision','latest','updated_at','reopened')}
        return {'tracking':tracking,'items':items,'next_before_id':items[-1]['id'] if len(rows)>50 else None,'categories':CATEGORIES}

    @app.post('/api/v4/support',status_code=201)
    def create(body:SupportRequest,user=Depends(m.get_user)):
        with m.authenticated_db(user,write=True) as c:
            if c.execute("SELECT 1 FROM support_tickets WHERE owner_id=? AND category=? AND subject=? AND body=? AND status='open'",
                         (user['id'],body.category,body.subject,body.body)).fetchone():error(409,'Cette demande est déjà ouverte dans Assistance')
            cur=c.execute('INSERT INTO support_tickets(owner_id,category,subject,body,created_at) VALUES(?,?,?,?,?)',
                          (user['id'],body.category,body.subject,body.body,m.now()))
            audit(c,user,'support_created',cur.lastrowid);c.execute('COMMIT')
            return {'id':cur.lastrowid,'status':'open'}

    current_entry=""" FROM support_tickets t LEFT JOIN support_entries e ON e.ticket_id=t.id
        AND e.revision=(SELECT MAX(x.revision) FROM support_entries x WHERE x.ticket_id=t.id) """
    reopened="EXISTS(SELECT 1 FROM support_entries r WHERE r.ticket_id=t.id AND r.kind='reopen')"

    def overview(c,owner):
        # Counts stay global to the current account, independent of filters or pagination.
        scope=current_entry+" WHERE t.status='open'"
        params=()
        if owner is not None:
            scope+=" AND t.owner_id=?"
            params=(owner,)
        counts=c.execute("""SELECT COUNT(*) AS total,
            COUNT(CASE WHEN e.kind='question' THEN 1 END) AS waiting,
            COUNT(CASE WHEN """+reopened+" THEN 1 END) AS reopened "+scope,params).fetchone()
        oldest=c.execute("""SELECT t.id,COALESCE(e.created_at,t.created_at) AS since """+scope+"""
            AND (e.kind IS NULL OR e.kind!='question') ORDER BY since,t.id LIMIT 1""",params).fetchone()
        return dict(counts)|{'action':counts['total']-counts['waiting'],'oldest':dict(oldest) if oldest else None}

    def ticket_page(c,columns,criteria,before_id,status):
        where=[]
        params=[]
        for column,value in criteria:
            if value is not None:
                where.append('t.'+column+'=?')
                params.append(value)
        if before_id is not None:
            where.append('t.id<?')
            params.append(before_id)
        if status!='all':
            where.append("t.status='resolved'" if status=='resolved' else "t.status='open'")
        if status=='waiting':
            where.append("e.kind='question'")
        if status=='action':
            where.append("(e.kind IS NULL OR e.kind!='question')")
        if status=='reopened':
            where.append(reopened)
        condition=' WHERE '+' AND '.join(where) if where else ''
        query="""SELECT """+columns+""",COALESCE(e.revision,0) AS revision,e.kind AS latest,
            COALESCE(e.created_at,t.resolved_at,t.created_at) AS updated_at,
            """+reopened+" AS reopened "+current_entry+condition+' ORDER BY t.id DESC LIMIT 51'
        return page(c.execute(query,params).fetchall())

    @app.get('/api/v4/support')
    def own(before_id:int|None=Query(default=None,gt=0,le=9223372036854775807),
            ticket_id:int|None=Query(default=None,gt=0,le=9223372036854775807),
            status:Status='all',category:Category|None=None,user=Depends(m.get_user)):
        with m.authenticated_db(user) as c:
            return ticket_page(c,'t.id,t.subject,t.category,t.body,t.status,t.response,t.created_at,t.resolved_at',
                               [('owner_id',user['id']),('category',category),('id',ticket_id)],before_id,status)|{'overview':overview(c,user['id'])}

    @app.get('/api/v4/admin/support')
    def queue(status:Status='open',before_id:int|None=Query(default=None,gt=0,le=9223372036854775807),
              ticket_id:int|None=Query(default=None,gt=0,le=9223372036854775807),
              category:Category|None=None,user=Depends(m.require('admin'))):
        with m.authenticated_db(user) as c:
            return ticket_page(c,'t.id,t.subject,t.category,t.status,t.created_at',
                               [('category',category),('id',ticket_id)],before_id,status)|{'overview':overview(c,None)}

    def append(c,id,revision,kind,message,stamp,notice=None):
        c.execute("""INSERT INTO support_entries(ticket_id,revision,kind,message,created_at,notice_id)
                     VALUES(?,?,?,?,?,?)""",(id,revision,kind,message,stamp,notice))

    @app.get('/api/v4/support/{id}/history')
    def thread(id:int,user=Depends(m.get_user)):
        with m.authenticated_db(user) as c:
            if not c.execute("SELECT id FROM support_tickets WHERE id=? AND owner_id=?",(id,user['id'])).fetchone():
                error(404,'Demande introuvable')
            return {'items':history(c,id)}

    @app.post('/api/v4/support/{id}/follow-up')
    def follow_up(id:int,body:FollowUp,user=Depends(m.get_user)):
        with m.authenticated_db(user,write=True) as c:
            ticket=c.execute("SELECT * FROM support_tickets WHERE id=? AND owner_id=?",(id,user['id'])).fetchone()
            if not ticket:error(404,'Demande introuvable')
            last=c.execute("SELECT kind,revision FROM support_entries WHERE ticket_id=? ORDER BY revision DESC LIMIT 1",(id,)).fetchone()
            rev=last['revision'] if last else 0
            if rev!=body.revision:error(409,'Le dossier a changé. Actualisez le suivi.')
            if ticket['status']=='resolved':
                kind='reopen'
                # Preserve the original reply to a case closed before threads existed.
                if not last and ticket['response']:
                    notice=c.execute("""SELECT id FROM notifications WHERE event_type='support_resolved'
                        AND entity_id=? AND recipient_id=? ORDER BY id DESC LIMIT 1""",(id,user['id'])).fetchone()
                    rev+=1
                    append(c,id,rev,'answer',ticket['response'],ticket['resolved_at'] or ticket['created_at'],
                           notice['id'] if notice else None)
                c.execute("UPDATE support_tickets SET status='open',response=NULL,resolved_at=NULL WHERE id=?",(id,))
            elif last and last['kind']=='question':
                kind='reply'
            elif not last:
                kind='supplement'
            else:
                error(409,'Une réponse du support est déjà attendue.')
            append(c,id,rev+1,kind,body.message,m.now())
            audit(c,user,'support_'+kind,id)
            return {'ok':True,'revision':rev+1,'status':'open'}

    @app.post('/api/v4/admin/support/{id}/review')
    def review(id:int,body:Reason,user=Depends(m.require('admin'))):
        with m.authenticated_db(user,write=True) as c:
            row=c.execute("""SELECT t.id,t.subject,t.category,t.body,t.status,t.created_at,u.name AS owner_name
                FROM support_tickets t JOIN users u ON u.id=t.owner_id WHERE t.id=?""",(id,)).fetchone()
            if not row:error(404,'Demande introuvable')
            if row['status']!='open':error(409,'Cette demande est déjà traitée')
            entries=history(c,id)
            revision=entries[-1]['revision'] if entries else 0
            c.execute("""INSERT INTO support_reviews(ticket_id,actor_id,revision) VALUES(?,?,?)
                ON CONFLICT(ticket_id,actor_id) DO UPDATE SET revision=excluded.revision""",(id,user['id'],revision))
            decision(c,user,'review_support',id,body.reason)
            audit(c,user,'review_support',id)
            return {'ticket':dict(row),'history':entries,'revision':revision}

    def respond(id,body,user,closing):
        with m.authenticated_db(user,write=True) as c:
            row=c.execute('SELECT owner_id,status FROM support_tickets WHERE id=?',(id,)).fetchone()
            if not row:error(404,'Demande introuvable')
            if row['status']!='open':error(409,'Cette demande est déjà traitée')
            last=c.execute('SELECT revision,kind FROM support_entries WHERE ticket_id=? ORDER BY revision DESC LIMIT 1',(id,)).fetchone()
            revision=last['revision'] if last else 0
            if body.revision!=revision or not c.execute("""SELECT 1 FROM support_reviews
                WHERE ticket_id=? AND actor_id=? AND revision=?""",(id,user['id'],revision)).fetchone():
                error(409,'Examinez la dernière version de la demande avant de répondre.')
            if not closing and last and last['kind']=='question':
                error(409,'Une demande de précisions est déjà en attente.')
            stamp=m.now()
            if closing:
                c.execute("UPDATE support_tickets SET status='resolved',response=?,resolved_at=? WHERE id=?",(body.reason,stamp,id))
            event='resolve_support' if closing else 'question_support'
            decision(c,user,event,id,body.reason)
            audit(c,user,event,id)
            notice=m.queue_notice(c,row['owner_id'],'support_resolved' if closing else 'support_question',id)
            append(c,id,revision+1,'answer' if closing else 'question',body.reason,stamp,notice)
            return {'ok':True,'status':'resolved' if closing else 'open'}

    @app.post('/api/v4/admin/support/{id}/question')
    def question(id:int,body:SupportAnswer,user=Depends(m.require('admin'))):
        return respond(id,body,user,False)

    @app.post('/api/v4/admin/support/{id}/resolve')
    def resolve(id:int,body:SupportAnswer,user=Depends(m.require('admin'))):
        return respond(id,body,user,True)
