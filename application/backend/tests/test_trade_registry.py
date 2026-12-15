"""Registry and correction workflow. All external responses are simulated."""
import json
from datetime import date,timedelta
from unittest.mock import patch
from test_lab_api import env,setup,project,approve

A='12345678200010'
B='12345678200028'
URL='/api/trade-declaration'

def declare(v,siret=A,insurance=''):
    r=v['call'](v['pro'],v['pcsrf'],'post',URL,json={'siret':siret,'insurance_until':insurance})
    assert r.status_code==200,r.text
    return r.json()['declaration']

def check(v,siret=A,consent=True):
    return v['call'](v['pro'],v['pcsrf'],'post',URL+'/check',json={'siret':siret,'consent':consent})

def correct(v,d,reason):
    return v['call'](v['admin'],v['admcsrf'],'post',f'/api/admin/professionals/{v["pid"]}/declaration',
                     json={'revision':d['revision'],'reason':reason})

def status(v):
    return v['pro'].get(URL).json()['declaration']

def payload(siret=A,state='A',unit='A',diffusion='O'):
    return {'results':[{'siren':A[:9],'etat_administratif':unit,'statut_diffusion':'O',
         'nom_complet':'NOT STORED','matching_etablissements':[{'siret':siret,'etat_administratif':state,
             'statut_diffusion_etablissement':diffusion,'adresse':'NOT STORED'}]}]}

def test_exact_establishment_only(env):
    registry=env[0].trade_registry
    classify=registry.classify
    assert classify(payload(),A)=='active'
    assert classify(payload(state='F'),A)=='closed'
    assert classify(payload(unit='C'),A)=='ceased'
    assert classify(payload(siret=B),A)=='inconclusive'
    assert classify(payload(diffusion='P'),A)=='restricted'
    assert classify(payload(state='?'),A)=='inconclusive'
    assert classify({'results':[],'total_results':0},A)=='not_found'
    for invalid in [None,{},[],{'results':None}]:
        assert classify(invalid,A)=='unavailable'
    data=payload()
    unit=data['results'][0]
    unit['siege']=unit.pop('matching_etablissements')[0]
    assert classify(data,A)=='active'
    unit['matching_etablissements']=[dict(unit['siege'],etat_administratif='F')]
    assert classify(data,A)=='inconclusive'

def test_minimal_transport_and_failures(env):
    registry=env[0].trade_registry
    with patch.object(registry,'HTTPSConnection') as constructor:
        stream=constructor.return_value
        reply=stream.getresponse.return_value
        reply.status=200
        reply.read.return_value=json.dumps(payload()).encode()
        assert registry.fetch(A)==('active',0)
        assert constructor.call_args.args[0]=='recherche-entreprises.api.gouv.fr'
        assert stream.request.call_args.args==('GET','/search?q='+A+'&minimal=true&include=siege%2Cmatching_etablissements')
        assert set(stream.request.call_args.kwargs['headers'])=={'User-Agent','Accept'}
        reply.status=429
        reply.getheader.return_value='120'
        assert registry.fetch(A)==('unavailable',120)
        for reply.status in (301,404,500):
            assert registry.fetch(A)==('unavailable',0)
        reply.status=200
        for invalid in (b'{',b'x'*(registry.MAX_BYTES+1)):
            reply.read.return_value=invalid
            assert registry.fetch(A)==('unavailable',0)
        stream.request.side_effect=TimeoutError
        assert registry.fetch(A)==('unavailable',0)
        assert stream.close.call_count==8

def test_consent_ownership_limits_and_no_auto_approval(setup):
    v=setup
    with patch.object(v['mod'].trade_registry,'fetch',return_value=('active',0)) as fetch:
        assert check(v).status_code==409
        declare(v)
        assert check(v,consent=False).status_code==422
        assert check(v,consent='true').status_code==422
        assert check(v,B).status_code==409
        assert v['pro'].post(URL+'/check',json={'siret':A,'consent':True}).status_code==403
        assert v['call'](v['requester'],v['rcsrf'],'post',URL+'/check',json={'siret':A,'consent':True}).status_code==403
        assert v['call'](v['intruder'],v['icsrf'],'post',URL+'/check',json={'siret':A,'consent':True}).status_code==409
        fetch.assert_not_called()
        response=check(v)
        assert response.status_code==200 and response.json()['declaration']['result']=='active'
        assert check(v).status_code==429
        fetch.assert_called_once_with(A)
        assert not v['pro'].get('/api/my-profile').json()['profile']['approved']
        assert not v['intruder'].get(URL).json()['declaration']
        assert v['pro'].get('/api/account/export').json()['trade_declaration']['result']=='active'
        assert 'revision' not in v['pro'].get('/api/account/export').json()['trade_declaration']

def test_freshness_and_outage_do_not_erase_history(setup):
    v=setup
    declare(v)
    with patch.object(v['mod'].trade_registry,'fetch',return_value=('active',0)):
        check(v)
    with v['mod'].connect() as db:
        db.execute('DELETE FROM registry_limits')
        db.execute('UPDATE registry_checks SET checked=1')
    with patch.object(v['mod'].trade_registry,'fetch',return_value=('unavailable',120)):
        assert check(v).json()['retry_after']==120
    d=status(v)
    assert d['checked']==1 and d['result']=='active' and d['stale'] and d['last_failure']
    assert declare(v,insurance='2020-05-01')['result']=='active'
    assert declare(v,B)['result'] is None

