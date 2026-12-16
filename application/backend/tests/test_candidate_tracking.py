from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from test_lab_api import env,setup,approve,project


def post(v,key,path,**data):
    csrf={'pro':'pcsrf','requester':'rcsrf','other':'ocsrf','intruder':'icsrf'}[key]
    return v['call'](v[key],v[csrf],'post','/api/'+path,json=data)


def start(v):
    approve(v)
    pid=project(v)
    aid=post(v,'pro',f'projects/{pid}/apply').json()['id']
    def mark(op,revision=0,actor='requester'):
        return post(v,actor,f'applications/{aid}/tracking',operation=op,revision=revision)
    return pid,aid,mark


def test_candidate_saved_is_private_and_filterable(setup):
    v=setup
    pid,aid,mark=start(v)
    assert mark('save',actor='other').status_code==404
    assert mark('save',actor='pro').status_code==403
    assert v['requester'].post(f'/api/applications/{aid}/tracking',json={'operation':'save','revision':0}).status_code==403
    assert mark('save').json()['saved']
    assert mark('unsave').status_code==409
    mine=v['requester'].get('/api/projects?status=saved_candidates').json()['items']
    assert mine[0]['saved_count']==mine[0]['unreviewed_count']==1
    assert not v['requester'].get('/api/projects?status=saved_candidates&q=zzzz').json()['items']
    assert not v['other'].get('/api/projects?status=saved_candidates').json()['items']
    assert not v['pro'].get('/api/projects?status=saved_candidates').json()['items']
    assert 'saved' not in v['pro'].get('/api/my-applications').text
    assert v['pro'].get('/api/account/export').json()['candidate_tracking']==[]
    assert v['requester'].get('/api/account/export').json()['candidate_tracking'][0]['application_id']==aid
    assert not v['pro'].get('/api/notifications?topic=projects').json()['items']
    assert mark('unsave',1).status_code==200


def test_review_does_not_open_chat_or_decide(setup):
    v=setup
    pid,aid,mark=start(v)
    assert mark('review').status_code==200
    assert mark('review',1).status_code==409
    assert mark('save',1).status_code==200
    assert not v['requester'].get('/api/projects?status=unreviewed').json()['items']
    row=v['requester'].get(f'/api/projects/{pid}/applications').json()['items'][0]
    assert row['tracking_revision']==2 and row['saved'] and row['reviewed_at']
    pro=v['pro'].get('/api/my-applications').json()['items'][0]
    assert pro['reviewed_at']==row['reviewed_at'] and pro['status']=='pending'
    assert 'saved' not in pro and 'tracking_revision' not in pro
    notes=v['pro'].get('/api/notifications?topic=projects').json()['items']
    assert len(notes)==1 and notes[0]['target_application_id']==aid
    assert v['pro'].get(f'/api/conversations/{aid}/messages').status_code==403
    assert post(v,'requester',f'applications/{aid}/accept').status_code==200
    assert mark('unsave',2).status_code==409
    assert post(v,'requester',f'projects/{pid}/close').status_code==200
    history=v['pro'].get('/api/my-applications').json()['items'][0]['history']
    assert {e['event'] for e in history}=={'application_accepted','project_closed'}


def test_inactive_candidates_block_changes(setup):
    v=setup
    pid,aid,mark=start(v)
    for field in ('suspended','hidden'):
        with v['mod'].connect() as c:c.execute(f'UPDATE projects SET {field}=1 WHERE id=?',(pid,))
        assert mark('review').status_code==409
        with v['mod'].connect() as c:c.execute(f'UPDATE projects SET {field}=0 WHERE id=?',(pid,))
    assert mark('save').status_code==200
    assert post(v,'pro',f'applications/{aid}/withdraw').status_code==200
    assert mark('review',1).status_code==409
    assert not v['requester'].get('/api/projects?status=saved_candidates').json()['items']
    assert v['pro'].get('/api/my-applications').json()['items'][0]['history'][0]['event']=='application_withdrawn'


def test_concurrent_review_single_notice(setup):
    v=setup
    pid,aid,mark=start(v)
    gate=Barrier(2)
    def submit(_):
        gate.wait(timeout=5)
        return mark('review').status_code
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(submit,range(2)))==[200,409]
    assert len(v['pro'].get('/api/notifications?topic=projects').json()['items'])==1


def test_notification_titles_scoped_and_filtered(setup):
    v=setup
    pid,aid,mark=start(v)
    assert mark('review').status_code==200
    def latest(actor):
        return v[actor].get('/api/notifications?topic=projects').json()['items'][0]
    assert latest('requester')['project_title']=='Réfection installation'
    assert latest('pro')['project_title']=='Réfection installation'
    with v['mod'].connect() as c:
        c.execute('UPDATE projects SET title=? WHERE id=?',('Contact test@example.com',pid))
    assert latest('pro')['project_title']=='Chantier'
    with v['mod'].connect() as c:
        c.execute('UPDATE projects SET hidden=1 WHERE id=?',(pid,))
    assert 'project_title' not in latest('pro')
    assert 'project_title' not in latest('requester')
