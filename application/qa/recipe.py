"""R23/R27. Run in a new process. No hosted database or application is used."""
import argparse
import os
from pathlib import Path
import secrets
import socket
import statistics
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import httpx
import uvicorn

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))


def fixture(app, base):
    actors = {}
    for role, name in [('requester','Camille'), ('professional','Atelier'), ('requester','Autre')]:
        with httpx.Client(base_url=base, trust_env=False) as client:
            credentials = dict(email=name.lower()+'@ucp-lab.example', password=secrets.token_urlsafe(24)+'Aa9!')
            client.post('/api/register',json=dict(credentials, name=name, role=role)).raise_for_status()
            login = client.post('/api/login',json=credentials).raise_for_status().json()
            if role == 'professional':
                client.post('/api/profile', headers={'x-ucp-csrf':login['csrf']},
                            json=dict(trade='plomberie',town='Toulouse',siren='123456782')).raise_for_status()
            actors[name] = (login['user_id'],client.cookies['ucp_lab_sid'])
    rid, pid = actors['Camille'][0], actors['Atelier'][0]
    with app.connect() as c:
        c.execute('BEGIN IMMEDIATE')
        c.execute('UPDATE profiles SET approved=1,subscription_active=1 WHERE user_id=?',(pid,))
        stamp = app.now()
        for i in range(1000):
            status = ['open','selected','open','closed','open'][i%5]
            project = c.execute("""INSERT INTO projects(requester_id,title,description,trade,town,status,created_at)
                VALUES(?,?,?,?,?,?,?)""",(rid, 'Cuisine '+str(i),'Réfection de la plomberie. '*(1+i%25),
                'plomberie','Toulouse',status,stamp)).lastrowid
            if i%5 in (0,4):
                continue
            state = {1:'accepted',2:'pending',3:'rejected'}[i%5]
            aid = c.execute("""INSERT INTO applications(project_id,professional_id,status,created_at)
                VALUES(?,?,?,?)""",(project,pid,state,stamp)).lastrowid
            if state == 'accepted':
                for j in range(55 if i==996 else 10):
                    c.execute('INSERT INTO messages(application_id,sender_id,body,created_at) VALUES(?,?,?,?)',
                              (aid,pid if j%2 else rid,'Message de recette '+str(j),stamp))
                last = aid
        c.commit()
    return {key:value[1] for key,value in actors.items()}, last


def exercise(base, tokens, aid):
    cases = [
        ('Camille','projects',{'X-UCP-Projects':'requester-home'},dict(active_count=800,pending_total=200)),
        ('Atelier','projects',{'X-UCP-Projects':'home'},dict(unapplied_count=400)),
        ('Atelier','my-applications',{'X-UCP-Inbox':'home'},dict(accepted_count=200,pending_count=200)),
        ('Camille','conversations',{'X-UCP-Inbox':'home'},dict(total=200,accessible_count=200)),
        ('Atelier','conversations',{'X-UCP-Inbox':'home'},dict(total=200,accessible_count=200)),
        ('Autre','conversations',{'X-UCP-Inbox':'home'},dict(total=0,accessible_count=0)),
    ]
    def run(worker):
        timings = []
        with httpx.Client(base_url=base,trust_env=False,timeout=20) as client:
            for i in range(15):
                name,path,headers,expected=cases[(i+worker*3)%len(cases)]
                start=time.perf_counter()
                response=client.get('/api/'+path,headers=dict(headers,Cookie='ucp_lab_sid='+tokens[name]))
                timings.append(1000*(time.perf_counter()-start))
                data=response.raise_for_status().json()
                assert all(data[k]==v for k,v in expected.items()), (name,path,expected)
                assert len(data['items'])<=6
        return timings
    with ThreadPoolExecutor(max_workers=4) as pool:
        timings=sorted(t for group in pool.map(run,range(4)) for t in group)
    with httpx.Client(base_url=base,trust_env=False) as client:
        for name in tokens:
            response=client.get(f'/api/conversations/{aid}/messages?limit=4',
                                headers={'Cookie':'ucp_lab_sid='+tokens[name]})
            if name=='Autre':
                assert response.status_code in (403,404) and 'Message de recette' not in response.text
            else:
                page=response.raise_for_status().json()
                assert len(page['items'])==4
                ids=[item['id'] for item in page['items']]
                while page['next_before_id']:
                    page=client.get(f'/api/conversations/{aid}/messages',
                        params={'limit':20,'before_id':page['next_before_id']},
                        headers={'Cookie':'ucp_lab_sid='+tokens[name]}).raise_for_status().json()
                    older=[item['id'] for item in page['items']]
                    assert older and older[-1]<ids[0]
                    ids=older+ids
                assert len(ids)==len(set(ids))==55 and ids==sorted(ids)
        headers={'Cookie':'ucp_lab_sid='+tokens['Atelier'],'X-UCP-Projects':'page'}
        first=client.get('/api/projects',headers=headers).raise_for_status().json()
        second=client.get('/api/projects',headers=headers,params={'page':2,
            'snapshot_id':first['pagination']['snapshot_id']}).raise_for_status().json()
        assert len({p['id'] for p in first['items']+second['items']})==40
    print(f'R27 60 requests, 4 workers, median={statistics.median(timings):.1f} ms p95={timings[56]:.1f} ms')


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--postgres',action='store_true')
    parser.add_argument('--browser',action='store_true')
    args=parser.parse_args()
    if any(os.getenv(k) for k in ('UCP_DATABASE_DATABASE_URL_UNPOOLED','UCP_DATABASE_URL','VERCEL')) or os.getenv('UCP_ENV','local')!='local':
        raise SystemExit('Local disposable environment required')
    with tempfile.TemporaryDirectory() as temp, socket.socket() as sock:
        os.environ.update(UCP_ENV='local', UCP_LOCAL_DB=temp+'/recipe.sqlite')
        if args.postgres:
            # Only the ephemeral service of the dedicated CI job.
            if os.getenv('GITHUB_ACTIONS')!='true' or not os.getenv('UCP_RECIPE_PASSWORD'):
                raise SystemExit('Requires the disposable CI service')
            from psycopg.conninfo import make_conninfo
            os.environ['UCP_DATABASE_URL']=make_conninfo(host='127.0.0.1',hostaddr='127.0.0.1',
                port=5432,dbname='ucp_recipe',user='recipe',password=os.environ['UCP_RECIPE_PASSWORD'])
            os.environ['UCP_DATABASE_SCHEMA']='ucp_qa_'+secrets.token_hex(8)
        import app
        sock.bind(('127.0.0.1',0))
        base='http://127.0.0.1:'+str(sock.getsockname()[1])
        server=uvicorn.Server(uvicorn.Config(app.app,log_level='warning',access_log=False))
        thread=threading.Thread(target=server.run,kwargs={'sockets':[sock]},daemon=True)
        thread.start()
        try:
            for _ in range(200):
                if server.started: break
                time.sleep(.05)
            assert server.started
            health=httpx.get(base+'/api/health',trust_env=False).raise_for_status().json()
            assert health['storage']==('postgresql' if args.postgres else 'sqlite')
            print('Storage',health['storage'])
            tokens,aid=fixture(app,base)
            exercise(base,tokens,aid)
            if args.browser:
                from keyboard import check, check_native_zoom
                check(base,tokens)
                check_native_zoom(base,tokens)
        finally:
            server.should_exit=True
            thread.join(10)


if __name__=='__main__':
    main()
