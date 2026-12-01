"""Owner-scoped application lifecycle and actionable chat states."""
from test_lab_api import env,setup,approve,project


def test_application_tracking_explains_access_and_preserves_actual_status(setup):
    v=setup;approve(v);pid=project(v);call=v['call']
    aid=call(v['pro'],v['pcsrf'],'post',f'/api/projects/{pid}/apply').json()['id']
    def row():return next(x for x in v['pro'].get('/api/my-applications').json()['items'] if x['id']==aid)
    item=row();assert item['status']=='pending' and item['conversation_state']=='not_selected' and item['submitted_at']
    assert v['intruder'].get('/api/my-applications').json()['items']==[]
    assert v['requester'].get('/api/my-applications').status_code==403
    assert not {'email','siren','requester_id','professional_id','subscription_active'}&set(item)
    assert call(v['requester'],v['rcsrf'],'post',f'/api/applications/{aid}/accept').status_code==200
    assert row()['conversation_state']=='test_access_required'
    assert v['pro'].get(f'/api/conversations/{aid}/messages').status_code==403
    approve(v,paid=True);assert row()['conversation_state']=='available'
    with v['mod'].connect() as db:db.execute('UPDATE projects SET hidden=1 WHERE id=?',(pid,))
    assert row()['conversation_state']=='unavailable'
    with v['mod'].connect() as db:db.execute('UPDATE projects SET hidden=0 WHERE id=?',(pid,));db.execute('UPDATE users SET suspended=1 WHERE id=?',(v['rid'],))
    assert row()['conversation_state']=='unavailable'
    with v['mod'].connect() as db:db.execute('UPDATE users SET suspended=0 WHERE id=?',(v['rid'],))
    assert call(v['requester'],v['rcsrf'],'post',f'/api/projects/{pid}/close').status_code==200
    item=row();assert item['status']=='accepted' and item['project_status']=='closed' and item['conversation_state']=='closed'
    assert v['pro'].get(f'/api/conversations/{aid}/messages').status_code==403


def test_withdrawn_application_keeps_its_history_and_remains_private(setup):
    v=setup;approve(v);pid=project(v);call=v['call']
    aid=call(v['pro'],v['pcsrf'],'post',f'/api/projects/{pid}/apply').json()['id']
    assert call(v['pro'],v['pcsrf'],'post',f'/api/applications/{aid}/withdraw').status_code==200
    item=v['pro'].get('/api/my-applications').json()['items'][0]
    assert item['status']=='withdrawn' and item['conversation_state']=='not_selected'
    assert call(v['pro'],v['pcsrf'],'post',f'/api/projects/{pid}/apply').status_code==409
    assert v['intruder'].get('/api/my-applications').json()['items']==[]


def test_linked_application_explains_inactive_profile_without_opening_chat(setup):
    v=setup;approve(v,paid=True);call=v['call'];pid=project(v)
    assert call(v['pro'],v['pcsrf'],'post','/api/enterprise',json={'label':'Entreprise fictive'}).status_code==201
    linked=call(v['pro'],v['pcsrf'],'post','/api/enterprise/artisans',json={'alias':'Profil fictif','trades':['plomberie'],'zones':['Toulouse']}).json()['id']
    aid=call(v['pro'],v['pcsrf'],'post',f'/api/projects/{pid}/apply-linked/{linked}').json()['id']
    assert call(v['requester'],v['rcsrf'],'post',f'/api/applications/{aid}/accept').status_code==200
    assert call(v['pro'],v['pcsrf'],'post',f'/api/enterprise/artisans/{linked}/set-active',json={'active':False}).status_code==200
    item=v['pro'].get('/api/my-applications').json()['items'][0]
    assert item['linked_artisan_alias']=='Profil fictif' and item['conversation_state']=='linked_inactive'
    assert v['pro'].get(f'/api/conversations/{aid}/messages').status_code==403


