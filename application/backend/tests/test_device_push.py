"""No network or real device in these tests."""
import json
import secrets
from unittest.mock import patch,Mock
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import utils
import device_push as push
import test_lab_api as lab

URL='/api/account/push-device'
END='https://fcm.googleapis.com/fcm/send/'+'fictional-device-00001'


def fixture(tmp_path,monkeypatch):
    monkeypatch.setenv('UCP_WEB_PUSH_SECRET',push.encode(secrets.token_bytes(32)))
    env=getattr(lab.env,'__wrapped__',lab.env)(tmp_path,monkeypatch)
    return getattr(lab.setup,'__wrapped__',lab.setup)(env)


def subscribe(v,endpoint=END,client='pro',token='pcsrf'):
    key=v[client].get(URL).json()['public_key']
    return v['call'](v[client],v[token],'put',URL,json={'endpoint':endpoint,'key':key})


def test_vapid_headers_no_payload_or_redirect():
    from cryptography.hazmat.primitives.asymmetric import ec
    sender=push.Sender(secrets.token_bytes(32))
    record=dict(sealed=sender.seal(END,'session'),sid='session')
    assert END not in record['sealed']
    conn=Mock();conn.getresponse.return_value.status=307
    with patch.object(push,'HTTPSConnection',return_value=conn) as create:
        assert sender.send(record)==307
        assert create.call_count==1 and create.call_args.args[0]=='fcm.googleapis.com'
        assert conn.request.call_args.kwargs['body']==b''
        token=conn.request.call_args.kwargs['headers']['Authorization'].split('t=')[1].split(',')[0]
        head,body,sig=token.split('.');raw=push.decode(sig)
        assert json.loads(push.decode(body))['aud']=='https://fcm.googleapis.com'
        der=utils.encode_dss_signature(int.from_bytes(raw[:32],'big'),int.from_bytes(raw[32:],'big'))
        sender.key.public_key().verify(der,(head+'.'+body).encode(),ec.ECDSA(hashes.SHA256()))


def test_private_binding_validation_and_logout(tmp_path,monkeypatch):
    v=fixture(tmp_path,monkeypatch)
    assert v['pro'].put(URL,json={'key':'x','endpoint':END}).status_code==403
    for bad in ['https://example.test/fcm/send/'+'a'*32,END+'?x=1',END+'/bad',END.replace('.com/','.com.example/'),END.replace('https','http')]:
        result=subscribe(v,bad)
        assert result.status_code==422 and bad not in result.text
    r=subscribe(v);assert r.status_code==200 and r.json()['enabled'] and END not in r.text
    assert subscribe(v,client='intruder',token='icsrf').status_code==409
    assert v['intruder'].get(URL).json()['devices']==0
    assert END not in v['pro'].get('/api/account/export').text
    assert v['call'](v['pro'],v['pcsrf'],'post','/api/logout').status_code==200
    with v['mod'].connect() as c:assert c.execute('SELECT COUNT(*) FROM push_devices').fetchone()[0]==0


def test_delivery_after_commit_and_gone_cleanup(tmp_path,monkeypatch):
    v=fixture(tmp_path,monkeypatch)
    assert subscribe(v).status_code==200
    with patch.object(push.Sender,'send',return_value=201) as send:
        lab.approve(v)
        assert send.call_count==1
        assert v['pro'].get(URL).json()['delivery']=='accepted'
    with patch.object(push.Sender,'send',return_value=410):
        assert v['call'](v['pro'],v['pcsrf'],'post',URL+'/test').status_code==503
    assert not v['pro'].get(URL).json()['enabled']


def test_delivery_preference_and_manual_test_cooldown(tmp_path,monkeypatch):
    v=fixture(tmp_path,monkeypatch)
    assert subscribe(v).status_code==200
    assert v['call'](v['pro'],v['pcsrf'],'put','/api/account/notification-signal',json={'topics':[],'revision':''}).status_code==200
    with patch.object(push.Sender,'send',return_value=201) as send:
        lab.approve(v)
        assert not send.called
        assert v['call'](v['pro'],v['pcsrf'],'post',URL+'/test').status_code==200
        assert v['call'](v['pro'],v['pcsrf'],'post',URL+'/test').status_code==429
        assert send.call_count==1
    assert v['pro'].get('/api/notifications').json()['unread']>0
    assert v['call'](v['pro'],v['pcsrf'],'delete',URL+'?everywhere=true').json()['devices']==0


def save(v,label,criteria):
    saved=v['call'](v['pro'],v['pcsrf'],'post','/api/saved-searches',json=dict(label=label,criteria=criteria))
    assert saved.status_code==201
    path=f"/api/saved-searches/{saved.json()['id']}/alert"
    assert v['call'](v['pro'],v['pcsrf'],'post',path,json={'operation':'enable'}).status_code==200


def test_project_alerts_deduplicate_and_respect_criteria(tmp_path,monkeypatch):
    v=fixture(tmp_path,monkeypatch);lab.approve(v)
    save(v,'Ma commune',{'town':'Toulouse'});save(v,'Mon métier',{'trade':'plomberie'})
    assert subscribe(v).status_code==200
    with patch.object(push.Sender,'send',return_value=202) as send:
        lab.project(v,'electricite')
        assert not send.called
        pid=lab.project(v)
        assert send.call_count==1
        assert not push.matching_devices(v['mod'],v['pid'],pid,False)
        assert v['pro'].get('/api/notifications').json()['search_alerts']['total']==1


def test_delivery_on_first_location_confirmation(tmp_path,monkeypatch):
    v=fixture(tmp_path,monkeypatch);lab.approve(v);save(v,'Rayon',{'radius_km':15})
    assert subscribe(v).status_code==200
    data=[dict(nom='Toulouse',code='31555',codesPostaux=['31000'],centre=dict(type='Point',coordinates=[0,0]))]
    body={'town':'Toulouse','postal':'31000'}
    with patch.object(push.Sender,'send',return_value=201) as send,patch.object(v['mod'].commune_distance,'fetch',return_value=data):
        assert v['call'](v['pro'],v['pcsrf'],'post','/api/commune-centres/0',json=body).status_code==200
        pid=lab.project(v)
        assert not send.called
        assert v['call'](v['requester'],v['rcsrf'],'post',f'/api/commune-centres/{pid}',json=body).status_code==200
        assert send.call_count==1
