from test_lab_api import env,setup,approve,project

HEAD={'X-UCP-Projects':'page'}

def seed(v,n):
    approve(v)
    with v['mod'].connect() as c:
        for i in range(n):
            c.execute("""INSERT INTO projects(requester_id,title,description,trade,town,created_at)
                         VALUES(?,?,?,?,?,?)""",(v['rid'],'Cuisine' if i%2 else 'Garage','Travaux de plomberie dans la maison','plomberie','Toulouse',v['mod'].now()))

def page(v,**params):
    r=v['pro'].get('/api/projects',headers=HEAD,params=params)
    assert r.status_code==200,r.text
    return r.json()


def test_paging_snapshot_permissions_and_clamp(setup):
    v=setup;seed(v,43)
    first=page(v)
    m=first['pagination']
    assert (m['pages'],m['total'],m['first'],m['last'])==(3,43,1,20)
    new=project(v)
    rest=[page(v,page=i,snapshot_id=m['snapshot_id']) for i in (2,3)]
    ids=[p['id'] for result in [first,*rest] for p in result['items']]
    assert len(set(ids))==len(ids)==43 and new not in ids
    assert page(v)['items'][0]['id']==new
    with v['mod'].connect() as c:c.execute('UPDATE projects SET hidden=1 WHERE id<=?',(ids[20],))
    last=page(v,page=3,snapshot_id=m['snapshot_id'])
    assert last['pagination']['page']==1 and last['pagination']['total']==20
    assert v['intruder'].get('/api/projects',headers=HEAD).json()['pagination']['total']==0


def test_filters_before_page_and_home_size(setup):
    v=setup;seed(v,47)
    full=v['pro'].get('/api/projects?q=cuisine&sort=oldest').json()['items']
    first=page(v,q='cuisine',sort='oldest')
    second=page(v,q='cuisine',sort='oldest',page=2,snapshot_id=first['pagination']['snapshot_id'])
    assert first['items']+second['items']==full and len(full)==23
    home=v['pro'].get('/api/projects',headers={'X-UCP-Projects':'home'}).json()
    assert home['total']==home['unapplied_count']==47 and len(home['items'])<=6
    assert set(home['recommended_ids'])<={p['id'] for p in home['items']}
    assert page(v,q='absent')['pagination']['first']==0


def test_bad_windows_and_wrong_role(setup):
    v=setup
    for params in [dict(page=-1),dict(page=3),dict(snapshot_id=0),dict(page=1000001)]:
        assert v['pro'].get('/api/projects',headers=HEAD,params=params).status_code==422
    assert v['requester'].get('/api/projects',headers=HEAD).status_code==422
    assert v['pro'].get('/api/projects?page=2&snapshot_id=1').status_code==422
