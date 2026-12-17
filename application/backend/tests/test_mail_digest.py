from datetime import datetime,timedelta,timezone
from email.parser import BytesParser
from email.policy import default
from unittest.mock import patch
import device_push as push
from test_lab_api import env,setup
from test_device_push import fixture,subscribe,URL

PATH='/api/notifications/digest'


def preview(v,**options):
    return v['call'](v['requester'],v['rcsrf'],'post',PATH,json={'topics':['messages','projects'],**options})


def test_digest_is_private_and_does_not_change_read_status(setup):
    v=setup;m=v['mod']
    with m.connect() as c:
        m.queue_notice(c,v['rid'],'new_message',987654)
        m.queue_notice(c,v['rid'],'new_application',876543)
        m.queue_notice(c,v['oid'],'new_message',876542)
    data=preview(v).json()
    assert data['total']==2 and not data['sent']
    assert data['recipient']=='demo-occupant@ucp-lab.example'
    assert '987654' not in str(data) and 'demo-autre' not in str(data)
    msg=BytesParser(policy=default).parsebytes(data['eml'].encode('ascii'))
    assert msg['Subject']==data['subject'] and msg['To']==data['recipient']
    assert msg.get_content().strip().splitlines()==data['body'].splitlines()
    assert v['requester'].get('/api/notifications').json()['unread']==2
    assert preview(v,topics=['messages']).json()['total']==1


def test_periods_and_unread_filter(setup):
    v=setup;m=v['mod']
    with m.connect() as c:
        for days in [2,3,9]:
            nid=m.queue_notice(c,v['rid'],'new_message',days)
            c.execute('UPDATE notifications SET created_at=? WHERE id=?',((datetime.now(timezone.utc)-timedelta(days=days)).isoformat(timespec='seconds'),nid))
        c.execute('UPDATE notifications SET read_at=? WHERE id=?',(m.now(),nid-1))
    assert preview(v,period='day').json()['total']==0
    assert preview(v,period='week').json()['total']==1
    assert preview(v,period='all').json()['total']==2


def test_digest_prevents_arbitrary_recipient_and_requires_csrf(setup):
    v=setup
    assert v['requester'].post(PATH,json={'topics':['account']}).status_code==403
    for changes in [dict(topics=[]),dict(topics=['messages','messages']),dict(period='monthly'),dict(recipient='nobody@test.invalid')]:
        assert preview(v,**changes).status_code==422


def test_bounded_push_history_and_revoked_session(tmp_path,monkeypatch):
    v=fixture(tmp_path,monkeypatch);assert subscribe(v).status_code==200
    sender=push.configured()
    with v['mod'].connect() as c:record=c.execute('SELECT * FROM push_devices').fetchone()
    with patch.object(sender,'send',side_effect=[201]*8+[403,429,503,410]) as send:
        for _ in range(12):push.attempt(v['mod'],sender,record)
        assert not push.attempt(v['mod'],sender,record) and send.call_count==12
    data=v['pro'].get(URL).json()
    assert not data['enabled'] and len(data['history'])==10
    assert [r['outcome'] for r in data['history'][:4]]==['expired','temporary','limited','authorization']
    assert v['intruder'].get(URL).json()['history']==[]
    assert v['pro'].get('/api/account/export').json()['own_push_history']==data['history']
    assert v['intruder'].get('/api/account/export').json()['own_push_history']==[]
    assert v['call'](v['pro'],v['pcsrf'],'delete',URL+'/history').json()['history']==[]


def test_provider_failure_has_no_sensitive_data(tmp_path,monkeypatch):
    v=fixture(tmp_path,monkeypatch);assert subscribe(v).status_code==200
    with patch.object(push.Sender,'send',side_effect=TimeoutError('secret-endpoint')):
        assert v['call'](v['pro'],v['pcsrf'],'post',URL+'/test').status_code==503
    data=v['pro'].get(URL).json()
    assert data['history'][0]['kind']=='test' and data['history'][0]['outcome']=='network'
    assert 'secret-endpoint' not in str(data) and data['enabled']
