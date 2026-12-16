from test_lab_api import env,setup,approve,project


def save(v,label='Mon secteur',**criteria):
    r=v['call'](v['pro'],v['pcsrf'],'post','/api/saved-searches',json=dict(label=label,criteria=criteria))
    assert r.status_code==201,r.text
    return r.json()['id']


def change(v,sid,operation='enable',**options):
    return v['call'](v['pro'],v['pcsrf'],'post',f'/api/saved-searches/{sid}/alert',json=dict(operation=operation,**options))


def feed(v):
    return v['pro'].get('/api/notifications?unread_only=true').json()['search_alerts']


def test_alert_only_new_visible_matches_and_current_permissions(setup):
    v=setup;approve(v);old=project(v)
    sid=save(v,town='Toulouse',q='refection',sort='best_fit')
    assert change(v,sid).status_code==200
    assert feed(v)['total']==0
    project(v,'electricite')
    pid=project(v)
    assert [p['id'] for p in feed(v)['groups'][0]['items']]==[pid]
    assert 'search_alerts' not in v['pro'].get('/api/notifications?topic=messages').json()
    assert 'search_alerts' not in v['intruder'].get('/api/notifications').json()
    for flag in ['hidden','applications_paused','suspended']:
        with v['mod'].connect() as db:db.execute(f'UPDATE projects SET {flag}=1 WHERE id=?',(pid,))
        assert feed(v)['total']==0
        with v['mod'].connect() as db:db.execute(f'UPDATE projects SET {flag}=0 WHERE id=?',(pid,))
    with v['mod'].connect() as db:db.execute('UPDATE profiles SET approved=0 WHERE user_id=?',(v['pid'],))
    assert 'search_alerts' not in v['pro'].get('/api/notifications').json()


def test_alert_read_is_scoped_to_displayed_ids_and_subscription(setup):
    v=setup;approve(v)
    sid=save(v);assert change(v,sid).status_code==200
    first=project(v);rev=feed(v)['groups'][0]['revision']
    second=project(v)
    assert change(v,sid,'seen',revision=rev,project_ids=[first,second+999]).status_code==409
    assert feed(v)['total']==2
    assert change(v,sid,'seen',revision=rev,project_ids=[first]).status_code==200
    assert [p['id'] for p in feed(v)['groups'][0]['items']]==[second]
    assert v['pro'].get('/api/account/export').json()['own_search_alerts']==[dict(search_id=sid,seen_project_id=first)]
    assert change(v,sid,'disable',revision=rev).status_code==200
    assert change(v,sid).status_code==200
    assert change(v,sid,'disable',revision=rev).status_code==409
    assert feed(v)['total']==0
    assert v['call'](v['pro'],v['pcsrf'],'delete',f'/api/saved-searches/{sid}').status_code==200
    assert 'search_alerts' not in v['pro'].get('/api/notifications').json()
    with v['mod'].connect() as db:
        for name in ['search_alerts','search_alert_seen']:assert db.execute('SELECT COUNT(*) FROM '+name).fetchone()[0]==0


def test_alert_access_duplicate_counts_and_criteria(setup):
    v=setup;approve(v)
    sid=save(v);path=f'/api/saved-searches/{sid}/alert';body={'operation':'enable'}
    assert v['pro'].post(path,json=body).status_code==403
    assert v['call'](v['intruder'],v['icsrf'],'post',path,json=body).status_code==404
    assert v['call'](v['requester'],v['rcsrf'],'post',path,json=body).status_code==403
    assert change(v,save(v,'Déjà fait',application_scope='applied')).status_code==422
    for i in [sid,save(v,'Plomberie',trade='plomberie'),save(v,'Autre ville',town='Lyon')]:
        assert change(v,i).status_code==200
        assert change(v,i).status_code==409
    project(v)
    assert feed(v)['total']==1 and [g['count'] for g in feed(v)['groups']]==[0,1,1]


def test_best_fit_and_empty_service_area(setup):
    v=setup;approve(v)
    with v['mod'].connect() as db:db.execute("""UPDATE profiles SET service_areas='["Balma"]' WHERE user_id=?""",(v['pid'],))
    assert 'Balma' in v['pro'].get('/api/projects').json()['service_towns']
    full=project(v);partial=project(v)
    with v['mod'].connect() as db:db.execute("""UPDATE projects SET trades_json='["plomberie","electricite"]' WHERE id=?""",(partial,))
    assert v['pro'].get('/api/projects').json()['items'][0]['id']==partial
    rows=v['pro'].get('/api/projects?sort=best_fit').json()['items']
    assert [p['id'] for p in rows]==[full,partial]
    assert rows[-1]['coverage']==dict(covered=1,requested=2)


def test_application_removes_mission_from_feed_and_changes_order(setup):
    v=setup;approve(v,paid=True)
    sid=save(v,application_scope='unapplied')
    assert change(v,sid).status_code==200
    first=project(v);second=project(v)
    assert feed(v)['total']==2
    assert v['call'](v['pro'],v['pcsrf'],'post',f'/api/projects/{second}/apply').status_code==201
    assert [p['id'] for p in feed(v)['groups'][0]['items']]==[first]
    assert [p['id'] for p in v['pro'].get('/api/projects?sort=best_fit').json()['items']]==[first,second]


def test_seen_batch_never_marks_unshown_projects(setup):
    v=setup;approve(v)
    sid=save(v);assert change(v,sid).status_code==200
    ids=[project(v) for _ in range(6)]
    group=feed(v)['groups'][0]
    assert group['count']==6 and len(group['items'])==5
    shown=[p['id'] for p in group['items']]
    assert change(v,sid,'seen',revision=group['revision'],project_ids=[ids[0]]).status_code==409
    assert change(v,sid,'seen',revision=group['revision'],project_ids=shown).status_code==200
    assert [p['id'] for p in feed(v)['groups'][0]['items']]==ids[:1]
