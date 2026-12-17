from test_lab_api import env,setup
URL='/api/beta/checks'
sample=dict(device='android',scenario='layout',browser='chrome',model='Pixel 8',width=390,state='blocked',version='130.0')

def save(v,**opts):
    return v['call'](v['pro'],v['pcsrf'],'put',URL,json=sample|opts)

def test_retest_and_conflict(setup):
    v=setup
    row=save(v).json()['items'][0]
    assert save(v).status_code==409
    updated=save(v,revision=row['revision'],version='131',state='passed').json()['items']
    assert len(updated)==1 and updated[0]['previous_state']=='blocked'
    assert save(v,revision=row['revision']).status_code==409
    assert len(save(v,width=320).json()['items'])==2
    assert len(save(v,browser='firefox').json()['items'])==3

def test_owner_only_and_admin_summary(setup):
    v=setup
    r=save(v).json()['items'][0]
    assert v['intruder'].get(URL).json()['items']==[]
    assert v['pro'].get('/api/account/export').json()['beta_checks']==[r]
    assert v['admin'].get(URL).status_code==403
    summary=v['admin'].get('/api/admin/beta-trials').json()['checks']
    assert summary==[dict(device='android',scenario='layout',role='professional',browser='chrome',state='blocked',amount=1)]
    path=URL+'/'+r['revision']
    assert v['call'](v['intruder'],v['icsrf'],'delete',path).status_code==404
    assert v['call'](v['pro'],v['pcsrf'],'delete',path).json()['items']==[]
    assert not v['admin'].get('/api/admin/beta-trials').json()['checks']

def test_validation_and_csrf(setup):
    v=setup
    assert v['pro'].put(URL,json=sample).status_code==403
    for extra in [dict(owner_id=4),dict(width=0),dict(width=True),dict(scenario='x'),dict(model='me@example.test'),dict(version='x'),dict(build='fake')]:
        assert save(v,**extra).status_code==422


def test_stale_delete_and_private_export(setup):
    v=setup
    row=save(v).json()['items'][0]
    new=save(v,revision=row['revision'],state='retry').json()['items'][0]
    path=URL+'/'+row['revision']
    assert v['call'](v['pro'],v['pcsrf'],'delete',path).status_code==404
    assert v['intruder'].get('/api/account/export').json()['beta_checks']==[]
    assert v['pro'].get(URL).json()['items']==[new]


def test_admin_omits_suspended_testers_and_separates_roles(setup):
    v=setup
    assert save(v).status_code==200
    assert v['call'](v['requester'],v['rcsrf'],'put',URL,json=sample).status_code==200
    def totals():return v['admin'].get('/api/admin/beta-trials').json()['checks']
    assert {r['role'] for r in totals()}=={'professional','requester'}
    with v['mod'].connect() as c:c.execute('UPDATE users SET suspended=1 WHERE id=?',(v['pid'],))
    assert [r['role'] for r in totals()]==['requester']
