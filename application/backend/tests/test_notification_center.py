"""Owner-scoped history beyond 100 entries, unread cursors and idempotent reading."""
from fastapi.testclient import TestClient
from test_lab_api import env,setup


def exercise_notification_history(mod,owner,owner_id,other,other_id):
    with mod.connect() as db:
        for i in range(123):
            db.execute('INSERT INTO notifications(recipient_id,event_type,entity_id,created_at,read_at) VALUES(?,?,?,?,?)',(owner_id,'new_message',i,mod.now(),mod.now() if i<30 else None))
        db.execute('INSERT INTO notifications(recipient_id,event_type,entity_id,created_at) VALUES(?,?,?,?)',(other_id,'new_message',99999,mod.now()))
    all_items=[];cursor=None
    for expected in [50,50,23]:
        data=owner.get('/api/notifications',params={'before_id':cursor} if cursor else {}).json()
        assert len(data['items'])==expected and data['unread']==93
        assert all(item['entity_id']!=99999 for item in data['items'])
        all_items.extend(data['items']);cursor=data['next_before_id']
    assert cursor is None and len({n['id'] for n in all_items})==123
    assert len(other.get('/api/notifications').json()['items'])==1
    unread=owner.get('/api/notifications?unread_only=true').json();assert len(unread['items'])==50
    older=owner.get('/api/notifications',params={'unread_only':True,'before_id':unread['next_before_id']}).json()
    assert len(older['items'])==43 and older['next_before_id'] is None
    assert all(x['read_at'] is None for x in unread['items']+older['items'])
    nid=unread['items'][0]['id'];assert other.post(f'/api/notifications/{nid}/read').status_code==404
    read=owner.post(f'/api/notifications/{nid}/read');assert read.status_code==200 and read.json()['unread']==92
    again=owner.post(f'/api/notifications/{nid}/read');assert again.json()==read.json()
    assert len(owner.get('/api/notifications').json()['items'])==50
    assert all(x['id']!=nid for x in owner.get('/api/notifications?unread_only=true').json()['items'])
    result=owner.post('/api/notifications/read-all');assert result.json()['count']==92 and result.json()['unread']==0
    assert owner.get('/api/notifications?unread_only=true').json()['items']==[]
    assert other.get('/api/notifications').json()['unread']==1


def test_notifications_older_than_100_remain_accessible_only_to_the_recipient(setup):
    v=setup
    v['requester'].headers['x-ucp-csrf']=v['rcsrf'];v['other'].headers['x-ucp-csrf']=v['ocsrf']
    exercise_notification_history(v['mod'],v['requester'],v['rid'],v['other'],v['oid'])


def test_notification_filter_parameters_and_writes_require_valid_authentication(setup):
    v=setup
    for path in ['/api/notifications?before_id=0','/api/notifications?before_id=-1','/api/notifications?unread_only=invalid']:
        assert v['requester'].get(path).status_code==422
    assert TestClient(v['mod'].app).get('/api/notifications?unread_only=true').status_code==401
    with v['mod'].connect() as db:nid=db.execute('INSERT INTO notifications(recipient_id,event_type,entity_id,created_at) VALUES(?,?,?,?)',(v['rid'],'new_message',1,v['mod'].now())).lastrowid
    assert v['requester'].post(f'/api/notifications/{nid}/read').status_code==403
    assert v['requester'].post('/api/notifications/read-all').status_code==403
    assert v['requester'].get('/api/notifications').json()['unread']==1


def test_new_notifications_do_not_disrupt_an_existing_unread_history_cursor(setup):
    v=setup
    with v['mod'].connect() as db:
        for i in range(53):db.execute('INSERT INTO notifications(recipient_id,event_type,entity_id,created_at) VALUES(?,?,?,?)',(v['rid'],'new_message',i,v['mod'].now()))
    first=v['requester'].get('/api/notifications?unread_only=true').json()
    with v['mod'].connect() as db:new=db.execute('INSERT INTO notifications(recipient_id,event_type,entity_id,created_at) VALUES(?,?,?,?)',(v['rid'],'new_message',1000,v['mod'].now())).lastrowid
    older=v['requester'].get('/api/notifications',params={'unread_only':True,'before_id':first['next_before_id']}).json()
    assert len(older['items'])==3 and older['unread']==54
    assert new not in {n['id'] for n in first['items']+older['items']}
    assert v['requester'].get('/api/notifications?unread_only=true').json()['items'][0]['id']==new