def test_project_detail_returns_only_the_viewers_application(setup):
    v=setup;approve(v);approve(v,who='intruder');pid=project(v);call=v['call']
    # A second eligible professional sees no application belonging to the first.
    assert call(v['intruder'],v['icsrf'],'post','/api/profile',json={'trade':'plomberie','town':'Toulouse','siren':'123456790'}).status_code==200
    approve(v,who='intruder')
    path=f'/api/v4/projects/{pid}'
    assert v['pro'].get(path).json()['own_application'] is None
    aid=call(v['pro'],v['pcsrf'],'post',f'/api/projects/{pid}/apply').json()['id']
    assert v['pro'].get(path).json()['own_application']=={'id':aid,'status':'pending'}
    assert v['intruder'].get(path).json()['own_application'] is None
    assert 'own_application' not in v['requester'].get(path).json()
    assert v['other'].get(path).status_code==404
    assert call(v['pro'],v['pcsrf'],'post',f'/api/applications/{aid}/withdraw').status_code==200
    assert v['pro'].get(path).json()['own_application']=={'id':aid,'status':'withdrawn'}


def test_message_pagination_keeps_each_private_history_complete(setup):
    v=setup
    approve(v,paid=True)
    conversations=[]
    for _ in range(2):
        pid=project(v)
        aid=v['call'](v['pro'],v['pcsrf'],'post',f'/api/projects/{pid}/apply').json()['id']
        assert v['call'](v['requester'],v['rcsrf'],'post',f'/api/applications/{aid}/accept').status_code==200
        conversations.append(aid)

    def insert(start,end):
        with v['mod'].connect() as db:
            for number in range(start,end):
                for thread in conversations:
                    db.execute('INSERT INTO messages(application_id,sender_id,body,created_at) VALUES(?,?,?,?)',
                               (thread,v['rid'],f'{thread}-{number}','2026-12-01T10:00:00Z'))

    insert(0,85)
    path=f'/api/conversations/{conversations[0]}/messages'
    latest=v['requester'].get(path,params={'limit':40}).json()
    assert len(latest['items'])==40
    insert(85,92)  # Incoming messages while the participant is reading older pages.
    rows=latest['items'][:]
    cursor=latest['next_before_id']
    while cursor:
        older=v['pro'].get(path,params={'limit':40,'before_id':cursor}).json()
        rows=older['items']+rows
        cursor=older['next_before_id']
    for more in (True,True,False):
        newer=v['pro'].get(path,params={'after_id':rows[-1]['id'],'limit':3}).json()
        assert newer['more_recent'] is more
        rows.extend(newer['items'])
    assert [row['body'] for row in rows]==[f'{conversations[0]}-{i}' for i in range(92)]
    assert v['pro'].get(path).json()=={'items':rows}
    assert v['pro'].get(path,params={'after_id':rows[-1]['id']}).json()['items']==[]
    for params in ({'before_id':1,'after_id':1},{'limit':101},{'after_id':0}):
        assert v['pro'].get(path,params=params).status_code==422
    with v['mod'].connect() as db:
        db.execute('UPDATE profiles SET subscription_active=0 WHERE user_id=?',(v['pid'],))
    for cursor_name in ('before_id','after_id'):
        params={cursor_name:rows[43]['id']}
        assert v['intruder'].get(path,params=params).status_code==403
        assert v['pro'].get(path,params=params).status_code==403


def test_conversation_directory_orders_activity_without_disclosing_locked_history(setup):
    v=setup
    approve(v,paid=True)
    aids=[]
    for _ in range(3):
        pid=project(v)
        aid=v['call'](v['pro'],v['pcsrf'],'post',f'/api/projects/{pid}/apply').json()['id']
        assert v['call'](v['requester'],v['rcsrf'],'post',f'/api/applications/{aid}/accept').status_code==200
        aids.append(aid)
    for aid in [aids[1],aids[0]]:
        sent=v['call'](v['pro'],v['pcsrf'],'post',f'/api/conversations/{aid}/messages',json={'body':'Message de test privé.'})
        assert sent.status_code==201
    for participant in (v['requester'],v['pro']):
        rows=participant.get('/api/conversations').json()['items']
        assert [row['application_id'] for row in rows]==aids
        assert rows[0]['last_message_at'] and rows[1]['last_message_at'] and rows[2]['last_message_at'] is None
        assert all('body' not in row for row in rows)
    with v['mod'].connect() as db:
        db.execute('UPDATE profiles SET subscription_active=0 WHERE user_id=?',(v['pid'],))
    rows=v['requester'].get('/api/conversations').json()['items']
    assert [row['application_id'] for row in rows]==aids[::-1]
    assert all(row['last_message_at'] is None for row in rows)
    assert v['other'].get('/api/conversations').json()['items']==[]
