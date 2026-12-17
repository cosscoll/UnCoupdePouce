"""Reproducible transfer-size check. Local timings are diagnostic, never a production SLA."""
from time import perf_counter
from test_lab_api import env,setup,approve

def test_thousand_project_transfer(setup):
    v=setup;approve(v)
    with v['mod'].connect() as c:
        c.execute('BEGIN IMMEDIATE')
        for i in range(1000):
            c.execute("""INSERT INTO projects(requester_id,title,description,trade,town,created_at)
                VALUES(?,?,?,?,?,?)""",(v['rid'],'Cuisine','Chantier de plomberie. '*12,'plomberie','Toulouse',v['mod'].now()))
        c.commit()
    results={}
    for mode in ['legacy','page','home']:
        start=perf_counter()
        r=v['pro'].get('/api/projects',headers={} if mode=='legacy' else {'X-UCP-Projects':mode})
        assert r.status_code==200
        data=r.json()
        results[mode]=len(r.content)
        print(mode,len(data['items']),len(r.content),'bytes',round((perf_counter()-start)*1000),'ms')
        if mode=='home':assert data['unapplied_count']==1000 and len(data['items'])<=6
        if mode=='page':assert data['pagination']['pages']==50 and len(data['items'])==20
    assert results['page']<results['legacy']/20 and results['home']<results['legacy']/50
