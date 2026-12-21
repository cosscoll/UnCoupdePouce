"""Local volume and visibility checks using disposable SQLite accounts."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from unittest.mock import patch
from test_lab_api import env, setup, approve


def seed(v, first, end):
    stamp = v['mod'].now()
    with v['mod'].connect() as c:
        c.execute('BEGIN IMMEDIATE')
        for i in range(first, end):
            project = c.execute("""INSERT INTO projects(requester_id,title,description,trade,town,created_at,status)
                VALUES(?,?,?,?,?,?,'selected')""", (v['rid'], f'Cuisine {i}', 'Travaux de plomberie', 'plomberie', 'Toulouse', stamp)).lastrowid
            aid = c.execute("""INSERT INTO applications(project_id,professional_id,status,created_at)
                VALUES(?,?,'accepted',?)""", (project, v['pid'], stamp)).lastrowid
            for sender in [v['rid'], v['pid']]*5:
                c.execute('INSERT INTO messages(application_id,sender_id,body,created_at) VALUES(?,?,?,?)',
                          (aid, sender, 'Message de test', stamp))
        c.commit()


def test_inbox_query_budget(setup):
    v = setup
    approve(v, paid=True)
    connect = v['mod'].connect
    statements = []

    @contextmanager
    def traced():
        with connect() as c:
            c.set_trace_callback(statements.append)
            yield c

    counts = []
    for first, end in [(0, 1), (1, 1000)]:
        seed(v, first, end)
        for key, path in [('pro','my-applications'), ('pro','conversations'), ('requester','conversations')]:
            statements.clear()
            with patch.object(v['mod'], 'connect', traced):
                r = v[key].get('/api/'+path)
            assert r.status_code == 200 and len(r.json()['items']) == end
            assert 'chat_access' not in r.text
            if path == 'my-applications':
                assert all(a['conversation_state']=='available' for a in r.json()['items'])
            else:
                assert r.json()['items'][0]['application_id'] == end
            counts.append(sum(s.strip().upper().startswith('SELECT') for s in statements))
    print('SELECT counts for 1 and 1000', counts)
    assert counts[:3] == counts[3:] and max(counts) < 15
    with ThreadPoolExecutor(max_workers=4) as pool:
        calls = [pool.submit(v[key].get, path) for key,path in [
            ('pro','/api/my-applications'), ('requester','/api/conversations'),
            ('pro','/api/conversations'), ('requester','/api/conversations/1/messages?limit=4')]]
        assert [len(call.result().json()['items']) for call in calls] == [1000,1000,1000,4]


def test_batch_visibility(setup):
    v = setup
    approve(v)
    seed(v, 0, 3)
    with v['mod'].connect() as c:
        c.execute('UPDATE projects SET hidden=1 WHERE id=1')
        c.execute('UPDATE projects SET suspended=1 WHERE id=2')
    for key in ['pro','requester']:
        rows = v[key].get('/api/conversations').json()['items']
        assert len(rows)==1 and rows[0]['application_id']==3 and not rows[0]['last_message_at']
    for key in ['intruder','other']:
        assert v[key].get('/api/conversations').json()['items']==[]
    def states():
        return [r['conversation_state'] for r in v['pro'].get('/api/my-applications').json()['items']]
    assert states()==['test_access_required','project_suspended','unavailable']
    with v['mod'].connect() as c:
        c.execute('UPDATE users SET suspended=1 WHERE id=?',(v['rid'],))
    assert states()[0]=='unavailable'
    assert v['pro'].get('/api/conversations').json()['items']==[]


HOME = {'X-UCP-Inbox':'home'}


def test_home_transfer_and_priority(setup):
    v = setup
    approve(v, paid=True)
    seed(v, 0, 1000)
    with v['mod'].connect() as c:
        for uid in (v['pid'], v['rid']):
            for aid in (1, 2):
                c.execute("INSERT INTO notifications(recipient_id,event_type,entity_id,created_at) VALUES(?,'new_message',?,?)",
                          (uid, aid, v['mod'].now()))
        c.execute('UPDATE projects SET suspended=1 WHERE id=2')
        c.execute("UPDATE projects SET status='open' WHERE id=3")
        c.execute("UPDATE applications SET status='pending' WHERE id=3")
        c.execute('INSERT INTO candidate_tracking(application_id,reviewed_at,revision) VALUES(3,?,1)', (v['mod'].now(),))
    for role, path in [('pro','my-applications'),('requester','conversations'),('pro','conversations')]:
        full = v[role].get('/api/'+path)
        home = v[role].get('/api/'+path, headers=HOME)
        assert full.status_code==home.status_code==200
        print(role, path, len(full.content), len(home.content))
        assert len(home.content)*100 < len(full.content)
        data = home.json()
        rows = data['items']
        key = 'id' if path=='my-applications' else 'application_id'
        assert [x[key] for x in rows[:3]] == [1000,999,998]
        if path=='my-applications':
            assert [x[key] for x in rows[3:]] == [3,2]
            assert data['pending_count']==data['reviewed_count']==data['blocked_count']==1
            assert data['accepted_count']==999
            assert rows[-1]['conversation_state']=='project_suspended'
            assert all('history' not in x and 'chat_access' not in x for x in rows)
        else:
            assert rows[:3]==full.json()['items'][:3]
            assert data['total']==data['accessible_count']==998
            assert [x[key] for x in rows[3:]]==[1]


def test_empty_locked_closed_home(setup):
    v = setup
    approve(v)
    seed(v,0,9)
    with v['mod'].connect() as c:
        c.execute("UPDATE projects SET status='closed' WHERE id=1")
        c.execute("UPDATE projects SET hidden=1 WHERE id=2")
    for key in ['pro','requester']:
        data = v[key].get('/api/conversations',headers=HOME).json()
        assert data['total']==7 and data['accessible_count']==0
        assert len(data['items'])==3 and all(not row['last_message_at'] for row in data['items'])
    for key in ['other','intruder']:
        assert v[key].get('/api/conversations',headers=HOME).json()==dict(items=[],total=0,accessible_count=0)
    assert v['intruder'].get('/api/my-applications',headers=HOME).json()==dict(items=[],pending_count=0,
        accepted_count=0,blocked_count=0,reviewed_count=0)
    info = v['pro'].get('/api/my-applications',headers=HOME).json()
    assert info['blocked_count']==info['accepted_count']==8
    for path in ['my-applications','conversations']:
        assert v['pro'].get('/api/'+path,headers={'X-UCP-Inbox':'all'}).status_code==422
