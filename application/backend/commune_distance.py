"""Optional, owner-confirmed municipal centres. No street, device or postal code storage."""
import json
import math
import re
import ssl
import time
from http.client import HTTPSConnection, HTTPException
from typing import Annotated
import certifi
from fastapi import Depends, Path
from pydantic import BaseModel, ConfigDict, Field
from project_search import normalize

Target = Annotated[int,Path(ge=0,le=9223372036854775807)]


class Confirmation(BaseModel):
    model_config=ConfigDict(extra='forbid')
    postal:str=Field(pattern=r'^[0-9]{5}$')
    town:str=Field(min_length=1,max_length=90)


def fetch(postal):
    if not re.fullmatch('[0-9]{5}',postal):raise ValueError()
    conn=HTTPSConnection('geo.api.gouv.fr',timeout=4,context=ssl.create_default_context(cafile=certifi.where()))
    try:
        conn.request('GET','/communes?codePostal='+postal+'&fields=nom,code,centre,codesPostaux&format=json',
                     headers={'Accept':'application/json','User-Agent':'UCP-PrivateBeta/1.0'})
        response=conn.getresponse()
        if response.status!=200:raise ValueError()
        data=response.read(262145)
        if len(data)>262144:raise ValueError()
        return json.loads(data)
    finally:
        conn.close()


def key(town):
    return ' '.join(normalize(town).replace('’',"'").replace('-',' ').split())


def resolve(data,town,postal):
    if not isinstance(data,list):raise ValueError()
    hits=[r for r in data if isinstance(r,dict) and isinstance(r.get('nom'),str)
          and key(r['nom'])==key(town) and isinstance(r.get('codesPostaux'),list) and postal in r['codesPostaux']]
    if len(hits)!=1:return None
    r=hits[0];point=r.get('centre')
    if not isinstance(point,dict) or point.get('type')!='Point':raise ValueError()
    coords=point.get('coordinates')
    if not isinstance(coords,list) or len(coords)!=2 or not all(type(v) in (float,int) and math.isfinite(v) for v in coords):raise ValueError()
    lon,lat=coords
    if abs(lon)>180 or abs(lat)>90 or not re.fullmatch('[0-9A-Z]{5}',str(r.get('code',''))):raise ValueError()
    return (r['code'],lat,lon)


def distance(a,b):
    lat1,lat2=map(math.radians,(a['lat'],b['lat']))
    dl=math.radians(b['lon']-a['lon'])
    h=math.sin((lat2-lat1)/2)**2+math.cos(lat1)*math.cos(lat2)*math.sin(dl/2)**2
    return 12742*math.asin(math.sqrt(min(1,max(0,h))))


def point_for(c,uid,target,town):
    return c.execute('SELECT * FROM commune_centres WHERE owner_id=? AND target=? AND town=?',(uid,target,town)).fetchone()


def attach(c,profile,items):
    origin=point_for(c,profile['user_id'],0,profile['town'])
    if not origin:return
    by_id={p['id']:p for p in items}
    ids=list(by_id)
    for start in range(0,len(ids),300):
        batch=ids[start:start+300]
        marks=','.join('?' for _ in batch)
        for r in c.execute(f'''SELECT g.* FROM commune_centres g JOIN projects p
            ON p.id=g.target AND p.requester_id=g.owner_id AND p.town=g.town
            WHERE g.target IN ({marks})''',tuple(batch)):
            by_id[r['target']]['distance_km']=distance(origin,r)


def owned(m,c,user,target):
    if user['role']=='professional' and target==0:
        row=c.execute('SELECT town FROM profiles WHERE user_id=?',(user['id'],)).fetchone()
    elif user['role']=='requester' and target>0:
        row=c.execute('SELECT town FROM projects WHERE id=? AND requester_id=?',(target,user['id'])).fetchone()
    else:row=None
    if not row:m.error(404,'Commune introuvable.')
    return row['town']


def install(m):
    with m.connect() as c:
        c.executescript('''CREATE TABLE IF NOT EXISTS commune_centres(
            owner_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            target BIGINT NOT NULL,town TEXT NOT NULL,insee TEXT NOT NULL,
            lat DOUBLE PRECISION NOT NULL,lon DOUBLE PRECISION NOT NULL,
            PRIMARY KEY(owner_id,target));
            CREATE INDEX IF NOT EXISTS idx_commune_target ON commune_centres(target);
            CREATE TABLE IF NOT EXISTS commune_limits(
            owner_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,until_ms BIGINT NOT NULL);''')

    @m.app.post('/api/commune-centres/{target}')
    def confirm(target:Target,body:Confirmation,user=Depends(m.get_user)):
        uid=user['id']
        with m.authenticated_db(user,write=True) as c:
            town=owned(m,c,user,target)
            if town!=body.town:m.error(409,'La commune a changé. Actualisez la page.')
            now=int(time.time()*1000)
            limit=c.execute('SELECT until_ms FROM commune_limits WHERE owner_id=?',(uid,)).fetchone()
            if limit and limit[0]>now:m.error(429,'Patientez cinq secondes avant de recommencer.')
            ticket=now+5000
            c.execute('''INSERT INTO commune_limits(owner_id,until_ms) VALUES(?,?)
                         ON CONFLICT(owner_id) DO UPDATE SET until_ms=excluded.until_ms''',(uid,ticket))
        try:point=resolve(fetch(body.postal),town,body.postal)
        except (ValueError,OSError,HTTPException,RecursionError,OverflowError):
            m.error(503,'Référentiel des communes indisponible. Réessayez plus tard.')
        if not point:m.error(422,'Ce code postal ne permet pas de confirmer cette commune. Vérifiez le nom et le code.')
        with m.authenticated_db(user,write=True) as c:
            current=c.execute('SELECT until_ms FROM commune_limits WHERE owner_id=?',(uid,)).fetchone()
            if owned(m,c,user,target)!=town or not current or current[0]!=ticket:m.error(409,'Actualisez la page avant de confirmer.')
            first=not point_for(c,uid,target,town)
            c.execute('''INSERT INTO commune_centres(owner_id,target,town,insee,lat,lon) VALUES(?,?,?,?,?,?)
                ON CONFLICT(owner_id,target) DO UPDATE SET town=excluded.town,insee=excluded.insee,
                lat=excluded.lat,lon=excluded.lon''',(uid,target,town,*point))
        if target and first:m.device_push.published(target,radius_only=True)
        return {'ok':True,'insee':point[0]}

    @m.app.delete('/api/commune-centres/{target}')
    def remove(target:Target,user=Depends(m.get_user)):
        with m.authenticated_db(user,write=True) as c:
            owned(m,c,user,target)
            c.execute('DELETE FROM commune_centres WHERE owner_id=? AND target=?',(user['id'],target))
            c.execute('UPDATE commune_limits SET until_ms=until_ms+1 WHERE owner_id=?',(user['id'],))
        return {'ok':True}
