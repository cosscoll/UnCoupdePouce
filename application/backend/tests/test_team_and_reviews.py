"""Integration checks with disposable SQLite and real UCP session checks."""
import time
from fastapi.testclient import TestClient
from pathlib import Path
import sys

def test_delegation_and_reviews(tmp_path,monkeypatch):
    root=Path(__file__).resolve().parents[1]
    if not (root/'app.py').exists():root=Path('backend').resolve()
    sys.path.insert(0,str(root))
    import app as m
    assert not m.DATABASE_URL
    monkeypatch.setattr(m,'DB',tmp_path/'team.sqlite')
    m.init_db()
    # Initialize feature tables without re-registering routes on the live application.
    from fastapi import FastAPI
    import features_v4, project_feedback
    with monkeypatch.context() as patch:
        patch.setattr(m,'app',FastAPI())
        features_v4.install(m)
        project_feedback.install(m)
    m.install_team()
    m.install_reviews()
    with m.connect() as c:
        for i,role in enumerate(['requester','professional','professional','admin','professional'],1):
            c.execute("INSERT INTO users(id,email,name,role,pw_salt,pw_hash,created_at) VALUES(?,?,?,?,'x','x','t')",(i,str(i)+'@example.test','Test '+str(i),role))
            c.execute("INSERT INTO sessions VALUES(?,?,?,?)",(m.hash_token(str(i)),i,m.hash_token('csrf'),int(time.time())+600))
        c.execute("INSERT INTO profiles(user_id,trade,town,siren,approved) VALUES(2,'peinture','Lyon','732829320',1)")
        c.execute("INSERT INTO enterprise_accounts(id,owner_id,label,created_at) VALUES(1,2,'Atelier','t')")
        c.execute("INSERT INTO enterprise_artisans(id,enterprise_id,alias,service_trades,service_areas,created_at) VALUES(1,1,'Equipe','[]','[]','t')")
        for i in [1,2,3]:
            c.execute("INSERT INTO projects(id,requester_id,title,description,trade,town,status,created_at) VALUES(?,1,?,'secret','peinture','Lyon',?,'t')",(i,'Projet '+str(i),'closed' if i==1 else 'open'))
            c.execute("INSERT INTO applications(id,project_id,professional_id,status,created_at,linked_profile_id) VALUES(?,?,2,?,'t',?)",(i,i,'accepted' if i==1 else 'pending',1 if i<3 else None))
    client=TestClient(m.app,base_url='http://localhost')
    def req(uid,url,body=None,expect=200):
        client.cookies.set('ucp_lab_sid',str(uid))
        r=client.get('/api/'+url) if body is None else client.post('/api/'+url,json=body,headers={'x-ucp-csrf':'csrf'})
        assert r.status_code==expect,(url,r.status_code,r.text)
        return r.json()
    req(1,'team',expect=403)
    req(2,'team/1',{'operation':'invite'})
    with m.connect() as c:
        c.execute('UPDATE team_access SET expires=1')
    grant=req(2,'team')['grants'][0]
    assert grant['expired']
    req(2,'team/1',{'operation':'remove','version':grant['version']})
    req(5,'team/1',{'operation':'invite'},404)
    code=req(2,'team/1',{'operation':'invite'})
    req(2,'team/join',code,409)
    req(3,'team/join',code)
    req(5,'team/join',code,409)
    assert req(3,'team')['assignments'][0]['jobs']==[]
    def change(op):
        return req(2,'team/1',{'operation':op,'version':req(2,'team')['grants'][0]['version']})
    ref=req(3,'team')['assignments'][0]['reference']
    assert req(2,'team')['grants'][0]['version'].startswith(ref)
    req(2,'team/1',{'operation':'confirm','version':'obsolete'},409)
    change('confirm')
    assert req(3,'team')['assignments'][0]['jobs']==[{'title':'Projet 2','town':'Lyon','status':'pending'}]
    change('remove')
    assert req(3,'team')['assignments']==[]
    req(2,'trade-declaration',{'siret':'73282932000074','insurance_until':'2027-01-01'})
    req(2,'trade-declaration',{'siret':'73282932000076'},422)
    assert not req(3,'trade-declaration')['declaration']
    req(1,'projects/1/feedback',dict(application_id=1,rating=4,comment='Private information stays here',collaboration_confirmed=True),201)
    public=dict(comment='Une intervention de qualité.',consent=True)
    req(3,'shared-reviews/1',public,403)
    req(1,'shared-reviews/1',dict(public,comment='Contactez-moi au 06 01 02 03 04'),422)
    req(1,'shared-reviews/1',public)
    req(1,'shared-reviews/1',public,409)
    assert 'Private' not in str(req(4,'moderation/reviews'))
    def candidate(pid):
        return req(1,'projects/'+str(pid)+'/applications')['items'][0]
    assert 'shared_reviews' not in candidate(2)
    req(2,'moderation/reviews/1/publish',{},403)
    req(4,'moderation/reviews/1/publish',{})
    assert candidate(2)['shared_reviews'][0]['rating']==4
    assert 'shared_reviews' not in candidate(3)
    req(1,'shared-reviews/1/withdraw',{})
    assert 'shared_reviews' not in candidate(2)
    req(4,'moderation/reviews/1/publish',{},409)
    code=req(2,'team/1',{'operation':'invite'})
    req(3,'team/join',code)
    change('confirm')
    req(2,'enterprise/artisans/1/set-active',{'active':False})
    req(2,'enterprise/artisans/1/set-active',{'active':True})
    assert req(3,'team')['assignments']==[]
