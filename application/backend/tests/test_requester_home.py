import json
from test_lab_api import env,setup

HOME={'X-UCP-Projects':'requester-home'}
DRAFTS={'X-UCP-Drafts':'home'}


def test_requester_priorities_and_volume(setup):
    v=setup
    client=v['requester']
    with v['mod'].connect() as c:
        c.execute('BEGIN IMMEDIATE')
        for i in range(1,1001):
            c.execute("""INSERT INTO projects(requester_id,title,description,trade,town,created_at,status)
                VALUES(?,?,?,?,?,?,?)""",(v['rid'],f'Cuisine {i}','Travaux de plomberie. '*12,'plomberie','Toulouse',v['mod'].now(),
                'closed' if i in (2,1000) else 'selected' if i==3 else 'open'))
        for project, state in [(1,'pending'),(2,'accepted'),(4,'pending')]:
            c.execute('INSERT INTO applications(project_id,professional_id,status,created_at) VALUES(?,?,?,?)',
                      (project,v['pid'],state,v['mod'].now()))
        c.execute('INSERT INTO candidate_tracking(application_id,reviewed_at,revision) VALUES(1,?,1)',(v['mod'].now(),))
        c.execute('UPDATE projects SET suspended=1 WHERE id=4')
        c.commit()
    full=client.get('/api/projects')
    preview=client.get('/api/projects',headers=HOME)
    assert full.status_code==preview.status_code==200
    print('projects',len(full.content),len(preview.content))
    assert len(preview.content)*100<len(full.content)
    data=preview.json()
    assert data['active_count']==998 and data['has_selected'] and data['open_id']==999
    assert [p['id'] for p in data['items']]==[999,998,997]
    assert 'description' not in preview.text and data['only_feedback']['id']==2
    assert data['waiting_count']==data['pending_total']==1 and data['unreviewed_total']==0
    assert data['only_waiting']==dict(id=1,title='Cuisine 1')
    with v['mod'].connect() as c:
        c.execute('UPDATE projects SET suspended=0 WHERE id=4')
    data=client.get('/api/projects',headers=HOME).json()
    assert data['only_waiting'] is None and data['waiting_count']==data['pending_total']==2
    assert data['unreviewed_total']==1
    assert v['other'].get('/api/projects',headers=HOME).json()['active_count']==0
    assert v['pro'].get('/api/projects',headers=HOME).status_code==422
    assert client.get('/api/projects?status=open',headers=HOME).status_code==422


def test_private_latest_draft_and_photo_grouping(setup):
    v=setup
    client=v['requester']
    path='/api/v4/drafts'
    with v['mod'].connect() as c:
        stamp=v['mod'].now()
        for i in range(1,31):
            c.execute('INSERT INTO drafts(owner_id,payload,updated_at) VALUES(?,?,?)',
                      (v['rid'],json.dumps(dict(title=f'Lot {i}',description='Privé '*200)),stamp))
            c.execute('INSERT INTO photos(draft_id,body,created_at) VALUES(?,?,?)',(i,b'fixture',stamp))
    full=client.get(path)
    preview=client.get(path,headers=DRAFTS)
    print('drafts',len(full.content),len(preview.content))
    assert len(preview.content)*100<len(full.content)
    assert preview.json()==dict(total=30,items=[dict(id=i,title=f'Lot {i}') for i in (30,29,28)])
    assert all(r['photos']==[r['id']] for r in full.json()['items'])
    assert v['other'].get(path,headers=DRAFTS).json()==dict(total=0,items=[])
    assert v['other'].get(path+'/30').status_code==404
    assert v['pro'].get(path+'/30').status_code==403
    assert client.get(path+'/99999999999999999999999').status_code==404
    with v['mod'].connect() as c:
        c.execute('UPDATE drafts SET payload=?,version=2 WHERE id=30',(json.dumps(dict(title='Dernière version')),))
    draft=client.get(path+'/30').json()
    assert draft['version']==2 and draft['title']=='Dernière version' and draft['photos']==[30]
    with v['mod'].connect() as c:
        c.execute("INSERT INTO projects(requester_id,title,description,trade,town,created_at) VALUES(?,?,?,?,?,?)",
                  (v['rid'],'Cuisine','Travaux','plomberie','Toulouse',stamp))
        c.execute('UPDATE drafts SET project_id=1 WHERE id=30')
        c.execute('DELETE FROM drafts WHERE id=29')
    assert client.get(path+'/30').status_code==409
    assert client.get(path+'/29').status_code==404
    assert client.get(path,headers=DRAFTS).json()['total']==28
