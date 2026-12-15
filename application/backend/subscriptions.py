"""Private beta only. No charges, invoices, or external payment side effects."""
from typing import Literal
from fastapi import Depends, Query
from pydantic import BaseModel, Field, StrictInt

INDIVIDUAL, BASE, UNIT = 29, 20, 15

SCHEMA = """
CREATE TABLE IF NOT EXISTS subscription_events(
    owner_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    revision BIGINT NOT NULL, kind TEXT NOT NULL, created_at TEXT NOT NULL,
    plan TEXT NOT NULL, quantity INTEGER NOT NULL, monthly_ht INTEGER NOT NULL,
    active INTEGER NOT NULL, PRIMARY KEY(owner_id,revision));
CREATE INDEX IF NOT EXISTS subscription_kind ON subscription_events(kind,created_at);
"""


def pricing(enterprise, linked=0, manager=False):
    qty = linked + int(manager) if enterprise else 1
    base = BASE if enterprise else INDIVIDUAL
    unit = UNIT if enterprise else 0
    return dict(plan='enterprise' if enterprise else 'individual', currency='EUR',
                monthly_ht=base + unit * qty, base_ht=base, per_active_artisan_ht=unit,
                active_artisans=qty, linked_artisans_active=linked,
                manager_counted_as_artisan=bool(manager), billing='SIMULATION — AUCUN STRIPE')


def last(c, uid):
    return c.execute('''SELECT revision,kind FROM subscription_events
        WHERE owner_id=? ORDER BY revision DESC LIMIT 1''',(uid,)).fetchone()


def check(m,c,uid,expected):
    if expected is None:
        return
    row=last(c,uid)
    if type(expected) is not int or expected!=(row['revision'] if row else 0):
        m.error(409,'L’abonnement a changé. Actualisez la page avant de confirmer.')


def summary(c,uid):
    row=c.execute('''SELECT p.approved,p.subscription_active,e.id,e.manager_artisan_active,
        (SELECT COUNT(*) FROM enterprise_artisans a WHERE a.enterprise_id=e.id AND a.is_active=1) AS linked
        FROM users u LEFT JOIN profiles p ON p.user_id=u.id
        LEFT JOIN enterprise_accounts e ON e.owner_id=u.id WHERE u.id=?''',(uid,)).fetchone()
    event=last(c,uid)
    if row['approved'] is None: state='missing'
    elif not row['approved']: state='review'
    elif row['subscription_active']: state='active'
    elif event and event['kind']=='requested': state='pending'
    else: state='inactive'
    return dict(state=state,revision=event['revision'] if event else 0,
                pricing=pricing(row['id'] is not None,row['linked'],
                                bool(row['approved'] and row['manager_artisan_active'])))


def record(m,c,uid,kind):
    # Runs inside the same serialized write as the change of rights or quantity.
    data=summary(c,uid)
    p=data['pricing']
    if data['state']=='pending' and kind in ('enterprise','manager_on','manager_off','added','enabled','disabled'):
        m.queue_notice(c,uid,'subscription_changed',uid)
    c.execute('''INSERT INTO subscription_events(owner_id,revision,kind,created_at,plan,quantity,monthly_ht,active)
        VALUES(?,?,?,?,?,?,?,?)''',(uid,data['revision']+1,kind,m.now(),p['plan'],
        p['active_artisans'],p['monthly_ht'],int(data['state']=='active')))


class Choice(BaseModel):
    revision: StrictInt = Field(ge=0)
    operation: Literal['request','withdraw','cancel']


class Decision(BaseModel):
    revision: StrictInt = Field(ge=1)
    operation: Literal['approve','decline']


PENDING = ''' FROM subscription_events e JOIN users u ON u.id=e.owner_id
    JOIN profiles p ON p.user_id=e.owner_id
    WHERE e.kind='requested' AND p.approved=1 AND p.subscription_active=0 AND u.suspended=0
    AND NOT EXISTS(SELECT 1 FROM subscription_events n
                   WHERE n.owner_id=e.owner_id AND n.revision>e.revision) '''


def pending_count(c):
    return c.execute('SELECT COUNT(*)'+PENDING).fetchone()[0]


