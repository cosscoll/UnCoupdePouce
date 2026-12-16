import base64
import io
from PIL import Image
from unittest.mock import patch
from test_lab_api import env,setup,approve,project


def post(v,path,body,admin=False):
    key,token=('admin','admcsrf') if admin else ('pro','pcsrf')
    return v['call'](v[key],v[token],'post','/api/'+path,json=body)


def declare(v,until='2099-12-31',siret='12345678200010'):
    return post(v,'trade-declaration',dict(siret=siret,insurance_until=until)).json()['declaration']


def upload(v,d,rev='',**opts):
    raw=io.BytesIO()
    Image.new('RGB',(42,60),'white').save(raw,'PNG')
    data=dict(declaration=d['revision'],revision=rev,fictional=True,share=True,
              image=base64.b64encode(raw.getvalue()+b'private-metadata').decode())
    return post(v,'insurance',data|opts)


def status(v):
    return v['pro'].get('/api/insurance').json()['proof']


def admin(v,revision,result=None):
    route=f"admin/insurance/{v['pid']}/"
    return post(v,route+('decide' if result else 'open'),dict(revision=revision,result=result),True)


def test_private_image_and_audited_decision(setup):
    v=setup
    d=declare(v)
    assert upload(v,d).status_code==200
    rev=status(v)['revision']
    assert v['requester'].get('/api/insurance').status_code==403
    assert v['intruder'].get('/api/insurance').json()['proof'] is None
    assert post(v,f"admin/insurance/{v['pid']}/open",dict(revision=rev)).status_code==403
    assert admin(v,rev,'accepted').status_code==409
    photo=base64.b64decode(admin(v,rev).json()['image'])
    assert photo.startswith(b'\xff\xd8') and b'private-metadata' not in photo
    assert admin(v,rev,'accepted').status_code==200
    assert admin(v,rev,'accepted').status_code==409
    assert v['pro'].get('/api/notifications?topic=account').json()['items'][0]['event_type']=='proof_accepted'
    assert v['intruder'].get('/api/account/export').json()['insurance_sample'] is None
    assert v['pro'].get('/api/account/export').json()['insurance_sample']['jpeg_base64']
    with v['mod'].connect() as c:
        assert c.execute("SELECT COUNT(*) FROM audit WHERE action='proof_opened'").fetchone()[0]==1
        assert c.execute('SELECT approved FROM profiles WHERE user_id=?',(v['pid'],)).fetchone()[0]==0


def test_replacement_and_rejection(setup):
    v=setup
    d=declare(v)
    assert upload(v,d).status_code==200
    old=status(v)['revision']
    assert admin(v,old).status_code==200
    assert upload(v,d,old).status_code==200
    rev=status(v)['revision']
    assert admin(v,old,'accepted').status_code==409
    assert admin(v,rev,'accepted').status_code==409
    assert admin(v,rev).status_code==200
    assert admin(v,rev,'date').status_code==200
    assert status(v)['reason']=='date'
    assert post(v,'insurance/remove',dict(revision=rev)).status_code==409
    assert post(v,'insurance/remove',dict(revision=status(v)['revision'])).status_code==200
    assert status(v) is None


def test_date_and_establishment_invalidate_photo(setup):
    v=setup
    for date in ('','2020-01-01'):
        assert upload(v,declare(v,date)).status_code==409
    d=declare(v)
    assert upload(v,d,image='notimage').status_code==422
    assert upload(v,d,fictional=False).status_code==422
    assert upload(v,d).status_code==200
    new=declare(v,'2098-01-01')
    assert status(v) is None and upload(v,d).status_code==409
    assert upload(v,new).status_code==200
    declare(v,'2098-01-01','12345678200028')
    assert status(v) is None


def test_minimal_marker_requires_consent_and_current_proof(setup):
    v=setup
    d=declare(v)
    approve(v)
    pid=project(v)
    assert post(v,f'projects/{pid}/apply',{}).status_code==201
    def candidate():
        return v['requester'].get(f'/api/projects/{pid}/applications').json()['items'][0]
    for share in (False,True):
        assert upload(v,d,(status(v) or {}).get('revision',''),share=share).status_code==200
        rev=status(v)['revision']
        assert 'sample_reviewed_at' not in candidate()
        assert admin(v,rev).status_code==200
        assert admin(v,rev,'accepted').status_code==200
        item=candidate()
        assert ('sample_reviewed_at' in item)==share
        assert not {'professional_id','photo','siret','insurance_until','reason','revision'} & item.keys()
    with patch.object(v['mod'].insurance_proof,'permitted',return_value=False):
        assert 'sample_reviewed_at' not in candidate()
    assert post(v,f"admin/professionals/{v['pid']}/declaration",dict(revision=d['revision'],reason='insurance'),True).status_code==200
    assert 'sample_reviewed_at' not in candidate()


def test_preview_only_for_owner_and_current_version(setup):
    v=setup
    assert upload(v,declare(v)).status_code==200
    data={'revision':status(v)['revision']}
    assert post(v,'insurance/preview',data).json()['image']
    assert v['call'](v['intruder'],v['icsrf'],'post','/api/insurance/preview',json=data).status_code==409
    assert post(v,'insurance/remove',data).status_code==200
    assert post(v,'insurance/preview',data).status_code==409
