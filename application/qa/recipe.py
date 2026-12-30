"""R23/R27. Run in a new process. No hosted database or application is used."""
import argparse
import json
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
            if name == 'Camille':
                second_credentials = credentials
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
    return {key:value[1] for key,value in actors.items()}, last, second_credentials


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


def exercise_writes(app, base, tokens, aid):
    """Run after browser assertions, which require the original 55 messages."""
    endpoint = f'/api/conversations/{aid}/messages'
    auth, users = {}, {}
    with httpx.Client(base_url=base, trust_env=False) as client:
        for actor, token in tokens.items():
            headers = {'Cookie': 'ucp_lab_sid=' + token}
            session = client.get('/api/session', headers=headers).raise_for_status().json()
            users[actor] = session['id']
            auth[actor] = {**headers, 'x-ucp-csrf': session['csrf']}

    def counts():
        with app.connect() as c:
            return tuple(c.execute(sql, (aid,)).fetchone()[0] for sql in (
                'SELECT COUNT(*) FROM messages WHERE application_id=?',
                'SELECT COUNT(*) FROM message_retries WHERE application_id=?',
                "SELECT COUNT(*) FROM notifications WHERE event_type='new_message' AND entity_id=?"))

    def batch(entries):
        start_line = threading.Barrier(len(entries), timeout=15)

        def post(entry):
            actor, key, body = entry
            headers = {**auth[actor], 'Idempotency-Key': key}
            with httpx.Client(base_url=base, trust_env=False, timeout=20) as client:
                start_line.wait()
                start = time.perf_counter()
                response = client.post(endpoint, headers=headers, json={'body': body})
                elapsed = 1000 * (time.perf_counter() - start)
                return response.status_code, response.json().get('id'), elapsed

        with ThreadPoolExecutor(max_workers=len(entries)) as pool:
            return list(pool.map(post, entries))

    initial = counts()
    duplicate = ('Camille', 'reprise_message_0001', 'Quel jour pour une visite ?')
    first = batch([duplicate] * 4)
    assert all(status == 201 and mid for status, mid, _ in first), first
    assert len({mid for _, mid, _ in first}) == 1, first
    after_retry = tuple(n + 1 for n in initial)
    assert counts() == after_retry
    denied = batch([('Camille', duplicate[1], 'Texte différent'),
                    ('Autre', 'reprise_message_test', 'Message hors du fil')])
    assert denied[0][0] == 409 and denied[1][0] in (403, 404), denied
    assert counts() == after_retry

    expected = {first[0][1]: duplicate}
    timings = []
    for i in range(5):
        # Both senders deliberately reuse the same keys, scoped by sender.
        entries = [(('Camille', 'Atelier')[j % 2], f'reprise_lot_{i:03d}_{j//2:03d}',
                    f'Essai fictif {i} numéro {j}') for j in range(4)]
        for entry, (status, mid, elapsed) in zip(entries, batch(entries)):
            assert status == 201 and mid and mid not in expected, (status, mid)
            expected[mid] = entry
            timings.append(elapsed)

    delta = [a - b for a, b in zip(counts(), initial)]
    assert delta == [21, 21, 21], delta
    with app.connect() as c:
        rows = c.execute("""SELECT m.id, m.sender_id, m.body, r.retry_key
            FROM messages m JOIN message_retries r ON r.message_id=m.id
            AND r.application_id=m.application_id AND r.sender_id=m.sender_id
            WHERE m.application_id=?""", (aid,)).fetchall()
        actual = {r['id']: (r['sender_id'], r['retry_key'], r['body']) for r in rows}
        assert actual == {mid: (users[actor], key, body)
                          for mid, (actor, key, body) in expected.items()}
        recipients = c.execute("""SELECT recipient_id, COUNT(*) AS total FROM notifications
            WHERE event_type='new_message' AND entity_id=? GROUP BY recipient_id""", (aid,)).fetchall()
        assert {r['recipient_id']: r['total'] for r in recipients} == {
            users['Atelier']: 11, users['Camille']: 10}
    print('R27 writes', json.dumps(dict(
        messages=delta[0], notifications=delta[2], retry_rows=delta[1],
        duplicate_send_count=4, duplicate_saved=1, conflict=denied[0][0], outside=denied[1][0],
        independent_writes=len(timings), median_ms=round(statistics.median(timings), 1),
        p95_ms=round(sorted(timings)[18], 1))))


