"""Private, explicitly reported beta outcomes. No automatic certification."""
from typing import Literal
from fastapi import Depends
from pydantic import BaseModel, ConfigDict, Field

STEPS={
 'requester':['Publication','Candidatures reçues','Sélection','Messagerie'],
 'professional':['Profil','Recherche','Candidature','Messagerie']
}
Device=Literal['computer','android','ios','other']

class Result(BaseModel):
    model_config=ConfigDict(extra='forbid')
    device:Device
    step:int=Field(strict=True,ge=1,le=4)
    state:Literal['passed','blocked','retry','pending']
    revision:int=Field(strict=True,ge=0,le=2147483647)


def records(c,uid):
    return [dict(r) for r in c.execute('SELECT device,step,state,revision,updated_at FROM beta_trials WHERE owner_id=? ORDER BY device,step',(uid,))]


def install(m):
    with m.connect() as c:
        c.executescript('''CREATE TABLE IF NOT EXISTS beta_trials(
            owner_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            device TEXT NOT NULL,step INTEGER NOT NULL,state TEXT NOT NULL,
            revision INTEGER NOT NULL,updated_at TEXT NOT NULL,
            PRIMARY KEY(owner_id,device,step));''')

    def check(user):
        if user['role'] not in STEPS:m.error(403,'Parcours de test réservé aux participants.')

    @m.app.get('/api/beta/trials')
    def mine(user=Depends(m.get_user)):
        check(user)
        with m.authenticated_db(user) as c:
            return dict(items=records(c,user['id']),steps=STEPS[user['role']])

    @m.app.put('/api/beta/trials')
    def save(body:Result,user=Depends(m.get_user)):
        check(user)
        with m.authenticated_db(user,write=True) as c:
            key=(user['id'],body.device,body.step)
            row=c.execute('SELECT revision FROM beta_trials WHERE owner_id=? AND device=? AND step=?',key).fetchone()
            if body.revision!=(row[0] if row else 0):m.error(409,'Résultat modifié ailleurs. Actualisez le suivi.')
            c.execute('''INSERT INTO beta_trials(owner_id,device,step,state,revision,updated_at)
                VALUES(?,?,?,?,?,?) ON CONFLICT(owner_id,device,step) DO UPDATE SET
                state=excluded.state,revision=excluded.revision,updated_at=excluded.updated_at''',
                (*key,body.state,body.revision+1,m.now()))
            return dict(items=records(c,user['id']),steps=STEPS[user['role']])

    @m.app.get('/api/admin/beta-trials')
    def overview(user=Depends(m.require('admin'))):
        with m.authenticated_db(user) as c:
            rows=c.execute("""SELECT u.role,t.device,t.step,t.state,COUNT(*) AS amount,MAX(t.updated_at) AS latest
                FROM beta_trials t JOIN users u ON u.id=t.owner_id
                WHERE t.state<>'pending' AND u.suspended=0 GROUP BY u.role,t.device,t.step,t.state
                ORDER BY u.role,t.device,t.step,t.state""")
            checks=c.execute("""SELECT u.role,t.device,t.scenario,t.browser,t.state,COUNT(*) AS amount
                FROM beta_checks t JOIN users u ON u.id=t.owner_id WHERE u.suspended=0
                GROUP BY u.role,t.device,t.scenario,t.browser,t.state""")
            return dict(items=[dict(r) for r in rows],steps=STEPS,checks=[dict(r) for r in checks])
