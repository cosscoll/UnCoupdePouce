from test_lab_api import env,setup
URL='/api/beta/trials'


def save(v,**change):
    return v['call'](v['pro'],v['pcsrf'],'put',URL,json=dict(device='android',state='passed',step=1,revision=0)|change)


def test_device_progress_private_and_exported(setup):
    v=setup
    assert save(v).status_code==200
    assert save(v,device='ios',state='blocked').status_code==200
    items=v['pro'].get(URL).json()['items']
    assert len(items)==2 and items==v['pro'].get('/api/account/export').json()['beta_trials']
    assert v['intruder'].get(URL).json()['items']==[]
    assert v['admin'].get(URL).status_code==403
    assert v['requester'].get(URL).json()['steps'][0]=='Publication'


def test_stale_writes_and_reset(setup):
    v=setup
    assert save(v,state='blocked').status_code==200
    assert save(v).status_code==409
    assert save(v,revision=1,state='pending').json()['items'][0]['revision']==2
    assert save(v).status_code==409
    assert save(v,revision=2).json()['items'][0]['state']=='passed'


def test_input_and_csrf(setup):
    v=setup
    assert v['pro'].put(URL,json=dict(step=1,state='blocked',device='android',revision=0)).status_code==403
    for changes in [dict(owner_id=99),dict(step=5),dict(device='phone'),dict(state='approved'),dict(step=True)]:
        assert save(v,**changes).status_code==422


def test_admin_aggregate_replaces_old_results(setup):
    v=setup;path='/api/admin/beta-trials'
    assert v['pro'].get(path).status_code==403
    assert save(v,state='blocked').status_code==200
    assert save(v,device='ios',state='retry').status_code==200
    assert save(v,revision=1).status_code==200
    data=v['admin'].get(path).json()['items']
    assert [r['state'] for r in data]==['passed','retry']
    assert all(set(r)=={'role','device','state','step','amount','latest'} for r in data)
    assert save(v,revision=2,state='pending').status_code==200
    assert len(v['admin'].get(path).json()['items'])==1
