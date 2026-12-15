from test_lab_api import env, setup, approve, project


def start(v):
    approve(v,paid=True)
    def owner(path,**data):
        return v['call'](v['pro'],v['pcsrf'],'post','/api/'+path,json=data)
    assert owner('enterprise',label='Atelier Démo').status_code==201
    lid=owner('enterprise/artisans',alias='Profil test',trades=['plomberie'],zones=['Toulouse']).json()['id']
    path=f'team/{lid}'
    code=owner(path,operation='invite').json()
    assert v['call'](v['intruder'],v['icsrf'],'post','/api/team/join',json=code).status_code==200
    return owner,path


def member(v):
    return v['intruder'].get('/api/team').json()['assignments'][0]


def leave(v,path,version):
    return v['call'](v['intruder'],v['icsrf'],'post','/api/'+path+'/leave',json={'version':version})


def test_pause_resume_and_leave(setup):
    v=setup
    owner,path=start(v)
    lid=path.split('/')[-1]
    pid=project(v)
    assert owner(f'projects/{pid}/apply-linked/{lid}').status_code==201
    def change(op,version):
        return owner(path,operation=op,version=version).status_code
    pending=member(v)['version']
    assert change('pause',pending)==409
    assert change('confirm',pending)==200
    active=member(v)
    assert len(active['jobs'])==1
    assert change('pause',active['version'])==200
    paused=member(v)
    assert paused['paused'] and not paused['jobs']
    assert v['pro'].get('/api/team').json()['grants'][0]['paused']
    assert change('resume',active['version'])==409
    assert leave(v,path,active['version']).status_code==409
    assert change('resume',paused['version'])==200
    assert member(v)['jobs']==active['jobs']
    assert change('pause',member(v)['version'])==200
    assert leave(v,path,member(v)['version']).status_code==200
    assert not v['intruder'].get('/api/team').json()['assignments']
    assert not v['pro'].get('/api/team').json()['grants']
    assert owner(path,operation='invite').status_code==200
    assert not v['pro'].get('/api/team').json()['grants'][0]['paused']


def test_cancel_is_personal_and_versioned(setup):
    v=setup
    owner,path=start(v)
    version=member(v)['version']
    assert owner(path+'/leave',version=version).status_code==404
    assert v['call'](v['intruder'],v['icsrf'],'post','/api/'+path,json={'operation':'confirm','version':version}).status_code==404
    assert leave(v,path,version).status_code==200
    assert owner(path,operation='confirm',version=version).status_code==409
    assert leave(v,path,version).status_code==404


def test_leave_when_business_unavailable(setup):
    v=setup
    owner,path=start(v)
    assert owner(path,operation='confirm',version=member(v)['version']).status_code==200
    with v['mod'].connect() as c:
        c.execute('UPDATE profiles SET approved=0 WHERE user_id=?',(v['pid'],))
    item=member(v)
    assert not item['available'] and not item['jobs']
    assert leave(v,path,item['version']).status_code==200
