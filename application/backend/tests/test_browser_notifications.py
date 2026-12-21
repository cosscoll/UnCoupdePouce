"""Both portals, actual Chrome rendering and HTTP requests against a disposable SQLite app."""
import shutil
import socket
import subprocess
import threading
import time
from contextlib import contextmanager

import httpx
import pytest
import uvicorn

from test_lab_api import env, setup, approve, project


def wait_for(check):
    deadline=time.monotonic()+12
    while time.monotonic()<deadline:
        if result:=check():
            return result
        time.sleep(0.1)
    raise AssertionError(f'Browser condition timed out: {check}')


@contextmanager
def local_server(app):
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        sock.listen()
        server=uvicorn.Server(uvicorn.Config(app,log_level='error'))
        thread=threading.Thread(target=server.run,kwargs={'sockets':[sock]},daemon=True)
        thread.start()
        try:
            wait_for(lambda:server.started)
            yield f'http://127.0.0.1:{sock.getsockname()[1]}'
        finally:
            server.should_exit=True
            thread.join(timeout=8)


@pytest.mark.skipif(not shutil.which('chromedriver') or not shutil.which('google-chrome'),
                    reason='Real Chrome and matching ChromeDriver required')
def test_browser_notification_to_chantier_on_phone_and_desktop(setup):
    v=setup
    approve(v,paid=True)
    job=project(v)
    aid=v['call'](v['pro'],v['pcsrf'],'post',f'/api/projects/{job}/apply').json()['id']
    assert v['call'](v['requester'],v['rcsrf'],'post',f'/api/applications/{aid}/accept').status_code==200
    for participant,csrf in [('requester','rcsrf'),('pro','pcsrf')]:
        sent=v['call'](v[participant],v[csrf],'post',f'/api/conversations/{aid}/messages',json={'body':'Bonjour au sujet du chantier.'})
        assert sent.status_code==201
    with socket.socket() as free:
        free.bind(('127.0.0.1',0))
        port=free.getsockname()[1]
    driver=subprocess.Popen(['chromedriver',f'--port={port}'],stdout=subprocess.DEVNULL)
    try:
        with httpx.Client(base_url=f'http://127.0.0.1:{port}',timeout=15,trust_env=False) as wd, local_server(v['mod'].app) as base:
            def ready():
                try:return wd.get('/status').is_success
                except httpx.ConnectError:return False
            wait_for(ready)
            for role,path,width in [('pro','professionnel',390),('requester','particulier',1366)]:
                options={'args':['--headless=new','--disable-dev-shm-usage','--no-sandbox','--disable-background-networking']}
                resp=wd.post('/session',timeout=60,json={'capabilities':{'alwaysMatch':{'browserName':'chrome','goog:chromeOptions':options}}})
                session='/session/'+resp.raise_for_status().json()['value']['sessionId']
                def post(path,data):
                    resp=wd.post(session+path,json=data)
                    assert resp.is_success,resp.json()['value'].get('message')
                    return resp.json()['value']
                def script(source):
                    return post('/execute/sync',{'script':source,'args':[]})
                def click(text,scope="view"):
                    selector=f"//*[@id='{scope}']//button[normalize-space(.)='{text}']"
                    element=post('/element',{'using':'xpath','value':selector})
                    post('/execute/sync',{'script':"arguments[0].scrollIntoView({block:'center',behavior:'instant'})",'args':[element]})
                    post('/element/'+next(iter(element.values()))+'/click',{})
                try:
                    post('/goog/cdp/execute',{'cmd':'Emulation.setDeviceMetricsOverride','params':{
                        'width':width,'height':844,'deviceScaleFactor':1,'mobile':width<600}})
                    post('/url',{'url':base+'/api/health'})
                    post('/cookie',{'cookie':{'name':'ucp_lab_sid','value':v[role].cookies['ucp_lab_sid'],'path':'/','httpOnly':True}})
                    token=v['pcsrf'] if role=='pro' else v['rcsrf']
                    ticket=v['call'](v[role],token,'post','/api/v4/support',json={'category':'messaging',
                        'subject':'Suivi du chantier','body':'Comment retrouver la réponse ?'}).json()['id']
                    admin_path=f'/api/v4/admin/support/{ticket}'
                    if role=='requester':
                        post('/cookie',{'cookie':{'name':'ucp_lab_sid','value':v['admin'].cookies['ucp_lab_sid'],'path':'/','httpOnly':True}})
                        post('/url',{'url':base+'/particulier#moderation'})
                        wait_for(lambda:script("return !!document.querySelector('[name=ticket_category] option[value=messaging]')"))
                        script(f"document.querySelector('[name=ticket_id]').value='{ticket}';document.querySelector('[name=ticket_status]').value='all';document.querySelector('[name=ticket_category]').value='messaging'")
                        click('Rechercher')
                        wait_for(lambda:script(f"return document.querySelector('.support-ticket-summary').textContent.includes('Demande #{ticket}')"))
                        assert not script("return document.querySelector('.support-ticket-list').textContent.includes('Comment retrouver la réponse ?')")
                        click('Examiner la demande')
                        script("document.querySelector('#dialog textarea').value='Consultation interne du dossier'")
                        click('Ouvrir la demande','dialog')
                        wait_for(lambda:script("return document.querySelector('#dialog .case-text')?.textContent.includes('Comment retrouver la réponse ?')"))
                        click('Répondre et clôturer la demande','dialog')
                        script("document.querySelector('#dialog textarea').value='Votre réponse de test est disponible.'")
                        click('Enregistrer la décision','dialog')
                        wait_for(lambda:script("return document.querySelector('.support-ticket-list').textContent.includes('Réponse disponible')"))
                        assert script("return document.querySelector('[name=ticket_id]').value")==str(ticket)
                        post('/url',{'url':base+'/api/health'})
                        post('/cookie',{'cookie':{'name':'ucp_lab_sid','value':v[role].cookies['ucp_lab_sid'],'path':'/','httpOnly':True}})
                    else:
                        for action,reason in [('review','Consultation interne du dossier'),('resolve','Votre réponse de test est disponible.')]:
                            assert v['call'](v['admin'],v['admcsrf'],'post',admin_path+'/'+action,json={'reason':reason}).status_code==200
                    post('/url',{'url':base+'/'+path+'#notifications'})
                    wait_for(lambda:script("return !!document.querySelector('#view article')"))
                    script("const s=document.querySelector('[name=notification_topic]');s.value='support';s.dispatchEvent(new Event('change'))")
                    wait_for(lambda:script("return document.querySelectorAll('#view article').length===1 && document.querySelector('#view article').textContent.includes('Lire la réponse')"))
                    click('Lire la réponse')
                    wait_for(lambda:script("return document.querySelector('#dialog[open]')?.textContent.includes('Votre réponse de test est disponible.')"))
                    assert script("return document.querySelector('#dialog details').textContent.includes('Comment retrouver la réponse ?')")
                    click('Fermer','dialog')
                    assert script("return document.querySelector('[name=notification_topic]').value")=='support'
                    click('Lire la réponse')
                    wait_for(lambda:script("return document.querySelector('#dialog[open]')?.textContent.includes('Votre réponse de test est disponible.')"))
                    click('Voir mon assistance','dialog')
                    wait_for(lambda:script("return !!document.querySelector('[name=ticket_id]')"))
                    assert script("return document.querySelector('[name=ticket_id]').value")==str(ticket)
                    wait_for(lambda:script(f"return document.querySelector('.support-ticket-summary')?.textContent.includes('Demande #{ticket}')"))
                    assert script("return document.querySelector('.support-ticket-list').textContent.includes('Votre réponse de test est disponible.')")
                    post('/url',{'url':base+'/'+path+'#notifications'})
                    wait_for(lambda:script("return !!document.querySelector('#view article')"))
                    script("const s=document.querySelector('[name=notification_topic]');s.value='messages';s.dispatchEvent(new Event('change'))")
                    wait_for(lambda:script("return document.querySelector('#view #notification-total')?.textContent.includes('1 pour ce sujet')"))
                    assert script('return document.documentElement.scrollWidth <= innerWidth')
                    click('Marquer comme lu · Messagerie')
                    wait_for(lambda:script("return document.querySelector('#view #notification-total')?.textContent.includes('0 pour ce sujet')"))
                    assert v[role].get('/api/notifications').json()['unread']>0
                    click('Ouvrir la conversation')
                    wait_for(lambda:script("return document.querySelectorAll('.chat-log .bubble').length===2"))
                    assert script("return document.querySelector('.conversation-choice').textContent.includes('Dernier message')")
                    draft='Pouvez-vous préciser la date ?'
                    textarea=post('/element',{'using':'css selector','value':'.chat-compose textarea'})
                    post('/element/'+next(iter(textarea.values()))+'/value',{'text':draft})
                    click('Rechercher dans cet échange')
                    script("document.querySelector('[name=message_search]').value='CHANTIER'")
                    click('Rechercher','dialog')
                    wait_for(lambda:script("return document.querySelectorAll('.message-search-results article').length===2"))
                    assert script("return document.querySelector('#dialog').scrollWidth <= document.querySelector('#dialog').clientWidth")
                    script("document.querySelector('[name=message_search]').value='introuvable'")
                    click('Rechercher','dialog')
                    wait_for(lambda:script("return document.querySelector('#dialog').textContent.includes('Aucun message trouvé')"))
                    click('Fermer','dialog')
                    assert script("return document.querySelector('.chat-compose textarea').value")==draft
                    click('Consulter le chantier')
                    wait_for(lambda:script("return document.querySelector('#dialog[open] h4')?.textContent.includes('Réfection installation')"))
                    assert script("return document.querySelector('#dialog').textContent.includes('Toulouse')")
                    assert script("return document.querySelector('#dialog').scrollWidth <= document.querySelector('#dialog').clientWidth")
                    click('Fermer','dialog')
                    assert script("return document.querySelector('.chat-compose textarea').value")==draft
                    assert script("return document.querySelectorAll('.chat-log .bubble').length")==2
                    assert script('return document.documentElement.scrollWidth <= innerWidth')
                    if role=='pro':
                        post('/url',{'url':base+'/professionnel#applications'})
                        wait_for(lambda:script("return !!document.querySelector('[name=application_status]')"))
                        script("const s=document.querySelector('[name=application_status]');s.value='chat_ready';s.dispatchEvent(new Event('change'))")
                        script("const q=document.querySelector('[name=application_search]');q.value='installation';q.dispatchEvent(new Event('input'))")
                        click('Ouvrir mes messages')
                        wait_for(lambda:script("return document.querySelectorAll('.chat-log .bubble').length===2"))
                        click('← Revenir à mes candidatures')
                        wait_for(lambda:script(f"return document.activeElement.id==='application-{aid}'"))
                        assert script("return document.querySelector('[name=application_status]').value")=='chat_ready'
                        assert script("return document.querySelector('[name=application_search]').value")=='installation'
                        assert script('return document.documentElement.scrollWidth <= innerWidth')
                        access=f'/api/admin/professionals/{v["pid"]}'
                        assert v['call'](v['admin'],v['admcsrf'],'post',access+'/revoke-test-subscription').status_code==200
                        post('/url',{'url':base+'/professionnel#professional-home'})
                        wait_for(lambda:script("return document.querySelector('.home-priority')?.textContent.includes('l’échange est indisponible')"))
                        click('Consulter la candidature')
                        wait_for(lambda:script(f"return document.activeElement.id==='application-{aid}'"))
                        assert script("return document.querySelector('[name=application_status]').value")=='chat_blocked'
                        assert script("return document.activeElement.textContent.includes('Contacter l’assistance')")
                        assert v['call'](v['admin'],v['admcsrf'],'post',access+'/activate-test-subscription').status_code==200
                        # Drop the confirmation only after the real server has accepted the application.
                        recovery_job=project(v)
                        post('/url',{'url':base+'/professionnel#projects'})
                        wait_for(lambda:script(f"return !!document.querySelector('#listed-project-{recovery_job} .project-open')"))
                        script(f"document.querySelector('#listed-project-{recovery_job} .project-open').click()")
                        wait_for(lambda:script("return document.querySelector('#view').textContent.includes('Proposer ma candidature')"))
                        script("const original=window.fetch;window.fetch=async(url,opts)=>{const res=await original(url,opts);if(opts?.method==='POST'&&url.endsWith('/apply')&&res.status===201){window.fetch=original;throw Error('Confirmation interrompue')}return res}")
                        click('Proposer ma candidature')
                        wait_for(lambda:script("return [...document.querySelectorAll('#view button')].some(b=>b.textContent==='Vérifier ma candidature'&&!b.hidden)"))
                        click('Vérifier ma candidature')
                        rows=v['requester'].get(f'/api/projects/{recovery_job}/applications').json()['items']
                        assert len(rows)==1
                        recovered=rows[0]['id']
                        wait_for(lambda:script(f"return document.activeElement.id==='application-{recovered}'"))
                        assert v['call'](v['pro'],v['pcsrf'],'post',f'/api/applications/{recovered}/withdraw').status_code==200
                    if role=='requester':
                        # Compare an individual application with a managed team on a fresh project.
                        second=project(v)
                        approve(v,who='intruder',paid=True)
                        call=v['call']
                        assert call(v['intruder'],v['icsrf'],'post','/api/enterprise',json={'label':'Atelier fictif'}).status_code==201
                        member=call(v['intruder'],v['icsrf'],'post','/api/enterprise/artisans',
                                    json={'alias':'Équipe zinc','trades':['plomberie'],'zones':['Toulouse']}).json()['id']
                        assert call(v['pro'],v['pcsrf'],'post',f'/api/projects/{second}/apply').status_code==201
                        linked=call(v['intruder'],v['icsrf'],'post',f'/api/projects/{second}/apply-linked/{member}').json()['id']
                        script(f"return projectDetail({{id:{second}}})")
                        wait_for(lambda:script("return document.querySelectorAll('.candidate-choice input').length===2"))
                        script("document.querySelectorAll('.candidate-choice input').forEach(check=>check.click())")
                        click('Comparer les profils sélectionnés')
                        wait_for(lambda:script("return document.querySelectorAll('.comparison-card').length===2"))
                        label=script("return [...document.querySelectorAll('.comparison-card .primary')].find(b=>b.textContent.includes('Équipe zinc')).textContent")
                        click(label,'dialog')
                        click('Revenir au comparatif','dialog')
                        click(label,'dialog')
                        script("const original=window.fetch;window.acceptPosts=0;window.fetch=async(url,opts)=>{const res=await original(url,opts);if(opts?.method==='POST'&&url.endsWith('/accept')){window.acceptPosts++;if(res.ok)throw Error('Confirmation perdue')}return res}")
                        click('Confirmer','dialog')
                        wait_for(lambda:script("return [...document.querySelectorAll('#dialog button')].some(b=>b.textContent==='Vérifier la décision'&&!b.hidden)"))
                        assert script("return document.querySelector('#dialog .primary').disabled")
                        click('Vérifier la décision','dialog')
                        wait_for(lambda:script("return document.querySelector('.chat')?.textContent.includes('Profil retenu : Équipe zinc')"))
                        assert script('return window.acceptPosts')==1
                        rows=v['requester'].get(f'/api/projects/{second}/applications').json()['items']
                        assert [row['id'] for row in rows if row['status']=='accepted']==[linked]
                        assert sum(row['status']=='rejected' for row in rows)==1
                        third=project(v)
                        assert call(v['pro'],v['pcsrf'],'post',f'/api/projects/{third}/apply').status_code==201
                        post('/url',{'url':base+'/particulier#projects'})
                        wait_for(lambda:script("return !!document.querySelector('.project-status-card button')"))
                        click('Examiner')
                        wait_for(lambda:script("return document.querySelectorAll('.project-row').length===1"))
                        click('Examiner les candidatures')
                        wait_for(lambda:script("return document.activeElement.classList.contains('candidate-review-status')"))
                        click('Ne pas retenir')
                        click('Confirmer','dialog')
                        wait_for(lambda:script("return document.activeElement.textContent==='Toutes les candidatures ont été traitées.'"))
                        click('Voir toutes les candidatures')
                        assert script("return document.querySelector('.candidate-card:not([hidden])').textContent.includes('Non retenue')")
                        assert v['requester'].get(f'/api/projects/{third}/applications').json()['items'][0]['status']=='rejected'
                        click('← Mes projets')
                        wait_for(lambda:script("return document.activeElement.matches('#view .count')"))
                        assert script("return document.activeElement.textContent.includes('ne figure plus')")
                        assert script("return document.querySelector('.project-search [name=status]').value")=='awaiting_review'


                finally:
                    wd.delete(session)
    finally:
        driver.terminate()
        driver.wait(timeout=8)
