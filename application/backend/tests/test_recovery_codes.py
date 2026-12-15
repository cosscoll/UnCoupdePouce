"""Private beta recovery, real API requests using the disposable lab fixture."""
from concurrent.futures import ThreadPoolExecutor
from fastapi.testclient import TestClient
from test_lab_api import env
from test_password_change import account, sign_in, OLD, NEW

PATH='/api/account/recovery'
RESET='/api/v4/account/reset'

def manage(c,op='create',password=OLD):
    return c.post(PATH,json={'operation':op,'current_password':password})

def redeem(m,code,password=NEW):
    return TestClient(m.app).post(RESET,json={'token':code,'password':password})

def test_code_rotation_and_private_session_revocation(env):
    m=env[0]
    email='pro@recovery.test'
    c,uid=account(m,email,'professional')
    second=TestClient(m.app)
    assert sign_in(second,email,OLD).status_code==200
    other,_=account(m,'other@recovery.test')
    assert manage(TestClient(m.app)).status_code==401
    assert c.post(PATH,json={},headers={'x-ucp-csrf':'invalid'}).status_code==403
    assert manage(c,password='incorrect').status_code==403
    assert c.get('/api/account/sessions').json()['recovery_expires'] is None
    first=manage(c).json()['code']
    response=manage(c)
    assert 'no-store' in response.headers['cache-control']
    code=response.json()['code']
    assert first!=code and redeem(m,first).status_code==400
    assert c.get('/api/account/sessions').json()['recovery_expires']==response.json()['expires']
    assert other.get('/api/account/sessions').json()['recovery_expires'] is None
    with m.connect() as db:
        records=db.execute('SELECT token_hash FROM resets WHERE user_id=?',(uid,)).fetchall()
        assert [x[0] for x in records]==[m.hash_token(code)]
    for path in ('/api/account/export','/api/account/activity','/api/account/sessions','/api/notifications'):
        result=c.get(path)
        assert result.status_code==200
        assert code not in result.text and m.hash_token(code) not in result.text and OLD not in result.text
    for secret in ('tiny',OLD):
        failure=redeem(m,code,secret)
        assert failure.status_code==422 and code not in failure.text and secret not in failure.text
    assert redeem(m,code).status_code==200
    assert redeem(m,code).status_code==400
    assert c.get('/api/session').status_code==second.get('/api/session').status_code==401
    assert other.get('/api/session').status_code==200
    assert sign_in(c,email,OLD).status_code==401
    assert sign_in(c,email,NEW).status_code==200
    assert c.get('/api/account/sessions').json()['recovery_expires'] is None
    assert c.get('/api/notifications?topic=account').json()['items'][0]['event_type']=='password_recovered'

def test_revocation_expiration_suspension_and_password_change(env):
    m=env[0]
    c,uid=account(m,'part@recovery.test')
    code=manage(c).json()['code']
    assert manage(c,'revoke').status_code==200
    assert redeem(m,code).status_code==400
    code=manage(c).json()['code']
    with m.connect() as db:db.execute('UPDATE resets SET expires=1 WHERE user_id=?',(uid,))
    assert redeem(m,code).status_code==400
    code=manage(c).json()['code']
    with m.connect() as db:db.execute('UPDATE users SET suspended=1 WHERE id=?',(uid,))
    assert redeem(m,code).status_code==400
    with m.connect() as db:db.execute('UPDATE users SET suspended=0 WHERE id=?',(uid,))
    assert c.post('/api/account/password',json={'current_password':OLD,'new_password':NEW}).status_code==200
    assert redeem(m,code,OLD).status_code==400

def test_double_redemption_has_one_winner(env):
    m=env[0]
    c,_=account(m,'race@recovery.test')
    code=manage(c).json()['code']
    with ThreadPoolExecutor(max_workers=2) as pool:
        statuses=list(pool.map(lambda p:redeem(m,code,p).status_code,[NEW,NEW+'!']))
    assert sorted(statuses)==[200,400]

def test_no_shared_or_admin_self_service(env):
    m,_,_,admin,csrf=env
    c,_=account(m,'camille@ucp.test')
    admin.headers['x-ucp-csrf']=csrf
    for user in [c,admin]:
        assert user.get('/api/account/sessions').json()['recovery_available'] is False
        assert manage(user).status_code==403

def test_late_notification_stays_unread(env):
    m=env[0]
    c,_=account(m,'late@recovery.test')
    manage(c)
    first=c.get('/api/notifications').json()['items'][0]['id']
    manage(c,'revoke')
    res=c.post('/api/notifications/read-all?through_id='+str(first))
    assert res.json()['unread']==1
    assert c.get('/api/notifications?unread_only=true').json()['items'][0]['event_type']=='recovery_revoked'