def test_late_response_cannot_attach_to_new_declaration(setup):
    v=setup
    declare(v)
    def replace_in_flight(siret):
        declare(v,B)
        return 'active',0
    with patch.object(v['mod'].trade_registry,'fetch',side_effect=replace_in_flight):
        assert check(v).status_code==409
    assert status(v)['siret']==B and status(v)['result'] is None

def test_corrections_are_scoped_versioned_and_notified(setup):
    v=setup
    d=declare(v)
    assert d['insurance_state']=='missing'
    body={'reason':'both','revision':d['revision']}
    route=f'/api/admin/professionals/{v["pid"]}/declaration'
    assert v['call'](v['pro'],v['pcsrf'],'post',route,json=body).status_code==403
    assert correct(v,d,'both').status_code==200
    assert correct(v,d,'clear').status_code==409
    assert v['pro'].get('/api/notifications?topic=account').json()['items'][0]['event_type']=='declaration_both'
    assert declare(v)['correction']=='both'
    d=declare(v,insurance='2021-01-01')
    assert d['insurance_state']=='expired' and d['correction']=='siret'
    assert correct(v,d,'siret').status_code==409
    d=declare(v,B,'2021-01-01')
    assert not d['correction']
    assert declare(v,B,(date.today()+timedelta(days=12)).isoformat())['insurance_state']=='soon'
    d=declare(v,B,'2099-12-31')
    assert d['insurance_state']=='declared'
    assert correct(v,d,'insurance').status_code==200
    assert correct(v,status(v),'clear').status_code==200
    assert not status(v)['correction']
    assert v['pro'].get('/api/admin/queue').status_code==403

def test_no_siret_in_public_candidates_and_siren_change_resets(setup):
    v=setup
    declare(v)
    with patch.object(v['mod'].trade_registry,'fetch',return_value=('active',0)):
        assert check(v).status_code==200
    pid=project(v)
    approve(v)
    assert v['call'](v['pro'],v['pcsrf'],'post',f'/api/projects/{pid}/apply').status_code in (200,201)
    response=v['requester'].get(f'/api/projects/{pid}/applications')
    assert response.status_code==200 and A not in response.text and 'declaration' not in response.text
    assert v['call'](v['pro'],v['pcsrf'],'post','/api/profile',json={'trade':'plomberie','town':'Toulouse','siren':'123456790'}).status_code==200
    assert not status(v)
    with v['mod'].connect() as db:
        assert not db.execute('SELECT 1 FROM registry_checks WHERE owner_id=?',(v['pid'],)).fetchone()

def test_noop_preserves_access_and_pending_application(setup):
    v=setup
    pid=project(v)
    approve(v,paid=True)
    declaration=declare(v)
    assert v['call'](v['pro'],v['pcsrf'],'post',f'/api/projects/{pid}/apply').status_code in (200,201)
    response=v['call'](v['pro'],v['pcsrf'],'post','/api/profile',json={
        'trade':'plomberie','town':' Toulouse ','service_zones':['toulouse'],'siren':A[:9]})
    assert response.json()['unchanged']
    profile=v['pro'].get('/api/my-profile').json()
    assert profile['profile']['approved'] and profile['profile']['subscription_active']
    assert profile['declaration']['revision']==declaration['revision']
    with v['mod'].connect() as db:
        assert db.execute('SELECT status FROM applications WHERE project_id=?',(pid,)).fetchone()[0]=='pending'

def test_registry_existing_rows_and_check_reinstallation(setup):
    v=setup
    declare(v)
    m=v['mod']
    with m.connect() as db:
        db.execute('DELETE FROM registry_checks')
    m.trade_registry.setup(m)
    first=status(v)
    assert first['siret']==A and not first['checked']
    m.trade_registry.setup(m)
    assert first==status(v)

def test_old_tab_cannot_overwrite_changed_declaration(setup):
    v=setup
    first=declare(v)
    newer=declare(v,B,'2099-12-31')
    assert first['revision']!=newer['revision']
    response=v['call'](v['pro'],v['pcsrf'],'post',URL,json={'siret':A,'insurance_until':'2098-01-01','revision':first['revision']})
    assert response.status_code==409
    assert status(v)==newer

def test_changed_status_never_replaces_company_name_or_returns_api_contacts(setup):
    v=setup
    declare(v)
    with patch.object(v['mod'].trade_registry,'HTTPSConnection') as connection:
        reply=connection.return_value.getresponse.return_value
        reply.status=200
        reply.read.return_value=json.dumps(payload()).encode()
        response=check(v)
    assert response.json()['declaration']['result']=='active'
    for r in [response,v['pro'].get(URL),v['pro'].get('/api/account/export'),v['admin'].get('/api/admin/queue')]:
        assert r.status_code==200 and 'NOT STORED' not in r.text
