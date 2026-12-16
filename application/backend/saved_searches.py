"""Private search criteria only: never stores results or grants project access."""
import json
import secrets
from project_search import filter_projects
from typing import Annotated,Literal
from fastapi import Depends,Path
from pydantic import BaseModel,ConfigDict,Field,field_validator,model_validator
from project_budget import MAX_BUDGET


class Criteria(BaseModel):
    model_config=ConfigDict(extra='forbid')
    q:str=Field(default='',max_length=120)
    trade:str=Field(default='',max_length=61)
    town:str=Field(default='',max_length=90)
    category:str=Field(default='',max_length=80)
    application_scope:Literal['unapplied','applied']|None=None
    timing:Literal['flexible','month','quarter','urgent']|None=None
    published_within:int|None=Field(default=None,ge=1,le=365,strict=True)
    radius_km:int|None=Field(default=None,ge=1,le=500,strict=True)
    sort:Literal['newest','oldest','best_fit','nearest']='newest'
    budget_from:int|None=Field(default=None,ge=0,le=MAX_BUDGET,strict=True)
    budget_to:int|None=Field(default=None,ge=0,le=MAX_BUDGET,strict=True)

    @field_validator('q','trade','town','category',mode='before')
    @classmethod
    def trim(cls,value):return value.strip() if isinstance(value,str) else value

    @model_validator(mode='after')
    def budget_order(self):
        if self.budget_from is not None and self.budget_to is not None and self.budget_from>self.budget_to:
            raise ValueError('Le budget minimum ne peut pas dépasser le maximum')
        return self


class SavedSearch(BaseModel):
    model_config=ConfigDict(extra='forbid')
    label:str=Field(min_length=2,max_length=60)
    criteria:Criteria

    @field_validator('label',mode='before')
    @classmethod
    def trim(cls,value):return value.strip() if isinstance(value,str) else value


def serialize(row):
    return {'id':row['id'],'label':row['label'],'criteria':json.loads(row['payload']),'created_at':row['created_at']}


class AlertChange(BaseModel):
    model_config=ConfigDict(extra='forbid')
    operation:Literal['enable','disable','seen']
    revision:str|None=Field(default=None,max_length=64)
    project_ids:list[Annotated[int,Field(strict=True,ge=1,le=9223372036854775807)]]=Field(default_factory=list,max_length=5)


def alert_feed(m,c,user,*,project_id=None,radius_only=False):
    rows=c.execute("""SELECT s.id,s.label,s.payload,a.since_id,a.revision FROM saved_searches s
        JOIN search_alerts a ON a.search_id=s.id WHERE s.owner_id=? ORDER BY s.id DESC""",(user['id'],)).fetchall()
    if not rows:return {}
    lower=min(r['since_id'] for r in rows) if project_id is None else project_id-1
    projects,state=m.discover_projects(c,user,after_id=lower)
    if project_id is not None:projects=[p for p in projects if p['id']==project_id]
    if state!='ready':return {}
    taxonomy=[dict(r) for r in c.execute('SELECT id,label,group_name,synonyms FROM taxonomy')]
    seen={(r['search_id'],r['project_id']) for r in c.execute("""SELECT v.search_id,v.project_id
        FROM search_alert_seen v JOIN saved_searches s ON s.id=v.search_id WHERE s.owner_id=?""",(user['id'],))}
    groups=[];unique=set()
    for r in rows:
        criteria=json.loads(r['payload'])
        if radius_only and not criteria.get('radius_km'):continue
        if criteria.pop('application_scope',None)=='applied':continue
        available=[p for p in projects if p['id']>r['since_id'] and not p['own_application']
                   and (r['id'],p['id']) not in seen]
        matches=filter_projects(available,taxonomy,**criteria)
        unique.update(p['id'] for p in matches)
        groups.append(dict(id=r['id'],label=r['label'],revision=r['revision'],count=len(matches),
                           radius_km=criteria.get('radius_km'),
                           items=[{k:p[k] for k in ('id','title','town','created_at','timing')} |
                                  ({'distance_km':round(p['distance_km'],1)} if 'distance_km' in p else {}) for p in matches[:5]]))
    return {'search_alerts':dict(groups=groups,total=len(unique))}


