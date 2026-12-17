"""Tester-reported browser checks. Device details remain private to the author."""
import os
import re
import secrets
from typing import Literal
from fastapi import Depends
from pydantic import BaseModel, ConfigDict, Field
from beta_trials import Device,STEPS

class Check(BaseModel):
    model_config=ConfigDict(extra='forbid')
    device:Device
    scenario:Literal['layout','keyboard','install','offline','push','journey']
    browser:Literal['chrome','firefox','safari','edge','other']
    version:str=Field(pattern=r'^[0-9]{1,4}(\.[0-9]{1,6}){0,4}$')
    model:str=Field(default='',max_length=48,pattern=r'^[\p{L}0-9 .()+_-]*$')
    width:int=Field(strict=True,ge=200,le=10000)
    state:Literal['passed','blocked','retry']
    revision:str=Field(default='',max_length=32)


def records(c,uid):
    return [dict(row) for row in c.execute("""SELECT device,scenario,browser,version,model,width,state,
        previous_state,revision,updated_at,build FROM beta_checks WHERE owner_id=? ORDER BY updated_at DESC,scenario""",(uid,))]


def install(m):
    with m.connect() as c:
        c.executescript('''CREATE TABLE IF NOT EXISTS beta_checks(
            owner_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            device TEXT NOT NULL,scenario TEXT NOT NULL,browser TEXT NOT NULL,version TEXT NOT NULL,
            model TEXT NOT NULL,width INTEGER NOT NULL,state TEXT NOT NULL,previous_state TEXT,
            revision TEXT NOT NULL UNIQUE,updated_at TEXT NOT NULL,build TEXT NOT NULL,
            PRIMARY KEY(owner_id,device,scenario,browser,width,model));''')

    def participant(user):
        if user['role'] not in STEPS:m.error(403,'Réservé aux testeurs.')

    @m.app.get('/api/beta/checks')
    def mine(user=Depends(m.get_user)):
        participant(user)
        with m.authenticated_db(user) as c:return {'items':records(c,user['id'])}

    @m.app.put('/api/beta/checks')
    def save(body:Check,user=Depends(m.get_user)):
        participant(user)
        model=' '.join(body.model.split())
        uid=user['id']
        with m.authenticated_db(user,write=True) as c:
            key=(uid,body.device,body.scenario,body.browser,body.width,model)
            old=c.execute("""SELECT revision,state FROM beta_checks WHERE owner_id=? AND device=? AND scenario=?
                AND browser=? AND width=? AND model=?""",key).fetchone()
            if body.revision!=(old['revision'] if old else ''):m.error(409,'Cette fiche a changé. Rechargez les essais.')
            if not old and c.execute('SELECT COUNT(*) FROM beta_checks WHERE owner_id=?',(uid,)).fetchone()[0]>=100:
                m.error(409,'100 fiches enregistrées. Retirez une fiche avant de continuer.')
            build=os.getenv('VERCEL_GIT_COMMIT_SHA','')
            build=build[:12] if re.fullmatch('[a-f0-9]{40}',build) else 'ucp-recette-20261217'
            c.execute("""INSERT INTO beta_checks(owner_id,device,scenario,browser,width,model,version,state,previous_state,revision,updated_at,build)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(owner_id,device,scenario,browser,width,model) DO UPDATE SET
                version=excluded.version,state=excluded.state,previous_state=excluded.previous_state,
                revision=excluded.revision,updated_at=excluded.updated_at,build=excluded.build""",
                (*key,body.version,body.state,old['state'] if old else None,secrets.token_hex(16),m.now(),build))
            return {'items':records(c,uid)}

    @m.app.delete('/api/beta/checks/{revision}')
    def remove(revision:str,user=Depends(m.get_user)):
        participant(user)
        with m.authenticated_db(user,write=True) as c:
            if not c.execute('DELETE FROM beta_checks WHERE owner_id=? AND revision=?',(user['id'],revision)).rowcount:
                m.error(404,'Fiche absente ou modifiée. Rechargez les essais.')
            return {'items':records(c,user['id'])}
