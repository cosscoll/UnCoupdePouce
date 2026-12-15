from test_lab_api import env, setup, approve, project


def info(v):
    r=v['pro'].get('/api/subscription')
    assert r.status_code==200,r.text
    return r.json()


def post(v,operation,revision,admin=False):
    key,token,path=('admin','admcsrf',f"/api/admin/subscriptions/{v['pid']}") if admin else ('pro','pcsrf','/api/subscription')
    return v['call'](v[key],v[token],'post',path,json=dict(operation=operation,revision=revision))


def test_subscription_and_conversations(setup):
    v=setup
    assert info(v)['state']=='review'
    assert post(v,'request',0).status_code==409
    approve(v)
    pid=project(v)
    aid=v['call'](v['pro'],v['pcsrf'],'post',f'/api/projects/{pid}/apply').json()['id']
    assert v['call'](v['requester'],v['rcsrf'],'post',f'/api/applications/{aid}/accept').status_code==200
    chat=f'/api/conversations/{aid}/messages'
    assert info(v)['selected']==1 and info(v)['pricing']['monthly_ht']==29
    assert post(v,'request',0).status_code==200
    assert post(v,'request',0).status_code==409
    assert info(v)['state']=='pending' and v['pro'].get(chat).status_code==403
    q=v['admin'].get('/api/admin/subscriptions').json()
    assert q['total']==1 and q['items'][0]['revision']==1
    assert post(v,'approve',1,True).status_code==200
    assert post(v,'approve',1,True).status_code==409
    assert info(v)['state']=='active' and v['pro'].get(chat).status_code==200
    assert post(v,'cancel',2).status_code==200
    assert v['pro'].get(chat).status_code==v['requester'].get(chat).status_code==403
    assert info(v)['selected']==1 and info(v)['state']=='inactive'
    assert post(v,'request',3).status_code==200
    assert post(v,'approve',4,True).status_code==200
    assert v['requester'].get(chat).status_code==200


def test_withdraw_decline_and_replay(setup):
    v=setup
    approve(v)
    for i,op in enumerate(['request','withdraw','request','decline']):
        assert post(v,op,i,op=='decline').status_code==200
        if i==2:assert post(v,'approve',1,True).status_code==409
    assert v['admin'].get('/api/admin/subscriptions').json()['total']==0
    assert info(v)['state']=='inactive'
    assert v['pro'].get('/api/notifications').json()['items'][0]['event_type']=='subscription_declined'


def test_subscription_privacy_and_permissions(setup):
    v=setup
    approve(v)
    assert v['requester'].get('/api/subscription').status_code==403
    assert v['pro'].get('/api/admin/subscriptions').status_code==403
    assert v['pro'].post('/api/subscription',json={'operation':'request','revision':0}).status_code==403
    assert post(v,'approve',0).status_code==422
    assert post(v,'request',0).status_code==200
    assert v['call'](v['pro'],v['pcsrf'],'post',f"/api/admin/subscriptions/{v['pid']}",json={'operation':'approve','revision':1}).status_code==403
    assert v['intruder'].get('/api/subscription?owner_id='+str(v['pid'])).json()['history']==[]


def test_pricing_revision_and_pending_invalidation(setup):
    v=setup
    approve(v)
    def write(path,**data):
        return v['call'](v['pro'],v['pcsrf'],'post','/api/enterprise'+path,json=data)
    assert write('',label='Entreprise Démo').status_code==201
    assert info(v)['pricing']['monthly_ht']==20
    assert post(v,'request',1).status_code==200
    body=dict(alias='Profil artisan',trades=['plomberie'],zones=['Toulouse'])
    assert write('/artisans',revision=1,**body).status_code==409
    lid=write('/artisans',revision=2,**body).json()['id']
    assert post(v,'approve',2,True).status_code==409
    assert info(v)['state']=='inactive' and info(v)['pricing']['monthly_ht']==35
    assert write('/manager-profile',active=True,revision=3).status_code==200
    assert write(f'/artisans/{lid}/set-active',active=False,revision=3).status_code==409
    assert info(v)['pricing']['monthly_ht']==50
    assert write(f'/artisans/{lid}/set-active',active=False,revision=4).status_code==200
    assert info(v)['pricing']==v['pro'].get('/api/enterprise').json()['pricing']
    assert [r['monthly_ht'] for r in info(v)['history']]==[35,50,35,20,20]


