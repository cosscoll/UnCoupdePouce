from test_lab_api import env,setup
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

BASE='/api/v4/support'
ADMIN='/api/v4/admin/support'
REASON='Analyse interne confidentielle du dossier'
QUESTION='Pouvez-vous préciser la commune concernée ?'
FIRST='Votre projet est de nouveau accessible.'
SECOND='La commune a été corrigée dans le dossier.'


def case(v):
    def write(path,data,actor='requester'):
        key={'requester':'rcsrf','admin':'admcsrf','other':'ocsrf'}[actor]
        return v['call'](v[actor],v[key],'post',path,json=data)
    ticket=write(BASE,dict(subject='Projet inaccessible',category='project',body='Je ne vois plus le chantier.')).json()['id']
    def admin(op,rev=0,text=REASON):
        return write(f'{ADMIN}/{ticket}/{op}',{'revision':rev,'reason':text},'admin')
    def owner(rev,text='Le chantier se trouve à Lyon.',actor='requester'):
        return write(f'{BASE}/{ticket}/follow-up',{'revision':rev,'message':text},actor)
    return ticket,admin,owner


def test_questions_reopening_notifications_and_filters(setup):
    v=setup
    ticket,admin,owner=case(v)
    def queue(state):
        return v['admin'].get(ADMIN,params={'status':state}).json()
    assert admin('review').status_code==200
    assert admin('question',0,QUESTION).status_code==200
    assert queue('waiting')['items'][0]['id']==ticket and not queue('action')['items']
    assert admin('review').json()['revision']==1
    assert admin('question',1,QUESTION).status_code==409
    assert owner(1).status_code==200 and owner(1).status_code==409
    assert not queue('waiting')['items'] and queue('action')['items']
    assert admin('resolve',2,FIRST).status_code==409
    assert admin('review').json()['history'][-1]['kind']=='reply'
    assert admin('resolve',2,FIRST).status_code==200
    assert owner(3,'Il reste une erreur de commune.').status_code==200
    assert queue('reopened')['items'][0]['id']==ticket
    assert admin('resolve',3,SECOND).status_code==409
    assert admin('review').json()['revision']==4
    assert admin('resolve',4,SECOND).status_code==200
    assert not queue('reopened')['items']
    assert not v['requester'].get(BASE+'?category=profile').json()['items']
    notices=v['requester'].get('/api/notifications').json()['items']
    replies=[]
    for note in notices:
        path=f"/api/notifications/{note['id']}/reply"
        replies.append(v['requester'].get(path).json()['reply'])
        assert v['other'].get(path).status_code==404
    assert replies==[SECOND,FIRST,QUESTION]
    exported=v['requester'].get('/api/account/export').json()['own_support'][0]
    assert len(exported['history'])==5 and REASON not in str(exported)


def test_support_thread_privacy_and_stale_review(setup):
    v=setup
    ticket,admin,owner=case(v)
    assert admin('question',0,QUESTION).status_code==409
    assert admin('review').status_code==200
    assert owner(0,' '*20).status_code==422
    assert owner(0,actor='other').status_code==404
    assert owner(0).status_code==200
    assert owner(1).status_code==409
    assert admin('resolve',0,FIRST).status_code==409
    assert admin('resolve',1,FIRST).status_code==409
    assert admin('review').status_code==200
    assert admin('resolve',0,FIRST).status_code==409
    path=f'{BASE}/{ticket}/history'
    for actor in ['admin','other','pro']:
        assert v[actor].get(path).status_code==404
    assert REASON not in v['requester'].get(path).text
    assert 'Lyon' not in v['admin'].get(ADMIN).text
    assert v['requester'].post(f'{BASE}/{ticket}/follow-up',json={'revision':1,'message':QUESTION}).status_code==403


def test_legacy_reply_survives_reopen(setup):
    v=setup
    ticket,admin,owner=case(v)
    with v['mod'].connect() as c:
        c.execute("UPDATE support_tickets SET status='resolved',response=?,resolved_at=? WHERE id=?",(FIRST,v['mod'].now(),ticket))
        notice=v['mod'].queue_notice(c,v['rid'],'support_resolved',ticket)
    assert owner(0).json()['revision']==2
    assert v['requester'].get(f'/api/notifications/{notice}/reply').json()['reply']==FIRST
    assert admin('review').json()['history'][0]['message']==FIRST


def test_simultaneous_close_and_supplement(setup):
    ticket,admin,owner=case(setup)
    assert admin('review').status_code==200
    gate=Barrier(2)
    def send(close):
        gate.wait(timeout=5)
        return (admin('resolve',0,FIRST) if close else owner(0)).status_code
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(send,[True,False]))==[200,409]
    assert len(setup['requester'].get(f'{BASE}/{ticket}/history').json()['items'])==1


def test_overview_scope_and_oldest_pending_across_pages(setup):
    v=setup
    ticket,admin,owner=case(v)
    with v['mod'].connect() as c:
        for i in range(55):
            c.execute("INSERT INTO support_tickets(owner_id,subject,category,body,created_at) VALUES(?,?,?,?,?)",
                      (v['oid'],'Projet', 'project','Description privée',v['mod'].now()))
    def overview(client,path):
        return client.get(path+'?category=account').json()['overview']
    assert overview(v['admin'],ADMIN)['oldest']['id']==ticket
    assert overview(v['admin'],ADMIN)['action']==56
    assert overview(v['requester'],BASE)['total']==1
    assert overview(v['pro'],BASE)['oldest'] is None
    assert admin('review').status_code==200
    assert admin('question',0,QUESTION).status_code==200
    assert overview(v['requester'],BASE)['waiting']==1
    assert overview(v['requester'],BASE)['oldest'] is None
    assert overview(v['admin'],ADMIN)['oldest']['id']!=ticket
