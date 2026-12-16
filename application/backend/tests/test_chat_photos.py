import base64,io
from PIL import Image
from test_lab_api import env,setup,approve,project


def photo(color='red'):
    f=io.BytesIO()
    Image.new('RGB',(42,60),color).save(f,'PNG')
    return base64.b64encode(f.getvalue()+b'private-metadata').decode()


def post(v,key,path,**data):
    csrf={'admin':'admcsrf','pro':'pcsrf','requester':'rcsrf','other':'ocsrf','intruder':'icsrf'}[key]
    headers={'Idempotency-Key':data.pop('retry')} if 'retry' in data else {}
    return v['call'](v[key],v[csrf],'post','/api/'+path,headers=headers,json=data)


def chat(v):
    approve(v,paid=True)
    pid=project(v)
    aid=post(v,'pro',f'projects/{pid}/apply').json()['id']
    assert post(v,'requester',f'applications/{aid}/accept').status_code==200
    return f'conversations/{aid}/messages'


def send(v,path,content=None,key='private-photo-0001'):
    return post(v,'pro',path,body='Photo du chantier',photo=content or photo(),retry=key)


def test_photo_retry_search_privacy_and_revocation(setup):
    v=setup
    path=chat(v)
    mid=send(v,path).json()['id']
    assert send(v,path).json()['id']==mid
    assert send(v,path,photo('blue')).status_code==409
    listing=v['requester'].get('/api/'+path).json()['items']
    assert len(listing)==1 and listing[0]['photo_state']=='available' and 'image' not in listing[0]
    assert post(v,'pro',path+'/search',text='chantier').json()['items']==listing
    url=f'{path}/{mid}/photo'
    assert v['pro'].post('/api/'+url).status_code==403
    for actor in ['admin','other','intruder']:
        assert post(v,actor,url).status_code==403
    for actor in ['pro','requester']:
        response=post(v,actor,url)
        data=base64.b64decode(response.json()['image'])
        assert data.startswith(b'\xff\xd8') and b'private-metadata' not in data
        assert response.headers['cache-control']=='no-store'
    assert post(v,'admin',f"admin/professionals/{v['pid']}/revoke-test-subscription").status_code==200
    assert post(v,'requester',url).status_code==403
    assert post(v,'pro',url).status_code==403


def test_invalid_and_over_quota_photos_leave_no_messages(setup):
    v=setup
    path=chat(v)
    assert send(v,path,'not-an-image').status_code==422
    assert post(v,'pro',path,body='Essai',photo=photo()).status_code==422
    for i in range(20):
        assert send(v,path,key=f'private-photo-number-{i}').status_code==201
    assert send(v,path).status_code==409
    assert send(v,path,key='private-photo-number-0').status_code==201
    assert len(v['pro'].get('/api/'+path).json()['items'])==20
    assert post(v,'pro',path,body='Message sans image').status_code==201


def test_moderation_is_limited_to_reported_photo(setup):
    v=setup
    path=chat(v)
    mid=send(v,path).json()['id']
    other=send(v,path,key='private-photo-0002').json()['id']
    reason='Examen de la photo du chantier.'
    rid=post(v,'requester','v4/reports',kind='message',target_id=mid,reason=reason).json()['id']
    route=f'v4/admin/reports/{rid}'
    base=f'{route}/messages/{mid}'
    assert post(v,'admin',base+'/photo').status_code==403
    review=post(v,'admin',route+'/review',reason=reason).json()['context']['messages']
    assert len(review)==1 and review[0]['photo_state']=='available' and 'image' not in review[0]
    assert post(v,'requester',base+'/photo').status_code==403
    assert post(v,'admin',f'{route}/messages/{other}/photo').status_code==403
    assert post(v,'admin',base+'/hide',reason=reason).status_code==409
    assert post(v,'admin',base+'/photo').status_code==200
    assert post(v,'admin',base+'/hide',reason=reason).status_code==200
    assert post(v,'admin',base+'/hide',reason=reason).status_code==409
    assert post(v,'requester',f'{path}/{mid}/photo').status_code==404
    assert post(v,'pro',f'{path}/{other}/photo').status_code==200
    assert v['pro'].get('/api/'+path).json()['items'][0]['photo_state']=='hidden'
    with v['mod'].connect() as c:
        assert c.execute("SELECT COUNT(*) FROM audit WHERE action IN ('view_report_photo','hide_report_photo')").fetchone()[0]==2


def test_closed_report_blocks_review(setup):
    v=setup
    path=chat(v)
    mid=send(v,path).json()['id']
    reason='Examen de ce signalement.'
    rid=post(v,'requester','v4/reports',kind='message',target_id=mid,reason=reason).json()['id']
    route=f'v4/admin/reports/{rid}'
    assert post(v,'admin',route+'/review',reason=reason).status_code==200
    assert post(v,'admin',route+'/resolve',reason=reason,value=True).status_code==200
    assert post(v,'admin',f'{route}/messages/{mid}/photo').status_code==403


def test_gallery_is_scoped_and_hidden_photo_disappears_on_poll(setup):
    v=setup
    path=chat(v)
    url='/api/'+path.replace('/messages','/photos')
    assert post(v,'pro',path,body='Texte seul').status_code==201
    mid=send(v,path).json()['id']
    assert v['other'].get(url).status_code==403
    assert v['admin'].get(url).status_code==403
    items=v['requester'].get(url).json()['items']
    assert [r['id'] for r in items]==[mid] and 'image' not in items[0]
    with v['mod'].connect() as c:
        c.execute('UPDATE chat_photos SET hidden=1 WHERE message_id=?',(mid,))
    assert not v['requester'].get(url).json()['items']
    assert v['pro'].get('/api/'+path+f'?after_id={mid}').json()['hidden_photos']==[mid]
