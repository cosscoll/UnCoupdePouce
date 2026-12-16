from unittest.mock import patch
import commune_distance as geo
from test_lab_api import env,setup,approve,project


def fake(postal):
    # Synthetic centres with a one-degree separation on the equator.
    town,code,x={'31000':('Toulouse','31555',0),'31130':('Balma','31044',1)}[postal]
    return [dict(nom=town,code=code,codesPostaux=[postal],centre=dict(type='Point',coordinates=[x,0]))]


def confirm(v,target,postal='31000',town='Toulouse',actor=None):
    client,csrf=actor or (('requester','rcsrf') if target else ('pro','pcsrf'))
    return v['call'](v[client],v[csrf],'post',f'/api/commune-centres/{target}',json=dict(postal=postal,town=town))


def test_resolve_and_reject_ambiguous_or_malformed_centres():
    data=fake('31000')
    assert geo.resolve(data,'TOULOUSE','31000')==('31555',0,0)
    assert geo.resolve(data*2,'Toulouse','31000') is None
    assert geo.resolve(data,'Toulouse','31130') is None
    assert geo.resolve(data,'Lyon','31000') is None
    for coords in [[0,91],[181,0],[False,0],[0,float('nan')],[]]:
        data[0]['centre']['coordinates']=coords
        try:geo.resolve(data,'Toulouse','31000')
        except ValueError:continue
        raise AssertionError('Malformed coordinates')


def test_scope_and_postal_privacy(setup):
    v=setup;approve(v);pid=project(v)
    with patch.object(geo,'fetch',side_effect=fake) as lookup:
        assert confirm(v,pid,actor=('pro','pcsrf')).status_code==404
        assert confirm(v,0,actor=('requester','rcsrf')).status_code==404
        assert confirm(v,0,town='Balma').status_code==409
        assert confirm(v,0,'3100x').status_code==422
        assert v['pro'].post('/api/commune-centres/0',json=dict(postal='31000',town='Toulouse')).status_code==403
        assert not lookup.called
        assert confirm(v,0).status_code==200
        lookup.assert_called_once_with('31000')
        assert confirm(v,0).status_code==429
        assert confirm(v,pid).status_code==200
    assert v['requester'].get('/api/projects').json()['items'][0]['confirmed_commune']=='31555'
    pro=v['pro'].get('/api/projects?radius_km=1').json()['items'][0]
    assert pro['distance_km']==0 and not set(pro)&{'postal','insee','lat','lon','confirmed_commune'}
    assert v['requester'].get('/api/projects?radius_km=1').status_code==422
    mine=v['pro'].get('/api/account/export').json()['own_commune_centres']
    assert len(mine)==1 and mine[0]['target']==0 and 'postal' not in mine[0]
    assert v['call'](v['pro'],v['pcsrf'],'delete','/api/commune-centres/0').status_code==200
    assert not v['pro'].get('/api/projects?radius_km=1').json()['items']


def test_radius_nearest_unconfirmed_and_saved_alert(setup):
    v=setup;approve(v)
    with v['mod'].connect() as c:c.execute("""UPDATE profiles SET service_areas='["Balma"]' WHERE user_id=?""",(v['pid'],))
    save=v['call'](v['pro'],v['pcsrf'],'post','/api/saved-searches',json=dict(label='Secteur',criteria=dict(sort='nearest',radius_km=112)))
    assert save.status_code==201
    assert v['call'](v['pro'],v['pcsrf'],'post',f"/api/saved-searches/{save.json()['id']}/alert",json={'operation':'enable'}).status_code==200
    far=project(v);unknown=project(v)
    with v['mod'].connect() as c:c.execute("UPDATE projects SET town='Balma' WHERE id=?",(far,))
    with patch.object(geo,'fetch',side_effect=fake):
        assert confirm(v,0).status_code==200
        assert v['pro'].get('/api/notifications').json()['search_alerts']['total']==0
        assert confirm(v,far,'31130','Balma').status_code==200
    rows=v['pro'].get('/api/projects?sort=nearest').json()['items']
    assert [p['id'] for p in rows]==[far,unknown] and rows[0]['distance_km']==111.2
    assert 'distance_km' not in rows[1]
    result=v['pro'].get('/api/projects?radius_km=111').json()
    assert result['unknown_distance']==1 and not result['items']
    assert len(v['pro'].get('/api/projects?radius_km=112').json()['items'])==1
    assert v['pro'].get('/api/notifications').json()['search_alerts']['groups'][0]['items'][0]['distance_km']==111.2
    with v['mod'].connect() as c:c.execute("UPDATE profiles SET service_areas='[]' WHERE user_id=?",(v['pid'],))
    assert v['pro'].get('/api/notifications').json()['search_alerts']['total']==0
    assert not v['pro'].get('/api/projects?radius_km=500').json()['items']