def install(m):
    import stripe_catalog
    @m.app.get('/api/subscription')
    def overview(before:int=Query(default=None,ge=1,le=9223372036854775807),
                 user=Depends(m.require('professional'))):
        uid=user['id']
        with m.authenticated_db(user) as c:
            data=summary(c,uid)
            rows=c.execute('''SELECT revision,kind,created_at,plan,quantity,monthly_ht,active
                FROM subscription_events WHERE owner_id=? AND revision<? ORDER BY revision DESC LIMIT 21''',
                (uid,before or 9223372036854775807)).fetchall()
            count=c.execute("""SELECT COUNT(*) FROM applications a JOIN projects p ON p.id=a.project_id
                LEFT JOIN enterprise_artisans l ON l.id=a.linked_profile_id
                JOIN users u ON u.id=p.requester_id WHERE a.professional_id=? AND a.status='accepted'
                AND p.status!='closed' AND p.hidden=0 AND p.suspended=0 AND u.suspended=0
                AND (a.linked_profile_id IS NULL OR l.is_active=1)""",(uid,)).fetchone()[0]
            return dict(**data,simulation=True,selected=count,history=[dict(r) for r in rows[:20]],
                        next_before=rows[19]['revision'] if len(rows)>20 else None)

    @m.app.post('/api/subscription')
    def change(body:Choice,user=Depends(m.require('professional'))):
        uid=user['id']
        with m.authenticated_db(user,write=True) as c:
            check(m,c,uid,body.revision)
            required,kind={'request':('inactive','requested'),'withdraw':('pending','withdrawn'),
                           'cancel':('active','cancelled')}[body.operation]
            if summary(c,uid)['state']!=required:
                m.error(409,'Cette action est indisponible pour votre abonnement actuel.')
            if kind=='cancelled':
                c.execute('UPDATE profiles SET subscription_active=0 WHERE user_id=?',(uid,))
                m.queue_notice(c,uid,'test_access_revoked',uid)
            record(m,c,uid,kind)
            c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                      (uid,'subscription_'+kind,'professional',uid,m.now()))
        return {'ok':True}

    @m.app.get('/api/admin/subscriptions')
    def queue(user=Depends(m.require('admin'))):
        with m.authenticated_db(user) as c:
            rows=c.execute('''SELECT e.owner_id,u.name,e.created_at,e.revision,e.plan,e.quantity,e.monthly_ht '''
                           + PENDING + ' ORDER BY e.created_at,e.owner_id LIMIT 50').fetchall()
            return {'items':[dict(r) for r in rows],'total':pending_count(c),
                    'catalog_configured':stripe_catalog.config() is not None}

    @m.app.post('/api/admin/subscriptions/catalog/check')
    def check_catalog(user=Depends(m.require('admin'))):
        with m.authenticated_db(user,write=True) as c:
            if not stripe_catalog.config():
                return {'configured':False,'items':[]}
            c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                      (user['id'],'stripe_test_catalog','admin',user['id'],m.now()))
        # No network wait under the write lock. Re-check the session on return.
        report=stripe_catalog.diagnose()
        with m.authenticated_db(user):
            return report

    @m.app.post('/api/admin/subscriptions/{uid}')
    def decide(uid:int,body:Decision,user=Depends(m.require('admin'))):
        with m.authenticated_db(user,write=True) as c:
            check(m,c,uid,body.revision)
            if not c.execute("SELECT id FROM users WHERE id=? AND role='professional' AND suspended=0",(uid,)).fetchone():
                m.error(409,'Ce compte est indisponible.')
            if summary(c,uid)['state']!='pending':
                m.error(409,'Cette demande n’est plus en attente.')
            if body.operation=='approve':
                c.execute('UPDATE profiles SET subscription_active=1 WHERE user_id=?',(uid,))
                kind,notice='activated','test_access_activated'
            else:
                kind,notice='declined','subscription_declined'
            record(m,c,uid,kind)
            m.queue_notice(c,uid,notice,uid)
            c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',
                      (user['id'],'subscription_'+kind,'professional',uid,m.now()))
        return {'ok':True}