def test_notification_targets_follow_the_event_type_and_record_owner(setup):
    from test_lab_api import approve, project
    v=setup
    project(v)  # Keep project and application IDs distinct.
    job=project(v)
    approve(v)
    response=v['call'](v['pro'],v['pcsrf'],'post',f'/api/projects/{job}/apply')
    assert response.status_code==201
    aid=v['pro'].get('/api/my-applications').json()['items'][0]['id']
    assert job!=aid
    notice=v['requester'].get('/api/notifications').json()['items'][0]
    assert notice['target_project_id']==job and notice['entity_id']==aid
    with v['mod'].connect() as db:
        for event,entity in [('project_closed',job),('project_updated',aid),('project_updated',job)]:
            v['mod'].queue_notice(db,v['pid'],event,entity)
        v['mod'].queue_notice(db,v['oid'],'new_application',aid)
        v['mod'].queue_notice(db,v['iid'],'project_closed',job)
    notices=v['pro'].get('/api/notifications').json()['items']
    assert [n['target_application_id'] for n in notices[:3]]==[None,aid,aid]
    assert v['other'].get('/api/notifications').json()['items'][0]['target_project_id'] is None
    assert v['intruder'].get('/api/notifications').json()['items'][0]['target_application_id'] is None


def test_topics_cover_all_events_and_preserve_unseen_and_other_accounts(setup):
    v=setup
    mod=v['mod']
    events=[event for group in mod.NOTICE_TOPICS.values() for event in group]
    assert sorted(events)==sorted(mod.NOTIFICATION_TYPES)
    owner=v['requester']
    owner.headers['x-ucp-csrf']=v['rcsrf']
    with mod.connect() as db:
        for i in range(52):
            mod.queue_notice(db,v['rid'],'new_message',i+1)
        mod.queue_notice(db,v['rid'],'report_resolved',123)
        mod.queue_notice(db,v['oid'],'new_message',234)
    route='/api/notifications'
    params={'topic':'messages','unread_only':True}
    page=owner.get(route,params=params).json()
    assert (page['unread'],page['topic_unread'],len(page['items']))==(53,52,50)
    cutoff=page['items'][0]['id']
    older=owner.get(route,params=dict(params,before_id=page['next_before_id'])).json()
    assert len(older['items'])==2 and older['next_before_id'] is None
    with mod.connect() as db:
        mod.queue_notice(db,v['rid'],'new_message',345)
    assert owner.post(route+'/read-all?topic=missing').status_code==422
    write={'topic':'messages','through_id':cutoff}
    assert owner.post(route+'/read-all',params=write).json()=={'ok':True,'count':52,'unread':2,'topic_unread':1}
    assert owner.post(route+'/read-all',params=write).json()['count']==0
    remaining=owner.get(route,params=params).json()['items']
    assert [row['entity_id'] for row in remaining]==[345]
    read=owner.post(f"{route}/{remaining[0]['id']}/read?topic=messages").json()
    assert read['unread']==1 and read['topic_unread']==0
    assert owner.get(route+'?topic=support').json()['topic_unread']==1
    assert v['other'].get(route+'?topic=messages').json()['topic_unread']==1


def test_reply_requires_matching_recipient_case_owner_event_and_resolved_case(setup):
    v=setup
    client=v['requester']
    with v['mod'].connect() as db:
        stamp=v['mod'].now()
        ticket=db.execute("""INSERT INTO support_tickets(owner_id,subject,category,body,status,response,created_at)
                             VALUES(?,?,?,?,?,?,?)""",(v['rid'],'Mon chantier','project','Question privée','resolved','Réponse ticket',stamp)).lastrowid
        db.execute("""INSERT INTO reports(id,reporter_id,kind,target_id,reason,status,resolution,created_at)
                      VALUES(?,?,?,?,?,?,?,?)""",(ticket,v['rid'],'message',19,'Signalement privé','resolved','Réponse signalement',stamp))
        def notice(owner,event):
            return db.execute('INSERT INTO notifications(recipient_id,event_type,entity_id,created_at) VALUES(?,?,?,?)',
                              (owner,event,ticket,stamp)).lastrowid
        support=notice(v['rid'],'support_resolved')
        report=notice(v['rid'],'report_resolved')
        other=notice(v['oid'],'support_resolved')
        wrong=notice(v['rid'],'new_message')
        for _ in range(55):notice(v['rid'],'new_message')
    def url(key):return f'/api/notifications/{key}/reply'
    assert support not in [n['id'] for n in client.get('/api/notifications').json()['items']]
    assert client.get(url(support)).json()=={'id':ticket,'subject':'Mon chantier','request':'Question privée','reply':'Réponse ticket'}
    assert client.get(url(report)).json()=={'id':ticket,'kind':'message','target_id':19,'request':'Signalement privé','reply':'Réponse signalement'}
    for actor,key in [(client,wrong),(client,other),(v['other'],other),(v['other'],support),(v['admin'],report)]:
        assert actor.get(url(key)).status_code==404
    assert TestClient(v['mod'].app).get(url(support)).status_code==401
    with v['mod'].connect() as db:
        db.execute("UPDATE support_tickets SET status='open' WHERE id=?",(ticket,))
    assert client.get(url(support)).status_code==404