def test_view_follows_only_the_right_account(env):
    m=env[0]
    email='filters@recovery.test'
    c,_=account(m,email)
    other,_=account(m,'different@recovery.test')
    path='/api/account/notification-view'
    view={'topic':'messages','unread_only':True}
    assert c.put(path,json=view,headers={'x-ucp-csrf':'invalid'}).status_code==403
    assert c.put(path,json=dict(view,topic='unknown')).status_code==422
    assert c.put(path,json=dict(view,unread_only='false')).status_code==422
    assert c.put(path,json=view).json()==view
    assert c.get('/api/session').json()['notification_view']==view
    assert c.get('/api/account/export').json()['notification_view']==view
    assert sign_in(TestClient(m.app),email,OLD).json()['notification_view']==view
    assert other.get('/api/session').json()['notification_view']=={'topic':'all','unread_only':False}
    manage(c)
    assert c.get('/api/notifications').json()['unread']==1

def test_invalid_credential_payload_never_reflected(env):
    c=TestClient(env[0].app)
    sample='private-test-value-'*9
    for route in ['login','register']:
        bad=c.post('/api/'+route,json={'password':sample})
        assert bad.status_code==422 and sample not in bad.text

def test_operator_reset_compatibility_and_lock_cleanup(env):
    import time
    m=env[0]
    email='manual@recovery.test'
    c,uid=account(m,email)
    code='temporary-operator-test-code'
    stamp=int(time.time())
    with m.connect() as db:
        db.execute('INSERT INTO resets VALUES(?,?,?)',(m.hash_token(code),uid,stamp+900))
        db.execute('INSERT INTO auth_failures VALUES(?,5,?,?)',(email,stamp,stamp+900))
        db.execute('INSERT INTO password_change_attempts VALUES(?,5,?,?)',(uid,stamp,stamp+900))
    assert redeem(m,code).status_code==200
    assert sign_in(c,email,NEW).status_code==200
    assert manage(c,password=NEW).status_code==200

def test_overview_excludes_bulk_content_but_explicit_export_is_complete(env):
    m=env[0]
    c,uid=account(m,'overview@recovery.test')
    other,_=account(m,'another@recovery.test')
    with m.connect() as db:
        draft=db.execute("INSERT INTO drafts(owner_id,payload,updated_at) VALUES(?,?,?)",(uid,'{"title":"Test"}','t')).lastrowid
        db.execute("INSERT INTO photos(draft_id,body,created_at) VALUES(?,?,?)",(draft,b'x'*500000,'t'))
        db.execute("""INSERT INTO projects(requester_id,title,description,trade,town,created_at)
                      VALUES(?,'Test','Description privée','peinture','Lyon','t')""",(uid,))
    manage(c)
    light=c.get('/api/account/overview')
    full=c.get('/api/account/export')
    assert light.status_code==full.status_code==200
    assert light.json()['counts']=={'projects':1,'applications':0,'messages':0}
    assert light.json()['sessions']==c.get('/api/account/sessions').json()
    assert light.json()['activity']==c.get('/api/account/activity').json()['items']
    assert len(light.content)<2000 and len(full.content)>600000
    assert 'Description privée' not in light.text and len(full.json()['own_photos'])==1
    assert other.get('/api/account/overview').json()['counts']['projects']==0
    assert not other.get('/api/account/export').json()['own_photos']
    print('Payload bytes: overview',len(light.content),'export',len(full.content))

def test_disconnect_only_selected_session(env):
    m=env[0]
    email='devices@recovery.test'
    c,uid=account(m,email)
    mobile=TestClient(m.app,headers={'User-Agent':'Android test-private-value Chrome/100'})
    second=TestClient(m.app,headers={'User-Agent':'Windows Firefox/110'})
    other,_=account(m,'unrelated@recovery.test')
    for client in (mobile,second):assert sign_in(client,email,OLD).status_code==200
    response=c.get('/api/account/sessions')
    items=response.json()['devices']
    assert len(items)==3 and items[0]['current'] and not items[0]['reference']
    assert 'test-private-value' not in response.text
    for client in (c,mobile,second):
        cookie=client.cookies.get('ucp_lab_sid')
        assert cookie not in response.text and m.hash_token(cookie) not in response.text
    ref=next(x['reference'] for x in items if x['family']=='Android · Chrome')
    url='/api/account/sessions/'+ref+'/revoke'
    assert other.post(url).status_code==404
    assert second.post(url).status_code==404
    assert mobile.post(url).status_code==404
    assert c.post(url,headers={'x-ucp-csrf':'invalid'}).status_code==403
    assert c.post(url).status_code==200
    assert mobile.get('/api/session').status_code==401
    assert c.post(url).status_code==404
    for client in (c,second,other):assert client.get('/api/session').status_code==200
    assert c.get('/api/account/sessions').json()['active_sessions']==2
    assert c.get('/api/notifications?topic=account').json()['items'][0]['event_type']=='session_removed'
    with m.connect() as db:
        assert db.execute('SELECT COUNT(*) FROM session_devices WHERE family=?',('Android · Chrome',)).fetchone()[0]==0
