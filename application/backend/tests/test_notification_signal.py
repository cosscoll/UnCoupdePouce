from datetime import datetime, timezone
from fastapi.testclient import TestClient
from test_lab_api import env,setup
from notification_signal import quiet

URL='/api/notification-signal'
PREF='/api/account/notification-signal'


def save(v,**changes):
    body=dict(topics=['messages'],revision='',start=None,end=None)|changes
    return v['call'](v['requester'],v['rcsrf'],'put',PREF,json=body)


def emit(v,event='new_message',owner='rid'):
    with v['mod'].connect() as c:
        return v['mod'].queue_notice(c,v[owner],event,87654321)


def test_signal_is_an_owner_only_unread_summary(setup):
    v=setup;client=v['requester']
    assert TestClient(v['mod'].app).get(URL).status_code==401
    assert client.put(PREF,json={'topics':[],'revision':''}).status_code==403
    emit(v,owner='oid')
    blank=client.get(URL).json()
    assert blank['unread']==blank['latest']==0 and not blank['fresh']
    nid=emit(v)
    assert not client.get(URL).json()['fresh']
    data=client.get(URL+'?after=0').json()
    assert data['latest']==nid and data['fresh'] and data['unread']==1
    assert set(data)=={'latest','owner','settings','fresh','unread','muted'}
    assert '87654321' not in str(data) and 'new_message' not in str(data)
    assert not client.get(URL+f'?after={nid}').json()['fresh']
    assert v['call'](client,v['rcsrf'],'post',f'/api/notifications/{nid}/read').status_code==200
    assert not client.get(URL+'?after=0').json()['fresh']
    assert client.get(URL+'?after=-1').status_code==422


def test_preference_does_not_hide_inbox_or_replay_prior_notifications(setup):
    v=setup;client=v['requester'];saved=save(v).json()
    assert saved['topics']==['messages'] and saved['revision']
    assert client.get('/api/notifications').json()['signal_settings']==saved
    assert client.get('/api/account/export').json()['notification_signal']==saved
    assert v['other'].get(URL).json()['settings']['revision']==''
    assert save(v).status_code==409
    url=URL+'?after=0&revision='+saved['revision']
    emit(v,'new_application')
    assert not client.get(url).json()['fresh']
    emit(v)
    assert client.get(url).json()['fresh']
    assert not client.get(URL+'?after=0').json()['fresh']
    assert client.get('/api/notifications').json()['unread']==2
    muted=save(v,topics=[],revision=saved['revision']).json()
    emit(v)
    assert not client.get(URL+'?after=0&revision='+muted['revision']).json()['fresh']
    assert client.get('/api/notifications').json()['unread']==3


def test_invalid_preferences_are_atomic(setup):
    v=setup
    for changes in [dict(start='22:00'),dict(start='24:00',end='01:00'),dict(start='12:30',end='12:30'),
                    dict(topics=['account','account']),dict(topics=['unknown']),dict(owner_id=42),dict(start='1:2',end='09:00')]:
        assert save(v,**changes).status_code==422
    assert v['requester'].get(URL).json()['settings']['revision']==''


def test_paris_quiet_hours_boundaries_and_seasonal_offset():
    night=dict(start='22:00',end='07:00')
    def at(month,hour,minute=0):return datetime(2026,month,12,hour,minute,tzinfo=timezone.utc)
    assert not quiet(night,at(1,20,59))
    assert quiet(night,at(1,21))
    assert quiet(night,at(7,20))
    assert quiet(night,at(7,4,59))
    assert not quiet(night,at(7,5))
    assert quiet(dict(start='12:00',end='14:00'),at(1,11))
    assert not quiet(dict(start=None,end=None),at(1,23))


def test_messages_during_silent_window_are_never_replayed(setup):
    v=setup;pref=save(v,start='22:00',end='07:00').json()
    nid=emit(v)
    with v['mod'].connect() as c:c.execute("UPDATE notifications SET created_at='2026-01-01T22:30:00+00:00' WHERE id=?",(nid,))
    result=v['requester'].get(URL+'?after=0&revision='+pref['revision']).json()
    assert not result['fresh'] and result['unread']==1