def install(m):
    with m.connect() as c:
        c.executescript('''CREATE TABLE IF NOT EXISTS saved_searches(
          id INTEGER PRIMARY KEY,owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          label TEXT NOT NULL,label_key TEXT NOT NULL,payload TEXT NOT NULL,created_at TEXT NOT NULL,
          UNIQUE(owner_id,label_key));
          CREATE INDEX IF NOT EXISTS idx_saved_searches_owner ON saved_searches(owner_id,id DESC);
          CREATE TABLE IF NOT EXISTS search_alerts(
            search_id BIGINT PRIMARY KEY REFERENCES saved_searches(id) ON DELETE CASCADE,
            since_id BIGINT NOT NULL,revision TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS search_alert_seen(
            search_id BIGINT NOT NULL REFERENCES search_alerts(search_id) ON DELETE CASCADE,
            project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            PRIMARY KEY(search_id,project_id));''')

    @m.app.get('/api/saved-searches')
    def list_saved(user=Depends(m.require('professional'))):
        with m.authenticated_db(user,write=False) as c:
            active={str(r['search_id']):r['revision'] for r in c.execute('SELECT a.* FROM search_alerts a JOIN saved_searches s ON s.id=a.search_id WHERE s.owner_id=?',(user['id'],))}
            return {**({'alerts':active} if active else {}),'items':[serialize(r) for r in c.execute('SELECT id,label,payload,created_at FROM saved_searches WHERE owner_id=? ORDER BY id DESC',(user['id'],))],'limit':10}

    @m.app.post('/api/saved-searches',status_code=201)
    def create_saved(body:SavedSearch,user=Depends(m.require('professional'))):
        with m.authenticated_db(user,write=True) as c:
            key=body.label.casefold()
            if c.execute('SELECT 1 FROM saved_searches WHERE owner_id=? AND label_key=?',(user['id'],key)).fetchone():
                m.error(409,'Une recherche porte déjà ce nom. Choisissez un autre nom ou supprimez l’ancienne.')
            if c.execute('SELECT COUNT(*) FROM saved_searches WHERE owner_id=?',(user['id'],)).fetchone()[0]>=10:
                m.error(409,'Maximum 10 recherches enregistrées. Supprimez une recherche avant d’en ajouter une.')
            created=m.now();payload=body.criteria.model_dump()
            result=c.execute('INSERT INTO saved_searches(owner_id,label,label_key,payload,created_at) VALUES(?,?,?,?,?)',(user['id'],body.label,key,json.dumps(payload,ensure_ascii=False),created))
            c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',(user['id'],'create_saved_search','saved_search',result.lastrowid,created))
            return {'id':result.lastrowid,'label':body.label,'criteria':payload,'created_at':created}

    @m.app.delete('/api/saved-searches/{id}')
    def delete_saved(id:Annotated[int,Path(ge=1,le=9223372036854775807)],user=Depends(m.require('professional'))):
        with m.authenticated_db(user,write=True) as c:
            result=c.execute('DELETE FROM saved_searches WHERE id=? AND owner_id=?',(id,user['id']))
            if not result.rowcount:m.error(404,'Recherche enregistrée introuvable')
            c.execute('INSERT INTO audit(actor_id,action,target_type,target_id,created_at) VALUES(?,?,?,?,?)',(user['id'],'delete_saved_search','saved_search',id,m.now()))
        return {'ok':True}


    @m.app.post('/api/saved-searches/{id}/alert')
    def change_alert(id:Annotated[int,Path(ge=1,le=9223372036854775807)],body:AlertChange,user=Depends(m.require('professional'))):
        with m.authenticated_db(user,write=True) as c:
            row=c.execute('''SELECT s.payload,a.revision FROM saved_searches s LEFT JOIN search_alerts a
                ON a.search_id=s.id WHERE s.id=? AND s.owner_id=?''',(id,user['id'])).fetchone()
            if not row:m.error(404,'Recherche enregistrée introuvable')
            if row['revision']!=body.revision or bool(row['revision'])!=(body.operation!='enable'):
                m.error(409,'Cette alerte a changé. Actualisez la page.')
            if body.operation=='enable':
                if json.loads(row['payload']).get('application_scope')=='applied':
                    m.error(422,'Choisissez une recherche qui inclut les chantiers sans candidature.')
                last=c.execute('SELECT COALESCE(MAX(id),0) FROM projects').fetchone()[0]
                c.execute('INSERT INTO search_alerts(search_id,since_id,revision) VALUES(?,?,?)',(id,last,secrets.token_hex(16)))
            elif body.operation=='disable':
                c.execute('DELETE FROM search_alerts WHERE search_id=?',(id,))
            else:
                groups=alert_feed(m,c,user).get('search_alerts',{}).get('groups',[])
                allowed={p['id'] for g in groups if g['id']==id for p in g['items']}
                if not body.project_ids or not set(body.project_ids)<=allowed:
                    m.error(409,'Les chantiers disponibles ont changé. Actualisez vos alertes.')
                for pid in set(body.project_ids):
                    c.execute('INSERT INTO search_alert_seen(search_id,project_id) VALUES(?,?)',(id,pid))
            return {'ok':True}