def test_failure_and_stale_confirmations(setup):
    v=setup;approve(v);pid=project(v)
    with patch.object(geo,'fetch',side_effect=TimeoutError()):
        assert confirm(v,0).status_code==503
    with patch.object(geo,'fetch',side_effect=fake):
        assert confirm(v,pid,'31130').status_code==422
    assert v['pro'].get('/api/projects').json()['items'][0]['id']==pid
    for radius in ['0','501','-2','2.3']:
        assert v['pro'].get('/api/projects?radius_km='+radius).status_code==422
    def changed(postal):
        with v['mod'].connect() as c:c.execute("UPDATE projects SET town='Balma' WHERE id=?",(pid,))
        return fake(postal)
    with v['mod'].connect() as c:c.execute('DELETE FROM commune_limits')
    with patch.object(geo,'fetch',side_effect=changed):
        assert confirm(v,pid).status_code==409
    assert v['requester'].get('/api/account/export').json()['own_commune_centres']==[]


def test_recommendations_have_same_order_as_fit_and_exclude_applications(setup):
    v=setup;approve(v,paid=True)
    near=project(v);unknown=project(v);applied=project(v)
    with patch.object(geo,'fetch',side_effect=fake):
        assert confirm(v,near).status_code==200
        assert confirm(v,0).status_code==200
    assert v['call'](v['pro'],v['pcsrf'],'post',f'/api/projects/{applied}/apply').status_code==201
    result=v['pro'].get('/api/projects').json()
    assert result['recommended_ids']==[near,unknown]
    assert [r['id'] for r in v['pro'].get('/api/projects?sort=best_fit').json()['items']]==[near,unknown,applied]
    assert 'recommended_ids' not in v['requester'].get('/api/projects').json()
    assert 'recommended_ids' not in v['intruder'].get('/api/projects').json()
    assert 'recommended_ids' not in v['pro'].get('/api/projects?q=absent').json()


def test_declared_commune_change_invalidates_location(setup):
    v=setup;approve(v)
    with patch.object(geo,'fetch',side_effect=fake):
        assert confirm(v,0).status_code==200
    r=v['call'](v['pro'],v['pcsrf'],'post','/api/profile',json=dict(town='Balma',trade='plomberie',siren='123456782'))
    assert r.status_code==200
    assert v['pro'].get('/api/account/export').json()['own_commune_centres']==[]


def test_provider_contract_only_sends_postal_and_bounds_payload():
    import json
    from unittest.mock import Mock
    response=Mock(status=200)
    response.read.return_value=json.dumps(fake('31000')).encode()
    connection=Mock()
    connection.getresponse.return_value=response
    with patch.object(geo,'HTTPSConnection',return_value=connection) as constructor:
        assert geo.fetch('31000')==fake('31000')
        assert constructor.call_args.args[0]=='geo.api.gouv.fr'
        assert connection.request.call_args.args==('GET','/communes?codePostal=31000&fields=nom,code,centre,codesPostaux&format=json')
        assert connection.close.called
        for status,data in ((429,b'[]'),(200,b' '*262145),(200,b'<html>')):
            response.status=status
            response.read.return_value=data
            try:geo.fetch('31000')
            except ValueError:continue
            raise AssertionError('Invalid provider response accepted')


def test_revoking_during_lookup_cannot_restore_confirmation(setup):
    v=setup;approve(v)
    def revoke(postal):
        assert v['call'](v['pro'],v['pcsrf'],'delete','/api/commune-centres/0').status_code==200
        return fake(postal)
    with patch.object(geo,'fetch',side_effect=revoke):
        assert confirm(v,0).status_code==409
    assert v['pro'].get('/api/projects').json()['distance_origin']['insee'] is None