def exercise_mixed(app, base, tokens, second_credentials):
    """Three real HTTP readers and three writers, with deterministic page boundaries."""
    with app.connect() as c:
        threads = [row[0] for row in c.execute(
            "SELECT id FROM applications WHERE status='accepted' ORDER BY id LIMIT 3").fetchall()]
        original = {aid: [row[0] for row in c.execute(
            'SELECT id FROM messages WHERE application_id=? ORDER BY id', (aid,)).fetchall()]
            for aid in threads}
    assert len(threads) == 3 and all(len(ids) == 10 for ids in original.values())
    actors = ('Camille', 'Atelier')
    headers, users = {}, {}
    history, recent, sent = {}, {}, {aid: [] for aid in threads}
    reads, writes = [], []

    def ids(page):
        return [row['id'] for row in page['items']]

    def endpoint(aid):
        return f'/api/conversations/{aid}/messages'

    with httpx.Client(base_url=base, trust_env=False, timeout=20) as client:
        for actor in actors:
            cookie = {'Cookie': 'ucp_lab_sid=' + tokens[actor]}
            session = client.get('/api/session', headers=cookie).raise_for_status().json()
            headers[actor] = {**cookie, 'x-ucp-csrf': session['csrf']}
            users[actor] = session['id']
        for aid in threads:
            page = client.get(endpoint(aid), params={'limit': 2},
                              headers=headers['Camille']).raise_for_status().json()
            history[aid], recent[aid] = ids(page), []
            assert history[aid] == original[aid][-2:]
            assert page['next_before_id'] == history[aid][0]

        def request(barrier, aid, auth, method, **kwargs):
            barrier.wait(timeout=15)
            start = time.perf_counter()
            response = client.request(method, endpoint(aid), headers=auth, **kwargs)
            elapsed = (time.perf_counter() - start) * 1000
            return response.raise_for_status().json(), elapsed

        with ThreadPoolExecutor(max_workers=6) as pool:
            for turn in range(10):
                barrier = threading.Barrier(6)
                pending = {}
                for aid in threads:
                    writer, reader = actors[turn % 2], actors[1 - turn % 2]
                    if turn < 4:
                        params = dict(limit=2, before_id=history[aid][0])
                    else:
                        cursor = recent[aid][-1] if recent[aid] else original[aid][-1]
                        params = dict(limit=1, after_id=cursor)
                    write_headers = {**headers[writer], 'Idempotency-Key': f'mixed_message_{turn:03d}'}
                    body = f'Fil {aid} tour {turn}'
                    pending[aid] = (
                        pool.submit(request, barrier, aid, headers[reader], 'GET', params=params),
                        pool.submit(request, barrier, aid, write_headers, 'POST', json={'body': body}))
                for aid, (read, write) in pending.items():
                    page, latency = read.result()
                    reads.append(latency)
                    result, latency = write.result()
                    writes.append(latency)
                    sent[aid].append(result['id'])
                    if turn < 4:
                        history[aid][:0] = ids(page)
                        assert history[aid] == original[aid][-(turn+2)*2:]
                        assert page['next_before_id'] == (history[aid][0] if turn < 3 else None)
                    else:
                        # The earlier four rounds guarantee a backlog even when the GET wins.
                        assert page['more_recent'] and ids(page) == [sent[aid][turn-4]]
                        recent[aid].extend(ids(page))

        for aid in threads:
            for offset in (6, 8):
                page = client.get(endpoint(aid), params=dict(limit=2, after_id=recent[aid][-1]),
                                  headers=headers['Camille']).raise_for_status().json()
                assert ids(page) == sent[aid][offset:offset+2]
                assert page['more_recent'] == (offset == 6)
                recent[aid].extend(ids(page))
            merged = history[aid] + recent[aid]
            assert merged == original[aid] + sent[aid] and len(set(merged)) == 20
            for actor in actors:
                page = client.get(endpoint(aid), params={'limit': 40},
                                  headers=headers[actor]).raise_for_status().json()
                assert ids(page) == merged
                for index, row in enumerate(page['items'][10:]):
                    assert row['body'] == f'Fil {aid} tour {index}'
                    assert row['sender_id'] == users[actors[index % 2]]
        def inbox(actor):
            result = client.get('/api/conversations', headers={
                **headers[actor], 'X-UCP-Thread-Alerts': '1'}).raise_for_status().json()
            return {t['application_id']: t['unread_alerts'] for t in result['items']}

        def alerts(actor, aid):
            return client.get(endpoint(aid), params={'limit': 40}, headers={
                **headers[actor], 'X-UCP-Thread-Alerts': '1'}).raise_for_status().json()['alerts']

        left, right, other = threads
        before = inbox('Camille')
        assert [before[t] for t in threads] == [5, 5, 5]
        snapshot = alerts('Camille', left)
        assert snapshot['count'] == 5 and inbox('Camille') == before
        mark = f'/api/conversations/{left}/notifications/read'
        boundary = {'through_id': snapshot['through_id']}
        def mark_as(actor, params):
            return client.post(mark, params=params, headers=headers[actor])

        assert mark_as('Camille', {}).status_code == 422
        assert mark_as('Camille', {'through_id': alerts('Camille', right)['through_id']}).status_code == 404
        assert mark_as('Atelier', boundary).status_code == 404
        assert client.post(mark, params=boundary,
                           headers={'Cookie': headers['Camille']['Cookie']}).status_code == 403
        guest = {'Cookie': 'ucp_lab_sid=' + tokens['Autre']}
        guest['x-ucp-csrf'] = client.get('/api/session', headers=guest).raise_for_status().json()['csrf']
        assert client.post(mark, params=boundary, headers=guest).status_code in (403, 404)
        assert inbox('Camille') == before

        client.post(endpoint(left), headers={**headers['Atelier'], 'Idempotency-Key': 'late_thread_notice'},
                    json={'body': 'Envoi après la dernière lecture'}).raise_for_status()
        assert inbox('Camille')[left] == 6
        counts = client.get('/api/notifications?topic=messages', headers=headers['Camille']).json()
        result = mark_as('Camille', boundary).raise_for_status().json()
        assert result['count'] == 5 and result['alerts']['count'] == 1
        assert result['alerts']['through_id'] > boundary['through_id']
        assert result['unread'] == counts['unread'] - 5
        assert result['topic_unread'] == counts['topic_unread'] - 5
        assert mark_as('Camille', boundary).raise_for_status().json()['count'] == 0
        assert inbox('Camille') == {**before, left: 1}
        peer = inbox('Atelier')
        assert [peer[t] for t in threads] == [5, 5, 5]
        assert alerts('Camille', left) == result['alerts']
        print('R27 alerts', json.dumps(dict(marked=result['count'], remaining=result['alerts']['count'],
                                             unchanged_threads=[before[right], before[other]], retry=0)))

        # Two independent cookies and CSRF tokens, one account. Never persist credentials.
        with httpx.Client(base_url=base, trust_env=False) as second:
            login = second.post('/api/login', json=second_credentials).raise_for_status().json()
            assert login['user_id'] == users['Camille']
            assert second.cookies['ucp_lab_sid'] != tokens['Camille']
            assert login['csrf'] != headers['Camille']['x-ucp-csrf']

            def second_inbox():
                data = second.get('/api/conversations', headers={
                    'X-UCP-Thread-Alerts': '1'}).raise_for_status().json()
                return {t['application_id']: t['unread_alerts'] for t in data['items']}

            assert second_inbox() == inbox('Camille')
            last = result['alerts']['through_id']
            assert second.post(mark, params={'through_id': last}, headers={
                'x-ucp-csrf': headers['Camille']['x-ucp-csrf']}).status_code == 403
            assert inbox('Camille')[left] == 1
            reply = second.post(mark, params={'through_id': last}, headers={
                'x-ucp-csrf': login['csrf']}).raise_for_status().json()
            assert reply['count'] == 1 and reply['alerts']['count'] == 0
            assert inbox('Camille') == second_inbox() == {**before, left: 0}
            assert second.post('/api/logout', headers={'x-ucp-csrf': login['csrf']}).is_success
            assert second.get('/api/session').status_code == 401
            assert inbox('Camille')[left] == 0 and inbox('Atelier') == peer
            print('R27 sessions', json.dumps(dict(sessions=2, before=1, after=0,
                                                  cross_csrf=403, first_session_active=True)))

    assert len({mid for group in sent.values() for mid in group}) == 30

    def metrics(values):
        assert len(values) == 30
        return dict(count=len(values), median_ms=round(statistics.median(values), 1),
                    p95_ms=round(sorted(values)[28], 1))

    print('R27 mixed', json.dumps(dict(threads=3, rounds=10, workers=6, reads=metrics(reads),
                                      writes=metrics(writes), verified_per_thread=20)))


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
            tokens,aid,second_credentials=fixture(app,base)
            exercise(base,tokens,aid)
            if args.browser:
                from keyboard import check, check_native_zoom
                check(base,tokens)
                check_native_zoom(base,tokens)
            exercise_writes(app, base, tokens, aid)
            exercise_mixed(app, base, tokens, second_credentials)
        finally:
            server.should_exit=True
            thread.join(10)


if __name__=='__main__':
    main()