def test_admin_suspension_invalidates_pending(setup):
    v=setup
    approve(v)
    assert post(v,'request',0).status_code==200
    assert v['call'](v['admin'],v['admcsrf'],'post',f"/api/admin/professionals/{v['pid']}/suspend").status_code==200
    assert info(v)['state']=='review'
    approve(v)
    assert info(v)['state']=='inactive'
    assert post(v,'approve',1,True).status_code==409


def test_history_pagination(setup):
    v=setup
    approve(v)
    for i in range(22):
        assert post(v,'withdraw' if i%2 else 'request',i).status_code==200
    data=info(v)
    assert len(data['history'])==20 and data['next_before']==3
    page=v['pro'].get('/api/subscription?before=3').json()
    assert [x['revision'] for x in page['history']]==[2,1] and page['next_before'] is None


def test_subscription_metrics_and_export(setup):
    v=setup
    approve(v)
    assert post(v,'request',0).status_code==200
    assert v['admin'].get('/api/admin/metrics').json()['counts']['pending_subscriptions']==1
    assert v['pro'].get('/api/account/export').json()['subscription_simulation']==info(v)['history']
    assert v['intruder'].get('/api/account/export').json()['subscription_simulation']==[]


def test_catalog_is_sandbox_only_and_admin_only(setup):
    import os
    from unittest.mock import patch
    import stripe_catalog as catalog
    v=setup
    path='/api/admin/subscriptions/catalog/check'
    def check():
        return v['call'](v['admin'],v['admcsrf'],'post',path)
    assert v['call'](v['pro'],v['pcsrf'],'post',path).status_code==403
    envs={'UCP_STRIPE_TEST_PRICE_'+x.upper():'price_'+x for x in catalog.PRICES}
    envs['UCP_STRIPE_TEST_READ_KEY']='rk_live_'+'x'*16
    with patch.dict(os.environ,envs),patch.object(catalog,'retrieve') as fetch:
        assert not check().json()['configured']
        fetch.assert_not_called()
        os.environ['UCP_STRIPE_TEST_READ_KEY']='rk_test_'+'z'*16
        fetch.side_effect=[TimeoutError(),None,{'object':'price','id':'price_profile','livemode':True}]
        r=check()
        assert [x['status'] for x in r.json()['items']]==['unavailable','unavailable','invalid']
        assert 'price_profile' not in r.text and 'rk_test' not in r.text


def test_stripe_price_contract():
    from stripe_catalog import match
    cycle=dict(interval='month',interval_count=1,usage_type='licensed')
    p=dict(id='price_one',object='price',active=True,livemode=False,currency='eur',
           unit_amount=1500,billing_scheme='per_unit',recurring=cycle)
    def status(**changes):
        return match(p|changes,'price_one',15)
    assert status()=='matched'
    assert status(livemode=True)=='invalid'
    assert status(active=False)=='invalid'
    assert status(unit_amount=1501)=='amount'
    assert status(tax_behavior='inclusive')=='amount'
    assert status(currency='usd')=='amount'
    assert status(recurring=cycle|{'interval':'year'})=='cycle'
    assert status(transform_quantity={'divide_by':10})=='amount'


def test_enterprise_switch_keeps_rights_and_rejects_stale_preview(setup):
    v=setup
    approve(v)
    previous=v['pro'].get('/api/enterprise').json()
    assert previous['preview']=={'individual':29,'base':20,'unit':15}
    assert post(v,'request',0).status_code==200
    assert post(v,'approve',1,True).status_code==200
    def create(revision):
        return v['call'](v['pro'],v['pcsrf'],'post','/api/enterprise',json={'label':'Atelier Démo','revision':revision})
    assert create(previous['revision']).status_code==409
    assert create(2).status_code==201
    assert info(v)['state']=='active' and info(v)['pricing']['monthly_ht']==20


def test_concurrent_withdraw_and_approval_are_exclusive(setup):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    v=setup
    approve(v)
    assert post(v,'request',0).status_code==200
    start=Barrier(2)
    def submit(admin):
        start.wait(timeout=5)
        return post(v,'approve' if admin else 'withdraw',1,admin).status_code
    with ThreadPoolExecutor(max_workers=2) as pool:
        statuses=list(pool.map(submit,[True,False]))
    assert sorted(statuses)==[200,409]
    current=info(v)
    assert current['revision']==2 and current['state']==('active' if statuses[0]==200 else 'inactive')
    assert v['admin'].get('/api/admin/subscriptions').json()['total']==0
