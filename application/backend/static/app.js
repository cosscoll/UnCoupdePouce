'use strict';
const $=s=>document.querySelector(s);
const appState={user:null,csrf:null,view:null},trades={};
let stopInboxSync=null;
let catalog=[],renderEpoch=0,currentDraft=null,wizardStep=1,chatTimer=null,chatEpoch=0,dialogEpoch=0;
const draftSaveStates=new WeakMap();let draftSaveTimer=null,dialogReturnFocus=null;
const labels={open:'Ouvert aux candidatures',selected:'Professionnel sélectionné',closed:'Clôturé',cancelled:'Annulé',suspended:'Suspendu',pending:'En attente',accepted:'Sélectionnée',rejected:'Non retenue',withdrawn:'Retirée'};
const icons={home:'M3 10.5 12 3l9 7.5V21H5a2 2 0 0 1-2-2z M9 21v-7h6v7',search:'m20 20-4-4 M10.8 17a6.2 6.2 0 1 0 0-12.4 6.2 6.2 0 0 0 0 12.4',heart:'M20.8 9.4 12 18l-8.8-8.6a4.9 4.9 0 0 1 6.9-6.9L12 4.3l1.9-1.8a4.9 4.9 0 0 1 6.9 6.9z',briefcase:'M3 7h18v13H3z M8 7V4h8v3 M3 13h18',help:'M9 9a3 3 0 1 1 4 2.7c-.9.4-1 1-1 2 M12 18h.01 M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20',people:'M5 19v-1a5 5 0 0 1 10 0v1 M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M17 8a3 3 0 1 1 0 6 M16 17a4 4 0 0 1 5 4',shield:'M12 2 4 5v6c0 5 3.3 8.2 8 11 4.7-2.8 8-6 8-11V5z M8 12l3 3 5-6',projects:'M4 7h16v14H4z M8 7V3h8v4 M4 12h16',messages:'M4 4h16v13H9l-5 4z',profile:'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M4 21v-2a7 7 0 0 1 14 0v2',new:'M12 4v16 M4 12h16',arrow:'M5 12h14 M13 6l6 6-6 6',check:'m5 12 4 4L19 6',settings:'M4 6h16 M4 12h16 M4 18h16',bell:'M6 16V9a6 6 0 0 1 12 0v7l2 2H4z M10 21h4'};
function icon(name){const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','1.6');svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round');svg.setAttribute('aria-hidden','true');const p=document.createElementNS(svg.namespaceURI,'path');p.setAttribute('d',icons[name]||icons.projects);svg.append(p);return svg}
function el(tag,attrs={},...children){const n=document.createElement(tag);for(const[k,v]of Object.entries(attrs)){if(k.startsWith('on'))n.addEventListener(k.slice(2).toLowerCase(),v);else if(k==='text')n.textContent=v;else if(['value','checked','hidden','disabled','required','selected'].includes(k))n[k]=v;else if(k==='class')n.className=v;else if(k==='htmlFor')n.htmlFor=v;else n.setAttribute(k,v)}for(const c of children.flat(Infinity))if(c!=null)n.append(c.nodeType?c:document.createTextNode(String(c)));return n}
function clear(n){n.replaceChildren();return n}function formValue(f){return Object.fromEntries(new FormData(f))}
function button(t,fn,cl='outline'){return el('button',{type:'button',class:cl,text:t,onClick:fn})}
function msg(t,kind='',focus=true){const n=$('#alert');n.textContent=t;n.className=kind;n.hidden=!t;if(t&&focus)n.focus({preventScroll:true})}
function field(t,name,type='text',o={}){const l=el('label',{},el('span',{text:t}));let n;if(type==='select'){n=el('select',{name});for(const[v,t]of Object.entries(o.options||{}))n.append(el('option',{value:v,text:t}))}else n=el(type==='textarea'?'textarea':'input',{name,...(type==='textarea'?{}:{type}),minlength:o.minlength||0,maxlength:o.maxlength||5000,placeholder:o.placeholder||''});n.required=o.required!==false;if(o.value!=null)n.value=o.value;l.append(n);return l}
function panel(t,p){const n=el('section',{class:'panel'},el('h3',{text:t}));if(p)n.append(el('p',{class:'muted small',text:p}));return n}
function empty(t,p,cta,fn){return el('section',{class:'empty'},el('h3',{text:t}),el('p',{text:p}),cta?button(cta,fn,'primary'):null)}
function heading(t,p,cta,fn){return el('div',{class:'page-head'},el('div',{},el('div',{class:'eyebrow',text:'UN COUP DE POUCE'}),el('h2',{text:t}),el('p',{text:p})),cta?button(cta,fn,'primary'):null)}
function badge(status){return el('span',{class:'chip '+({open:'green',accepted:'green',pending:'amber',selected:'violet',cancelled:'red',suspended:'amber'}[status]||''),text:labels[status]||status})}
function projectBadge(p){return badge(p.suspended?'suspended':p.cancelled?'cancelled':p.status)}
function intakeBadge(p){return p.status==='open'&&!p.suspended&&p.applications_paused?el('span',{class:'chip amber',text:'Candidatures en pause'}):null}
function viewError(n,e){n.append(empty('Impossible de charger cette page',e.message,'Réessayer',render))}
function staleResponse(){return Object.assign(Error('Réponse ignorée : le compte ou la session a changé.'),{stale:true})}
async function api(path,o={}){
 const actor=appState.user,session=appState.csrf,method=o.method||'GET';
 const headers={Accept:'application/json'};
 if(o.draftHome)headers['X-UCP-Drafts']='home';
 if(o.threadAlerts)headers['X-UCP-Thread-Alerts']='1';
 if(o.inboxHome)headers['X-UCP-Inbox']='home';
 if(o.projectMode)headers['X-UCP-Projects']=o.projectMode;
 if(method!=='GET')headers['x-ucp-csrf']=session||'';
 if(o.body!=null)headers['Content-Type']='application/json';
 if(o.idempotencyKey)headers['Idempotency-Key']=o.idempotencyKey;
 const stale=()=>actor!==appState.user||session!==appState.csrf;
 let res;
 try{
  res=await fetch('/api'+path,{method,headers,credentials:'same-origin',body:o.body!=null?JSON.stringify(o.body):undefined,signal:AbortSignal.timeout(o.timeoutMs||15000)});
 }catch{
  if(stale())throw staleResponse();
  UCPAnalytics.track('technical_error',{kind:'network'});
  throw Object.assign(Error('Connexion interrompue. Vos saisies sont conservées dans cette page. Réessayez.'),{status:0,retryable:true});
 }
 let data;try{data=await res.json()}catch{data={}}
 // A response authorized for a previous session must never affect this account.
 if(stale())throw staleResponse();
 if(!res.ok){
  if(res.status>=500)UCPAnalytics.track('technical_error',{kind:'server'});
  let text=data.detail||'Action impossible. Réessayez.';
  if(Array.isArray(text))text=text.map(x=>x.msg.replace('Value error, ','')).join(' · ');
  if(res.status===401&&appState.user){
   $('#dialog').close();clear($('#dialog-content'));clear($('#view'));
   stopDraft();appState.projectFilters=null;appState.favoriteFilters=null;appState.user=null;appState.csrf=null;
   await render();text='Votre session a expiré. Reconnectez-vous.';
  }
  throw Object.assign(Error(text.message||text),{code:data.detail?.code,status:res.status,retryable:res.status>=500||res.status===408||res.status===429});
 }
 return data;
}
let acting=false;
async function action(fn,success){
 if(acting)return null;acting=true;const actor=appState.user,session=appState.csrf;
 msg('Action en cours…','',false);$('#main').setAttribute('aria-busy','true');
 try{const r=await fn();if(actor!==appState.user||session!==appState.csrf)return null;msg(success||'',success?'success':'');return r}
 catch(e){if(!e.stale)msg(e.message,'error');return null}
 finally{acting=false;$('#main').removeAttribute('aria-busy');if(currentDraft)queueDraftAutosave(currentDraft)}
}
async function go(v,options={}){
 const fromHistory=options.fromHistory===true;
 if(currentDraft){
  const saved=await action(saveDraft,'Brouillon enregistré avant de changer de page.');
  if(!saved){
   if(fromHistory)history.replaceState({ucpView:appState.view},'','#'+appState.view);
   return false;
  }
  stopDraft();
 }
 setNavigationOpen(false);
 if(v==='projects'&&options.unapplied&&appState.user?.role==='professional')appState.projectFilters={owner:appState.user.id,values:{application_scope:'unapplied'}};
 if(v==='applications')appState.applicationFilter=['pending','accepted','closed'].includes(options.applicationFilter)?options.applicationFilter:'all';
 appState.view=v;
 if(!fromHistory)history.pushState({ucpView:v},'','#'+v);
 const token=renderEpoch+1;
 const conversationId=v==='conversations'?options.conversationId:null;
 const applicationId=v==='applications'?options.applicationId:null;
 await render({returnProjectId:options.returnProjectId,showUnread:options.showUnread===true,conversationId,applicationId,supportTicketId:options.supportTicketId,returnApplicationId:options.returnApplicationId,memberId:options.memberId,applicationFilters:options.applicationFilters,fromNotice:options.fromNotice===true});
 if(token===renderEpoch){
  const chatHeading=conversationId&&$('#view .chat h3');
  const application=applicationId&&document.getElementById('application-'+applicationId);
  const returning=options.returnProjectId&&['projects','favorites'].includes(v);
  const row=returning&&document.getElementById('listed-project-'+options.returnProjectId);
  if(options.focusTeam&&$('#team-access')){
   $('#team-access').open=true;$('#team-access summary').focus();
  }else if(options.focusDeclaration&&$('#trade-declaration')){
   $('#trade-declaration').open=true;$('#trade-declaration summary').focus();
  }else if(row&&row.querySelector('.project-open')){
   row.querySelector('h3').after(el('span',{class:'chip violet',text:'Dernier chantier consulté'}));
   row.querySelector('.project-open').focus();
  }else if(returning&&$('#view .project-list')){
   const count=$('#view .count');
   count.textContent+=' · Le chantier consulté ne figure plus parmi ces résultats.';
   count.focus();
  }else if(application)application.focus();else if(chatHeading)chatHeading.focus();else focusPageHeading();
 }
 return true;
}
async function restoreHistoryNavigation(){
 if(!appState.user)return;
 const requested=location.hash.slice(1);
 const allowed=roleNavigation(appState.user.role).some(([key])=>key===requested);
 const destination=allowed?requested:initialView(appState.user.role);
 if(!allowed)history.replaceState({ucpView:destination},'','#'+destination);
 if(destination===appState.view&&!currentDraft)return;
 await go(destination,{fromHistory:true});
}
let historyRestoreInProgress=false;
async function onHistoryChange(){
 if(historyRestoreInProgress)return;
 historyRestoreInProgress=true;
 try{await restoreHistoryNavigation()}catch{}
 finally{historyRestoreInProgress=false}
}
window.addEventListener('popstate',onHistoryChange);
window.addEventListener('hashchange',onHistoryChange);
function focusPageHeading(){const target=$('#view h2')||$('#view h3')||$('#main');target.setAttribute('tabindex','-1');target.focus()}
function setNavigationOpen(open){const toggle=$('#navigation-toggle');$('.sidebar').dataset.navigationOpen=String(open);toggle.setAttribute('aria-expanded',String(open))}
function showDialog(title,content){
 ++dialogEpoch;
 const dialog=$('#dialog'),wasOpen=dialog.open;
 if(!wasOpen)dialogReturnFocus=document.activeElement;
 const n=clear($('#dialog-content')),heading=el('h3',{id:'dialog-title',tabindex:'-1',text:title});
 n.append(heading,content);
 dialog.setAttribute('aria-labelledby','dialog-title');
 dialog.showModal();
 // On narrow touch screens, do not summon the virtual keyboard before a form field is requested.
 const mobile=window.matchMedia?.('(max-width:960px)')?.matches===true;
 const first=n.querySelector('input:not([type=hidden]):not([disabled]),select:not([disabled]),textarea:not([disabled]),button:not([disabled]),a[href]');
 (wasOpen||mobile?heading:first||$('#dialog-close')).focus();
}
function ask(title,desc,fn,success,onSuccess){
 const body=el('div',{},el('p',{text:desc}),button('Confirmer',async()=>{
  const dialogToken=dialogEpoch,viewToken=renderEpoch;
  if(acting)return;
  const result=await action(async()=>{
   try{return await fn()}
   catch(err){
    if(!err.stale&&dialogToken===dialogEpoch&&body.isConnected&&$('#dialog').open){
     // A decision dialog may already explain the recovery action. Do not mask it.
     if($('#dialog-content').querySelector('[data-decision-error]:not([hidden])'))throw err;
     let notice=body.querySelector('.action-feedback');
     if(!notice){notice=el('p',{class:'action-feedback hint',role:'alert'});body.append(notice)}
     notice.textContent=err.message;
    }
    throw err;
   }
  },success);
  if(!result)return;
  const dialog=$('#dialog'),sameDialog=dialogToken===dialogEpoch&&dialog.open;
  if(onSuccess&&sameDialog&&viewToken===renderEpoch){
   dialogReturnFocus=false;
   dialog.close();
   await onSuccess();
   return;
  }
  if(sameDialog)dialog.close();
  if(onSuccess&&(dialogToken!==dialogEpoch||viewToken!==renderEpoch))return;
  const token=renderEpoch+1;
  await render();
  if(token===renderEpoch&&!dialog.open)focusPageHeading();
 },'primary'));
 showDialog(title,body);
}

function supportSender(form){
 const note=el('p',{role:'alert',hidden:true});
 form.append(note);
 return async payload=>{
  if(acting)return null;
  note.hidden=true;
  return action(async()=>{
   try{return await api('/v4/support',{method:'POST',body:payload})}
   catch(error){if(!error.stale){note.textContent=error.message;note.hidden=false}throw error}
  });
 };
}
const trialDevices={computer:'Ordinateur',android:'Android',ios:'iPhone ou iPad',other:'Autre appareil'};
const trialStates={pending:'À tester',passed:'Réussi',blocked:'Bloqué',retry:'À reprendre'};
function trialProgress(body,steps){
 const actor=appState.user,epoch=dialogEpoch;
 const valid=()=>actor===appState.user&&epoch===dialogEpoch&&$('#dialog').open;
 const area=el('section',{class:'trial-progress'});
 const choice=field('Appareil testé','trial_device','select',{options:{'':'Choisir un appareil',...trialDevices}});
 const device=choice.querySelector('select'),status=el('p',{role:'status',class:'hint'});
 const reload=button('Actualiser le suivi',()=>sync());
 const controls=steps.map((step,i)=>{
  const label=field('Résultat de l’étape '+(i+1),'trial_'+i,'select',{options:trialStates});
  const input=label.querySelector('select');
  const help=button('Décrire ce blocage',()=>openBetaFeedback(step.title+' · '+trialDevices[device.value]),'link');
  const group=el('div',{class:'trial-step',hidden:true},label,help);
  step.node.append(group);
  input.addEventListener('change',()=>sync({device:device.value,step:i+1,state:input.value,revision:current(i)?.revision||0}));
  return {input,group,help};
 });
 let rows=[],busy=false;
 function current(i){return rows.find(r=>r.device===device.value&&r.step===i+1)}
 function draw(){
  let passed=0,blocked=0;
  controls.forEach(({input,group,help},i)=>{
   const state=current(i)?.state||'pending';input.value=state;group.hidden=!device.value;
   group.dataset.state=state;help.hidden=state!=='blocked';
   passed+=Number(state==='passed');blocked+=Number(state==='blocked');
  });
  status.textContent=device.value?passed+' / 4 étapes réussies · '+blocked+' blocage'+(blocked===1?'':'s'):'Choisissez un appareil pour reprendre vos tests.';
 }
 async function sync(change){
  if(!valid()||busy)return;
  if(!device.value){draw();return}
  busy=reload.disabled=device.disabled=true;
  for(const item of controls)item.input.disabled=true;
  status.textContent=change?'Enregistrement…':'Chargement…';
  try{
   const data=await api('/beta/trials',change?{method:'PUT',body:change}:{});
   if(!valid())return;
   rows=data.items;draw();
   if(change)status.textContent+=' · Enregistré';
  }catch(e){
   if(!valid())return;
   draw();
   if(!change||e.status===409)for(const item of controls)item.group.hidden=true;
   status.textContent=e.status===409?'Résultat modifié ailleurs. Actualisez le suivi.':'Suivi indisponible. Aucun résultat confirmé. Actualisez avant de réessayer.';
  }finally{
   busy=reload.disabled=device.disabled=false;
   for(const item of controls)item.input.disabled=false;
  }
 }
 device.addEventListener('change',()=>sync());
 area.append(choice,status,reload,button('Mes essais sur appareil',openDeviceChecks),el('p',{class:'hint',text:'Vous déclarez vos résultats. L’équipe voit les totaux par parcours et appareil. Un blocage ne crée une demande d’assistance que si vous envoyez le formulaire.'}));
 body.insertBefore(area,steps[0].node.parentNode);draw();
}
const checkNames={layout:'R23 · Affichage',keyboard:'R23 · Clavier',install:'R24 · Installation',offline:'R24 · Hors connexion',push:'R25 · Alertes',journey:'R30 · Parcours complet'};
const checkBrowsers={chrome:'Chrome',safari:'Safari',firefox:'Firefox',edge:'Edge',other:'Autre'};
const checkGuide={
 layout:'Ouvrez une liste puis une fiche. Vérifiez que le texte et les boutons restent visibles sans défilement horizontal. Largeurs prévues en pixels : 320, 375, 390, 430, 768, 1024 et 1440.',
 keyboard:'Avec Tab et Maj + Tab, ouvrez le menu puis une fiche. Vérifiez que le focus reste visible. Fermez la fenêtre avec Échap et vérifiez le retour du focus.',
 install:'Installez UCP sur l’écran d’accueil. Fermez le navigateur puis ouvrez UCP depuis son icône. Vérifiez que vous retrouvez votre espace ou la connexion.',
 offline:'Après une première visite en ligne, ouvrez la page sans réseau. Vérifiez le message hors connexion. Reconnectez-vous et contrôlez qu’aucune saisie n’a été envoyée automatiquement.',
 push:'Activez les alertes sur votre appareil personnel, fermez UCP et faites déclencher une activité fictive par votre binôme. Vérifiez la réception et l’ouverture de la boîte de notifications.',
 journey:'Terminez les quatre étapes du Guide de test avec votre binôme. Vérifiez que la messagerie est accessible uniquement après la sélection et avec les droits de test.'
};
function openDeviceChecks(){
 const actor=appState.user;
 const card=el('section',{class:'check-sheet'}),status=el('p',{role:'status',class:'hint'}),list=el('div');
 const select=(title,name,options)=>field(title,name,'select',{options:{'':'Choisir…',...options}});
 const scenario=select('Scénario','scenario',checkNames),help=el('p',{class:'hint'});
 const width=field('Largeur en pixels CSS','width','number'),measure=button('Mesurer la fenêtre',()=>{width.querySelector('input').value=String(window.innerWidth)});
 width.querySelector('input').setAttribute('min','200');width.querySelector('input').setAttribute('max','10000');
 const submit=el('button',{type:'submit',class:'primary',text:'Enregistrer cet essai',disabled:true});
 const form=el('form',{},scenario,help,select('Appareil','device',trialDevices),field('Modèle de série facultatif, sans identifiant','model','text',{required:false,maxlength:48}),
  select('Navigateur','browser',checkBrowsers),field('Version du navigateur','version','text',{placeholder:'Ex. 130.0',maxlength:32}),width,measure,
  select('Résultat observé','state',{passed:'Réussi',blocked:'Bloqué',retry:'À reprendre'}),submit);
 const input=k=>form.querySelector('[name='+k+']');
 function explain(){help.textContent=checkGuide[input('scenario').value]||'Sélectionnez le test à réaliser.'}
 scenario.addEventListener('change',explain);explain();
 let rows=[],busy=false,ready=false;
 const load=button('Actualiser les fiches',()=>sync());
 const download=button('Exporter mes essais',()=>{
  if(!rows.length||busy||!valid())return;
  const url=URL.createObjectURL(new Blob([JSON.stringify(rows.map(({revision,...r})=>({...r,scenario:checkNames[r.scenario]})),null,2)],{type:'application/json'}));
  const a=el('a',{href:url,download:'UCP-essais.json'});document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
 });
 function draw(){
  clear(list);download.disabled=!rows.length;
  for(const row of rows){
   const title=checkNames[row.scenario]+' · '+trialDevices[row.device]+' · '+checkBrowsers[row.browser];
   const remove=button('Retirer',()=>{remove.hidden=true;confirm.hidden=false});
   const confirm=button('Confirmer le retrait',()=>sync('DELETE',row.revision));confirm.hidden=true;
   const repeat=button('Refaire cet essai',()=>{
    for(const key of ['scenario','device','browser','version','model','width'])input(key).value=String(row[key]);
    input('state').value='';explain();input('state').focus();
   });
   list.append(el('div',{class:'trial-line'},el('strong',{text:title+' '+row.version}),
    el('p',{text:[row.model,row.width+' px',trialStates[row.state],row.previous_state?'Avant · '+trialStates[row.previous_state]:''].filter(Boolean).join(' · ')}),
    el('p',{class:'hint',text:new Date(row.updated_at).toLocaleString('fr-FR')+' · '+row.build}),
    el('div',{class:'row'},repeat,row.state==='blocked'?button('Signaler à l’assistance',()=>openBetaFeedback(title)) :null,remove,confirm)));
  }
 }
 async function sync(method='GET',revision='',body){
  if(busy||!valid())return;
  busy=submit.disabled=load.disabled=true;status.textContent='Mise à jour…';
  try{
   const data=await api('/beta/checks'+(revision?'/'+revision:''),{method,body});
   if(!valid())return;
   rows=data.items;ready=true;draw();
   status.textContent=(method==='PUT'?'Essai enregistré. ':method==='DELETE'?'Fiche retirée. ':'')+rows.length+' / 100 fiches.';
  }catch(e){if(valid()){ready=false;status.textContent=(e.message||'Échec de la mise à jour.')+' Actualisez les fiches.'}}
  finally{busy=load.disabled=false;submit.disabled=!ready}
 }
 form.addEventListener('submit',e=>{
  e.preventDefault();if(!ready||busy)return;
  const data=formValue(form);data.width=Number(data.width);data.model=data.model.trim().replace(/\s+/g,' ');
  const previous=rows.find(r=>['device','scenario','browser','width','model'].every(k=>r[k]===data[k]));
  return sync('PUT','',{...data,revision:previous?.revision||''});
 });
 card.append(button('Retour au guide',openBetaGuide,'link'),el('p',{class:'hint',text:'Résultats déclaratifs. Aucun appareil détecté automatiquement. Un essai du même scénario sur le même appareil, modèle, navigateur et largeur actualise la fiche. Seuls les totaux par parcours, appareil, navigateur et scénario sont visibles par l’équipe.'}),form,status,el('div',{class:'row'},load,download),list);
 showDialog('Mes essais sur appareil',card);
 const token=dialogEpoch,valid=()=>token===dialogEpoch&&actor===appState.user&&$('#dialog').open;
 return sync();
}
function drawDeviceSummary(host,checks,role,device){
 clear(host);
 const rows=checks.filter(c=>(!role||c.role===role)&&(!device||c.device===device));
 host.append(el('h3',{text:'Essais déclarés sur appareil'}));
 if(!rows.length){host.append(el('p',{text:'Aucune fiche pour cette sélection.'}));return}
 for(const code of Object.keys(checkNames)){
  const matches=rows.filter(c=>c.scenario===code);
  if(!matches.length)continue;
  const count=state=>matches.filter(c=>c.state===state).reduce((sum,c)=>sum+c.amount,0);
  const blocks=[...new Set(matches.filter(c=>c.state==='blocked').map(c=>trialDevices[c.device]+' · '+checkBrowsers[c.browser]))];
  host.append(el('div',{class:'trial-line'},el('strong',{text:checkNames[code]}),el('p',{text:count('blocked')+' bloqués · '+count('retry')+' à reprendre · '+count('passed')+' réussis'}),
   blocks.length?el('p',{class:'hint',text:'Blocages sur '+blocks.join(', ')}):null));
 }
}
function trialOverview(){
 const checkList=el('section',{class:'check-summary'});
 const epoch=renderEpoch;
 const box=el('details',{class:'panel trial-admin'});
 const role=field('Parcours','trial_role','select',{options:{'':'Tous',requester:'Particulier',professional:'Professionnel'}}),
 device=field('Appareil','trial_filter','select',{options:{'':'Tous',...trialDevices}});
 const list=el('div'),summary=el('p',{role:'status',class:'hint'});
 const refresh=button('Actualiser les résultats',load);
 let data;
 function draw(){
  if(!data)return;
  const r=role.querySelector('select').value,d=device.querySelector('select').value;
  drawDeviceSummary(checkList,data.checks||[],r,d);
  const groups=new Map();
  let total=0,blocked=0;
  for(const row of data.items){
   if((r&&r!==row.role)||(d&&d!==row.device))continue;
   const key=row.role+row.device+row.step;
   if(!groups.has(key))groups.set(key,{...row,blocked:0,retry:0,passed:0});
   groups.get(key)[row.state]=row.amount;total+=row.amount;
   if(row.state==='blocked')blocked+=row.amount;
  }
  clear(list);summary.textContent=total?total+' résultats déclarés · '+blocked+' blocage(s)':'Aucun résultat déclaré pour cette sélection.';
  for(const g of [...groups.values()].sort((a,b)=>b.blocked-a.blocked||b.retry-a.retry)){
   list.append(el('div',{class:'trial-line'},el('strong',{text:(g.role==='requester'?'Particulier':'Professionnel')+' · '+trialDevices[g.device]+' · '+data.steps[g.role][g.step-1]}),
    el('p',{text:g.blocked+' bloqués · '+g.retry+' à reprendre · '+g.passed+' réussis'})));
  }
 }
 async function load(){
  if(refresh.disabled)return;
  refresh.disabled=true;summary.textContent='Chargement…';
  try{const result=await api('/admin/beta-trials');if(epoch===renderEpoch){data=result;draw()}}
  catch{data=null;clear(list);clear(checkList);summary.textContent='Résultats indisponibles. Réessayez.'}
  finally{refresh.disabled=false}
 }
 box.append(el('summary',{text:'Résultats des parcours de bêta'}),el('p',{class:'hint',text:'Dernier résultat par compte, appareil et étape. Les blocages apparaissent en premier. Les étapes non testées et les comptes suspendus sont exclus.'}),
  el('div',{class:'row'},role,device,refresh),summary,list,checkList);
 box.addEventListener('toggle',()=>{if(box.open)return load()});
 role.addEventListener('change',draw);device.addEventListener('change',draw);return box;
}
function openBetaFeedback(prefill){
 const role=appState.user?.role;
 if(!['requester','professional'].includes(role))return;
 const form=el('form',{class:'beta-feedback-form'},
  el('p',{class:'hint',text:'Votre retour est transmis uniquement à l’assistance UCP. Ne donnez aucun mot de passe, coordonnées réelles ou photo personnelle.'}),
  field('Sur quelle étape êtes-vous bloqué ?','subject','text',{minlength:5,maxlength:105,placeholder:'Exemple : envoyer une candidature'}),
  field('Que s’est-il passé ?','body','textarea',{minlength:10,maxlength:1940,placeholder:'J’ai essayé de… Je pensais obtenir… À la place, j’ai observé… Appareil ou navigateur (facultatif).'}),
  el('button',{type:'submit',class:'primary',text:'Envoyer mon retour de test'}));
 if(typeof prefill==='string')form.querySelector('[name=subject]').value=prefill;
 const send=supportSender(form);
 form.addEventListener('submit',async event=>{
  event.preventDefault();
  if(!appState.user||appState.user.role!==role)return;
  const values=formValue(form),token=dialogEpoch;
  const payload={category:'other',subject:'Bêta UCP : '+values.subject.trim(),
   body:'Parcours : '+(role==='requester'?'particulier':'professionnel')+'\n'+values.body.trim()};
  const result=await send(payload);
  if(result&&token===dialogEpoch&&$('#dialog').open){
   $('#dialog').close();msg('Retour de test enregistré sous le numéro '+result.id+'.','success');
   await go('support',{supportTicketId:result.id});
  }
 });
 showDialog('Signaler un problème pendant le test',form);
}
function openBetaGuide(){
 const role=appState.user?.role||entrySpace,professional=role==='professional';
 const logged=!!appState.user&&['requester','professional'].includes(appState.user.role);
 const steps=professional?[
  ['1. Complétez votre profil','Déclarez un métier et une commune fictifs ; l’accès de test doit ensuite être validé par l’équipe UCP.','profile','Ouvrir mon profil'],
  ['2. Recherchez un chantier','Filtrez les projets correspondant à votre métier et votre commune. Un particulier testeur doit déjà avoir publié un projet.','projects','Chercher des chantiers'],
  ['3. Déposez une candidature','Après autorisation de votre profil et activation des droits de test, postulez et suivez votre statut. Aucun paiement réel.','applications','Suivre mes candidatures'],
  ['4. Échangez avec le particulier','Le particulier doit d’abord vous sélectionner et les droits de conversation doivent être actifs.','conversations','Ouvrir mes messages']
 ]:[
  ['1. Créez une annonce fictive','Décrivez des travaux imaginaires, précisez une commune et vérifiez les informations avant de publier.','projects','Créer une annonce'],
  ['2. Consultez les candidatures','Un artisan testeur doit déposer une candidature compatible avec votre chantier fictif.','projects','Suivre mon projet'],
  ['3. Sélectionnez un professionnel','Comparez les candidatures et confirmez explicitement le choix de l’artisan testeur.','projects','Voir mes projets'],
  ['4. Envoyez un message','Retrouvez votre conversation privée après sélection et activation des droits de test.','conversations','Ouvrir mes messages']
 ];
 const list=el('ol',{class:'beta-steps'}),tracked=[];
 for(const [title,explanation,view,label] of steps){
  const item=el('li',{class:'beta-step'},el('strong',{text:title}),el('p',{text:explanation}));
  if(logged)item.append(button(label,()=>{$('#dialog').close();go(view)},'outline beta-step-action'));
  list.append(item);tracked.push({node:item,title});
 }
 const body=el('section',{class:'beta-guide',role:'region','aria-label':'Parcours de test de l’application'},
  el('p',{class:'beta-guide-note',text:'Bêta privée. Testez avec des comptes, travaux et photos entièrement fictifs. Ne communiquez aucune donnée personnelle ni identifiant à d’autres testeurs.'}),
  el('p',{class:'small muted',text:professional?'Parcours professionnel : validation manuelle de test avant toute candidature.':'Parcours particulier : utilisez un chantier inventé, sans adresse précise.'}),
  list,el('p',{class:'hint',text:'Ce guide ne coche aucune étape automatiquement. Vos actions et résultats restent sous votre contrôle ; aucun paiement réel ou certification professionnelle n’est effectué.'}));
 if(logged)body.append(el('div',{class:'beta-guide-actions'},
  button('Signaler un problème de test',openBetaFeedback,'primary'),
  button('Voir mes demandes d’assistance',()=>{$('#dialog').close();go('support')},'outline')));
 else body.append(el('p',{class:'status-note',text:'Connectez-vous avec un compte de test ou créez un compte fictif pour suivre ces étapes. Les accès à la préproduction sont délivrés séparément par l’équipe UCP.'}));
 showDialog('Tester UCP — parcours guidé',body);
 if(logged)trialProgress(body,tracked);
}

function roleNavigation(role){
 const items=role==='requester'?[['requester-home','Mon accueil','home'],['projects','Mes projets','projects'],['conversations','Messages','messages']]:role==='professional'?[['professional-home','Vue d’ensemble','home'],['projects','Trouver des projets','search'],['favorites','Mes favoris','heart'],['applications','Mes candidatures','briefcase'],['conversations','Messages','messages'],['profile','Mon profil','profile'],['enterprise','Mon entreprise','people'],['subscription','Mon abonnement','briefcase']]:[['admin','Vue d’ensemble','home'],['subscriptions','Abonnements','briefcase'],['moderation','Modération','shield'],['catalog','Métiers du bâtiment','settings']];
 return [...items,['support','Assistance','help'],['notifications','Notifications','bell'],['personal-data','Mon compte','profile']];
}
function initialView(role){
 const requested=location.hash.slice(1);
 return roleNavigation(role).some(([key])=>key===requested)?requested:role==='requester'?'requester-home':role==='professional'?'professional-home':'admin';
}
function menu(){
 const role=appState.user.role,items=roleNavigation(role);setNavigationOpen(false);
 const current=items.find(([key])=>key===appState.view)?.[1]||'Mon espace';
 $('#navigation-current').textContent=current;document.title=current+' · Un Coup de Pouce';
 const n=clear($('#tabs'));
 const itemButton=([key,label,pictogram])=>el('button',{
  class:'navlink '+(appState.view===key?'active':''),
  type:'button','aria-current':appState.view===key?'page':'false',
  onClick:()=>go(key)
 },icon(pictogram),label);
 if(role==='professional'){
  const main=['professional-home','projects','applications','conversations'];
  const others=items.filter(([key])=>!main.includes(key));
  for(const item of items.filter(([key])=>main.includes(key)))n.append(itemButton(item));
  const group=el('details',{class:'nav-secondary'},
   el('summary',{text:'Mon activité et réglages','aria-label':'Ouvrir mon activité et les autres rubriques'}),
   el('div',{class:'nav-secondary-items'},...others.map(itemButton)));
  group.open=others.some(([key])=>key===appState.view);
  n.append(group);
 }else{
  for(const item of items)n.append(itemButton(item));
 }
}
async function render(options={}){
 if(stopInboxSync){stopInboxSync();stopInboxSync=null}
 foregroundNotices.session();
 guidedHelp?.sync();const hasAssistant=!!appState.user&&['requester','professional'].includes(appState.user.role);$('#chatbot-launcher').hidden=!hasAssistant;
 ++chatEpoch;const epoch=++renderEpoch;clearInterval(chatTimer);chatTimer=null;const u=appState.user;
 $('#anonymous').hidden=!!u;$('#dashboard').hidden=!u;$('#account-actions').hidden=true;$('#beta-help').hidden=!!u&&!['requester','professional'].includes(u.role);
 document.body.dataset.space=u?.role||entrySpace;
 if(!u){document.title='Un Coup de Pouce · Votre espace travaux';return}
 $('#actor-role').textContent={requester:'ESPACE PARTICULIER',professional:'ESPACE PROFESSIONNEL',admin:'ADMINISTRATION'}[u.role];
 $('#actor-title').textContent='Bonjour, '+u.name;
 if(!appState.view)appState.view=initialView(u.role);menu();$('#account-actions').hidden=appState.view!=='personal-data';
 const target=clear($('#view'));target.append(el('div',{class:'loading',text:'Chargement de votre espace…'}));const fragment=document.createElement('div');
 try{
  const f={'requester-home':renderRequesterHome,'professional-home':renderProfessionalHome,projects:renderProjects,favorites:renderFavorites,applications:renderApplications,conversations:renderConversations,profile:renderProfile,enterprise:renderEnterprise,subscription:renderSubscription,subscriptions:renderSubscriptionQueue,admin:renderAdmin,moderation:renderModeration,catalog:renderCatalog,support:renderSupport,notifications:renderNotifications,'personal-data':renderPersonalData}[appState.view];
  await f(fragment,options);if(epoch===renderEpoch)target.replaceChildren(...fragment.childNodes);
 }catch(e){if(epoch===renderEpoch){clear(target);viewError(target,e)}}
}
function conversationAccessible(c){return !!c.subscription_active&&(!c.linked_profile_id||!!c.linked_active)}
function applicationChatStatus(a){
 if(a.status!=='accepted'||a.project_status==='closed')return null;
 return a.conversation_state==='available'?'chat_ready':'chat_blocked';
}
function drawRecentThreads(node,items){
 for(const c of items.slice(0,3)){
  const accessible=conversationAccessible(c);
  const control=button(accessible?'Lire cet échange':'Voir les conditions d’accès',
   ()=>go('conversations',{conversationId:c.application_id}),'outline');
  control.setAttribute('aria-label',control.textContent+' · '+c.title+' · '+c.peer);
  const note=accessible?null:el('p',{class:'status-note',text:c.linked_profile_id&&!c.linked_active?
   'Échange suspendu · profil artisan inactif.':'Échange suspendu · accès de test inactif.'});
  node.append(el('div',{class:'item home-thread'},el('h4',{text:c.title}),
   el('p',{class:'small muted',text:c.peer}),note,control));
 }
}
function latestNotifiedConversation(notices,conversations){
 const available=new Map(conversations.filter(conversationAccessible).map(c=>[c.application_id,c]));
 for(const note of notices||[]){
  if(note.event_type==='new_message'&&!note.read_at&&available.has(note.entity_id))return available.get(note.entity_id);
 }
 return null;
}
async function renderRequesterHome(n){
 if(appState.user.role!=='requester')throw Error('Cet accueil est réservé à l’espace particulier.');
 const epoch=renderEpoch;
 n.append(heading('Vos travaux, en toute simplicité.','Retrouvez votre prochaine étape, du projet à la rencontre avec un professionnel.','Créer un projet',()=>startWizard()));
 const priority=el('section',{class:'home-priority',role:'region','aria-label':'Votre prochaine étape'});
 priority.append(el('p',{class:'muted small',text:'Recherche de votre prochaine étape…'}));
 const grid=el('div',{class:'overview-grid requester-overview'});
 const details=el('details',{class:'home-overview'},el('summary',{text:'Voir toute mon activité'}),grid);
 n.append(priority,details);
 const received={};
 async function resumeDraft(d){
  // Legacy responses contain the full draft. Previews only carry its title and ID.
  if(acting||currentDraft)return;
  const actor=appState.user;
  let removed=false;
  const current=received.drafts?.total==null?d:await action(async()=>{
   try{return await api('/v4/drafts/'+d.id)}
   catch(e){removed=e.status===404||e.status===409;throw e}
  });
  if(epoch!==renderEpoch||actor!==appState.user||currentDraft)return;
  if(removed){await render();return}
  if(!current||current.id!==d.id)return;
  appState.view='projects';menu();startWizard(current);
 }
 function paintPriority(){
  if(epoch!==renderEpoch)return;
  const drafts=received.drafts?.items||[],projects=received.projects?.items||[],conversations=received.conversations?.items||[];
  const summary=received.projects;
  const selected=summary?.has_selected??projects.find(p=>p.status==='selected'),open=summary?.open_id?{id:summary.open_id}:projects.find(p=>p.status==='open'&&!p.suspended&&!p.hidden);
  let title,description,cta,run;
  const feedbackDue=projects.filter(p=>p.feedback_state==='available');
  const waiting=projects.filter(p=>p.pending_review_count>0);
  const waitingCount=summary?.waiting_count??waiting.length,singleWaiting=summary?.only_waiting??waiting[0];
  const feedbackCount=summary?.feedback_count??feedbackDue.length,singleFeedback=summary?.only_feedback??feedbackDue[0];
  const message=latestNotifiedConversation(received.notifications?.items,conversations);
  if(waitingCount){
   const total=summary?.pending_total??waiting.reduce((sum,p)=>sum+p.pending_review_count,0);
   title=total===1?'Une candidature à examiner':total+' candidatures à examiner';
   description=waitingCount===1?'Projet « '+singleWaiting.title+' ».':waitingCount+' de vos projets ont reçu des candidatures en attente de décision.';
   if(waiting.every(p=>Number.isInteger(p.unreviewed_count))){
    const unread=summary?.unreviewed_total??waiting.reduce((sum,p)=>sum+p.unreviewed_count,0);
    title=total===1?'Une candidature en attente de décision':total+' candidatures en attente de décision';
    description+=' '+(total-unread)+' examen(s) confirmé(s) sur '+total+'.';
   }
   cta=waitingCount===1?'Examiner les candidatures':'Voir les projets concernés';
   run=waitingCount===1?()=>projectDetail(singleWaiting,{reviewPending:true}):()=>{
    appState.projectFilters={owner:appState.user.id,values:{status:'awaiting_review'}};
    go('projects');
   };
  }else if(message){
   title='Un message à retrouver';
   description=message.title+' · '+message.peer;
   cta='Lire le message';run=()=>go('conversations',{conversationId:message.application_id});
  }else if(selected&&conversations.length){
   title='Votre professionnel est sélectionné';
   description='Retrouvez votre échange et poursuivez votre projet.';
   cta='Ouvrir mes messages';run=()=>go('conversations');
  }else if(drafts.length){
   title='Une annonce à terminer';
   description='Votre brouillon est enregistré. Reprenez-le pour publier vos travaux.';
   cta='Reprendre mon brouillon';run=()=>resumeDraft(drafts[0]);
  }else if(open){
   title='Votre annonce est publiée';
   description='Consultez les candidatures et choisissez la suite à donner à votre projet.';
   cta='Voir mon projet';run=()=>projectDetail(open);
  }else if(conversations.length){
   title='Une conversation à retrouver';
   description='Vos échanges avec les professionnels sont disponibles.';
   cta='Lire mes messages';run=()=>go('conversations');
  }else if(feedbackCount){
   title='Comment s’est passée la mise en relation ?';
   description=feedbackCount===1?'Vous pouvez laisser un retour privé sur « '+singleFeedback.title+' ».':'Vous pouvez donner votre retour sur '+feedbackCount+' projets terminés.';
   cta=feedbackCount===1?'Donner mon retour privé':'Voir les projets à évaluer';
   run=feedbackCount===1?()=>projectDetail(singleFeedback,{focusFeedback:true}):()=>{
    appState.projectFilters={owner:appState.user.id,values:{status:'feedback_available'}};
    go('projects');
   };
  }else{
   title='Un projet de travaux en tête ?';
   description='Décrivez simplement votre besoin. Vous pouvez enregistrer un brouillon avant de publier.';
   cta='Décrire mes travaux';run=()=>startWizard();
  }
  priority.replaceChildren(el('div',{class:'home-priority-copy'},
   el('span',{class:'eyebrow',text:'VOTRE PROCHAINE ÉTAPE'}),
   el('h3',{text:title}),el('p',{text:description})),button(cta,run,'primary'));
 }
 const sections=[
  {title:'Mes projets en cours',path:'/projects',view:'projects',cta:'Gérer mes projets',draw(data,node){
   const active=data.items.filter(p=>p.status!=='closed');node.append(el('strong',{class:'overview-count',text:data.active_count??active.length}),el('p',{class:'hint',text:'Projets publiés, sélectionnés ou suspendus.'}));
   for(const p of active.slice(0,3)){
    const count=p.pending_review_count||0;
    const review=count?el('p',{class:'status-note',text:count+(count===1?' candidature en attente':' candidatures en attente')+
     (p.unreviewed_count?' · '+p.unreviewed_count+' sans examen confirmé':'')}):null;
    const control=count?button('Examiner les candidatures',()=>projectDetail(p,{reviewPending:true})):button('Suivre ce projet',()=>projectDetail(p));
    control.setAttribute('aria-label',control.textContent+' · '+p.title);
    node.append(el('div',{class:'item'},el('h4',{text:p.title}),projectBadge(p),intakeBadge(p),el('p',{class:'small muted',text:p.town}),review,control));
   }
   if(!active.length)node.append(el('p',{text:'Votre prochain projet commence par une description de vos travaux.'}));
  }},
  {title:'Mes brouillons',path:'/v4/drafts',view:'projects',cta:'Voir mes brouillons',draw(data,node){
   node.append(el('strong',{class:'overview-count',text:data.total??data.items.length}),el('p',{class:'hint',text:'Demandes enregistrées, pas encore publiées.'}));
   for(const d of data.items.slice(0,3))node.append(el('div',{class:'item'},el('h4',{text:d.title||'Nouveau projet'}),button('Reprendre ce brouillon',()=>resumeDraft(d))));
   if(!data.items.length)node.append(el('p',{text:'Vous pouvez enregistrer une demande et la reprendre plus tard.'}));
  }},
  {title:'Mes échanges',path:'/conversations',view:'conversations',cta:'Voir mes échanges',draw(data,node){
   node.append(el('strong',{class:'overview-count',text:data.total??data.items.length}),el('p',{class:'hint',text:'Conversations liées à vos sélections. Leur accès dépend des droits en cours ; ce nombre ne compte pas les messages non lus.'}));
   drawRecentThreads(node,data.items);
  }},
  {title:'Mes notifications',path:'/notifications?unread_only=true',view:'notifications',cta:'Voir mes notifications',draw(data,node){
   node.append(el('strong',{class:'overview-count',text:data.unread}),el('p',{class:'hint',text:'Notifications internes non lues.'}));
   for(const note of data.items.slice(0,3))node.append(el('div',{class:'item'},el('p',{text:note.message}),notificationShortcut(note)));
  }}
 ];
 await Promise.all(sections.map(async section=>{
  const box=panel(section.title),content=el('div');box.append(content,button(section.cta,()=>go(section.view),'link'));grid.append(box);
  const options=section.path==='/projects'?{projectMode:'requester-home'}:
   section.path==='/v4/drafts'?{draftHome:true}:{inboxHome:section.path==='/conversations'};
  try{const data=await api(section.path,options);if(epoch!==renderEpoch)return;received[section.view==='projects'&&section.path==='/v4/drafts'?'drafts':section.view]=data;section.draw(data,content)}
  catch(e){if(epoch===renderEpoch&&!e.stale)content.append(el('p',{class:'hint',text:'Cette rubrique est momentanément indisponible.'}),button('Réessayer',render,'link'))}
 }));
 paintPriority();
}

function tradeNames(p){return (p.trades||(p.trades_json?JSON.parse(p.trades_json):[p.trade])).map(x=>trades[x]||x).join(' · ')}
function amountField(label,name,value){return el('label',{},el('span',{text:label}),el('input',{type:'number',name,min:0,max:2147483647,step:1,inputmode:'numeric',value:value??''}))}
const amountValue=value=>value==null||value===''?null:Number(value);
function budgetText(p){
  const low=p.budget_min,high=p.budget_max,euros=n=>new Intl.NumberFormat('fr-FR',{style:'currency',currency:'EUR',maximumFractionDigits:0}).format(n);
  if(low==null&&high==null)return 'Non renseigné';
  if(low!=null&&high!=null)return low===high?euros(low):'De '+euros(low)+' à '+euros(high);
  return low!=null?'Minimum annoncé : '+euros(low):'Maximum annoncé : '+euros(high);
}
const dimensionSpecs=[
 ['surface_m2','Surface estimée (m²)','m²'],
 ['length_m','Longueur (m)','m'],
 ['width_m','Largeur (m)','m'],
 ['height_m','Hauteur (m)','m']
];
function dimensionPayload(values={}){
 const data={};for(const [key] of dimensionSpecs){
  if(values?.[key]!=null&&values[key]!=='')data[key]=Number(values[key]);
 }return data;
}
function readDimensions(form){
 const out={};for(const [key] of dimensionSpecs){
  const control=form.elements.namedItem(key);
  if(control&&control.value!=='')out[key]=Number(control.value);
 }return out;
}
function dimensionsText(values={}){
 const entries=dimensionSpecs.filter(([key])=>values?.[key]!=null)
  .map(([key,label,unit])=>label.replace(/ \(.*\)$/,'')+' : '+new Intl.NumberFormat('fr-FR',{maximumFractionDigits:2}).format(values[key])+' '+unit);
 return entries.length?entries.join(' · '):'Non renseignées';
}
function measurementsPanel(values={}){
 const available=dimensionPayload(values);
 const inputs=dimensionSpecs.map(([key,label])=>el('label',{},
  el('span',{text:label}),
  el('input',{type:'number',name:key,min:'0.01',max:'10000',step:'0.01',
   inputmode:'decimal',value:available[key]??'',
   placeholder:'Facultatif'})));
 const panel=el('details',{class:'measurements-panel'},
  el('summary',{text:'Préciser des surfaces ou dimensions (facultatif)'}),
  el('p',{class:'hint',text:'Valeurs approximatives déclarées par le demandeur. Jusqu’à deux décimales ; elles ne remplacent pas un métrage ou un devis.'}),
  el('div',{class:'measurements-grid'},...inputs));
 panel.open=Object.keys(available).length>0;
 return panel;
}
function applicationTrackingLink(p){
 const a=p.own_application;
 if(!a)return null;
 const status={pending:'En attente',accepted:'Sélectionnée',rejected:'Non retenue',withdrawn:'Retirée'}[a.status]||'Enregistrée';
 return button('Ma candidature · '+status,()=>go('applications',{applicationId:a.id}),'outline');
}
function matchExplanation(p){
  if(!p.match)return null;
  if(p.matching_profile_count>1)return el('p',{class:'match-reason small',text:p.matching_profile_count+' profils correspondent. Choisissez le profil dans le détail du chantier.'});
  const who=p.match.profile==='linked'?'Profil lié « '+p.match.alias+' »':'Votre profil individuel';
  return el('p',{class:'match-reason small',text:who+' : '+p.match.trades.map(t=>trades[t]||t).join(' · ')+' ; commune couverte : '+p.match.town+'.'});
}
const timingNames={flexible:'Date flexible',month:'Dans le mois',quarter:'Dans les trois mois',urgent:'Dès que possible'};
function distanceText(p){
 if(!Number.isFinite(p.distance_km))return '';
 return ' · ≈ '+p.distance_km.toLocaleString('fr-FR',{maximumFractionDigits:1})+' km à vol d’oiseau';
}
function communeControl(target,town,insee,valid,refresh){
 const summary=el('summary',{text:insee?'Commune confirmée · '+town+' ('+insee+')':target?'Confirmer la commune du chantier':'Confirmer mon point de départ · '+town});
 const root=el('details',{class:'commune-control'},summary);
 const postal=field('Code postal de '+town,'postal','text',{minlength:5,maxlength:5,placeholder:'5 chiffres'});
 const input=postal.querySelector('input');input.setAttribute('inputmode','numeric');input.setAttribute('pattern','[0-9]{5}');input.setAttribute('autocomplete','off');
 const submit=el('button',{type:'submit',class:'primary',text:'Confirmer la commune'});
 const status=el('p',{class:'hint',role:'status'});
 const form=el('form',{},postal,submit);
 const remove=button('Retirer la confirmation',()=>change(true));
 async function change(deleting){
  if(!valid()||submit.disabled)return;
  submit.disabled=remove.disabled=true;status.textContent=deleting?'Suppression…':'Vérification de la commune…';
  const ok=await action(()=>api('/commune-centres/'+target,deleting?{method:'DELETE'}:{method:'POST',body:{town,postal:input.value}}),deleting?'Confirmation retirée.':'Commune confirmée.');
  if(!valid())return;
  submit.disabled=remove.disabled=false;status.textContent=ok?'':($('#alert').textContent||'Confirmation impossible. Réessayez.');
  if(ok){input.value='';await refresh()}
 }
 form.addEventListener('submit',e=>{e.preventDefault();return change(false)});
 root.append(el('p',{class:'small',text:target?'Permettez aux professionnels autorisés d’estimer la distance entre les deux communes.':'Les distances partent du centre de votre commune principale, y compris pour les missions des profils liés.'}),
  el('p',{class:'hint',text:'Seul le code postal est transmis à geo.api.gouv.fr. UCP conserve le centre de la commune et son code INSEE. Aucune adresse précise ni position GPS.'}),form,status);
 if(insee)root.append(remove);
 return root;
}
function drawRecommendations(box,data){
 clear(box);box.hidden=true;
 const items=new Map(data.items.map(p=>[p.id,p]));
 const picks=(data.recommended_ids||[]).map(id=>items.get(id)).filter(p=>p&&!p.own_application&&p.status==='open');
 if(!picks.length)return;
 box.hidden=false;
 box.append(el('h2',{text:'Chantiers recommandés'}),el('p',{class:'small muted',text:'Sans candidature de votre compte, par part de métiers couverts par un même profil, puis par proximité connue et date de publication.'}));
 for(const p of picks){
  const copy=el('div',{},el('strong',{text:p.title}),el('p',{class:'small',text:p.town+distanceText(p)}));
  if(p.coverage)copy.append(el('p',{class:'hint',text:'Métiers couverts · '+p.coverage.covered+' sur '+p.coverage.requested}));
  const open=button('Voir le chantier',()=>projectDetail(p));open.setAttribute('aria-label','Consulter '+p.title+' à '+p.town);
  box.append(el('div',{class:'recommended-project'},copy,open));
 }
}
async function renderProfessionalHome(n){
 if(appState.user.role!=='professional')throw Error('Cette vue est réservée à l’espace professionnel.');
 const epoch=renderEpoch;
 n.append(heading('Vos chantiers, au bon endroit.','Trouvez une mission et suivez les réponses à vos candidatures.','Trouver des chantiers',()=>go('projects')));
 const priority=el('section',{class:'home-priority',role:'region','aria-label':'Prochaine action professionnelle'});
 priority.append(el('p',{class:'muted small',text:'Chargement de votre prochaine étape…'}));
 const grid=el('div',{class:'overview-grid'});
 const reminder=el('aside',{class:'registry-reminder',hidden:true,'aria-label':'Suivi de la déclaration professionnelle'});
 n.append(priority,reminder,el('details',{class:'home-overview'},el('summary',{text:'Voir le détail de mon activité'}),grid));
 const snapshot={},quickErrors=new Set();
 const quick=el('section',{class:'pro-quick-overview',role:'region','aria-label':'Raccourcis de suivi professionnel'});
 const quickMetrics=[
  {key:'projects',title:'Chantiers sans candidature',view:'projects',label:'Voir les chantiers',count:()=>snapshot.projects.unapplied_count??snapshot.projects.items.filter(p=>p.status==='open'&&!p.own_application).length},
  {key:'applications',title:'Candidatures en attente',view:'applications',filter:'pending',label:'Suivre',count:()=>snapshot.applications.pending_count??snapshot.applications.items.filter(a=>a.status==='pending'&&a.project_status!=='closed').length},
  {key:'applications',title:'Candidatures sélectionnées',view:'applications',filter:'accepted',label:'Suivre',count:()=>snapshot.applications.accepted_count??snapshot.applications.items.filter(a=>a.status==='accepted'&&a.project_status!=='closed').length},
  {key:'conversations',title:'Conversations accessibles',view:'conversations',label:'Voir les messages',count:()=>snapshot.conversations.accessible_count??snapshot.conversations.items.filter(conversationAccessible).length}
 ];
 for(const metric of quickMetrics){
  metric.value=el('strong',{class:'pro-quick-count',text:'—'});
  metric.help=el('span',{class:'pro-quick-help',text:'Chargement…'});
  quick.append(el('div',{class:'pro-quick-card'},el('span',{class:'pro-quick-title',text:metric.title}),metric.value,metric.help,
   button(metric.label,()=>go(metric.view,{applicationFilter:metric.filter,unapplied:metric.key==='projects'}),'outline')));
 }
 priority.insertAdjacentElement('afterend',quick);
 const alertBox=el('section',{class:'panel search-alerts',hidden:true,'aria-label':'Alertes de chantier'});
 quick.insertAdjacentElement('afterend',alertBox);
 const recommendations=el('section',{class:'panel recommendations',hidden:true,'aria-label':'Chantiers recommandés'});
 alertBox.insertAdjacentElement('afterend',recommendations);
 function refreshQuick(){
  for(const metric of quickMetrics){
   const ready=!!snapshot[metric.key],broken=quickErrors.has(metric.key);
   metric.value.textContent=ready?String(metric.count()):'—';
   const reviewed=metric.filter==='pending'&&ready?(snapshot.applications.reviewed_count??
    snapshot.applications.items.filter(a=>a.status==='pending'&&a.project_status!=='closed'&&a.reviewed_at).length):0;
   metric.help.textContent=reviewed?reviewed+' avec examen confirmé':ready?'Données de votre compte':broken?'Indisponible · consultez la rubrique':'Chargement…';
  }
 }
 function updatePriority(){
  if(epoch!==renderEpoch)return;
  const profile=snapshot.profile?.profile,missions=snapshot.projects?.items||[],
   applications=snapshot.applications?.items||[],conversations=snapshot.conversations?.items||[];
  const message=latestNotifiedConversation(snapshot.notifications?.items,conversations);
  const blocked=applications.filter(a=>applicationChatStatus(a)==='chat_blocked');
  const accessible=conversations.filter(conversationAccessible);
  const pending=applications.filter(a=>a.status==='pending'&&a.project_status!=='closed');
  const blockedCount=snapshot.applications?.blocked_count??blocked.length;
  const pendingCount=snapshot.applications?.pending_count??pending.length;
  const accessibleCount=snapshot.conversations?.accessible_count??accessible.length;
  let title,description,cta,run;
  if(snapshot.profile&&!profile){
   title='Complétez votre profil professionnel';
   description='Indiquez vos métiers et communes d’intervention pour accéder aux chantiers qui vous concernent.';
   cta='Compléter mon profil';run=()=>go('profile');
  }else if(profile&&!profile.approved){
   title='Votre profil est en cours d’examen';
   description='Vous pouvez vérifier vos informations pendant que votre accès de test est examiné.';
   cta='Vérifier mon profil';run=()=>go('profile');
  }else if(message){
   title='Un message à retrouver';
   description=message.title+' · '+message.peer;
   cta='Lire le message';run=()=>go('conversations',{conversationId:message.application_id});
  }else if(blockedCount){
   const single=blockedCount===1?blocked[0]:null;
   const reasons={project_suspended:'Le demandeur a suspendu le chantier.',linked_inactive:'Le profil d’équipe retenu est inactif.',
    test_access_required:'L’accès de test à la messagerie doit être activé.',unavailable:'Les échanges sont actuellement indisponibles.'};
   title=single?'Votre candidature est retenue, l’échange est indisponible':blockedCount+' sélections avec une messagerie indisponible';
   description=single?single.title+' · '+(reasons[single.conversation_state]||reasons.unavailable):'Retrouvez les chantiers concernés et le motif indiqué pour chacun.';
   cta=single?'Consulter la candidature':'Voir les sélections concernées';
   run=()=>go('applications',{applicationId:single?.id,applicationFilters:{status:'chat_blocked'}});
  }else if(accessibleCount){
   const single=accessibleCount===1?accessible[0]:null;
   title=single?'Votre conversation est accessible':'Vos conversations sont accessibles';
   description=single?single.title+' · '+single.peer:'Retrouvez les projets pour lesquels un échange est disponible.';
   cta=single?'Ouvrir la conversation':'Ouvrir mes messages';run=()=>go('conversations',{conversationId:single?.application_id});
  }else if(pendingCount){
   title=pendingCount===1?'Vous avez une candidature en attente':pendingCount+' candidatures en attente';
   description=pendingCount===1?pending[0].title:'Les demandeurs examinent les candidatures de ces chantiers.';
   cta='Voir les candidatures en attente';run=()=>go('applications',{applicationFilter:'pending',applicationId:pendingCount===1?pending[0].id:null});
  }else if(!snapshot.projects){
   title='Vos chantiers restent à charger';
   description='Le nombre de chantiers disponibles n’a pas pu être vérifié.';
   cta='Recharger mon accueil';run=()=>go('professional-home');
  }else{
   const count=snapshot.projects.unapplied_count??missions.filter(p=>p.status==='open'&&!p.own_application).length;
   title=count?'Des chantiers correspondent à votre activité':'Recherchez votre prochain chantier';
   description=count?'Consultez les missions disponibles pour vos métiers et communes.':'Définissez vos critères pour découvrir les projets éligibles.';
   cta='Explorer les chantiers';run=()=>go('projects',{unapplied:true});
  }
  priority.replaceChildren(el('div',{class:'home-priority-copy'},
   el('span',{class:'eyebrow',text:'VOTRE PROCHAINE ACTION'}),
   el('h3',{text:title}),el('p',{text:description})),button(cta,run,'primary'));
 }
 function section(title,view,draw){
  const box=panel(title),content=el('div');box.append(content,button({projects:'Voir les projets',applications:'Voir mes candidatures',conversations:'Ouvrir mes conversations',profile:'Voir mon profil',notifications:'Voir les notifications'}[view],()=>go(view),'link'));grid.append(box);
  return {content,draw};
 }
 const missions=section('Missions ouvertes accessibles','projects',(data,node)=>{
  const items=data.items.filter(p=>p.status==='open');node.append(el('strong',{class:'overview-count',text:data.total??items.length}));
  if(data.search_scope&&data.search_scope!=='ready')node.append(el('p',{class:'hint',text:'Complétez votre profil ou attendez son examen pour consulter les missions autorisées.'}));
  for(const project of items.slice(0,3))node.append(el('div',{class:'item'},el('h4',{text:project.title}),el('p',{class:'small muted',text:project.town+' · '+tradeNames(project)}),button('Consulter ce projet',()=>projectDetail(project)),applicationTrackingLink(project)));
  if(!items.length)node.append(el('p',{class:'hint',text:'Aucune mission ouverte accessible actuellement. Vos métiers, communes et profils actifs déterminent les résultats.'}));
 });
 const applications=section('Vos candidatures','applications',(data,node)=>{
  const active=data.items.filter(a=>a.project_status!=='closed');
  node.append(el('dl',{class:'overview-totals'},el('dt',{text:'En attente · projet non clôturé'}),el('dd',{text:data.pending_count??active.filter(a=>a.status==='pending').length}),el('dt',{text:'Sélectionnées · projet non clôturé'}),el('dd',{text:data.accepted_count??active.filter(a=>a.status==='accepted').length})));
  for(const a of data.items.slice(0,3))node.append(el('div',{class:'item'},el('h4',{text:a.title}),a.project_cancelled&&a.status==='rejected'?null:badge(a.status),a.project_status==='closed'?el('span',{class:'chip',text:a.project_cancelled?'Projet annulé':'Projet clôturé'}):null,button('Voir cette candidature',()=>go('applications',{applicationId:a.id}),'outline')));
 });
 const messages=section('Conversations accessibles','conversations',(data,node)=>{
  const available=data.items.filter(conversationAccessible);
  node.append(el('strong',{class:'overview-count',text:data.accessible_count??available.length}),el('p',{class:'hint',text:'Après sélection et contrôle des droits de test. Ce compteur ne représente pas des messages non lus.'}));
  const locked=(data.total??data.items.length)-(data.accessible_count??available.length);
  if(locked)node.append(el('p',{class:'status-note',text:locked+' échange(s) nécessitent une activation de test ou un profil lié actif.'}));
  drawRecentThreads(node,data.items);
 });
 const profile=section('Profil et accès de test','profile',(data,node)=>{
  const d=data.declaration;
  const warnings=[];
  if(d?.correction)warnings.push('Correction demandée · '+correctionLabels[d.correction]);
  if(d?.insurance_state==='expired')warnings.push('Échéance d’assurance déclarée dépassée');
  if(d?.insurance_state==='soon')warnings.push('Échéance d’assurance dans 30 jours ou moins');
  if(d?.stale)warnings.push('Résultat du registre à actualiser');
  reminder.hidden=!warnings.length;
  clear(reminder);
  if(warnings.length)reminder.append(el('div',{},...warnings.map(text=>el('p',{text}))),
   button('Voir ma déclaration',()=>go('profile',{focusDeclaration:true})));
  const p=data.profile;
  node.append(el('p',{class:'status-note',text:!p?'Profil à compléter':p.approved?'Profil autorisé pour les tests':'Profil en attente d’examen'}));
  if(p)node.append(button('Mon abonnement',()=>go('subscription'),'link'));
  if(p)node.append(el('p',{class:'hint',text:p.subscription_active?'Accès messagerie de test actif, sous réserve de sélection et d’un profil actif.':'Accès messagerie de test inactif. Retrouvez les explications dans vos candidatures.'}));
  node.append(el('p',{class:'small muted',text:'Aucune certification professionnelle ni souscription payante réelle.'}));
 });
 const notices=section('Notifications non lues','notifications',(data,node)=>{
  node.append(el('strong',{class:'overview-count',text:data.unread}));
  for(const notice of data.items.filter(x=>!x.read_at).slice(0,3))node.append(el('div',{class:'item'},el('p',{text:notice.message}),notificationShortcut(notice)));
 });
 async function load(target,path){
  try{
   const data=await api(path,path==='/projects'?{projectMode:'home'}:{inboxHome:path==='/my-applications'||path==='/conversations'});if(epoch!==renderEpoch)return false;
   const key=path.split('?')[0].replace('/my-','/').slice(1);snapshot[key]=data;quickErrors.delete(key);
   if(key==='projects')drawRecommendations(recommendations,data);
   if(key==='notifications')drawSearchAlerts(alertBox,data.search_alerts,()=>epoch===renderEpoch,()=>load(target,path));
   clear(target.content);target.draw(data,target.content);refreshQuick();updatePriority();return {ok:true};
  }catch(e){
   if(e.stale||e.status===401||epoch!==renderEpoch)return false;
   const key=path.split('?')[0].replace('/my-','/').slice(1);quickErrors.add(key);refreshQuick();
   clear(target.content);target.content.append(el('p',{class:'status-note',text:'Information indisponible. Les autres rubriques restent utilisables.'}),button('Réessayer cette rubrique',()=>action(()=>load(target,path))));return false;
  }
 }
 await Promise.all([[missions,'/projects'],[applications,'/my-applications'],[messages,'/conversations'],[profile,'/my-profile'],[notices,'/notifications?unread_only=true']].map(([target,path])=>load(target,path)));
 updatePriority();
}
async function renderProjects(n,{returnProjectId}={}){
  const req=appState.user.role==='requester',epoch=renderEpoch,owner=appState.user.id;
  n.append(heading(req?'Mes projets de travaux':'Trouver un chantier',req?'Retrouvez vos annonces, brouillons et candidatures.':'Explorez les projets qui correspondent à vos métiers et à vos communes.',req?'Créer une annonce':null,()=>startWizard()));
  const requestOptions=req?{}:{projectMode:'page'};
  const previous=appState.projectFilters?.owner===owner?appState.projectFilters:null;
  const resume=!req&&returnProjectId?previous?.pagination:null;
  function route(values,page,snapshot){
   const params=new URLSearchParams();
   for(const [k,v] of Object.entries(values))if(v||v===0)params.set(k,v);
   if(page&&snapshot){params.set('page',page);params.set('snapshot_id',snapshot)}
   return '/projects'+(params.size?'?'+params.toString():'');
  }
  const restored=previous?.values||{};
  const defaultsOnly=Object.entries(restored).every(([key,value])=>
   key==='sort' ? !value||value==='newest' : value===''||value==null);
  const initialPath=req||(!resume&&defaultsOnly)?'/projects':route(restored,resume?.page,resume?.snapshot_id);
  const initial=await api(initialPath,requestOptions),items=initial.items;
  if(req){
   const ds=(await api('/v4/drafts')).items;
   const summary=el('section',{class:'project-status-overview',role:'region','aria-label':'Résumé de mes projets'});
   const stages=[
    ['Brouillons à terminer',ds.length,ds.length?()=>startWizard(ds[0]):null,'Reprendre'],
    ['Annonces ouvertes',items.filter(p=>p.status==='open'&&!p.suspended).length,()=>filterOwnProjects('open'),'Afficher'],
    ['Professionnel sélectionné',items.filter(p=>p.status==='selected'&&!p.suspended).length,()=>filterOwnProjects('selected'),'Afficher'],
    ['Projets terminés',items.filter(p=>p.status==='closed').length,()=>filterOwnProjects('closed'),'Afficher']
   ];
   const waiting=items.filter(p=>p.pending_review_count>0);
   if(waiting.length)stages.push(['Chantiers avec candidatures à examiner',waiting.length,()=>filterOwnProjects('awaiting_review'),'Examiner']);
   const savedProjects=items.filter(p=>p.saved_count>0);
   if(savedProjects.length)stages.push(['Chantiers avec favoris privés',savedProjects.length,()=>filterOwnProjects('saved_candidates'),'Voir les favoris']);
   if(waiting.some(p=>p.unreviewed_count))stages.push(['Chantiers avec examens à confirmer',waiting.filter(p=>p.unreviewed_count).length,()=>filterOwnProjects('unreviewed'),'À examiner']);
   for(const [label,value,run,actionLabel] of stages)summary.append(el('div',{class:'project-status-card'},
    el('strong',{class:'project-status-count',text:value}),el('span',{text:label}),
    run?button(actionLabel,run,'outline'):el('span',{class:'small muted',text:'Aucun brouillon'})));
   n.append(summary);
   if(ds.length){
    const box=panel('À reprendre','Vos brouillons restent privés et peuvent être modifiés avant publication.');
    box.classList.add('drafts-to-resume');
    for(const d of ds)box.append(el('div',{class:'item line'},
     el('div',{},el('strong',{text:d.title||'Nouveau projet'}),el('p',{class:'small muted',text:'Brouillon non publié · '+(d.town||'Commune à compléter')})),
     button('Continuer',()=>startWizard(d)),
     button('Supprimer',()=>ask('Supprimer ce brouillon ?','La demande n’a pas été publiée. Ses photos seront également supprimées.',()=>api('/v4/drafts/'+d.id,{method:'DELETE'})))));
    n.append(box);
   }
  }
  if(!req&&initial.search_scope!=='ready'&&initial.search_scope){
    n.append(empty(initial.search_scope==='profile_required'?'Complétez votre profil.':'Votre profil attend son examen.',
      'Les métiers, les communes et l’autorisation de test déterminent les missions que vous pouvez consulter.','Vérifier mon profil',()=>go('profile')));return;
  }
  const validDistance=()=>epoch===renderEpoch&&appState.user?.id===owner;
  if(!req&&initial.distance_origin){
   const origin=initial.distance_origin;
   n.append(communeControl(0,origin.town,origin.insee,validDistance,()=>{
    if(form.checkValidity())appState.projectFilters={owner,values:formValue(form)};
    return go('projects',{fromHistory:true});
   }));
  }
  const saved=appState.projectFilters?.owner===owner?appState.projectFilters.values:{};
  const form=el('form',{class:'project-search',role:'search','aria-label':'Rechercher les projets'});
  const q=field(req?'Rechercher dans mes annonces':'Mots-clés','q','search',{value:saved.q||'',maxlength:120,required:false,placeholder:req?'Ex. Ma salle de bains':'Ex. Carrelage, rénovation, salle de bains…'});
  const select=(label,name,options)=>{const node=field(label,name,'select',{options,required:false});node.querySelector('select').value=saved[name]||'';return node};
  const towns=[...new Map([...items.map(p=>p.town),...(initial.service_towns||[]),...(saved.town?[saved.town]:[])].map(t=>[t.toLocaleLowerCase('fr'),t])).values()].sort((a,b)=>a.localeCompare(b,'fr'));
  const groups=[...new Set(catalog.map(t=>t.group))].sort((a,b)=>a.localeCompare(b,'fr'));
  const trade=select('Métier','trade',{'':'Tous mes métiers',...Object.fromEntries(catalog.map(t=>[t.id,t.label]))});
  const town=select('Commune','town',{'':'Toutes les communes',...Object.fromEntries(towns.map(t=>[t,t]))});
  const advanced=el('details',{class:'search-advanced'},
   el('summary',{text:req?'Filtrer mes projets par statut':'Filtres avancés'}),
   el('div',{class:'search-grid'},
    req?select('Statut','status',{'':'Tous mes projets',awaiting_review:'Candidatures à examiner',unreviewed:'Examen à confirmer',saved_candidates:'Avec favoris privés',feedback_available:'Retour privé à donner',feedback_saved:'Retour privé enregistré',open:'Ouverts',selected:'Professionnel sélectionné',closed:'Terminés',cancelled:'Annulés',suspended:'Suspendus'}):null,
    !req?select('Ma candidature','application_scope',{'':'Tous les chantiers','unapplied':'Chantiers sans candidature de mon compte','applied':'Chantiers où j’ai déjà candidaté'}):null,
    !req?select('Rayon à vol d’oiseau','radius_km',{'':'Sans limite',...Object.fromEntries([...new Set([5,10,15,20,25,30,50,75,100,150,200,300,500,Number(saved.radius_km)].filter(Boolean))].map(k=>[k,k+' km']))}):null,
    !req?select('Catégorie','category',{'':'Toutes les catégories',...Object.fromEntries(groups.map(t=>[t,t]))}):null,
    !req?select('Début souhaité','timing',{'':'Tous les délais',...timingNames}):null,
    !req?select('Publication','published_within',{'':'Toutes les dates','1':'Dernières 24 heures','7':'Sept derniers jours','30':'Trente derniers jours'}):null,
    !req?amountField('Budget recherché · minimum (€)','budget_from',saved.budget_from):null,
    !req?amountField('Budget recherché · maximum (€)','budget_to',saved.budget_to):null,
    !req?el('p',{class:'hint budget-filter-note',text:'Le budget annoncé doit recouper votre plage. Les projets sans budget sont exclus lorsque ce filtre est actif.'}):null));
  advanced.open=Object.entries(saved).some(([k,v])=>v&&(req?k==='status':!['q','sort','trade','town'].includes(k)));
  const order=select('Trier','sort',{newest:'Plus récents',oldest:'Plus anciens',...(!req?{best_fit:'Meilleure correspondance',nearest:'Plus proches'}:{})});order.querySelector('select').value=saved.sort||'newest';
  function filterOwnProjects(status){
   if(!req||epoch!==renderEpoch||appState.user?.id!==owner)return;
   for(const c of form.querySelectorAll('input,select'))c.value=c.name==='sort'?'newest':'';
   form.querySelector('[name=status]').value=status;advanced.open=true;
   action(()=>load()).then(()=>{if(epoch===renderEpoch)count.focus()});
  }
  const reset=button('Effacer les filtres',()=>{for(const c of form.querySelectorAll('input,select'))c.value=c.name==='sort'?'newest':'';action(()=>load())});
  const core=el('div',{class:'search-core'},q,...(req?[]:[trade,town]));
  form.append(core,advanced,el('div',{class:'search-actions'},order,el('button',{type:'submit',class:'primary',text:req?'Filtrer':'Rechercher les chantiers'}),reset));
  const list=el('div',{class:'project-list'}),count=el('p',{class:'count',role:'status','aria-live':'polite',tabindex:'-1'});
  const presets=[
   {label:'Tous les délais',timing:'',published:''},
   {label:'Dès que possible',timing:'urgent',published:''},
   {label:'Dans le mois',timing:'month',published:''},
   {label:'7 derniers jours',timing:'',published:'7'}
  ];
  const shortcuts=!req?el('section',{class:'pro-search-shortcuts',role:'group','aria-label':'Filtres rapides de chantiers'},
   el('p',{class:'small muted',text:'Accès rapide · conservez vos autres critères, comme la commune et le métier.'})):null;
  const presetButtons=[];
  function syncShortcuts(){
   if(!shortcuts)return;
   const timing=form.querySelector('[name=timing]').value,published=form.querySelector('[name=published_within]').value;
   for(const [preset,control] of presetButtons)control.setAttribute('aria-pressed',String(timing===preset.timing&&published===preset.published));
  }
  if(shortcuts){
   for(const preset of presets){
    const control=button(preset.label,()=>{
     if(epoch!==renderEpoch||appState.user?.id!==owner)return;
     form.querySelector('[name=timing]').value=preset.timing;
     form.querySelector('[name=published_within]').value=preset.published;
     syncShortcuts();
     action(()=>load());
    },'pro-preset');
    presetButtons.push([preset,control]);shortcuts.append(control);
   }
   form.addEventListener('change',syncShortcuts);
   syncShortcuts();
  }
  const widen=button('Retirer seulement le rayon',()=>{form.querySelector('[name=radius_km]').value='';action(()=>load())});
  widen.hidden=true;
  const pager=el('nav',{class:'project-pages','aria-label':'Pages de chantiers',hidden:true});
  n.append(form,shortcuts,count,...(req?[]:[widen]),list,pager);
  if(!req)form.append(el('p',{class:'hint',text:'Distances à vol d’oiseau entre les centres des communes confirmées, dans vos zones autorisées. Le rayon exclut les distances inconnues. Le tri par proximité les place en dernier.'}));
  function draw(rows,meta={}){
    const windowInfo=meta.pagination,total=windowInfo?.total??rows.length;
    clear(pager);pager.hidden=!windowInfo||windowInfo.pages<2;
    if(!pager.hidden){
     const {page,pages,snapshot_id}=windowInfo;
     const change=async target=>{
      if(!validDistance())return;
      const result=await action(()=>load(target,snapshot_id));
      if(result&&validDistance()){count.focus();count.scrollIntoView?.({block:'start'})}
     };
     const back=button('Précédente',()=>change(page-1)),next=button('Suivante',()=>change(page+1));
     back.disabled=page<=1;next.disabled=page>=pages;
     pager.append(back,el('strong',{text:'Page '+page+' sur '+pages}),next);
     pager.append(button('Actualiser depuis la première page',async()=>{
      if(validDistance()&&await action(()=>load())&&validDistance()){count.focus();count.scrollIntoView?.({block:'start'})}
     },'link'));
    }
    clear(list);count.textContent=(windowInfo&&total?windowInfo.first+' à '+windowInfo.last+' sur ':'')+total+' projet'+(total>1?'s':'')+' selon vos critères'+(appState.projectFilters?.values?.sort==='best_fit'?' · Priorité aux chantiers sans candidature, puis aux métiers couverts par un même profil, à la proximité connue et à la date.':'');
    const current=appState.projectFilters?.owner===owner?appState.projectFilters.values:{};
    widen.hidden=!current.radius_km;
    if(!req&&(current.radius_km||current.sort==='nearest')&&!initial.distance_origin?.insee)count.textContent+=' · Confirmez votre commune de départ en haut de page pour calculer les distances.';
    if(meta.unknown_distance)count.textContent+=' · '+(meta.unknown_distance===1?'Un chantier exclu car sa distance est inconnue.':meta.unknown_distance+' chantiers exclus car leur distance est inconnue.');
    for(const p of rows){
      const info=el('div',{},el('div',{class:'line'},projectBadge(p),intakeBadge(p),p.hidden?el('span',{class:'chip red',text:'En modération'}):null),
        el('h3',{text:p.title}),req&&p.pending_review_count>0?el('span',{class:'chip violet',text:Number.isInteger(p.unreviewed_count)?p.pending_review_count+' en attente de décision':p.pending_review_count===1?'1 candidature à examiner':p.pending_review_count+' candidatures à examiner'}):null,el('p',{text:p.town+distanceText(p)+' · '+tradeNames(p)}),el('p',{class:'small muted',text:'Début souhaité : '+(timingNames[p.timing]||'Date flexible')}),el('p',{class:'small muted',text:'Budget indicatif : '+budgetText(p)}),!req?matchExplanation(p):null);
      if(req&&p.status==='open'&&!p.hidden&&!p.suspended)info.append(communeControl(p.id,p.town,p.confirmed_commune,validDistance,()=>go('projects',{fromHistory:true})));
      if(!req&&p.coverage?.requested>1)info.append(el('p',{class:'small',text:'Meilleur profil · '+p.coverage.covered+' métier'+(p.coverage.covered>1?'s':'')+' sur '+p.coverage.requested+' demandés'}));
      if(req&&p.pending_review_count&&Number.isInteger(p.unreviewed_count))info.append(el('p',{class:'small',text:(p.pending_review_count-p.unreviewed_count)+' examen(s) confirmé(s) · '+p.saved_count+' favori(s) privé(s)'}));
      list.append(el('article',{class:'project-row',id:'listed-project-'+p.id},el('div',{class:'project-icon'},icon('projects')),info,
        el('div',{class:'row-actions'},req&&p.feedback_state?button(p.feedback_state==='saved'?'Relire mon retour privé':'Donner mon retour privé',()=>projectDetail(p,{focusFeedback:true})):null,button(req?(p.pending_review_count>0?'Examiner les candidatures':'Voir les candidatures →'):'Voir le projet →',()=>projectDetail(p,{reviewPending:req&&p.pending_review_count>0,
          trackingMode:req?({saved_candidates:'saved',unreviewed:'unreviewed'})[appState.projectFilters?.values?.status]:null}),'outline project-open'),!req?applicationTrackingLink(p):null,!req?favoriteButton(p,()=>epoch===renderEpoch&&appState.user?.id===owner):null)));
    }
    if(!rows.length)list.append(empty(req?'Aucun projet ne correspond.':'Aucune mission ne correspond.',
      req?'Essayez d’autres mots-clés ou affichez tous vos projets.':'Élargissez les critères pour trouver davantage de missions disponibles.',
      'Effacer les filtres',()=>reset.click()));
  }
  let seq=0;
  async function load(page,snapshot){
    syncShortcuts();
    const turn=++seq,values=formValue(form);
    const moving=!!page,changed=Object.keys(values).some(k=>String(values[k])!==String(applied[k]??''));
    if(changed){page=null;snapshot=null}
    try{
      const result=await api(route(values,page,snapshot),requestOptions);
      if(validDistance()&&turn===seq){
       applied=values;appState.projectFilters={owner,values,pagination:result.pagination};draw(result.items,result);
       if(changed&&moving)count.textContent+=' · Critères modifiés, retour à la première page.';
      }
      return result;
    }catch(e){if(validDistance()&&turn===seq)count.textContent='Recherche non appliquée. Les résultats précédents restent disponibles.';throw e}
  }
  let applied=formValue(form);
  form.addEventListener('submit',e=>{e.preventDefault();action(()=>load())});
  if(req&&Object.values(saved).some(Boolean))await load();
  else{
   if(!req&&validDistance())appState.projectFilters={owner,values:applied,pagination:initial.pagination};
   draw(items,initial);
  }
  if(!req)renderSavedSearches(n,form,load,()=>epoch===renderEpoch&&appState.user?.id===owner);
}
function favoriteButton(project,valid,onRemoved){
 const control=button('',async()=>{
  if(control.disabled||!valid())return;
  const wanted=!project.is_favorite;control.disabled=true;
  const result=await action(()=>api('/project-favorites/'+project.id,{method:wanted?'PUT':'DELETE'}));
  if(valid()&&control.isConnected){
   if(result){project.is_favorite=result.is_favorite;paint();msg(result.is_favorite?'Projet ajouté aux favoris.':'Projet retiré des favoris.','success',false);if(!result.is_favorite&&onRemoved)onRemoved()}
   control.disabled=false;
  }
 });
 control.classList.add('favorite-toggle');
 function paint(){control.textContent=project.is_favorite?'Retirer des favoris':'Ajouter aux favoris';control.setAttribute('aria-pressed',String(!!project.is_favorite));control.setAttribute('aria-label',control.textContent+' · '+(project.title||'Projet indisponible'))}
 paint();return control;
}
async function renderFavorites(n){
 const epoch=renderEpoch,owner=appState.user.id,valid=()=>epoch===renderEpoch&&appState.user?.id===owner;
 n.append(heading('Mes favoris','Vos favoris sont privés. Les droits d’accès sont vérifiés à chaque consultation.'));
 const data=await api('/project-favorites');if(!valid())return;
 const saved=appState.favoriteFilters?.owner===owner?appState.favoriteFilters:{};
 const query=field('Titre, métier ou commune','favorite_query','search',{required:false,maxlength:120,value:saved.query||''});
 const filter=field('Afficher','favorite_filter','select',{required:false,options:{
  all:'Tous les favoris',new:'Sans candidature',applied:'Avec candidature',urgent:'Dès que possible',budget:'Budget renseigné',unavailable:'Indisponibles'
 }});
 const input=query.querySelector('input'),choice=filter.querySelector('select');
 choice.value=saved.mode||'all';
 const reset=button('Effacer les filtres',()=>{input.value='';choice.value='all';count();input.focus()});
 const controls=el('div',{class:'search-grid',role:'search','aria-label':'Rechercher dans les favoris'},query,filter,reset);
 const status=el('p',{role:'status',class:'count',tabindex:'-1'}),list=el('div',{class:'project-list'});n.append(controls,status,list);
 const rows=new Map();
 const normalize=value=>value.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[-’']/g,' ');
 function count(){
  if(!valid())return;
  const mode=choice.value,words=normalize(input.value).split(/\s+/).filter(Boolean);
  appState.favoriteFilters=rows.size?{owner,query:input.value,mode}:null;
  let visible=0;
  for(const [row,{p,keywords}] of rows){
   const matches=mode==='all'||(mode==='unavailable'?!p:p&&(
    mode==='new'&&!p.own_application||mode==='applied'&&!!p.own_application||
    mode==='urgent'&&p.timing==='urgent'||mode==='budget'&&(p.budget_min!=null||p.budget_max!=null)));
   row.hidden=!matches||!words.every(word=>keywords.includes(word));
   if(!row.hidden)visible++;
  }
  controls.hidden=!rows.size;
  status.textContent=rows.size+' / '+data.limit+' favoris enregistrés';
  if(!rows.size){clear(list);list.append(empty('Aucun favori enregistré.','Ajoutez des missions depuis Trouver des projets.','Trouver des projets',()=>go('projects')))}
  else if(mode!=='all'||words.length)status.textContent+=visible?' · '+visible+' résultat'+(visible>1?'s':''):' · Aucun résultat. Effacez les filtres pour retrouver tous vos favoris.';
 }
 input.addEventListener('input',count);choice.addEventListener('change',count);
 for(const item of data.items){
  const p=item.available?item.project:{id:item.project_id,is_favorite:true};
  const row=el('article',{class:'project-row',id:'listed-project-'+p.id}),content=el('div');
  if(item.available)content.append(el('h3',{text:p.title}),el('p',{text:p.town+distanceText(p)+' · '+tradeNames(p)}),el('p',{class:'small muted',text:'Budget indicatif : '+budgetText(p)}),timingNames[p.timing]?el('p',{class:'small',text:'Début souhaité · '+timingNames[p.timing]}):null,matchExplanation(p));
  else content.append(el('h3',{text:'Projet indisponible'}),el('p',{class:'hint',text:'Ce projet ne peut plus être consulté avec vos profils actuels. Son contenu n’est pas conservé dans le favori.'}));
  row.append(el('div',{class:'project-icon'},icon('projects')),content,el('div',{class:'row-actions'},item.available?button('Voir le projet →',()=>projectDetail(p),'outline project-open'):null,item.available?applicationTrackingLink(p):null,favoriteButton(p,valid,()=>{row.remove();rows.delete(row);count();const next=list.querySelector('.project-row:not([hidden]) button');if(next)next.focus();else if(rows.size)reset.focus();else focusPageHeading()})));list.append(row);
  rows.set(row,{p:item.available?p:null,keywords:item.available?normalize([p.title,p.town,tradeNames(p)].join(' ')):''});
 }
 count();
}
function drawSearchAlerts(host,feed,valid,reload){
 clear(host);host.hidden=!feed?.groups?.length;
 if(host.hidden)return;
 const total=feed.total;
 host.append(el('h2',{text:total?total===1?'1 nouveau chantier':'Nouveaux chantiers · '+total:'Mes alertes de chantier'}),
  el('p',{class:'small muted',text:total?'Un chantier peut figurer dans plusieurs recherches. Marquez les résultats vus pour chaque recherche indépendamment des notifications.':'Aucun nouveau chantier pour vos recherches actives.'}));
 let expanded=false;
 for(const group of feed.groups){
  const block=el('details',{class:'alert-group'},el('summary',{text:group.label+(group.radius_km?' · '+group.radius_km+' km':'')+' · '+group.count}));
  if(group.count&&!expanded){block.open=true;expanded=true}
  if(!group.count)block.append(el('p',{class:'hint',text:group.radius_km?'Cette alerte exige deux communes confirmées. Vérifiez votre point de départ dans la recherche.':'Cette alerte est active. Aucun chantier à consulter pour le moment.'}));
  for(const p of group.items){
   const open=button('Voir le chantier',()=>{if(valid())return projectDetail(p)});
   open.setAttribute('aria-label','Voir le chantier '+p.title+' à '+p.town);
   block.append(el('div',{class:'alert-project'},el('div',{},el('strong',{text:p.title}),el('p',{class:'small muted',text:p.town+distanceText(p)+' · '+(timingNames[p.timing]||'Date flexible')})),open));
  }
  if(group.items.length){
   const seen=button(group.items.length===1?'Marquer ce chantier comme vu':'Marquer les '+group.items.length+' affichés comme vus',async()=>{
    if(!valid()||seen.disabled)return;
    seen.disabled=true;
    const ok=await action(()=>api('/saved-searches/'+group.id+'/alert',{method:'POST',body:{operation:'seen',revision:group.revision,project_ids:group.items.map(p=>p.id)}}),'Alerte mise à jour.');
    if(valid()&&ok)await reload();
    seen.disabled=false;
   });
   block.append(seen);
   if(group.count>group.items.length)block.append(el('p',{class:'hint',text:'Les résultats suivants apparaîtront après validation des chantiers affichés.'}));
  }
  host.append(block);
 }
 host.append(button('Gérer mes recherches',()=>go('projects'),'link'));
}
function renderSavedSearches(n,searchForm,load,valid){
 const box=panel('Mes recherches enregistrées','Conservez jusqu’à 10 jeux de critères privés. Les résultats sont recalculés selon vos droits actuels. Activez une alerte pour retrouver les nouvelles missions sur votre accueil et dans Notifications.');box.classList.add('saved-searches');n.insertBefore(box,searchForm.nextSibling);
 const choice=field('Recherche enregistrée','saved_search','select',{required:false,options:{'':'Choisir une recherche'}}),select=choice.querySelector('select');
 const status=el('p',{class:'hint',role:'status'}),label=field('Nom de cette recherche','label','text',{minlength:2,maxlength:60,placeholder:'Ex. Plomberie à Toulouse'}),saveForm=el('form',{},label,el('button',{type:'submit',class:'outline',text:'Enregistrer ces critères'}));
 let stored=[],sequence=0,alerts={};
 const selected=()=>stored.find(s=>String(s.id)===select.value);
 const apply=button('Appliquer la recherche',()=>action(async()=>{
  const item=selected();if(!item||!valid())return false;
  for(const input of searchForm.querySelectorAll('[name]')){
   const value=item.criteria[input.name]??(input.name==='sort'?'newest':'');
   if(input.tagName==='SELECT'&&![...input.options].some(o=>o.value===String(value)))input.append(el('option',{value,text:String(value)+' · critère enregistré'}));
   input.value=String(value);
  }
  searchForm.querySelector('details').open=true;
  return await load();
 }));
 const remove=button('Supprimer la recherche',()=>{
  const item=selected();if(!item||!valid())return;
  showDialog('Supprimer cette recherche ?',el('div',{},el('p',{text:'Supprimer « '+item.label+' » ? Son éventuelle alerte sera également supprimée. Les critères saisis restent conservés.'}),button('Supprimer',async()=>{
   const result=await action(()=>api('/saved-searches/'+item.id,{method:'DELETE'}),'Recherche supprimée.');
   if(result&&valid()){$('#dialog').close();await refresh()}
  },'primary')));
 });
 const alertHint=el('p',{class:'hint',role:'status'});
 const toggle=button('Activer l’alerte',async()=>{
  const item=selected();if(!valid()||!item||toggle.disabled)return;
  const revision=alerts[item.id];toggle.disabled=true;
  const result=await action(()=>api('/saved-searches/'+item.id+'/alert',{method:'POST',body:{operation:revision?'disable':'enable',revision}}),revision?'Alerte désactivée.':'Alerte activée pour les prochaines publications.');
  if(valid()){if(result)await refresh();else controls()}
 });
 function controls(){
  const item=selected(),active=!!alerts[item?.id],applied=item?.criteria.application_scope==='applied';
  apply.disabled=remove.disabled=!item;toggle.disabled=!item||applied;
  toggle.textContent=active?'Désactiver l’alerte':'Activer l’alerte';
  alertHint.textContent=applied?'Les alertes concernent uniquement les chantiers sans candidature.':active?'Alerte active · La désactivation efface le suivi de cette recherche.':'Seules les annonces publiées après activation apparaissent à l’ouverture ou à l’actualisation de votre espace. Aucun e-mail ni notification mobile.';
 }
 select.addEventListener('change',controls);controls();
 box.append(choice,el('div',{class:'row'},apply,toggle,remove,button('Actualiser les recherches',()=>refresh())),alertHint,status,el('p',{class:'hint',text:'L’enregistrement conserve les critères du formulaire, même si vous n’avez pas encore lancé la recherche.'}),saveForm);
 async function refresh(preferred=select.value){
  const token=++sequence;status.textContent='Chargement des recherches enregistrées…';
  try{
   const data=await api('/saved-searches');if(!valid()||token!==sequence)return false;
   if(!Array.isArray(data.items))throw Error('Réponse incomplète');
   alerts=data.alerts||{};stored=data.items;select.replaceChildren(el('option',{value:'',text:'Choisir une recherche'}),...stored.map(s=>el('option',{value:s.id,text:s.label+(alerts[s.id]?' · Alerte active':'')})));
   select.value=stored.some(s=>String(s.id)===String(preferred))?String(preferred):'';controls();
   status.textContent=stored.length+' / 10 recherches enregistrées dans votre compte.';return true;
  }catch(e){if(!e.stale&&valid()&&token===sequence)status.textContent='Impossible de charger les recherches enregistrées. Les critères saisis et les derniers résultats restent disponibles.';return false}
 }
 saveForm.addEventListener('submit',async e=>{
  e.preventDefault();if(!valid()||!searchForm.reportValidity())return;
  const raw=formValue(searchForm),criteria={};
  for(const key of ['q','trade','town','application_scope','category','timing','published_within','radius_km','sort','budget_from','budget_to'])if(raw[key])criteria[key]=['published_within','radius_km','budget_from','budget_to'].includes(key)?Number(raw[key]):raw[key];
  const result=await action(()=>api('/saved-searches',{method:'POST',body:{label:formValue(saveForm).label,criteria}}),'Critères enregistrés dans votre compte.');
  if(result&&valid()){saveForm.reset();await refresh(result.id)}
 });
 refresh();
}
const normalize=s=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
function projectBrief(d){
 const brief=document.createDocumentFragment();
 const timing={flexible:'flexible',month:'dans le mois',quarter:'dans les trois mois',urgent:'dès que possible'};
 brief.append(el('section',{class:'panel'},el('h3',{text:'Le projet en quelques mots'}),el('p',{text:d.description}),
  el('p',{class:'small muted',text:'Début souhaité : '+(timing[d.timing]||'flexible')})),
  el('p',{class:'hint',text:'Budget indicatif : '+budgetText(d)+'. Montant déclaré par le demandeur, sans valeur de devis ni paiement dans UCP.'}));
 if(Object.keys(dimensionPayload(d.dimensions)).length){
  brief.append(el('section',{class:'panel project-measurements'},el('h3',{text:'Dimensions indicatives'}),
   el('p',{text:dimensionsText(d.dimensions)}),el('p',{class:'hint',text:'Mesures déclarées à titre indicatif, sans diagnostic ni validation technique.'})));
 }
 if(d.photos?.length){
  const photos=el('div',{class:'photos'});
  d.photos.forEach((id,index)=>photos.append(el('a',{href:'/api/v4/photos/'+id,target:'_blank',rel:'noopener'},
   el('img',{src:'/api/v4/photos/'+id,alt:'Photo du chantier '+(index+1)+' sur '+d.photos.length,width:160,height:120}))));
  brief.append(photos);
 }
 return brief;
}
async function projectDetail(p,{candidateId,focusFeedback=false,reviewPending=false,applicationFilters,trackingMode}={}){if(acting)return;const epoch=++renderEpoch,actor=appState.user,sourceView=appState.view;const opened=await action(async()=>{const d=await api('/v4/projects/'+p.id);if(epoch!==renderEpoch||actor!==appState.user)return false;const n=el('div'),req=actor.role==='requester';n.append(button(sourceView==='applications'?'← Mes candidatures':sourceView==='notifications'?'← Mes notifications':sourceView==='requester-home'?'← Mon accueil':sourceView==='professional-home'?'← Vue d’ensemble':sourceView==='favorites'?'← Mes favoris':actor.role==='professional'?'← Trouver des projets':'← Mes projets',()=>go(sourceView,{returnProjectId:p.id,applicationId:d.own_application?.id,applicationFilters}),'link'),heading(d.title,d.town+' · '+tradeNames(d)),projectBadge(d),intakeBadge(d),projectBrief(d));
if(req){
 const apps=(await api('/projects/'+p.id+'/applications')).items;
 const box=panel('Les professionnels intéressés','Comparez les profils déclarés avant de choisir. Une candidature ne constitue pas un devis. Dans cette préproduction, le chat nécessite une sélection et des droits de test actifs.');
 if(!apps.length){
  const availability=d.status==='closed'||d.suspended?'L’historique du projet est conservé.':d.applications_paused?'Les nouvelles candidatures sont en pause. Vous pouvez les rouvrir quand vous êtes prêt.':'Votre demande reste disponible pour les professionnels éligibles.';
  box.append(empty('Pas encore de candidature',availability));
 }
 if(d.suspended)box.append(el('p',{class:'status-note',text:'Le projet est suspendu. Reprenez-le pour traiter les candidatures ou accéder aux échanges.'}));
 renderCandidateCards(box,apps,d.id,d.suspended,d.status!=='closed'&&!d.suspended&&!d.hidden,d.title,reviewPending&&!candidateId,d,trackingMode);n.append(box);
 if(d.status==='closed'&&!d.cancelled)await renderProjectFeedback(n,d);
 if(d.status==='open'&&!d.suspended){
  n.append(button(d.applications_paused?'Rouvrir les candidatures':'Mettre les candidatures en pause',()=>ask(
   d.applications_paused?'Rouvrir les candidatures ?':'Mettre les candidatures en pause ?',
   d.applications_paused?'Votre annonce pourra de nouveau apparaître aux professionnels éligibles. Les candidats en attente seront informés ; leur candidature conserve son état.':'Votre annonce disparaîtra de la recherche et refusera les nouvelles candidatures. Les candidatures reçues restent conservées et vous pouvez encore les examiner. Les professionnels concernés seront informés. Les droits des échanges existants restent inchangés.',
   ()=>api('/projects/'+d.id+'/application-intake',{method:'POST',body:{paused:!d.applications_paused,version:d.intake_version??0}}))));
 }
 if(d.status!=='closed'){
  if(d.suspended&&d.hidden){
   n.append(el('p',{class:'status-note',text:'La reprise est indisponible pendant la modération.'}));
  }else{
   n.append(button(d.suspended?'Reprendre le projet':'Suspendre le projet',()=>ask(
    d.suspended?'Reprendre votre projet ?':'Suspendre votre projet ?',
    d.suspended?'Le projet reprend avec son réglage précédent pour les nouvelles candidatures. Les échanges redeviennent accessibles selon les droits en vigueur. Les professionnels concernés sont informés.':'Le projet disparaît des recherches. Les candidatures et la sélection sont conservées. Les échanges sont interrompus jusqu’à la reprise. Les professionnels concernés sont informés.',
    ()=>api('/projects/'+d.id+'/suspension',{method:'POST',body:{suspended:!d.suspended,version:d.intake_version??0}}),
    d.suspended?'Votre projet a repris.':'Votre projet est suspendu.')));
  }
  n.append(el('div',{class:'row'},
   button('Clôturer le projet',()=>ask('Clôturer votre projet ?','Les candidatures en attente seront refusées et les échanges seront fermés. Cette clôture est définitive dans cette version.',()=>api('/projects/'+d.id+'/close',{method:'POST'}))),
   button('Annuler le projet',()=>ask('Annuler définitivement votre projet ?','L’annonce apparaîtra comme annulée. Les candidatures en attente prendront fin, les échanges seront fermés et les candidats en attente ou sélectionnés seront avertis. L’historique du projet est conservé.',()=>api('/projects/'+d.id+'/cancel',{method:'POST'}),'Votre projet a été annulé.'))));
 }
 if(d.content_editable??(!apps.length&&d.status==='open'))n.append(button('Modifier la demande',()=>editProject(d)));
}else if(d.own_application&&sourceView==='applications'){
 n.append(badge(d.own_application.status));
}else if(d.own_application){
 n.append(el('section',{class:'status-note'},badge(d.own_application.status),el('p',{text:'Votre candidature est déjà enregistrée pour ce projet. Retrouvez son suivi dans Mes candidatures.'}),button('Voir ma candidature',()=>go('applications',{applicationId:d.own_application.id}))));
}else if(d.application_profiles?.length){
 n.append(projectApplication(d));
}else{
 n.append(el('p',{class:'status-note',text:'Les candidatures sont indisponibles pour ce projet.'}));
}
n.append(button('Signaler un problème',()=>report('project',p.id),'link'));
if(epoch!==renderEpoch||actor!==appState.user)return false;
$('#view').replaceChildren(...n.childNodes);
const candidate=req&&candidateId&&document.getElementById('candidate-'+candidateId);
if(candidate){
 candidate.prepend(el('span',{class:'chip violet',text:'Candidature liée à la notification'}));
 candidate.focus();
}else if(reviewPending&&$('#view .candidate-review-status')){
 $('#view .candidate-review-status').focus();
}else if(focusFeedback&&$('#view .project-feedback h3')){
 const heading=$('#view .project-feedback h3');heading.tabIndex=-1;heading.focus();
}else focusPageHeading();
UCPAnalytics.track('project_viewed');return true});
if(!opened&&epoch===renderEpoch&&actor===appState.user)await render();
}

async function renderProjectFeedback(holder,project,section=el('section',{class:'panel project-feedback'})){
 try{
  const data=await api('/projects/'+project.id+'/feedback');
  if(!data.eligible&&!data.feedback){section.remove();return}
  section.replaceChildren();
  if(!section.parentNode)holder.append(section);
  const saved=feedback=>{
   section.replaceChildren(
    el('span',{class:'eyebrow',text:'RETOUR D’EXPÉRIENCE PRIVÉ'}),
    el('h3',{text:'Votre retour est enregistré'}),
    el('p',{class:'feedback-rating',text:'Note donnée : '+feedback.rating+' / 5'}),
    el('p',{text:feedback.comment}),
    el('p',{class:'hint',text:'Ce retour fictif est privé : il ne crée pas d’avis public, de note sur le profil ou de vérification de l’artisan.'})
   );
   shareReview(section,feedback);
  };
  if(data.feedback){saved(data.feedback);return}
  const rating=el('select',{name:'rating',required:true,'aria-label':'Votre évaluation'},
   ...[['','Choisissez une note'],['5','5 — Très satisfaisant'],['4','4 — Satisfaisant'],['3','3 — Mitigé'],['2','2 — Insatisfaisant'],['1','1 — Très insatisfaisant']]
    .map(([value,label])=>el('option',{value,text:label})));
  const comment=el('textarea',{name:'comment',minlength:20,maxlength:800,required:true,rows:4,
   placeholder:'Décrivez votre expérience de manière factuelle, avec des données fictives.'});
  const confirmed=el('input',{type:'checkbox',name:'collaboration_confirmed',required:true});
  const submit=el('button',{class:'primary',type:'submit',text:'Enregistrer mon retour privé'});
  const form=el('form',{class:'feedback-form'},
   el('label',{},el('span',{text:'Évaluez votre expérience'}),rating),
   el('label',{},el('span',{text:'Votre retour (20 à 800 caractères)'}),comment),
   el('label',{class:'feedback-confirmation'},confirmed,
    el('span',{text:'Je confirme avoir réellement échangé ou collaboré avec ce professionnel dans le cadre du projet fictif.'})),
   submit);
  section.append(el('span',{class:'eyebrow',text:'APRÈS LA CLÔTURE'}),
   el('h3',{text:'Votre retour sur la mise en relation'}),
   el('p',{class:'muted',text:'Professionnel sélectionné : '+data.professional_name}),
   el('p',{class:'hint',text:'Réservé aux projets clôturés avec un professionnel sélectionné. Le retour reste privé, non modifiable et n’est pas une certification ni un avis public. Aucune information réelle.'}),
   form);
  form.addEventListener('submit',async event=>{
   event.preventDefault();
   if(!form.reportValidity())return;
   submit.disabled=true;
   try{
    const result=await action(()=>api('/projects/'+project.id+'/feedback',{
     method:'POST',
     body:{application_id:data.application_id,rating:Number(rating.value),
      comment:comment.value.trim(),collaboration_confirmed:confirmed.checked}
    }),'Retour privé enregistré.');
    if(result?.feedback){
     saved(result.feedback);
     const title=section.querySelector('h3');title.tabIndex=-1;title.focus();
    }
   }finally{if(form.isConnected)submit.disabled=false}
  });
 }catch{
  // Feedback is secondary. A temporary error must not hide the project's actions.
  const retry=button('Réessayer de charger mon retour',async()=>{
   retry.disabled=true;
   await renderProjectFeedback(holder,project,section);
   const title=section.querySelector('h3');
   if(section.isConnected&&title){title.tabIndex=-1;title.focus()}
  });
  section.replaceChildren(el('h3',{text:'Retour privé indisponible'}),el('p',{class:'hint',text:'Le module de retour d’expérience est momentanément indisponible.'}),retry);
  if(!section.parentNode)holder.append(section);
 }
}

function projectApplication(project){
 const profiles=project.application_profiles,epoch=renderEpoch,actor=appState.user;
 const current=()=>epoch===renderEpoch&&actor===appState.user;
 const note=el('p',{class:'status-note',role:'status',hidden:true});
 const verify=button('Vérifier ma candidature',async()=>{
  if(acting||!current())return;
  const data=await action(()=>api('/projects/'+project.id+'/my-application'));
  if(!current()||!data)return;
  if(data.application!==null&&!Number.isSafeInteger(data.application?.id)){
   note.textContent='La vérification est incomplète. Réessayez de vérifier votre candidature.';return;
  }
  if(data.application){await go('applications',{applicationId:data.application.id});return}
  note.textContent='Aucune candidature de votre compte n’est enregistrée pour ce chantier. Vous pouvez choisir de postuler à nouveau.';
  verify.hidden=true;setLocked(false);
  submitControl.focus();
 });
 verify.hidden=true;
 let submitControl,select;
 function setLocked(locked){submitControl.disabled=locked;if(select)select.disabled=locked}
 async function apply(profile){
  if(acting||!current()||submitControl.disabled)return;
  setLocked(true);note.hidden=true;
  const suffix=profile.profile==='linked'?'/apply-linked/'+profile.linked_profile_id:'/apply';
  const result=await action(async()=>{
   try{
    const saved=await api('/projects/'+project.id+suffix,{method:'POST'});
    if(!Number.isSafeInteger(saved?.id)||saved.id<=0)throw Object.assign(Error('Confirmation de candidature incomplète.'),{status:0});
    return saved;
   }
   catch(error){
    if(current()&&!error.stale){
     const uncertain=error.status===0||error.status===408||error.status===409||error.status>=500;
     note.textContent=uncertain?'Vérifiez si votre candidature est enregistrée avant de la renvoyer.':error.message;
     note.hidden=false;verify.hidden=!uncertain;setLocked(uncertain);
    }
    throw error;
   }
  },'Votre candidature est enregistrée.');
  if(result&&current()){
   UCPAnalytics.track('application_submitted');
   await go('applications',{applicationId:result.id});
  }
 }
 const submitLabel='Proposer ma candidature';
 if(profiles.length===1){
  submitControl=button(submitLabel,()=>apply(profiles[0]),'primary');
  return el('div',{},matchExplanation({match:{...profiles[0],town:project.town}}),submitControl,note,verify);
 }
 const box=panel('Choisissez le profil qui candidate','Un seul profil de votre compte peut candidater à ce chantier. Les métiers couverts sont indiqués pour chaque profil.');
 select=el('select',{name:'application-profile',required:true},
  el('option',{value:'',text:'Sélectionnez un profil'}),
  profiles.map((profile,index)=>el('option',{value:String(index),text:
   (profile.profile==='linked'?profile.alias:'Votre profil individuel')+' · '+profile.trades.map(trade=>trades[trade]||trade).join(', ')})));
 submitControl=el('button',{type:'submit',class:'primary',text:submitLabel});
 const form=el('form',{},el('label',{},'Profil de candidature',select),submitControl,note,verify);
 form.addEventListener('submit',event=>{
  event.preventDefault();
  if(select.value!=='')apply(profiles[Number(select.value)]);
 });
 box.append(form);
 return box;
}

function showcaseContent(data,context=null){
 const n=el('section',{class:'showcase-content'});
 if(data.unavailable){n.append(el('p',{class:'hint',text:'Cette présentation n’est plus disponible.'}));return n}
 n.append(el('p',{class:'hint',text:data.declaration||'Informations déclarées, non vérifiées. Aucune certification ni avis client.'}));
 if(data.intro)n.append(el('p',{class:'case-text',text:data.intro}));
 else n.append(el('p',{class:'muted small',text:'Aucune présentation renseignée.'}));
 n.append(el('h4',{text:'Réalisations déclarées · '+data.works.length}));
 if(!data.works.length)n.append(el('p',{class:'small muted',text:'Aucune réalisation renseignée pour ce profil.'}));
 for(const work of data.works){
  const photoId=Number(work.photo_id);
  const valid=Number.isSafeInteger(photoId)&&photoId>0;
  const src=!valid?null:context?
   '/api/projects/'+context.projectId+'/applications/'+context.applicationId+'/showcase/photos/'+photoId:
   '/api/v4/showcase/photos/'+photoId;
  n.append(el('details',{class:'showcase-work'},
   el('summary',{text:work.title+' · '+(trades[work.trade]||work.trade)+(work.year?' · '+work.year:'')}),
   src?el('img',{src,class:'showcase-work-image',alt:'Photo déclarée pour la réalisation « '+work.title+' »',loading:'lazy',width:540,height:330}):null,
   el('p',{class:'case-text',text:work.description})));
 }
 if(data.updated_at)n.append(el('p',{class:'small muted',text:'Présentation actuelle · mise à jour le '+new Date(data.updated_at).toLocaleDateString('fr-FR')}));
 return n;
}
async function candidateShowcase(projectId,applicationId){
 try{return await api('/projects/'+projectId+'/applications/'+applicationId+'/showcase')}
 catch(e){if(e.status===404)return {unavailable:true};throw e}
}
async function openCandidateShowcase(projectId,a){
 const epoch=renderEpoch,dialogToken=dialogEpoch;
 const result=await action(()=>candidateShowcase(projectId,a.id));
 if(result&&epoch===renderEpoch&&dialogToken===dialogEpoch)showDialog('Présentation · '+(a.linked_artisan_alias||a.professional_name),showcaseContent(result,{projectId,applicationId:a.id}));
}
async function renderShowcaseManagement(n){
 const epoch=renderEpoch,box=panel('Votre présentation et vos réalisations','Décrivez votre savoir-faire avec des exemples fictifs. Chaque profil lié conserve sa propre présentation. Les demandeurs la consultent seulement depuis une candidature reçue.');
 const scopeRow=scope=>el('div',{class:'item'},el('h4',{text:scope.alias}),scope.active===false?el('p',{class:'hint',text:'Profil inactif : sa présentation n’est pas visible aux demandeurs.'}):null,
  el('div',{class:'row'},button('Modifier · '+scope.alias,()=>editShowcase(scope.id)),button('Photos · '+scope.alias,()=>manageShowcasePhotos(scope.id)),button('Aperçu · '+scope.alias,()=>previewShowcase(scope.id))));
 box.append(scopeRow({id:null,alias:'Mon profil individuel'}));
 const linked=el('div');box.append(linked);n.append(box);
 async function loadLinked(){
  try{
   const data=await api('/enterprise');if(epoch!==renderEpoch)return false;clear(linked);
   for(const member of data.members)linked.append(scopeRow({id:member.id,alias:member.alias,active:!!member.is_active}));
   return {ok:true};
  }catch(e){
   if(e.stale||e.status===401||epoch!==renderEpoch)return false;
   clear(linked);linked.append(el('p',{class:'hint',text:'Les profils liés n’ont pas pu être chargés. Votre profil individuel reste disponible.'}),button('Réessayer les profils liés',()=>action(loadLinked)));
   return false;
  }
 }
 await loadLinked();
}
async function previewShowcase(linked){
 const epoch=renderEpoch,dialogToken=dialogEpoch;
 const data=await action(()=>api('/v4/showcase'+(linked?'?linked_profile_id='+linked:'')));
 if(!data||epoch!==renderEpoch||dialogToken!==dialogEpoch)return;
 const visible={...data,works:data.works.filter(w=>data.scope.trades.includes(w.trade)&&catalog.some(t=>t.id===w.trade))};
 showDialog('Aperçu · '+data.scope.name,el('div',{},el('p',{class:'hint',text:data.scope.active?'Ce contenu déclaratif peut être consulté par les propriétaires des projets auxquels ce profil a candidaté.':'Aperçu personnel : le profil doit être actif et autorisé pour être visible aux demandeurs.'}),showcaseContent(visible)));
}
async function editShowcase(linked){
 const epoch=renderEpoch,dialogToken=dialogEpoch,path='/v4/showcase'+(linked?'?linked_profile_id='+linked:'');
 const data=await action(()=>api(path));if(!data||epoch!==renderEpoch||dialogToken!==dialogEpoch)return;
 const form=el('form',{},el('p',{class:'hint',text:'Données fictives uniquement. Présentation et réalisations sont déclaratives, sans vérification. Ne saisissez ni coordonnées, ni nom de client, ni adresse précise. Enregistrez vos textes avant de gérer les photos. Aucun avis ni justificatif certifié.'}),field('Présentez votre savoir-faire · facultatif','intro','textarea',{value:data.intro,maxlength:1200,required:false}));
 const list=el('div',{class:'showcase-editor'}),count=el('p',{class:'hint','aria-live':'polite'});
 const add=button('Ajouter une réalisation',()=>appendWork({}));
 function sync(){const total=list.children.length;count.textContent=total+' / 6 réalisations';add.disabled=total>=6}
 function appendWork(work){
  if(list.children.length>=6)return;
  const row=el('fieldset',{'data-work':'true'},el('legend',{text:'Réalisation déclarée'}),field('Titre','title','text',{value:work.title||'',minlength:3,maxlength:100}),field('Description','description','textarea',{value:work.description||'',minlength:20,maxlength:1000}),field('Métier du profil','trade','select',{value:work.trade,options:{'':'Choisissez un métier',...Object.fromEntries(data.scope.trades.filter(id=>catalog.some(t=>t.id===id)).map(id=>[id,trades[id]||id]))}}),el('label',{},el('span',{text:'Année · facultative'}),el('input',{name:'year',type:'number',min:1900,max:2100,step:1,value:work.year??''})),button('Retirer de ce formulaire',()=>{row.remove();sync()}));
  row.dataset.photoId=work.photo_id||'';
  list.append(row);sync();
 }
 form.append(list,count,add,el('p',{class:'hint',text:'Les modifications et retraits sont enregistrés uniquement lorsque vous confirmez ci-dessous.'}),el('button',{type:'submit',class:'primary',text:'Enregistrer ma présentation'}));
 for(const work of data.works)appendWork(work);sync();
 form.addEventListener('submit',async e=>{
  e.preventDefault();const formToken=dialogEpoch,viewToken=renderEpoch;const works=[...list.children].map(row=>{const value=name=>row.querySelector('[name='+name+']').value;return {title:value('title'),description:value('description'),trade:value('trade'),year:value('year')===''?null:Number(value('year')),...(row.dataset.photoId?{photo_id:Number(row.dataset.photoId)}:{})}});
  const result=await action(()=>api(path,{method:'PUT',body:{intro:form.querySelector('[name=intro]').value,works,version:data.version}}),'Présentation enregistrée. Elle reste déclarative.');
  if(result){data.version=result.version;if(formToken!==dialogEpoch||viewToken!==renderEpoch||!$('#dialog').open)return;$('#dialog').close();await render()}
 });
 showDialog('Présentation · '+data.scope.name,form);
}
async function manageShowcasePhotos(linked){
 const epoch=renderEpoch,previousDialog=dialogEpoch;
 const query=linked?'?linked_profile_id='+linked:'';
 const path='/v4/showcase'+query;
 let data=await action(()=>api(path));
 if(!data||epoch!==renderEpoch||previousDialog!==dialogEpoch)return;
 const content=el('div',{class:'showcase-photo-manager'});
 showDialog('Photos des réalisations · '+data.scope.name,content);
 const token=dialogEpoch;
 async function updateFromServer(){
  const latest=await api(path);
  if(epoch!==renderEpoch||token!==dialogEpoch||!$('#dialog').open)return;
  data=latest;draw();
 }
 function draw(){
  if(epoch!==renderEpoch||token!==dialogEpoch||!$('#dialog').open)return;
  content.replaceChildren(
   el('p',{class:'hint',text:'Une photo facultative par réalisation enregistrée (six maximum par présentation). Images de test fictives ou autorisées, sans coordonnées ni informations personnelles. Les photos sont déclaratives et consultables seulement depuis une candidature reçue. Formats JPG, PNG, WebP, 4 Mo maximum.'}));
  if(!data.works.length){
   content.append(el('p',{class:'muted',text:'Enregistrez d’abord une réalisation depuis « Modifier » pour pouvoir lui ajouter une photo.'}));
  }
  data.works.forEach((work,index)=>{
   const card=el('article',{class:'showcase-photo-card'},
    el('h4',{text:work.title}),
    el('p',{class:'small muted',text:'Réalisation déclarée · '+(trades[work.trade]||work.trade)}));
   if(work.photo_id)card.append(el('img',{
    src:'/api/v4/showcase/photos/'+Number(work.photo_id),
    class:'showcase-work-image',alt:'Photo privée de votre réalisation « '+work.title+' »',
    loading:'lazy',width:540,height:330
   }));
   else card.append(el('p',{class:'hint',text:'Aucune photo enregistrée pour cette réalisation.'}));
   const upload=el('input',{type:'file',accept:'image/jpeg,image/png,image/webp',
    'aria-label':(work.photo_id?'Remplacer':'Ajouter')+' une photo : '+work.title});
   upload.addEventListener('change',async()=>{
    const file=upload.files?.[0];if(!file)return;
    if(file.size>4_000_000){msg('Photo limitée à 4 Mo.','error');upload.value='';return}
    upload.disabled=true;
    const result=await action(async()=>{
     const encoded=await new Promise((resolve,reject)=>{
      const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);
      reader.onerror=()=>reject(Error('Impossible de lire ce fichier.'));reader.readAsDataURL(file);
     });
     return api('/v4/showcase/photos/'+index+query,{method:'POST',
      body:{data:encoded,version:data.version}});
    },'Photo de réalisation enregistrée.');
    if(!result){upload.disabled=false;upload.value='';return}
    if(epoch!==renderEpoch||token!==dialogEpoch||!$('#dialog').open)return;
    await action(updateFromServer);
   });
   card.append(el('label',{class:'showcase-photo-upload'},
    el('span',{text:work.photo_id?'Remplacer la photo':'Ajouter une photo'}),upload));
   if(work.photo_id)card.append(button('Supprimer cette photo',()=>ask(
    'Supprimer cette photo ?',
    'Cette image ne sera plus visible sur la présentation du profil. Les textes restent enregistrés.',
    ()=>api('/v4/showcase/photos/'+index+query,{method:'DELETE',body:{version:data.version}}),
    'Photo supprimée.'
   )));
   content.append(card);
  });
 }
 draw();
}

function candidateFit(project,a){
 if(!project||a.public_details_restricted)return [];
 const wanted=[...new Set((project.trades||(project.trades_json?JSON.parse(project.trades_json):[project.trade])).filter(Boolean))];
 const declared=new Set((a.trades||[a.trade]).filter(Boolean));
 const names=list=>list.map(t=>trades[t]||t).join(' · ');
 const rows=[];
 if(wanted.length){
  const common=wanted.filter(t=>declared.has(t)),other=wanted.filter(t=>!declared.has(t));
  rows.push(['Métiers demandés et déclarés',names(common)||'Aucun métier en commun affiché']);
  if(other.length)rows.push(['Métiers à confirmer',names(other)]);
 }
 if(project.town){
  const normalize=t=>t.trim().normalize('NFC').replace(/\s+/g,' ').toLocaleLowerCase('fr');
  const listed=(a.service_zones||[]).some(t=>t&&normalize(t)===normalize(project.town));
  rows.push(['Intervention à '+project.town,listed?'Commune déclarée':'À confirmer avec le professionnel']);
 }
 return rows;
}
function candidateFitSummary(project,a){
 const rows=candidateFit(project,a);
 return rows.length?el('dl',{class:'candidate-facts'},...rows.flatMap(([label,value])=>[el('dt',{text:label}),el('dd',{text:value})])):null;
}
function candidateFacts(a){
  const terms=[['Métiers déclarés',(a.trades||[a.trade]).map(t=>trades[t]||t).join(' · ')||'Non affichés'],
    ['Communes d’intervention',(a.service_zones||[a.town]).join(' · ')||'Non affichées'],
    ['Statut du profil',a.verification_status==='test_authorized'?'Autorisé pour les tests · aucune certification réelle':a.verification_status==='test_unavailable'?'Profil indisponible pour la sélection':'Statut non renseigné'],
    ['Candidature',labels[a.status]||a.status],
    ['Reçue le',a.submitted_at?new Date(a.submitted_at).toLocaleString('fr-FR'):'Date non renseignée']];
  if(a.public_details_restricted)terms.push(['Informations du profil','Certaines informations ont été masquées par précaution. Cela ne constitue pas une vérification professionnelle.']);
  return el('dl',{class:'candidate-facts'},...terms.flatMap(([t,v])=>[el('dt',{text:t}),el('dd',{text:v})]));
}
function renderCandidateCards(box,apps,projectId,suspended,canOpenExchange,projectTitle,reviewPending=false,project=null,trackingMode=null){
  const nameOf=a=>a.linked_artisan_alias?a.professional_name+' · '+a.linked_artisan_alias:a.professional_name;
  const selectable=a=>a.status==='pending'&&!suspended&&a.eligible_for_selection!==false;
  function confirmDecision(a,decision,back){
   const accept=decision==='accept';
   if(a.status!=='pending'||suspended||(accept&&!selectable(a)))return;
   const failure=el('p',{class:'status-note',role:'alert','data-decision-error':'',hidden:true});
   const review=()=>projectDetail({id:projectId},{reviewPending:true});
   const reload=button('Actualiser les candidatures',()=>{
    if(acting)return;
    $('#dialog').close();review();
   });
   reload.hidden=true;
   const verify=button('Vérifier la décision',async()=>{
    if(acting||!verify.isConnected)return;
    const token=dialogEpoch,epoch=renderEpoch;
    const current=()=>token===dialogEpoch&&epoch===renderEpoch&&verify.isConnected&&$('#dialog').open;
    const page=await action(()=>api('/projects/'+projectId+'/applications'));
    if(!current())return;
    if(!Array.isArray(page?.items)){
     failure.textContent='La vérification n’a pas abouti. Vous pouvez la relancer.';return;
    }
    const candidate=page.items.find(item=>item.id===a.id);
    $('#dialog').close();
    if(accept&&candidate?.status==='accepted'){
     msg('Sélection confirmée pour '+nameOf(a)+'.','success');
     await go('conversations',{conversationId:a.id});
    }else{
     await review();
     if(appState.user?.role==='requester'&&renderEpoch===epoch+1){
      if(candidate?.status==='pending')msg('Cette candidature est toujours en attente. Vous pouvez reprendre son examen.');
      else if(!accept&&candidate?.status==='rejected')msg('Refus confirmé pour '+nameOf(a)+'.','success');
      else msg('Les candidatures ont changé. Consultez leur état actuel.');
     }
    }
   });
   verify.hidden=true;
   const context=projectTitle?'Chantier : '+projectTitle+'. ':'';
   ask((accept?'Choisir ':'Ne pas retenir ')+nameOf(a)+' ?',context+(accept?
    'Les autres candidatures en attente seront refusées. Après confirmation, vous pourrez consulter l’échange de ce projet. L’envoi dépend des droits de messagerie du professionnel.':
    'Le professionnel retrouvera ce statut dans son espace.'),
    async()=>{
     try{
      const result=await api('/applications/'+a.id+'/'+decision,{method:'POST'});
      if(accept)UCPAnalytics.track('match_confirmed');
      return result;
     }catch(error){
      if(failure.isConnected&&!error.stale){
       failure.textContent=error.message;failure.hidden=false;reload.hidden=!projectId;
       const uncertain=projectId&&(error.status===0||error.status===408||error.status>=500);
       if(uncertain){
        failure.textContent='La confirmation n’est pas arrivée. Vérifiez la décision avant de poursuivre.';
        verify.hidden=false;reload.hidden=true;
       }
       if(projectId&&(uncertain||[403,404,409].includes(error.status))){
        const submit=$('#dialog-content .primary');if(submit)submit.disabled=true;
       }
      }
      throw error;
     }
    },accept?'Professionnel sélectionné.':'Candidature non retenue.',
    accept?()=>go('conversations',{conversationId:a.id}):projectId?review:null);
   $('#dialog-content').append(failure,verify,reload);
   if(back)$('#dialog-content').append(button('Revenir au comparatif',()=>{if(!acting)back()},'link'));
  }
  const chosen=new Set(),checks=[];
  const summary=el('p',{class:'small muted','aria-live':'polite'});
  const compare=button('Comparer les profils sélectionnés',async()=>{
    const epoch=renderEpoch,dialogToken=dialogEpoch,selection=apps.filter(a=>chosen.has(a.id));
    if(selection.length<2||selection.length>3)return;
    const data=await action(async()=>projectId?await Promise.all(selection.map(a=>candidateShowcase(projectId,a.id))):selection.map(()=>null));
    if(!data||epoch!==renderEpoch||dialogToken!==dialogEpoch||chosen.size!==selection.length||selection.some(a=>!chosen.has(a.id)))return;
    function showComparison(){
     const cards=el('div',{class:'candidate-comparison'},...selection.map((a,i)=>el('article',{class:'comparison-card'},
      el('h4',{text:a.professional_name}),a.linked_artisan_alias?el('p',{text:'Profil lié : '+a.linked_artisan_alias}):null,
      candidateFitSummary(project,a),candidateFacts(a),sampleMention(a),reviewList(a),data[i]?showcaseContent(data[i],{projectId,applicationId:a.id}):null,
      selectable(a)?button('Choisir '+nameOf(a),()=>confirmDecision(a,'accept',showComparison),'primary'):null)));
     const criteria=field('Comparer par critère','comparison_criterion','select',{required:false});
     const picker=criteria.querySelector('select');
     const options=['Vue complète','Métiers et commune du chantier','Présentation','Réalisations déclarées','Statut de la candidature'];
     options.forEach((text,i)=>picker.append(el('option',{value:String(i),text})));
     const overview=el('div',{class:'candidate-comparison',hidden:true});
     picker.addEventListener('change',()=>{
      clear(overview);
      const mode=Number(picker.value);
      cards.hidden=!!mode;overview.hidden=!mode;
      if(!mode)return;
      selection.forEach((a,i)=>{
       const profile=data[i];
       let detail;
       if(mode===1)detail=candidateFitSummary(project,a)||el('p',{text:'Informations non disponibles.'});
       else if(mode===4)detail=el('p',{text:labels[a.status]||a.status});
       else if(!profile||profile.unavailable)detail=el('p',{text:'Présentation indisponible.'});
       else if(mode===2)detail=el('p',{class:'case-text',text:profile.intro||'Aucune présentation renseignée.'});
       else detail=el('div',{},el('p',{text:'Réalisations déclarées · '+profile.works.length}),
        ...profile.works.map(work=>el('p',{class:'case-text',text:work.title+' · '+(trades[work.trade]||work.trade||'Métier à préciser')})));
       overview.append(el('article',{class:'comparison-card'},el('h4',{text:nameOf(a)}),detail));
      });
     });
     showDialog('Comparer les candidatures',el('div',{},el('p',{class:'hint',text:'Comparez les métiers, les communes et les réalisations effectivement renseignées. Identités, assurances, avis et justificatifs : aucune vérification réelle disponible dans cette préproduction.'}),criteria,cards,overview));
    }
    showComparison();
  },'secondary');compare.disabled=true;
  function update(){summary.textContent=chosen.size+' / 3 profils sélectionnés pour la comparaison';compare.disabled=chosen.size<2;for(const c of checks)c.disabled=chosen.size>=3&&!c.checked}
  if(apps.length)box.append(el('p',{class:'candidate-guidance',
   text:'Comparez les spécialités, zones d’intervention et présentations déclarées. Les identités, assurances et réalisations ne sont pas vérifiées dans cette préproduction.'}));
  const rows=[];
  const pending=apps.filter(a=>a.status==='pending').length;
  const status=el('p',{class:'candidate-review-status',role:'status',tabindex:'-1'});
  const trackable=a=>Number.isInteger(a.tracking_revision)&&a.status==='pending'&&!suspended;
  const hasTracking=apps.some(trackable);
  const modes=[['pending','À décider'],['unreviewed','Examen à confirmer'],['reviewed','Examinées'],['saved','Favoris privés'],['all','Toutes']];
  let mode=hasTracking&&['saved','unreviewed'].includes(trackingMode)?trackingMode:reviewPending?'pending':'all';
  const matches=(a,key)=>key==='all'||(a.status==='pending'&&(key==='pending'||(key==='saved'?a.saved:key==='reviewed'?!!a.reviewed_at:!a.reviewed_at)));
  const filters=el('div',{class:'tracking-filters',role:'group','aria-label':'Suivi des candidatures'});
  const controls=[];
  const compareSaved=button('Comparer mes favoris',()=>{
   const saved=apps.filter(a=>matches(a,'saved'));
   if(saved.length<2||saved.length>3)return;
   mode='saved';chosen.clear();
   apps.forEach((a,i)=>{checks[i].checked=saved.includes(a);if(checks[i].checked)chosen.add(a.id)});
   applyReviewFilter();compare.click();
  },'secondary');
  const switchView=button('',()=>{mode=mode==='all'?'pending':'all';applyReviewFilter()},'outline');
  if(hasTracking){
   for(const [key,label] of modes){
    const control=button(label,()=>{mode=key;applyReviewFilter()});
    controls.push({control,key,label});filters.append(control);
   }
   box.append(filters,el('p',{class:'hint',text:'Vos favoris restent privés. Seule la confirmation de l’examen avertit le professionnel. Vous pourrez ensuite prendre votre décision.'}));
  }
  function applyReviewFilter(){
   for(const [a,item] of rows){
    item.hidden=!matches(a,mode);
    if(item.hidden&&chosen.delete(a.id))item.querySelector('.candidate-choice input').checked=false;
   }
   for(const {control,key,label} of controls){
    control.textContent=label+' ('+apps.filter(a=>matches(a,key)).length+')';
    control.setAttribute('aria-pressed',String(mode===key));
   }
   const savedCount=apps.filter(a=>matches(a,'saved')).length;
   compareSaved.hidden=savedCount<2||savedCount>3;
   const visible=apps.filter(a=>matches(a,mode)).length;
   status.textContent=mode==='pending'?(pending===0?'Toutes les candidatures ont été traitées.':
    pending===1?'1 candidature en attente de décision.':pending+' candidatures en attente de décision.'):
    mode==='all'?apps.length+' candidature'+(apps.length===1?' reçue':'s reçues')+' · '+pending+' en attente de décision.':
    visible?visible+' candidature'+(visible===1?' affichée.':'s affichées.'):'Aucune candidature dans cette vue.';
   switchView.textContent=mode==='pending'?'Voir toutes les candidatures':'Afficher uniquement les candidatures en attente';
   update();
  }
  function follow(a,item){
   const actions=el('div',{class:'tracking-actions'});
   const info=el('p',{class:'small',role:'status'});
   const refresh=button('Actualiser les candidatures',()=>projectDetail({id:projectId},{candidateId:a.id}),'link');
   refresh.hidden=true;
   const save=button('',()=>change(a.saved?'unsave':'save'));
   const confirm=button('Confirmer l’examen',()=>ask('Confirmer l’examen de cette candidature ?',
    nameOf(a)+' recevra une notification. La candidature restera en attente et la messagerie restera fermée.',
    ()=>write('review'),'Examen confirmé.',resultReady));
   function draw(){
    save.textContent=a.saved?'Retirer des favoris privés':'Ajouter aux favoris privés';
    save.setAttribute('aria-pressed',String(!!a.saved));
    confirm.hidden=!!a.reviewed_at;
    info.textContent=a.reviewed_at?'Examen confirmé le '+new Date(a.reviewed_at).toLocaleString('fr-FR'):'';
   }
   let latest;
   async function write(operation){
    try{
     latest=await api('/applications/'+a.id+'/tracking',{method:'POST',body:{operation,revision:a.tracking_revision}});
     return latest;
    }catch(error){
     if(!error.stale&&item.isConnected){info.textContent=error.message;refresh.hidden=false}
     throw error;
    }
   }
   function resultReady(){
    if(!item.isConnected||!latest)return;
    Object.assign(a,latest);draw();applyReviewFilter();
    if(item.hidden)status.focus();
    else save.focus();
   }
   async function change(operation){
    const result=await action(()=>write(operation),operation==='save'?'Favori privé enregistré.':'Favori retiré.');
    if(result)resultReady();
   }
   draw();actions.append(save,confirm,info,refresh);return actions;
  }
  if(apps.length||reviewPending)box.append(status);
  if(!hasTracking&&apps.length&&(pending<apps.length||reviewPending))box.append(switchView);
  if(apps.length>1)box.append(el('div',{class:'comparison-toolbar'},summary,compare,hasTracking?compareSaved:null));
  for(const a of apps){
    const specialties=(a.trades||[a.trade]).map(t=>trades[t]||t).filter(Boolean).join(' · ')||'Métiers à préciser';
    const zones=(a.service_zones||[a.town]).filter(Boolean).slice(0,4).join(' · ')||'Zones non renseignées';
    const item=el('article',{class:'item candidate-card',id:'candidate-'+a.id,tabindex:'-1'},
     el('div',{class:'candidate-card-intro'},
      el('div',{class:'candidate-card-avatar','aria-hidden':'true'},icon('profile')),
      el('div',{class:'candidate-card-heading'},el('h4',{text:a.professional_name}),
       a.linked_artisan_alias?el('p',{class:'small muted',text:'Profil présenté : '+a.linked_artisan_alias}):null,
       badge(a.status))),
     el('p',{class:'candidate-card-skill',text:specialties}),
     el('p',{class:'candidate-card-zones',text:'Intervention : '+zones}),
     candidateFitSummary(project,a),sampleMention(a),reviewList(a),
     el('p',{class:'candidate-verification',text:a.verification_status==='test_authorized'?'Profil autorisé pour les tests · identité et assurances non vérifiées':'Profil non certifié · vérification réelle indisponible'}),
     el('details',{class:'candidate-more'},el('summary',{text:'Voir tous les détails déclarés'}),candidateFacts(a)));
    if(trackable(a))item.append(follow(a,item));
    if(apps.length>1){const check=el('input',{type:'checkbox','aria-label':'Comparer le profil de '+a.professional_name});
      check.addEventListener('change',()=>{if(check.checked&&chosen.size<3)chosen.add(a.id);else{chosen.delete(a.id);check.checked=false}update()});checks.push(check);
      item.append(el('label',{class:'candidate-choice'},check,'Ajouter au comparatif'));
    }
    if(a.status==='pending'&&!suspended){
      const select=selectable(a)?button('Choisir ce professionnel',()=>confirmDecision(a,'accept'),'primary'):el('p',{class:'hint',text:'Cette candidature ne peut pas être sélectionnée actuellement.'});
      item.append(el('div',{class:'row'},select,button('Ne pas retenir',()=>confirmDecision(a,'reject'))));
    }
    if(a.status==='accepted'&&canOpenExchange)item.append(button('Voir l’échange',()=>go('conversations',{conversationId:a.id}),'secondary'));
    if(projectId)item.append(button('Voir sa présentation',()=>openCandidateShowcase(projectId,a)));
    rows.push([a,item]);box.append(item);
  }
  applyReviewFilter();
}
function editProject(d){
 let base=d;
 const fields={title:'Titre',town:'Commune',description:'Description',budget_min:'Budget minimum',budget_max:'Budget maximum'};
 const status=el('p',{class:'status-note',role:'status',hidden:true});
 const published=el('section',{class:'status-note',hidden:true});
 const guidance=el('p',{class:'hint'});
 const save=el('button',{class:'primary',type:'submit',text:'Enregistrer les modifications'});
 const reload=button('Charger la version actuelle',async()=>{
  if(acting||!active())return;
  await action(async()=>{
   try{
    const latest=await api('/v4/projects/'+d.id);
    if(!active())return;
    for(const key of Object.keys(fields)){
     const input=f.elements.namedItem(key);
     if((key==='town'&&latest.content_scope_locked)||input.value===String(base[key]??''))input.value=latest[key]??'';
    }
    for(const [key] of dimensionSpecs){
     const input=f.elements.namedItem(key);
     if(input.value===String(base.dimensions?.[key]??''))input.value=latest.dimensions?.[key]??'';
    }
    base=latest;
    setScope();
    published.replaceChildren(el('h4',{text:'Version actuellement publiée'}),
     ...Object.entries(fields).map(([key,label])=>el('p',{},el('strong',{text:label+' · '}),String(latest[key]??'Non renseigné'))),
     el('p',{text:'Métiers · '+tradeNames(latest)}),el('p',{text:'Dimensions · '+dimensionsText(latest.dimensions)}));
    published.hidden=false;
    reload.hidden=true;
    save.disabled=latest.content_editable===false||latest.status!=='open';
    feedback(save.disabled?'Cette annonce est désormais fermée aux modifications.':'Version actuelle chargée. Comparez-la à votre saisie avant d’enregistrer.');
    status.focus();
   }catch(e){if(active()&&!e.stale)feedback(e.message)}
  });
 });
 reload.hidden=true;
 const f=el('form',{},field(fields.title,'title','text',{value:d.title,minlength:5,maxlength:120}),
  field(fields.town,'town','text',{value:d.town,maxlength:90}),
  field(fields.description,'description','textarea',{value:d.description,minlength:20}),
  el('div',{class:'budget-fields'},amountField(fields.budget_min+' facultatif (€)','budget_min',d.budget_min),amountField(fields.budget_max+' facultatif (€)','budget_max',d.budget_max)),
  measurementsPanel(d.dimensions),guidance,status,reload,published,save);
 const inputs=[...Object.keys(fields),...dimensionSpecs.map(([key])=>key)].map(key=>f.elements.namedItem(key));
 function setScope(){
  f.elements.namedItem('town').readOnly=!!base.content_scope_locked;
  guidance.textContent=(base.content_scope_locked?'La commune et les métiers sont figés depuis la première candidature. ':'Les métiers restent identiques. ')+'Si le titre, la description, les dimensions ou le budget changent, les candidats en attente seront avertis.';
 }
 setScope();
 function feedback(text){status.textContent=text;status.hidden=!text}
 status.tabIndex=-1;
 showDialog('Modifier votre demande',f);
 const token=dialogEpoch,view=renderEpoch;
 function active(){return token===dialogEpoch&&view===renderEpoch&&$('#dialog').open}
 f.addEventListener('submit',async e=>{
  e.preventDefault();
  if(acting||save.disabled||!active())return;
  const values=formValue(f);
  const dimensions=readDimensions(f);
  const includeDimensions=Object.keys(dimensions).length>0||Object.keys(dimensionPayload(base.dimensions)).length>0;
  for(const [key] of dimensionSpecs)delete values[key];
  save.disabled=true;
  for(const input of inputs)input.readOnly=true;
  const result=await action(async()=>{
   try{
    return await api('/projects/'+d.id,{method:'PUT',body:{...values,trade:base.trade,content_version:base.content_version,
     budget_min:amountValue(values.budget_min),budget_max:amountValue(values.budget_max),...(includeDimensions?{dimensions}:{})}});
   }catch(e){
    if(active()&&!e.stale){
     feedback(e.message);
     reload.hidden=!['project_content_conflict','project_scope_locked'].includes(e.code);
     published.hidden=true;
     if(reload.hidden)status.focus();else reload.focus();
    }
    return null;
   }
  });
  if(!active())return;
  for(const input of inputs)input.readOnly=false;
  setScope();
  if(result){
   $('#dialog').close();
   const count=result.notified||0;
   msg(result.changed===false?'Aucune modification à enregistrer.':count?`Projet modifié. ${count} candidature(s) en attente avertie(s).`:'Projet modifié.','success');
   await render();
  }
  else save.disabled=!reload.hidden;
 });
}
function startWizard(d=null){clearTimeout(draftSaveTimer);currentDraft=d?structuredClone(d):{title:'',description:'',town:'Toulouse',trades:[],timing:'flexible',budget_min:null,budget_max:null,dimensions:{},version:0,photos:[]};currentDraft.dimensions=dimensionPayload(currentDraft.dimensions);wizardStep=1;draftState(currentDraft);UCPAnalytics.track('project_started',{step:1});wizard();document.title='Décrire mon projet · Un Coup de Pouce';focusPageHeading()}
function tradePicker(selected,onChange,professional=false){const wrapper=el('div'),search=el('input',{type:'search',placeholder:'Ex. fuite, électricité, toiture…','aria-label':'Rechercher un métier'}),chosen=el('div',{class:'selected-trades'}),list=el('div',{class:'category-browser'});function draw(){clear(chosen);clear(list);for(const id of selected)chosen.append(button((trades[id]||id)+' ×',()=>{selected.splice(selected.indexOf(id),1);onChange([...selected]);draw()}));const q=normalize(search.value);const filtered=catalog.filter(t=>(!professional||t.id!=='inconnu')&&normalize([t.label,t.group,...t.synonyms].join(' ')).includes(q));for(const group of [...new Set(filtered.map(t=>t.group))]){const details=el('details',{},el('summary',{text:group}));details.open=!!q;const items=el('div',{class:'category-items'});for(const t of filtered.filter(t=>t.group===group)){const input=el('input',{type:'checkbox',value:t.id,checked:selected.includes(t.id),onChange:e=>{if(e.target.checked){if(selected.length>=(professional?5:12)){e.target.checked=false;msg('Vous pouvez choisir jusqu’à '+(professional?5:12)+' métiers.','error');return}if(t.id==='inconnu')selected.splice(0);else if(selected.includes('inconnu'))selected.splice(selected.indexOf('inconnu'),1);selected.push(t.id)}else selected.splice(selected.indexOf(t.id),1);onChange([...selected]);draw();const active=[...list.querySelectorAll('input')].find(x=>x.value===t.id);if(active){active.closest('details').open=true;active.focus()}}});items.append(el('label',{},input,t.label))}details.append(items);list.append(details)}if(!filtered.length)list.append(el('p',{class:'status-note',text:professional?'Aucun métier trouvé. Essayez une spécialité ou un autre mot.':'Aucun métier trouvé. Choisissez « Je ne sais pas quel professionnel contacter ».'}))}search.addEventListener('input',draw);wrapper.append(search,chosen,list);draw();return wrapper}
function draftContent(d){return {title:d.title,description:d.description,town:d.town,trades:[...d.trades],timing:d.timing,budget_min:d.budget_min??null,budget_max:d.budget_max??null,dimensions:dimensionPayload(d.dimensions)}}
function draftFingerprint(d){return JSON.stringify(draftContent(d))}
function draftState(d){
 if(!draftSaveStates.has(d)){const initial=draftFingerprint(d);draftSaveStates.set(d,{actor:appState.user,session:appState.csrf,key:crypto.randomUUID(),lastSaved:d.id?initial:null,observed:initial,changed:false,inFlight:null,creation:null,error:null})}
 return draftSaveStates.get(d);
}
function draftActive(d,s){return currentDraft===d&&appState.user===s.actor&&appState.csrf===s.session}
function draftUnsaved(){if(!currentDraft)return false;const s=draftState(currentDraft);return acting||!!s.inFlight||(s.changed&&draftFingerprint(currentDraft)!==s.lastSaved)}
function stopDraft(){clearTimeout(draftSaveTimer);draftSaveTimer=null;currentDraft=null}
function draftSaveStatus(d){
 const s=draftState(d);if(!s.status||!draftActive(d,s))return;
 const dirty=draftFingerprint(d)!==s.lastSaved;
 s.status.textContent=s.inFlight?'Enregistrement du brouillon…':s.error?
  (s.error.status===409?'Conflit de version : aucun écrasement automatique. ': 'Enregistrement non confirmé. ')+s.error.message+' Vos saisies restent dans cette page.':
  s.changed&&dirty?'Modifications en attente d’enregistrement…':d.id?'Brouillon enregistré dans votre compte.':'Sauvegarde automatique après une pause dans votre saisie. Aucune publication automatique.';
 s.retry.hidden=!s.error;s.copy.hidden=!s.error;
}
function draftSavePanel(d){
 const s=draftState(d);s.status=el('p',{class:'draft-save-status',role:'status','aria-live':'polite'});
 s.retry=button('Réessayer l’enregistrement',()=>action(saveDraft,'Brouillon enregistré dans votre compte.'));s.copy=button('Récupérer ma saisie',()=>recoverDraft(d),'link');
 const box=el('section',{class:'status-note'},s.status,el('div',{class:'row'},s.retry,s.copy));draftSaveStatus(d);return box;
}
function queueDraftAutosave(d,edited=false){
 const s=draftState(d);if(!draftActive(d,s))return;
 const fingerprint=draftFingerprint(d);
 if(edited&&fingerprint!==s.observed){s.changed=true;s.observed=fingerprint;if(s.error?.localValidation||s.error?.status===422)s.error=null}
 clearTimeout(draftSaveTimer);draftSaveTimer=null;draftSaveStatus(d);
 if(!s.changed||fingerprint===s.lastSaved||s.error||s.inFlight||acting)return;
 draftSaveTimer=setTimeout(()=>{draftSaveTimer=null;if(!draftActive(d,s)||acting)return;
  saveDraft(false).catch(e=>{if(draftActive(d,s)){s.error=e;draftSaveStatus(d)}});
 },1200);
}
async function saveDraft(flush=true){
 const d=currentDraft;if(!d)throw staleResponse();const s=draftState(d);clearTimeout(draftSaveTimer);draftSaveTimer=null;
 if(!draftActive(d,s))throw staleResponse();
 if(s.inFlight){const result=await s.inFlight;if(!draftActive(d,s))throw staleResponse();if(draftFingerprint(d)===s.lastSaved)return result;return saveDraft(flush)}
 for(const input of document.querySelectorAll('.wizard [name=budget_min],.wizard [name=budget_max],.wizard [name=surface_m2],.wizard [name=length_m],.wizard [name=width_m],.wizard [name=height_m]'))if(!input.checkValidity()){
  const e=Object.assign(Error('Corrigez les montants du budget ou les mesures : valeurs positives, au maximum deux décimales pour les dimensions.'),{localValidation:true});s.error=e;draftSaveStatus(d);throw e;
 }
 const creating=!d.id;
 if(creating&&!s.creation)s.creation={...draftContent(d),version:d.version};
 const payload=creating?structuredClone(s.creation):{...draftContent(d),version:d.version};
 const operation=(async()=>{
  try{
   const result=await api('/v4/drafts'+(creating?'':'/'+d.id),{method:creating?'POST':'PUT',body:payload,...(creating?{idempotencyKey:s.key}:{})});
   if(!draftActive(d,s))throw staleResponse();
   d.id=result.id;d.version=result.version;
   if(result.changed_since_creation)throw Object.assign(Error('La création a été retrouvée, mais ce brouillon a été modifié ou publié depuis. Récupérez votre saisie avant de charger la version du compte.'),{status:409});
   s.lastSaved=draftFingerprint(payload);s.error=null;
   return result;
  }catch(e){if(draftActive(d,s)){s.error=e;if(creating&&e.status===422)s.creation=null}throw e}
 })();
 s.inFlight=operation;draftSaveStatus(d);
 let result;
 try{result=await operation}finally{s.inFlight=null;draftSaveStatus(d);if(draftActive(d,s))queueDraftAutosave(d)}
 if(flush&&draftActive(d,s)&&draftFingerprint(d)!==s.lastSaved)return saveDraft(true);
 return result;
}
function recoverDraft(d){
 const s=draftState(d);if(!draftActive(d,s)||s.inFlight)return;
 const text=['Titre : '+d.title,'Description : '+d.description,'Commune : '+d.town,'Métiers : '+tradeNames(d),'Début souhaité : '+(timingNames[d.timing]||d.timing),'Budget : '+budgetText(d),'Photos déjà envoyées : '+d.photos.length].join('\n\n');
 const copy=el('textarea',{readonly:'',rows:12,'aria-label':'Copie de votre saisie actuelle',value:text});
 const body=el('div',{},el('p',{text:'Copiez ce texte avant de remplacer ou quitter votre saisie. Les photos déjà envoyées restent liées au brouillon du compte.'}),copy,button('Sélectionner le texte',()=>{copy.focus();copy.select()}),el('p',{class:'hint',text:'Les actions ci-dessous remplacent ou quittent cette copie de travail sans l’envoyer au serveur.'}));
 if(d.id)body.append(button('Charger le brouillon du compte',async()=>{const token=dialogEpoch;const data=await action(()=>api('/v4/drafts'));if(!data||!draftActive(d,s)||token!==dialogEpoch||!$('#dialog').open)return;const saved=data.items.find(x=>x.id===d.id);if(!saved){msg('Ce brouillon a été supprimé ou publié. Vous pouvez toujours copier votre saisie.','error');return}$('#dialog').close();startWizard(saved)}));
 body.append(button('Revenir aux projets sans enregistrer',()=>{if(acting||!draftActive(d,s))return;stopDraft();$('#dialog').close();go('projects')}));
 showDialog('Récupérer votre saisie',body);
}
function wizard(){const n=clear($('#view')),d=currentDraft;n.append(button('← Retour à mes projets',()=>ask('Revenir à vos projets ?','Enregistrez les dernières modifications avant de quitter.',async()=>{await saveDraft();stopDraft();go('projects');return true}),'link'));n.append(button('Besoin d’aide pour mon annonce ?',openGuidedHelp,'link'));const box=el('div',{class:'wizard'});n.append(box);box.append(el('p',{class:'wizard-step-status',role:'status',text:'Étape '+wizardStep+' sur 3 · '+['Décrire les travaux','Préciser le chantier','Vérifier avant publication'][wizardStep-1]}));box.append(el('ol',{class:'steps'},...['Vos travaux','Les détails','Vérification'].map((t,i)=>el('li',{class:i+1===wizardStep?'active':'','aria-current':i+1===wizardStep?'step':'false'},el('b',{text:i+1}),t))));const names=['De quoi avez-vous besoin ?','Parlez-nous de votre projet.','Tout est prêt pour publier ?'];box.append(el('h2',{text:names[wizardStep-1]}),el('p',{class:'muted small',text:['Plusieurs métiers ? Sélectionnez tous ceux qui vous concernent.','Quelques précisions pour recevoir des candidatures adaptées.','Relisez votre demande. Vous gardez la main sur le choix du professionnel.'][wizardStep-1]}));const form=el('form');box.append(draftSavePanel(d),form);
if(wizardStep===1){form.append(field('Un titre pour votre projet','title','text',{value:d.title,placeholder:'Ex. Rénover ma salle de bains',required:false,maxlength:120}),field('Votre besoin, avec vos mots','description','textarea',{value:d.description,placeholder:'Ce que vous souhaitez faire, la pièce concernée, ce qui est déjà en place…',required:false}));const readiness=el('div',{class:'wizard-readiness',role:'status','aria-live':'polite'});const updateReadiness=()=>{const criteria=[
 ['Titre de cinq caractères minimum',d.title.trim().length>=5],
 ['Description de vingt caractères minimum',d.description.trim().length>=20],
 ['Au moins un métier ou « Je ne sais pas »',d.trades.length>0]
 ];readiness.replaceChildren(el('strong',{text:'Pour continuer'}),...criteria.map(([label,ok])=>el('p',{class:ok?'ready':'missing',text:(ok?'✓ ':'○ ')+label})))};
 const content=()=>{Object.assign(d,formValue(form));updateReadiness()};form.addEventListener('input',content);form.addEventListener('change',content);form.append(el('div',{class:'helper'},el('strong',{text:'Vous n’avez pas besoin de connaître le bon terme.'}),el('p',{text:'Recherchez un mot courant ou choisissez « Je ne sais pas ». Les suggestions restent à confirmer.'})));const suggestion=button('Me suggérer des métiers',()=>{const words=normalize(d.description+' '+d.title);const matches=catalog.filter(t=>[t.label,...t.synonyms].some(w=>w.length>3&&words.includes(normalize(w))));const b=el('div',{},el('p',{text:matches.length?'Suggestions par mots-clés : choisissez celles qui correspondent à vos travaux.':'Aucune suggestion fiable. Vous pouvez utiliser le choix « Je ne sais pas ».'}));for(const t of matches.slice(0,6))b.append(button(t.label,()=>{if(!d.trades.includes(t.id)&&d.trades.length<12){d.trades.push(t.id);queueDraftAutosave(d,true)}$('#dialog').close();wizard()}));showDialog('Pour vous aider à choisir',b)},'link');const selector=el('details',{class:'wizard-trade-picker'},el('summary',{text:'Choisir les métiers concernés'}),tradePicker([...d.trades],v=>{d.trades=v;queueDraftAutosave(d,true);updateReadiness()}));selector.open=!!d.trades.length;form.append(suggestion,selector,readiness);updateReadiness()}
if(wizardStep===2){form.append(field('Dans quelle commune ?','town','text',{value:d.town,placeholder:'Toulouse',maxlength:90}),field('Quand souhaitez-vous commencer ?','timing','select',{value:d.timing,options:{flexible:'Je suis flexible',month:'Dans le mois',quarter:'Dans les trois mois',urgent:'Dès que possible'}}),el('p',{class:'hint',text:'Indiquez seulement la commune. L’adresse précise se partage après sélection.'}));form.append(el('h3',{text:'Votre budget · facultatif'}),el('p',{class:'hint',text:'Montants indicatifs en euros entiers, sans valeur de devis. Vous pouvez laisser les deux champs vides. Aucun paiement dans UCP.'}),el('div',{class:'budget-fields'},amountField('Minimum facultatif (€)','budget_min',d.budget_min),amountField('Maximum facultatif (€)','budget_max',d.budget_max)));form.append(measurementsPanel(d.dimensions));const details=()=>{const v=formValue(form);Object.assign(d,{town:v.town,timing:v.timing,budget_min:amountValue(v.budget_min),budget_max:amountValue(v.budget_max),dimensions:readDimensions(form)})};form.addEventListener('input',details);form.addEventListener('change',details);form.append(el('h3',{text:'Des photos pour mieux comprendre'}),el('p',{class:'hint',text:'Facultatif · 5 photos maximum, 4 Mo par photo. Photos fictives uniquement. Elles seront visibles après votre sélection.'}));const upload=el('input',{type:'file',accept:'image/jpeg,image/png,image/webp','aria-label':'Ajouter une photo de test'});upload.addEventListener('change',async()=>{const file=upload.files[0];if(!file)return;if(file.size>4000000){msg('La photo dépasse 4 Mo.','error');return}const r=await action(async()=>{await saveDraft();const b64=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result.split(',')[1]);r.onerror=reject;r.readAsDataURL(file)});const p=await api('/v4/drafts/'+d.id+'/photos',{method:'POST',body:{data:b64}});d.photos.push(p.id);d.version=p.version;return p},'Photo enregistrée.');if(r)wizard()});form.append(upload,el('div',{class:'photos'},...d.photos.map(id=>el('div',{class:'photo'},el('img',{src:'/api/v4/photos/'+id,alt:'Photo de votre demande'}),button('Retirer',async()=>{const r=await action(async()=>{await saveDraft();return api('/v4/photos/'+id,{method:'DELETE'})});if(r){d.photos=d.photos.filter(x=>x!==id);d.version=r.version;wizard()}}))))) }
if(wizardStep===3){const rev=el('div',{class:'review'},el('h3',{text:d.title}),el('dl',{},el('dt',{text:'Travaux concernés'}),el('dd',{text:d.trades.map(x=>trades[x]).join(' · ')}),el('dt',{text:'Commune'}),el('dd',{text:d.town}),el('dt',{text:'Description'}),el('dd',{text:d.description}),el('dt',{text:'Début souhaité'}),el('dd',{text:timingNames[d.timing]||'Date flexible'}),el('dt',{text:'Budget indicatif'}),el('dd',{text:budgetText(d)}),el('dt',{text:'Dimensions indicatives'}),el('dd',{text:dimensionsText(d.dimensions)}),el('dt',{text:'Photos privées'}),el('dd',{text:d.photos.length+' photo(s), partagées après sélection'})));form.append(el('div',{class:'review-edit-actions'},el('p',{class:'small muted',text:'Une information à corriger ? Revenez directement à la section correspondante avant de publier.'}),button('Modifier mes travaux',()=>{wizardStep=1;wizard();focusPageHeading()},'outline'),button('Modifier les détails',()=>{wizardStep=2;wizard();focusPageHeading()},'outline')),rev,el('label',{},el('input',{type:'checkbox',required:true,name:'confirmed'}),'J’ai vérifié ma demande et elle ne contient aucune coordonnée directe.'))}
form.addEventListener('input',()=>queueDraftAutosave(d,true));form.addEventListener('change',()=>queueDraftAutosave(d,true));
const foot=el('div',{class:'wizard-footer'},button(wizardStep===1?'Enregistrer mon brouillon':'← Précédent',async()=>{if(wizardStep>1){const saved=await action(saveDraft);if(saved){wizardStep--;wizard();focusPageHeading()}return}const r=await action(saveDraft,'Brouillon enregistré dans votre compte.');if(r){stopDraft();go('projects')}},'outline'),el('button',{class:'primary',type:'submit',text:wizardStep===3?'Publier ma demande →':'Continuer →'}));form.append(foot);form.addEventListener('submit',async e=>{e.preventDefault();if(wizardStep===1&&(!d.trades.length||d.title.trim().length<5||d.description.trim().length<20)){if(!d.trades.length){const picker=form.querySelector('.wizard-trade-picker');if(picker)picker.open=true}msg('Indiquez un titre, décrivez vos travaux et sélectionnez au moins un métier (ou « Je ne sais pas »).','error');return}const r=await action(async()=>{await saveDraft();if(wizardStep===3)return await api('/v4/drafts/'+d.id+'/publish',{method:'POST',body:{version:d.version}});return true});if(r){if(wizardStep===3){UCPAnalytics.track('project_published');stopDraft();await render();msg('Votre demande est publiée dans cet environnement de test.','success')}else{wizardStep++;UCPAnalytics.track('project_step_completed',{step:wizardStep-1});wizard();focusPageHeading()}}})}
async function renderProfile(n){n.append(button('Poser une question à l’assistant',openGuidedHelp,'link'));n.append(heading('Votre savoir-faire, bien présenté.','Indiquez vos spécialités et vos communes pour recevoir les bonnes demandes.'));const {profile:p,declaration}=await api('/my-profile');const selected=p?[p.trade,...p.additional_trades]:[];const form=el('form',{},field('Votre commune principale','town','text',{value:p?.town||'Toulouse',maxlength:90}),field('Autres communes · séparées par des virgules','zones','text',{value:(p?.service_zones||[]).filter(x=>x!==p.town).join(', '),required:false,placeholder:'Blagnac, Colomiers, Balma'}),field('SIREN de test','siren','text',{value:p?.siren||'',maxlength:9,minlength:9,placeholder:'123456782'}),el('p',{class:'hint',text:'Le format du numéro est contrôlé. L’existence de l’entreprise et ses assurances ne sont pas vérifiées.'}),el('h3',{text:'Vos spécialités · 5 maximum'}),tradePicker(selected,v=>{selected.splice(0,selected.length,...v)},true),el('button',{type:'submit',class:'primary',text:'Enregistrer mon profil →'}));form.addEventListener('submit',async e=>{e.preventDefault();if(!selected.length||selected.length>5){msg('Choisissez entre un et cinq métiers.','error');return}const v=formValue(form);
 const body={trade:selected[0],additional_trades:selected.slice(1),town:v.town.trim(),siren:v.siren,service_zones:v.zones.split(',').map(s=>s.trim()).filter(Boolean)};
 const save=()=>api('/profile',{method:'POST',body});
 if(p){
  const area=z=>z.trim().toLocaleLowerCase('fr');
  const key=values=>JSON.stringify([...new Set(values)].sort());
  if(body.siren===p.siren&&body.trade===p.trade&&area(body.town)===area(p.town)
     &&key(body.additional_trades)===key(p.additional_trades||[])
     &&key([body.town,...body.service_zones].map(area))===key([p.town,...(p.service_zones||[])].map(area))){
   msg('Aucun changement. Vos accès et vos candidatures sont conservés.','success');return;
  }
  const warning='Une modification du profil impose un nouvel examen. Les candidatures en attente seront refusées. L’accès aux échanges et le siège artisan du gestionnaire seront désactivés.'
    +(body.siren!==p.siren?' Le changement de SIREN effacera la déclaration SIRET et son contrôle.':'');
  ask('Modifier votre profil professionnel ?',warning,save,'Profil enregistré. Un nouvel examen est nécessaire.');return;
 }
 const r=await action(save,'Profil enregistré. Il doit être examiné par l’administrateur.');if(r)render()});n.append(el('div',{class:'status-note',text:p?(p.approved?'Profil autorisé pour les tests. Aucune certification réelle.':'Profil en attente de revue.'):'Complétez votre profil pour participer aux tests.'}),el('section',{class:'panel'},form));if(p){declarationPanel(n,declaration);await renderShowcaseManagement(n)}}
function applicationHistory(a){
 const names={application_accepted:'Candidature sélectionnée',application_rejected:'Candidature non retenue',application_withdrawn:'Candidature retirée',project_closed:'Projet clôturé',project_cancelled:'Projet annulé',project_updated:'Annonce modifiée',project_suspended:'Projet suspendu',project_resumed:'Projet repris'};
 const steps=[];
 if(a.submitted_at)steps.push(['Candidature envoyée',a.submitted_at]);
 if(a.reviewed_at)steps.push(['Examen confirmé par le demandeur',a.reviewed_at]);
 for(const event of a.history||[])if(names[event.event])steps.push([names[event.event],event.at]);
 if(steps.length<2)return null;
 steps.sort((x,y)=>Date.parse(x[1])-Date.parse(y[1]));
 return el('details',{class:'application-history'},el('summary',{text:'Historique de la candidature'}),
  el('ol',{},...steps.map(([title,stamp])=>el('li',{},el('strong',{text:title}),
   el('time',{datetime:stamp,text:new Date(stamp).toLocaleString('fr-FR',{dateStyle:'medium',timeStyle:'short'})})))));
}

// Filter the complete authorized list before mounting at most 20 entries.
function listWindow(container,label,summary){
 const size=20;
 const nav=el('nav',{class:'row','aria-label':label});
 summary.tabIndex=-1;
 container.append(nav);
 return (rows,offset,draw)=>{
  const page=Math.min(Math.max(0,Math.floor(offset/size)),Math.max(0,Math.ceil(rows.length/size)-1));
  const start=page*size;
  clear(nav);nav.hidden=rows.length<=size;
  if(!nav.hidden){
   const move=delta=>{draw(start+delta*size);summary.focus()};
   const back=button('Précédent',()=>move(-1)),next=button('Suivant',()=>move(1));
   back.disabled=page===0;next.disabled=start+size>=rows.length;
   nav.append(back,el('span',{class:'small',text:'Page '+(page+1)+' sur '+Math.ceil(rows.length/size)}),next);
   summary.textContent+=' Résultats '+(start+1)+' à '+Math.min(rows.length,start+size)+'.';
  }
  return rows.slice(start,start+size);
 };
}
async function renderApplications(n,{applicationId,memberId,fromNotice,applicationFilters}={}){
 const epoch=renderEpoch;
 n.append(heading('Vos candidatures.','Suivez vos réponses et les possibilités d’échange pour chaque projet.'));
 const items=(await api('/my-applications')).items;
 if(epoch!==renderEpoch)return;
 if(applicationId&&!items.some(a=>a.id===applicationId))n.append(el('p',{class:'status-note',role:'status',text:'Cette candidature ne figure plus dans votre suivi.'}));
 if(memberId&&!items.some(a=>a.linked_profile_id===memberId)){n.append(empty('Aucune candidature pour ce profil.','Vous pouvez retrouver les profils depuis votre espace entreprise.','Voir mon entreprise',()=>go('enterprise')));return}
 if(!items.length){n.append(empty('Tout commence par un projet.','Parcourez les demandes qui correspondent à vos métiers.','Trouver un projet',()=>go('projects')));return}
 const memberOptions=new Map();
 for(const item of items){
  if(item.linked_profile_id)memberOptions.set(String(item.linked_profile_id),(item.linked_artisan_alias||'Artisan')+' · profil n°'+item.linked_profile_id);
 }
 const member=field('Profil de candidature','application_member','select',{required:false,options:{all:'Tous les profils',individual:'Profil individuel',...Object.fromEntries(memberOptions)}});
 const memberSelect=member.querySelector('select');
 const requestedMember=applicationFilters?.member??String(memberId||'all');
 memberSelect.value=requestedMember==='individual'||memberOptions.has(requestedMember)?requestedMember:'all';
 const filter=field('Afficher les candidatures','application_status','select',{required:false,options:{all:'Toutes',pending:'En attente',reviewed:'En attente · examen confirmé',unreviewed:'En attente · sans confirmation',accepted:'Sélectionnées · projet non clôturé',chat_ready:'Sélectionnées · messagerie accessible',chat_blocked:'Sélectionnées · messagerie indisponible',rejected:'Non retenues',withdrawn:'Retirées',closed:'Projets terminés',cancelled:'Projets annulés',suspended:'Projets suspendus'}});
 const selectedFilter=['pending','accepted','closed'].includes(appState.applicationFilter)?appState.applicationFilter:'all';
 const statusSelect=filter.querySelector('select');
 statusSelect.value=[...statusSelect.options].some(o=>o.value===applicationFilters?.status)?applicationFilters.status:selectedFilter;
 const quick=el('section',{class:'stat-grid application-quick-filters',role:'group','aria-label':'Afficher les candidatures par statut'});
 const quickControls=[];
 const statFilters={
  all:()=>true,pending:a=>a.status==='pending'&&a.project_status!=='closed',
  accepted:a=>a.status==='accepted'&&a.project_status!=='closed',closed:a=>a.project_status==='closed'
 };
 for(const [status,label] of [['all','Toutes les candidatures'],['pending','En attente'],['accepted','Sélectionnées'],['closed','Projets terminés']]){
  const control=el('button',{class:'stat application-filter-card',type:'button','aria-pressed':'false',
   onClick:()=>{filter.querySelector('select').value=status;draw();}},
   el('strong'),el('span',{text:label}));
  quickControls.push([status,control]);quick.append(control);
 }
 const search=field('Rechercher dans mes candidatures','application_search','search',{required:false,placeholder:'Chantier, ville, métier ou artisan'});
 const input=search.querySelector('input');
 input.value=applicationFilters?.query||'';
 const result=el('p',{class:'hint'});
 const list=el('div');
 const reset=button('Effacer les filtres',()=>{
  input.value='';filter.querySelector('select').value='all';memberSelect.value='all';draw();input.focus();
 },'outline');
 n.append(quick,el('div',{class:'row'},search,filter,memberOptions.size?member:null,reset),el('div',{'aria-live':'polite','aria-atomic':'false','aria-relevant':'text'},result,list));
 const pageItems=listWindow(n,'Pages des candidatures',result);
 const explanations={not_selected:'La messagerie s’ouvre après sélection et selon les droits de test actifs.',closed:'Projet clôturé : les échanges sont fermés.',project_suspended:'Le demandeur a suspendu le projet. Les échanges sont interrompus jusqu’à sa reprise.',unavailable:'L’accès aux échanges est actuellement suspendu. Consultez votre profil ou contactez l’assistance.',linked_inactive:'Le profil lié est inactif. Consultez Mon entreprise.',test_access_required:'Candidature sélectionnée. L’accès messagerie de test doit être activé par l’administrateur.',available:'Vous pouvez échanger avec le demandeur.'};
 function draw(offset=0){
  if(!Number.isInteger(offset))offset=0;
  clear(list);const value=filter.querySelector('select').value;
  const profileItems=items.filter(a=>memberSelect.value==='all'||(a.linked_profile_id?String(a.linked_profile_id):'individual')===memberSelect.value);
  for(const [status,control] of quickControls){
   control.setAttribute('aria-pressed',String(status===value));
   control.querySelector('strong').textContent=profileItems.filter(statFilters[status]).length;
  }
  const terms=normalize(input.value.trim()).split(/\s+/).filter(Boolean);
  const byStatus=profileItems.filter(a=>value==='all'||(a.status==='pending'&&a.project_status!=='closed'&&((value==='reviewed'&&a.reviewed_at)||(value==='unreviewed'&&!a.reviewed_at)))||(value==='closed'&&a.project_status==='closed')||
   (applicationChatStatus(a)===value)||(value==='cancelled'&&a.project_cancelled)||(value==='suspended'&&a.project_suspended)||(a.status===value&&(!['pending','accepted'].includes(value)||a.project_status!=='closed')));
  const visible=byStatus.filter(a=>{
   const description=normalize([a.title,a.town,trades[a.trade]||a.trade,a.linked_artisan_alias].filter(Boolean).join(' '));
   return terms.every(term=>description.includes(term));
  });
  reset.disabled=!input.value&&value==='all'&&memberSelect.value==='all';
  result.textContent=visible.length===0?'Aucune candidature pour ce filtre.':visible.length===1?'1 candidature affichée.':visible.length+' candidatures trouvées.';

  if(offset===-1)offset=visible.findIndex(a=>a.id===applicationId);
  for(const a of pageItems(visible,offset,draw)){
   const state=a.conversation_state||(a.status==='accepted'?'unavailable':'not_selected');
   const card=panel(a.title);
   card.id='application-'+a.id;card.tabIndex=-1;
   if(a.id===applicationId)card.append(el('span',{class:'chip violet',text:fromNotice?'Candidature liée à la notification':'Votre candidature pour ce chantier'}));
   card.append(el('p',{class:'muted',text:(trades[a.trade]||a.trade)+' · '+a.town}));
   if(!a.project_cancelled||a.status!=='rejected')card.append(badge(a.status));
   if(a.project_status==='closed')card.append(el('span',{class:'chip',text:a.project_cancelled?'Projet annulé':'Projet clôturé'}));
   if(a.project_suspended)card.append(el('span',{class:'chip amber',text:'Projet suspendu'}));
   if(a.project_paused&&!a.project_suspended&&a.project_status==='open')card.append(el('p',{class:'status-note',text:'Le demandeur a mis les nouvelles candidatures en pause. Votre candidature est conservée ; vous pouvez encore la retirer si elle est en attente.'}));
   if(a.linked_artisan_alias)card.append(el('p',{class:'small',text:'Candidature pour le profil lié « '+a.linked_artisan_alias+' »'}));
   if(a.status==='pending')card.append(el('p',{class:'tracking-state',text:a.reviewed_at?'Le demandeur a confirmé l’examen. Sa décision reste en attente.':'Examen non confirmé. Le demandeur peut déjà avoir consulté votre candidature.'}));
   const timeline=applicationHistory(a);
   if(timeline){timeline.open=!!fromNotice&&a.id===applicationId;card.append(timeline)}
   else if(a.submitted_at)card.append(el('p',{class:'small muted',text:'Envoyée le '+new Date(a.submitted_at).toLocaleString('fr-FR')}));
   if(a.status==='pending'||a.status==='accepted'||state==='closed')card.append(el('p',{class:'hint',text:a.project_cancelled?'Projet annulé par le demandeur. Les échanges sont fermés.':explanations[state]||explanations.unavailable}));
   const currentFilters=()=>({member:memberSelect.value,status:statusSelect.value,query:input.value});
   if(a.viewable_project_id)card.append(button('Relire l’annonce',()=>projectDetail({id:a.viewable_project_id},{
    applicationFilters:currentFilters()
   }),'outline'));
   if(a.status==='pending')card.append(button('Retirer ma candidature',()=>{
    const filters=currentFilters();
    const reload=()=>go('applications',{applicationId:a.id,applicationFilters:filters});
    const notice=el('p',{role:'alert',class:'status-note',hidden:true});
    const refresh=button('Actualiser le suivi',()=>{if(!acting){$('#dialog').close();reload()}});
    refresh.hidden=true;
    ask('Retirer votre candidature pour « '+a.title+' » ?',
     (a.linked_artisan_alias?'Profil concerné : '+a.linked_artisan_alias+'. ':'')+
     'Le demandeur sera informé. Vous pourrez retrouver la candidature dans « Retirées ». Vous ne pourrez plus candidater à ce chantier.',
     async()=>{
      try{return await api('/applications/'+a.id+'/withdraw',{method:'POST'})}
      catch(error){
       if(notice.isConnected&&!error.stale){
        notice.textContent=error.message;notice.hidden=false;refresh.hidden=false;
        if([403,404,409].includes(error.status))$('#dialog-content .primary').disabled=true;
       }
       throw error;
      }
     },'Candidature retirée.',reload);
    $('#dialog-content').append(notice,refresh);
   }));

   if(a.status==='accepted'&&state==='test_access_required')card.append(button('Gérer mon abonnement',()=>go('subscription')));
   if(a.status==='accepted'&&state==='linked_inactive')card.append(button('Voir le profil dans Mon entreprise',()=>go('enterprise'),'link'));
   if(a.status==='accepted'&&['test_access_required','unavailable'].includes(state))card.append(button('Contacter l’assistance',()=>go('support'),'link'));
   if(a.status==='accepted'&&state==='project_suspended')card.append(button('Signaler cet échange',()=>report('conversation',a.id),'link'));
   if(a.status==='accepted'&&['available','linked_inactive','test_access_required'].includes(state))card.append(button(state==='available'?'Ouvrir mes messages':'Consulter l’état de mes échanges',()=>go('conversations',{conversationId:a.id,returnApplicationId:a.id,applicationFilters:currentFilters()}),'secondary'));
   list.append(card);
  }
 }
 memberSelect.addEventListener('change',draw);input.addEventListener('input',draw);
 filter.querySelector('select').addEventListener('change',draw);draw(-1);
}
async function renderConversations(n,{conversationId,returnApplicationId,applicationFilters}={}){
 if(appState.user.role==='professional'&&returnApplicationId&&returnApplicationId===conversationId){
  n.append(button('← Revenir à mes candidatures',()=>go('applications',{applicationId:returnApplicationId,applicationFilters}),'link'));
 }
 const epoch=renderEpoch;
 n.append(heading('Vos échanges, au même endroit.','Les conversations sont privées et liées à une candidature sélectionnée. Le serveur vérifie les droits à chaque ouverture et à chaque envoi.'));
 let items=(await api('/conversations',{threadAlerts:true})).items;
 if(epoch!==renderEpoch)return;
 // Match only conversations listed for the current account, even when a notice carries an older ID.
 const requested=items.find(a=>a.application_id===conversationId);
 if(conversationId&&!requested)n.append(el('p',{class:'status-note',role:'status',text:'Cet échange n’est plus accessible depuis votre compte.'}));
 const filter=el('input',{type:'search',placeholder:'Rechercher un projet ou un interlocuteur…','aria-label':'Rechercher dans mes conversations',maxlength:120});
 const list=el('div',{class:'conversation-list-items',role:'group','aria-label':'Sélectionner une conversation'});
 const count=el('p',{class:'small muted conversation-count',role:'status','aria-live':'polite'});
 let onlyAlerts=false,offsetNow=0;
 const toggleAlerts=button('Avec alertes non lues',()=>{
  onlyAlerts=!onlyAlerts;
  toggleAlerts.setAttribute('aria-pressed',String(onlyAlerts));
  toggleAlerts.textContent=onlyAlerts?'Afficher tous les échanges':'Avec alertes non lues';
  draw();
 },'outline');
 toggleAlerts.setAttribute('aria-pressed','false');
 const syncStatus=el('p',{class:'small muted',role:'status',hidden:true});
 const reload=button('Actualiser les échanges',()=>sync(true),'link');
 const sidebar=el('aside',{class:'conversation-list'},el('label',{class:'conversation-search-label'},'Mes conversations',filter),toggleAlerts,reload,count,syncStatus,list,
  el('p',{class:'hint',text:'Les alertes sont personnelles. Aucun accusé de lecture n’est envoyé à votre interlocuteur.'}));
 const chat=el('section',{class:'chat','aria-label':'Conversation choisie'},el('p',{text:'Choisissez un échange pour retrouver les messages.'}));
 n.append(el('div',{class:'messages'},sidebar,chat));
 let selected=null,revision=0;
 const buttons=new Map(),drafts=new Map();
 function returnToThreads(){
  if(epoch!==renderEpoch)return;
  // A new filter or page can hide the active thread. Preserve that choice.
  (buttons.get(selected)||filter).focus();
 }
 function select(a){
  if(acting&&selected!==null)return;
  if(selected!==a.application_id){
   selected=a.application_id;
   for(const [id,control] of buttons)control.setAttribute('aria-pressed',String(id===selected));
   openChat(chat,a,drafts,returnToThreads,value=>{
    if(epoch!==renderEpoch||selected!==a.application_id)return;
    const current=items.find(item=>item.application_id===selected);
    if(!current||current.unread_alerts===value)return;
    revision++;
    current.unread_alerts=value;
    const focused=[...buttons].find(([,node])=>node===document.activeElement);
    draw(offsetNow);
    if(focused)(buttons.get(focused[0])||filter).focus();
   });
  }
  if(chat.isConnected)chat.querySelector('h3').focus();
 }
 const pageThreads=listWindow(sidebar,'Pages des conversations',count);
 function draw(offset=0){
  if(!Number.isInteger(offset))offset=0;
  const q=normalize(filter.value.trim());
  offsetNow=offset;
  const matches=items.filter(a=>(!onlyAlerts||a.unread_alerts>0)&&normalize([a.title,a.peer,a.linked_artisan_alias].filter(Boolean).join(' ')).includes(q));
  clear(list);buttons.clear();
  count.textContent=matches.length+(matches.length===1?' conversation sur ':' conversations sur ')+items.length;
  for(const a of pageThreads(matches,offset,draw)){
   const control=button(a.title+' · '+a.peer,()=>select(a),'conversation-choice');
   control.setAttribute('aria-pressed',String(a.application_id===selected));
   control.setAttribute('aria-label','Ouvrir la conversation du projet '+a.title+' avec '+a.peer);
   if(a.linked_artisan_alias){
    const profile='Profil retenu : '+a.linked_artisan_alias;
    control.append(el('small',{text:' · '+profile}));
    control.setAttribute('aria-label',control.getAttribute('aria-label')+' · '+profile);
   }
   const lock=a.linked_profile_id&&!a.linked_active?'Profil artisan inactif':
    a.subscription_active!=null&&!a.subscription_active?'Accès de test inactif':'';
   if(!lock&&a.unread_alerts>0){
    const label=a.unread_alerts===1?'1 alerte non lue':a.unread_alerts+' alertes non lues';
    control.append(el('span',{class:'chip violet',text:label}));
    control.setAttribute('aria-label',control.getAttribute('aria-label')+' · '+label);
   }
   if(!lock&&a.last_message_at){
    const stamp=new Date(a.last_message_at);
    if(!Number.isNaN(stamp.getTime())){
     const label='Dernier message le '+stamp.toLocaleString('fr-FR',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'});
     control.append(el('small',{text:' · '+label}));
     control.setAttribute('aria-label',control.getAttribute('aria-label')+' · '+label);
    }
   }
   if(lock){
    control.append(el('small',{text:' · '+lock}));
    control.setAttribute('aria-label',control.getAttribute('aria-label')+' · '+lock);
   }
   buttons.set(a.application_id,control);list.append(control);
  }
  if(!items.length)list.append(empty('Pas encore de conversation.','La messagerie devient disponible après sélection et activation des droits de test du professionnel.'));
  else if(!matches.length)list.append(el('p',{class:'hint',text:onlyAlerts?'Aucune alerte non lue pour ces échanges.':'Aucune conversation ne correspond à cette recherche.'}));
 }
 const owner=appState.user,session=appState.csrf;
 let syncing=false;
 const live=()=>epoch===renderEpoch&&owner===appState.user&&session===appState.csrf;
 async function sync(manual=false){
  if(!live()||syncing||(!manual&&document.hidden))return;
  if(navigator.onLine===false){
   syncStatus.hidden=false;syncStatus.textContent='Hors connexion. Les échanges seront actualisés au retour du réseau.';return;
  }
  syncing=true;reload.disabled=true;
  const started=revision;
  try{
   const data=await api('/conversations',{threadAlerts:true});
   if(!live())return;
   if(!Array.isArray(data.items))throw Error();
   const fresh=data.items;
   // An open thread can have received a newer count while the list was in flight.
   const active=fresh.find(item=>item.application_id===selected);
   if(active&&started!==revision){
    const previous=items.find(item=>item.application_id===selected);
    if(previous)active.unread_alerts=previous.unread_alerts;
   }
   if(selected!==null&&(!active||active.subscription_active===0||active.linked_profile_id&&!active.linked_active)){
    ++chatEpoch;clearInterval(chatTimer);chatTimer=null;
    selected=null;chat.refreshThread=null;
    clear(chat).append(el('p',{class:'status-note',role:'status',text:'Cet échange n’est plus disponible. Choisissez une autre conversation.'}));
   }
   if(JSON.stringify(items)!==JSON.stringify(fresh)){
    const focus=[...buttons].find(([,node])=>node===document.activeElement);
    const pageFocus=sidebar.querySelector('nav')?.contains(document.activeElement);
    items=fresh;
    draw(offsetNow);
    if(focus)(buttons.get(focus[0])||filter).focus();
    else if(pageFocus)count.focus();
   }
   syncStatus.hidden=!manual;
   syncStatus.textContent=manual?'Liste des échanges actualisée.':'';
   if(manual)chat.refreshThread?.();
  }catch(error){
   if(!live()||error.stale)return;
   syncStatus.hidden=false;
   syncStatus.textContent='Actualisation impossible. La liste précédente reste affichée. Réessayez.';
  }finally{syncing=false;reload.disabled=false}
 }
 function resume(){
  if(!live()||document.hidden||navigator.onLine===false)return;
  sync();chat.refreshThread?.();
 }
 const timer=setInterval(()=>sync(),30000);
 document.addEventListener('visibilitychange',resume);
 window.addEventListener('online',resume);
 stopInboxSync=()=>{
  clearInterval(timer);
  document.removeEventListener('visibilitychange',resume);
  window.removeEventListener('online',resume);
 };
 filter.addEventListener('input',draw);draw(requested?items.indexOf(requested):0);
 if(requested)select(requested);
}
function privatePhotoControl(message,path,moderation=false){
 if(!message.photo_state)return null;
 if(message.photo_state==='hidden')return el('p',{class:'small',text:'Photo masquée par la modération.'});
 const box=el('div',{class:'chat-photo','data-chat-photo':message.id});
 const content=el('div',{'aria-live':'polite'});
 let sequence=0;
 const label=moderation?'Examiner la photo signalée':'Afficher la photo';
 const toggle=button(label,async()=>{
  const token=++sequence;
  if(content.children.length){
   clear(content);toggle.textContent=label;toggle.setAttribute('aria-expanded','false');return;
  }
  toggle.textContent='Fermer la photo';toggle.setAttribute('aria-expanded','true');
  content.append(el('span',{text:'Chargement…'}));
  try{
   const data=await api(path+'/'+message.id+'/photo',{method:'POST'});
   if(token!==sequence||!box.isConnected||(moderation&&!$('#dialog').open))return;
   const picture=el('img',{alt:'Photo jointe au message '+message.id,src:'data:image/jpeg;base64,'+data.image});
   clear(content).append(picture);
   if(moderation)content.append(button('Masquer pour les deux participants',()=>adminDecision('Masquer la photo du message #'+message.id,path+'/'+message.id+'/hide',true,'Motif interne · le texte restera visible et le signalement restera ouvert.')));
   else content.append(button('Signaler cette photo',()=>report('message',message.id),'link'));
  }catch(error){
   if(token!==sequence||error.stale||!box.isConnected)return;
   clear(content).append(el('p',{role:'alert',text:error.message}));
  }
 },'outline');
 toggle.setAttribute('aria-expanded','false');
 box.hidePhoto=()=>{++sequence;clear(box).append(el('p',{class:'small',text:'Photo masquée par la modération.'}))};
 box.append(toggle,content);
 return box;
}

async function openChat(n,a,drafts=new Map(),returnToThreads=null,onAlerts=null){
  const epoch=++chatEpoch;clearInterval(chatTimer);chatTimer=null;clear(n);
  const actor=appState.user,session=appState.csrf;
  const valid=()=>epoch===chatEpoch&&actor===appState.user&&session===appState.csrf;
  n.append(el('h3',{tabindex:'-1',text:a.peer}),el('p',{class:'small muted',text:a.title}));
  if(a.linked_artisan_alias)n.append(el('p',{class:'small',text:'Profil retenu : '+a.linked_artisan_alias}));
  const reply=button('Écrire un message',()=>{
   if(valid()&&!blocked&&!sending)textarea.focus();
  },'secondary');
  reply.disabled=true;
  const shortcuts=el('div',{class:'thread-shortcuts',role:'group','aria-label':'Navigation dans l’échange'},
   returnToThreads?button('Retour aux échanges',returnToThreads,'outline'):null,reply);
  n.append(shortcuts);
  let snapshot=null,marking=false,alertRevision=0;
  const noticeStatus=el('span',{class:'small',role:'status'});
  const markAlerts=button('Marquer les alertes comme lues',async()=>{
   if(!valid()||blocked||marking||acting||!snapshot?.through_id)return;
   const through=snapshot.through_id;
   marking=true;markAlerts.disabled=true;alertRevision++;
   try{
    const result=await action(()=>api('/conversations/'+a.application_id+'/notifications/read?through_id='+through,{method:'POST'}));
    if(!valid()||!result)return;
    if(!blocked)showAlerts(result.alerts);
    foregroundNotices.badge(result.unread);
    noticeStatus.textContent=result.alerts.count?'De nouvelles alertes restent à lire.':'Alertes de cet échange lues.';
    if(markAlerts.hidden)reply.focus();
   }finally{
    marking=false;alertRevision++;
    markAlerts.disabled=blocked;
   }
  },'outline');
  markAlerts.hidden=true;
  n.append(el('div',{class:'row'},markAlerts,noticeStatus));
  function showAlerts(data){
   if(!data||!Number.isSafeInteger(data.count)||data.count<0)return;
   snapshot=data;
   markAlerts.hidden=!data.count||!Number.isSafeInteger(data.through_id);
   markAlerts.disabled=blocked||marking;
   if(!markAlerts.hidden){
    markAlerts.textContent=data.count===1?'Marquer 1 alerte comme lue':'Marquer '+data.count+' alertes comme lues';
    noticeStatus.textContent='';
   }
   onAlerts?.(data.count);
  }
  if(Number.isSafeInteger(a.project_id)&&a.project_id>0){
   const openBrief=async()=>{
    const content=el('div',{},el('p',{role:'status',text:'Chargement du chantier…'}));
    showDialog('Fiche du chantier',content);
    const current=()=>valid()&&content.isConnected&&$('#dialog').open;
    try{
     const d=await api('/v4/projects/'+a.project_id);
     if(!current())return;
     clear(content).append(el('h4',{text:d.title}),el('p',{text:d.town+' · '+tradeNames(d)}),projectBadge(d),projectBrief(d));
    }catch(error){
     if(!current())return;
     clear(content).append(el('p',{role:'status',text:error.message}));
     if(![401,403,404].includes(error.status))content.append(button('Réessayer',openBrief));
    }
   };
   n.append(button('Consulter le chantier',openBrief,'outline'));
  }
  let closeSearch=null;
  function searchHistory(){
   const query=field('Mot ou expression','message_search','search',{maxlength:120});
   const input=query.querySelector('input');
   const form=el('form',{},query,el('button',{type:'submit',class:'primary',text:'Rechercher'}));
   const summary=el('p',{role:'status'}),results=el('div',{class:'message-search-results'});
   const more=button('Résultats plus anciens',()=>search(term,cursor));
   const retrySearch=button('Réessayer la recherche',()=>search(term,cursor));
   more.hidden=retrySearch.hidden=true;
   const reset=button('Effacer la recherche',()=>{input.value='';invalidate();input.focus()});
   form.append(reset);
   const jumpLabel=el('label',{},el('span',{text:'Aller au message'}));
   const picker=el('select',{},el('option',{value:'',text:'Choisir un résultat'}));
   jumpLabel.append(picker);jumpLabel.hidden=true;
   picker.addEventListener('change',()=>{
    if(!picker.value)return;
    const target=results.children[Number(picker.value)-1];
    picker.value='';
    target?.focus();
   });
   function invalidate(){
    turn++;term='';cursor=null;total=0;
    clear(results);picker.length=1;
    more.hidden=retrySearch.hidden=jumpLabel.hidden=true;
    summary.textContent='';
   }
   input.addEventListener('input',invalidate);
   function highlighted(body,value){
    const paragraph=el('p',{class:'case-text'});
    const pattern=new RegExp(value.replace(/[.*+?^\x24{}()|[\]\\]/g,'\\$&'),'giu');
    let offset=0;
    for(const match of body.matchAll(pattern)){
     paragraph.append(body.slice(offset,match.index),el('mark',{text:match[0]}));
     offset=match.index+match[0].length;
    }
    paragraph.append(body.slice(offset));
    return paragraph;
   }
   const content=el('div',{},form,summary,jumpLabel,results,more,retrySearch);
   showDialog('Rechercher dans cet échange',content);
   const dialog=$('#dialog');
   closeSearch=()=>{if(content.isConnected&&dialog.open){dialog.close();clear(content)}};
   let turn=0,term='',cursor=null,total=0;
   async function search(value,before){
    const token=++turn;
    term=value;cursor=before;more.hidden=retrySearch.hidden=true;
    if(!before){clear(results);total=0;picker.length=1;jumpLabel.hidden=true}
    summary.textContent='Recherche en cours…';
    const current=()=>valid()&&dialog.open&&content.isConnected&&turn===token;
    try{
     const page=await api('/conversations/'+a.application_id+'/messages/search',{method:'POST',body:{text:value,before_id:before}});
     if(!current())return;
     for(const message of page.items){
      const sender=message.sender_id===actor.id?'Vous':a.peer;
      const date=new Date(message.created_at).toLocaleString('fr-FR');
      const label=(++total)+' · '+sender+' · '+date;
      picker.append(el('option',{value:String(total),text:label}));
      results.append(el('article',{class:'item',tabindex:'-1','aria-label':label},
       el('strong',{text:sender}),highlighted(message.body,value),privatePhotoControl(message,'/conversations/'+a.application_id+'/messages'),
       el('small',{text:date}),button('Retour aux résultats',()=>jumpLabel.hidden?input.focus():picker.focus())));
     }
     jumpLabel.hidden=total<2;cursor=page.next_before_id;more.hidden=!cursor;
     summary.textContent=total?total+' message'+(total>1?'s affichés':' affiché')+' · du plus récent au plus ancien.':'Aucun message trouvé dans cet échange.';
    }catch(error){
     if(!current())return;
     summary.textContent=error.message;
     if([401,403,404].includes(error.status)){invalidate();summary.textContent=error.message;return}
     retrySearch.hidden=false;
    }
   }
   form.addEventListener('submit',e=>{e.preventDefault();if(input.value.trim())search(input.value.trim(),null)});
  }
  async function gallery(){
   const content=el('div',{},el('p',{role:'status',text:'Chargement des photos…'}));
   const dialog=$('#dialog');
   showDialog('Photos de l’échange',content);
   closeSearch=()=>{if(content.isConnected&&dialog.open){dialog.close();clear(content)}};
   dialog.addEventListener('close',()=>clear(content),{once:true});
   const path='/conversations/'+a.application_id;
   const current=()=>valid()&&dialog.open&&content.isConnected;
   try{
    const page=await api(path+'/photos');
    if(!current())return;
    clear(content);
    if(!page.items.length)content.append(el('p',{text:'Aucune photo disponible dans cet échange.'}));
    for(const m of page.items)content.append(el('article',{class:'item'},
     el('strong',{text:(m.sender_id===actor.id?'Vous':a.peer)+' · '+new Date(m.created_at).toLocaleString('fr-FR')}),
     el('p',{class:'case-text',text:m.body}),privatePhotoControl(m,path+'/messages')));
   }catch(error){
    if(current()&&!error.stale)clear(content).append(el('p',{role:'alert',text:error.message}));
   }
  }
  n.append(button('Rechercher dans cet échange',searchHistory,'outline'),button('Photos de l’échange',gallery));
  const log=el('div',{class:'chat-log','aria-live':'polite','aria-label':'Messages'});
  const input=field('Votre message','body','textarea',{maxlength:2000});
  const textarea=input.querySelector('textarea');
  const send=el('button',{type:'submit',class:'primary',text:'Envoyer le message →',disabled:true});
  const help=el('p',{class:'hint',text:'Votre message est privé. L’envoi ne sera pas relancé automatiquement si la connexion échoue.'});
  const sendStatus=el('p',{class:'chat-send-status small',role:'status','aria-live':'polite'});
  const picker=el('input',{type:'file',accept:'image/jpeg,image/png','aria-label':'Joindre une photo',hidden:true});
  const attach=button('Joindre une photo',()=>picker.click());
  const remove=button('Retirer la photo',()=>{selectPhoto(null);picker.value=''},'link');
  const preview=el('div',{class:'chat-preview'});
  const attachments=el('div',{class:'chat-attachments'},picker,attach,remove,preview,
   el('p',{class:'hint',text:'Photo fictive uniquement · JPEG ou PNG · 3 Mo et 12 mégapixels maximum. Ajoutez un message pour décrire la photo. Limite de 20 photos par personne dans cet échange.'}));
  let photo=null,photoType='image/jpeg',reading=false,generation=0;
  function paintPhoto(){
   clear(preview);remove.hidden=!photo&&!reading;
   if(photo)preview.append(el('img',{src:'data:'+photoType+';base64,'+photo,alt:'Photo à envoyer'}));
   attach.textContent=photo?'Remplacer la photo':'Joindre une photo';
  }
  function selectPhoto(value){
   ++generation;reading=false;photo=value;pending=null;sendStatus.textContent='';
   paintPhoto();remember();updateSend();
  }
  picker.addEventListener('change',()=>{
   const file=picker.files[0];if(!file||sending||blocked)return;
   picker.value='';selectPhoto(null);
   if(file.size>3000000||!file.size||!['image/jpeg','image/png'].includes(file.type)){
    sendStatus.textContent='Choisissez un JPEG ou un PNG de 3 Mo maximum.';return;
   }
   photoType=file.type;
   const turn=++generation;
   const reader=new FileReader();
   reading=true;sendStatus.textContent='Lecture de la photo…';paintPhoto();updateSend();
   reader.onload=()=>{if(valid()&&turn===generation)selectPhoto(reader.result.split(',')[1])};
   reader.onerror=()=>{if(valid()&&turn===generation){reading=false;sendStatus.textContent='Lecture impossible.';paintPhoto();updateSend()}};
   reader.readAsDataURL(file);
  });
  const form=el('form',{class:'chat-compose'},input,attachments,help,sendStatus,send);
  const status=el('p',{class:'status-note chat-status',role:'status',hidden:true});
  const retry=button('Réessayer de charger les messages',()=>refresh());retry.hidden=true;
  const older=button('Afficher les messages précédents',()=>refresh(true));older.hidden=true;
  const newer=button('Afficher les messages suivants',()=>refresh());newer.hidden=true;
  const jump=button('Aller aux nouveaux messages',()=>{
   log.scrollTop=log.scrollHeight;
   jump.hidden=true;log.focus();
  });
  jump.hidden=true;log.tabIndex=0;
  const nearBottom=()=>log.scrollHeight-log.scrollTop-log.clientHeight<48;
  log.addEventListener('scroll',()=>{if(nearBottom())jump.hidden=true});
  n.append(older,log,jump,newer,status,retry,form,el('div',{class:'chat-help-actions'},
   returnToThreads?button('Retour aux échanges',returnToThreads,'link'):null,
   button('Signaler cette conversation',()=>report('conversation',a.application_id),'link'),
   button('Contacter l’assistance',()=>go('support'),'link')));
  const draft=drafts.get(a.application_id);
  textarea.value=draft?.text||'';
  if(draft)sendStatus.textContent='Brouillon retrouvé dans cette conversation.';
  let pending=draft?.pending||null,busy=false,blocked=true,timer=null,sending=false;
  photo=draft?.photo||null;photoType=draft?.photoType||'image/jpeg';paintPhoto();attach.disabled=true;
  let before=null,latest=null,refreshAfterSend=false;
  function remember(){
   if(textarea.value||photo)drafts.set(a.application_id,{text:textarea.value,pending,photo,photoType});
   else drafts.delete(a.application_id);
  }
  function updateSend(){
   if(!valid())return;
   const text=textarea.value.trim();
   reply.disabled=blocked||sending;
   attach.disabled=blocked||sending||reading;remove.disabled=sending;
   send.disabled=blocked||sending||reading||acting||text.length===0||textarea.value.length>2000;
   send.textContent=pending&&pending.body===text?'Réessayer l’envoi →':'Envoyer le message →';
  }
  textarea.addEventListener('input',()=>{
   if(pending&&pending.body!==textarea.value.trim()){pending=null;sendStatus.textContent=''}
   remember();updateSend();
  });
  function stop(){if(timer)clearInterval(timer);if(chatTimer===timer)chatTimer=null;timer=null}
  function poll(){if(!timer&&valid()){timer=setInterval(()=>{if(!valid()||!document.contains(n))stop();else if(!document.hidden)refresh()},7000);chatTimer=timer}}
  function bubble(x){
   return el('div',{class:'bubble '+(x.sender_id===actor.id?'mine':'')},el('p',{class:'case-text',text:x.body}),privatePhotoControl(x,'/conversations/'+a.application_id+'/messages'),el('time',{text:new Date(x.created_at).toLocaleString('fr-FR',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})}),x.id?button('Signaler ce message',()=>report('message',x.id),'link report-message'):null);
  }
  async function refresh(history=false){
   if(!valid()||busy||(history&&!before))return;
   busy=true;retry.disabled=older.disabled=newer.disabled=true;
   const cursor=history?'&before_id='+before:latest?'&after_id='+latest:'';
   try{
    const revision=alertRevision;
    const r=await api('/conversations/'+a.application_id+'/messages?limit=40'+cursor,{threadAlerts:!history});
    if(!valid())return;
    for(const id of r.hidden_photos||[]){
     if(Number.isSafeInteger(id))for(const box of document.querySelectorAll('[data-chat-photo="'+id+'"]'))box.hidePhoto?.();
    }
    blocked=false;status.hidden=true;retry.hidden=true;
    if(!history&&!marking&&revision===alertRevision){
     if(r.more_recent){snapshot=null;markAlerts.hidden=true}
     else showAlerts(r.alerts);
    }
    const atBottom=nearBottom();
    const first=!latest&&!history;
    if(first)clear(log);
    const messages=r.items.map(bubble);
    if(history){
     const height=log.scrollHeight,top=log.scrollTop;
     log.prepend(...messages);log.scrollTop=top+log.scrollHeight-height;
    }else{
     log.append(...messages);
     if(r.items.length)latest=r.items[r.items.length-1].id;
     if(first&&!messages.length)log.append(el('p',{class:'muted small',text:'Présentez-vous et posez vos premières questions.'}));
     if(first||atBottom)log.scrollTop=log.scrollHeight;
     else if(messages.length)jump.hidden=false;
     newer.hidden=!r.more_recent;
    }
    if(history||first){before=r.next_before_id;older.hidden=!before}
    poll();
   }catch(e){
    if(!valid())return;stop();blocked=true;markAlerts.disabled=true;
    if(e.status===403||e.status===404){closeSearch?.();clear(log);before=latest=null;older.hidden=newer.hidden=jump.hidden=true;showAlerts({count:0});noticeStatus.textContent='';}
    status.textContent=e.message+' Votre saisie reste dans cette page. Aucun message n’est renvoyé automatiquement.';
    status.hidden=false;retry.hidden=false;
   }finally{
    busy=false;retry.disabled=older.disabled=newer.disabled=false;updateSend();
    if(refreshAfterSend){
     refreshAfterSend=false;
     if(valid()&&!blocked)await refresh();
    }
   }
  }
  form.addEventListener('submit',async e=>{
    e.preventDefault();if(acting||blocked||sending||reading||!valid())return;
    const body=textarea.value.trim();if(!body||body.length>2000)return;
    if(!pending||pending.body!==body)pending={body,key:crypto.randomUUID()};
    remember();sending=true;sendStatus.textContent='Envoi en cours…';updateSend();
    try{
     const result=await action(()=>api('/conversations/'+a.application_id+'/messages',{method:'POST',body:photo?{body,photo}:{body},idempotencyKey:pending.key}));
     if(!valid())return;
     if(result){
      pending=null;photo=null;paintPhoto();if(textarea.value.trim()===body)form.reset();remember();sendStatus.textContent='Message confirmé par le serveur.';
      // An in-flight GET may have captured the thread before this POST committed.
      if(busy)refreshAfterSend=true;
      else await refresh();
     }else{
      sendStatus.textContent='Envoi non confirmé. '+($('#alert').textContent||'')+' Vérifiez les messages avant de réessayer avec le même identifiant.';
     }
    }finally{
     if(valid()){sending=false;updateSend()}
    }
  });
  n.refreshThread=()=>{if(valid()&&!blocked&&!busy)refresh()};
  await refresh();
}
function report(kind,id){const f=el('form',{},field('Que se passe-t-il ?','reason','textarea',{minlength:10,maxlength:1000,placeholder:'Décrivez le problème pour aider la modération.'}),el('button',{type:'submit',class:'primary',text:'Envoyer mon signalement'}));f.addEventListener('submit',async e=>{e.preventDefault();const r=await action(()=>api('/v4/reports',{method:'POST',body:{kind,target_id:id,reason:formValue(f).reason}}),'Signalement enregistré. Suivez sa réponse dans Assistance.');if(r)$('#dialog').close()});showDialog('Signaler un problème',f)}


function newSupportRequest(categories,onCreated){
  const epoch=renderEpoch;
  const form=el('form',{},el('p',{class:'hint',text:'Données fictives uniquement. Ne transmettez aucun mot de passe, code d’accès ou document personnel. Le support de préproduction ne promet aucun délai et n’envoie pas d’email.'}),
    field('Objet de votre demande','subject','text',{minlength:5,maxlength:120}),field('Thème','category','select',{options:{'':'Choisissez un thème',...categories}}),
    field('Expliquez votre demande','body','textarea',{minlength:10,maxlength:2000}),el('button',{type:'submit',class:'primary',text:'Envoyer ma demande'}));
  const send=supportSender(form);
  form.addEventListener('submit',async e=>{
    e.preventDefault();
    const result=await send(formValue(form));
    if(!result||epoch!==renderEpoch||!form.isConnected||!$('#dialog').open)return;
    $('#dialog').close();
    msg('Demande #'+result.id+' enregistrée.','success');
    await onCreated(result.id);
  });
  showDialog('Contacter le support',form);
}
function supportTimeline(entries,admin=false){
 const names={answer:'Réponse du support',question:'Précisions demandées par le support',supplement:admin?'Complément de l’auteur':'Mon complément',reply:admin?'Précisions de l’auteur':'Mes précisions',reopen:admin?'Réouverture par l’auteur':'Ma demande de réexamen'};
 const list=el('ol',{class:'support-thread','aria-label':'Historique des échanges'});
 for(const entry of entries){
  list.append(el('li',{class:['answer','question'].includes(entry.kind)?'from-support':'from-owner'},
   el('strong',{text:names[entry.kind]||'Message'}),
   el('p',{class:'small muted',text:new Date(entry.created_at).toLocaleString('fr-FR')}),
   el('p',{class:'case-text',text:entry.message})));
 }
 return list;
}
function supportFollowUp(t,meta,title,refresh){
 const dialog=$('#dialog'),epoch=renderEpoch;
 const box=el('div',{},el('h4',{text:'#'+t.id+' · '+t.subject}),
  el('p',{class:'case-text',text:t.body}));
 if(meta.revision===0&&t.response)box.append(el('p',{class:'case-text',text:t.response}));
 const send=el('button',{type:'submit',class:'primary',text:'Envoyer au support'});
 const feedback=el('p',{role:'alert'});
 const reload=button('Actualiser le dossier',async()=>{dialog.close();await refresh()});
 reload.hidden=true;
 const form=el('form',{},field(t.status==='resolved'?'Que reste-t-il à résoudre ?':'Vos précisions','message','textarea',{minlength:10,maxlength:2000}),
  el('p',{class:'hint',text:'Utilisez des données fictives. Ne communiquez aucun mot de passe, code ni document personnel.'}),feedback,send,reload);
 const history=el('div',{'aria-live':'polite'});
 box.append(history);
 if(title)box.append(form);
 showDialog(title||'Historique de la demande',box);
 const token=dialogEpoch;
 const current=()=>epoch===renderEpoch&&token===dialogEpoch&&dialog.open&&box.isConnected;
 async function read(){
  send.disabled=true;
  clear(history).append(el('p',{text:'Chargement du fil…'}));
  try{
   const data=await api('/v4/support/'+t.id+'/history');
   if(!current())return;
   clear(history).append(supportTimeline(data.items));
   if((data.items.at(-1)?.revision||0)!==meta.revision){
    history.append(el('p',{role:'alert',text:'Ce dossier a changé depuis votre dernière consultation.'}),reload);
    reload.hidden=false;return;
   }
   send.disabled=false;
  }catch(err){
   if(current()&&!err.stale)clear(history).append(el('p',{role:'alert',text:'Impossible de charger ce fil.'}),button('Réessayer',read));
  }
 }
 if(meta.revision)read();
 form.addEventListener('submit',async e=>{
  e.preventDefault();
  if(acting||send.disabled||!current())return;
  send.disabled=true;
  const result=await action(async()=>{
   try{return await api('/v4/support/'+t.id+'/follow-up',{method:'POST',body:{revision:meta.revision,message:formValue(form).message}})}
   catch(error){
    if(current()&&!error.stale){
     feedback.textContent=error.message;
     reload.hidden=false;
     send.disabled=[403,404,409].includes(error.status);
    }
    throw error;
   }
  },t.status==='resolved'?'Dossier rouvert pour réexamen.':'Précisions ajoutées à votre demande.');
  if(result&&current()){dialog.close();await refresh()}
 });
}

async function renderTicketList(n,administrative=false,ticketId=null){
  const epoch=renderEpoch,owner=appState.user,valid=()=>epoch===renderEpoch&&owner===appState.user;
  const initialState=administrative?'open':'all';
  const base=administrative?'/v4/admin/support':'/v4/support';
  const box=administrative?panel('Demandes d’assistance à examiner','Le détail d’une demande ouverte nécessite un motif de consultation.'):
   panel('Demandes d’assistance','Retrouvez une demande par son numéro ou affichez celles qui attendent une réponse.');
  const theme=field('Thème de la demande','ticket_category','select',{required:false,options:{all:'Tous les thèmes'}});
  const category=theme.querySelector('select');
  const states={all:'Tous les états',open:'En attente',action:'À traiter par le support',waiting:administrative?'En attente de l’auteur':'À compléter par moi',reopened:'Demandes rouvertes',resolved:'Réponse disponible'};
  const filter=field('État de la demande','ticket_status','select',{required:false,options:states});
  const number=el('input',{type:'text',name:'ticket_id',inputmode:'numeric',pattern:'[1-9][0-9]*',maxlength:19,placeholder:'Ex. 42'});
  const form=el('form',{class:'row'},filter,theme,el('label',{},el('span',{text:'Numéro de demande'}),number),
    el('button',{type:'submit',class:'outline',text:'Rechercher'}),button(administrative?'Revenir aux demandes ouvertes':'Afficher toutes mes demandes',reset));
  const select=filter.querySelector('select'),list=el('div',{class:'support-ticket-list'}),more=el('div');
  select.value=initialState;
  const status=el('p',{class:'hint',role:'status'}),summary=el('p',{class:'small muted support-ticket-summary',role:'status'});
  number.value=ticketId?String(ticketId):'';
  let categories=null,sequence=0,applied={state:initialState,id:number.value},shown=0;
  const create=button('Nouvelle demande d’assistance',()=>newSupportRequest(categories,id=>{
    number.value=String(id);number.setCustomValidity('');select.value='all';category.value='all';
    return load({state:'all',id:number.value});
  }),'primary');
  create.disabled=true;
  if(!administrative)box.append(create);
  const snapshot=el('div',{class:'support-overview',hidden:true});
  function shortcut(state,id=''){
   select.value=state;category.value='all';number.value=String(id);number.setCustomValidity('');
   return load({state,id:number.value});
  }
  function showOverview(data){
   clear(snapshot);snapshot.hidden=!data?.total;
   if(snapshot.hidden)return;
   snapshot.append(el('strong',{text:administrative?'Tous les dossiers ouverts':'Mes dossiers ouverts'}),
    el('div',{class:'row'},...['action','waiting','reopened'].map(key=>button(states[key]+' ('+data[key]+')',()=>shortcut(key)))));
   if(data.oldest&&administrative){
    const stamp=new Date(data.oldest.since);
    const hours=Math.max(0,Math.floor((Date.now()-stamp.getTime())/3600000));
    const duration=hours<1?'moins d’une heure':hours<24?hours+' h':Math.floor(hours/24)+' j '+(hours%24)+' h';
    snapshot.append(button('Plus ancienne attente du support · #'+data.oldest.id+' · '+duration,()=>shortcut('action',data.oldest.id),'link'));
   }
  }
  box.append(snapshot,form,button('Actualiser le suivi',()=>load(applied)),summary,status,list,more);n.append(box);
  function reset(){select.value=initialState;category.value='all';number.value='';number.setCustomValidity('');load({state:initialState,id:''})}
  number.addEventListener('input',()=>number.setCustomValidity(''));
  form.addEventListener('submit',e=>{e.preventDefault();
   const tooLarge=number.value.length===19&&number.value>'9223372036854775807';
   number.setCustomValidity(tooLarge?'Vérifiez le numéro de votre demande.':'');
   if(form.reportValidity())load({state:select.value,id:number.value.trim(),category:category.value})});
  function card(t,meta){
   const waiting=meta?.latest==='question';
   const resolved=t.status==='resolved';
   const label=resolved?'Réponse disponible':waiting?(administrative?'Précisions demandées':'À compléter par moi'):meta?.reopened?'Réexamen en cours':administrative?'À examiner':'En attente de réponse';
   const item=el('article',{class:'item'},el('h4',{text:'#'+t.id+' · '+t.subject}),
    el('span',{class:'chip '+(t.status==='open'?'amber':'green'),text:label}),
    el('p',{class:'small muted',text:(categories[t.category]||t.category)+' · '+new Date(t.created_at).toLocaleString('fr-FR')}),administrative?null:el('p',{class:'case-text',text:t.body}));
   if(!administrative&&waiting)item.append(el('p',{class:'hint',text:'Le support a besoin de votre réponse pour poursuivre le traitement.'}));
   if(meta?.revision)item.append(el('p',{class:'small muted',text:'Dernière activité le '+new Date(meta.updated_at).toLocaleString('fr-FR')}));
   if(!administrative&&meta){
    const show=()=>{
     number.value=String(t.id);number.setCustomValidity('');select.value='all';category.value='all';
     return load({state:'all',id:number.value});
    };
    const title=resolved?'Demander un réexamen':waiting?'Répondre au support':!meta.revision?'Compléter ma demande':null;
    if(meta.revision)item.append(button('Voir le fil',()=>supportFollowUp(t,meta,null,show),'link'));
    if(title)item.append(button(title,()=>supportFollowUp(t,meta,title,show),waiting?'primary':'outline'));
   }
   if(administrative&&t.status==='open')item.append(button('Examiner la demande',()=>reviewSupportTicket(t.id,categories,()=>load(applied))));
   if(!administrative&&t.response)item.append(el('h4',{text:'Réponse du support'}),el('p',{class:'case-text',text:t.response}));
   return item;
  }
  async function load(criteria,cursor=null){
   const token=++sequence,query=new URLSearchParams();
   if(criteria.state!==initialState)query.set('status',criteria.state);
   if(criteria.id)query.set('ticket_id',criteria.id);
   if(criteria.category&&criteria.category!=='all')query.set('category',criteria.category);
   if(cursor)query.set('before_id',cursor);
   clear(more);status.textContent='Chargement des demandes…';
   try{
    const page=await api(base+(query.size?'?'+query:''));
    if(!valid()||token!==sequence)return;
    if(!Array.isArray(page.items)||!page.categories)throw Error('Réponse incomplète');
    if(!categories){
     for(const [value,text] of Object.entries(page.categories))category.append(el('option',{value,text}));
    }
    categories=page.categories;create.disabled=false;showOverview(page.overview);
    if(!cursor){clear(list);shown=0}
    for(const t of page.items)list.append(card(t,page.tracking?.[t.id]));
    shown+=page.items.length;applied=criteria;
    const label=states[criteria.state];
    summary.textContent=label+(criteria.category&&criteria.category!=='all'?' · '+categories[criteria.category]:'')+(criteria.id?' · Demande #'+criteria.id:'')+' · '+shown+' demande'+(shown>1?'s affichées':' affichée');
    status.textContent='';
    if(!shown)list.append(el('p',{class:'muted',text:criteria.id||criteria.state!=='all'?'Aucune demande ne correspond à ces critères.':'Aucune demande d’assistance pour le moment.'}));
    if(page.next_before_id)more.append(button('Voir les demandes plus anciennes',()=>load(criteria,page.next_before_id)));
   }catch(error){
    if(!valid()||token!==sequence||error.stale||error.status===401)return;
    status.textContent='Impossible de charger les demandes.'+(shown?' Les demandes déjà affichées restent consultables.':'');
    more.append(button('Réessayer les demandes',()=>load(criteria,cursor)));
   }
  }
  await load(applied);
}
function reviewSupportTicket(id,categories,refresh){
  const form=el('form',{},el('p',{class:'hint',text:'Votre consultation du dossier et son motif sont journalisés. Aucun contenu privé non lié à cette demande n’est chargé.'}),
    field('Motif de consultation interne','reason','textarea',{minlength:10,maxlength:500}),el('button',{type:'submit',class:'primary',text:'Ouvrir la demande'}));
  form.addEventListener('submit',async e=>{e.preventDefault();const dialogToken=dialogEpoch;const result=await action(()=>api('/v4/admin/support/'+id+'/review',{method:'POST',body:formValue(form)}));if(!result||dialogToken!==dialogEpoch||!$('#dialog').open)return;
    const t=result.ticket,detail=el('div',{},el('h4',{text:t.subject}),el('p',{class:'small muted',text:t.owner_name+' · '+(categories[t.category]||t.category)}),el('p',{class:'case-text',text:t.body}),
      supportTimeline(result.history||[],true),
      el('p',{class:'hint',text:'Votre réponse sera visible uniquement par l’auteur dans Assistance. Ne recopiez aucun mot de passe ou renseignement privé d’un autre compte.'}),
      button('Répondre et clôturer la demande',()=>adminDecision('Répondre à la demande #'+id,'/v4/admin/support/'+id+'/resolve',true,'Réponse à l’auteur · visible dans Assistance',refresh,result.revision),'primary'));
    if(result.history?.at(-1)?.kind!=='question')detail.append(button('Demander des précisions',()=>adminDecision('Demander des précisions #'+id,'/v4/admin/support/'+id+'/question',true,'Question visible par l’auteur',refresh,result.revision)));
    showDialog('Demande d’assistance #'+id,detail);
  });
  showDialog('Examiner la demande #'+id,form);
}
function reportKind(kind){return {project:'Projet',conversation:'Conversation',message:'Message'}[kind]||kind}
async function renderSupport(n,options={}){
  const epoch=renderEpoch,owner=appState.user,valid=()=>epoch===renderEpoch&&owner===appState.user;
  n.append(heading('Vos demandes et réponses.','Retrouvez ici le suivi de vos demandes et signalements.'));
  await renderTicketList(n,false,options.supportTicketId);
  if(!valid())return;
  n.append(el('p',{class:'hint',text:'Pour signaler un problème, utilisez le bouton du projet, du message ou de la conversation concernés. Cette préproduction ne propose pas de support par email ni de délai de réponse garanti.'}));
  const box=panel('Mes signalements','Suivez les incidents signalés depuis un projet, un message ou une conversation. Les chiffres concernent uniquement les dossiers chargés dans cette page.');
  const filter=field('Afficher les signalements','report_filter','select',{required:false,options:{all:'Tous les signalements',open:'À examiner',resolved:'Réponses disponibles'}});
  const count=el('p',{class:'small muted',role:'status','aria-live':'polite'});
  const loadStatus=el('p',{class:'hint',role:'status'});
  const list=el('div',{class:'support-report-list'}),more=el('div');
  box.append(filter,count,loadStatus,list,more);n.append(box);
  let reports=[],cursor=null,loading=false;
  function draw(){
    if(!valid())return;
    clear(list);
    const choice=filter.querySelector('select').value;
    const visible=reports.filter(r=>choice==='all'||(choice==='open'?r.status==='open':r.status!=='open'));
    count.textContent=visible.length+' signalement(s) affiché(s) sur '+reports.length+' chargé(s).';
    for(const r of visible){
      const card=panel('Signalement #'+r.id+' · '+reportKind(r.kind)+' #'+r.target_id);
      card.append(el('span',{class:'chip '+(r.status==='open'?'amber':'green'),text:r.status==='open'?'À examiner':r.resolution?'Réponse disponible':'Dossier traité'}),
        el('p',{class:'small muted',text:new Date(r.created_at).toLocaleString('fr-FR')}),
        el('h4',{text:'Votre demande'}),el('p',{class:'case-text',text:r.reason}));
      if(r.resolution)card.append(el('h4',{text:'Réponse de l’équipe'}),el('p',{class:'case-text',text:r.resolution}));
      list.append(card);
    }
    if(!reports.length)list.append(empty('Aucun signalement.','Vos signalements et les réponses de l’équipe apparaîtront ici.'));
    else if(!visible.length)list.append(el('p',{class:'status-note',text:'Aucun signalement pour ce filtre parmi les dossiers chargés.'}));
  }
  async function load(before=null){
    if(loading||!valid())return false;
    loading=true;loadStatus.textContent='Chargement des signalements…';clear(more);
    try{
      const data=await api('/v4/reports'+(before?'?before_id='+before:''));
      if(!valid())return false;
      if(!Array.isArray(data.items))throw Error('Réponse de signalements incomplète');
      if(!before)reports=[];
      const ids=new Set(reports.map(r=>r.id));
      for(const item of data.items)if(!ids.has(item.id)){ids.add(item.id);reports.push(item)}
      cursor=data.next_before_id||null;loadStatus.textContent='';
      draw();
      if(cursor)more.append(button('Voir les signalements plus anciens',()=>action(()=>load(cursor))));
      return true;
    }catch(e){
      if(!valid()||e.stale||e.status===401)return false;
      loadStatus.textContent='Impossible de charger les signalements. Les dossiers déjà affichés restent disponibles.';
      more.append(button('Réessayer le chargement',()=>action(()=>load(before))));
      return false;
    }finally{loading=false}
  }
  filter.querySelector('select').addEventListener('change',draw);
  await load();
}
function reviewReport(report){
  const form=el('form',{},el('p',{class:'hint',text:'Accès limité au contenu signalé. Votre identité, le dossier et le motif de chaque consultation sont journalisés. Le contenu d’une conversation non signalée reste inaccessible.'}),
    field('Motif de consultation interne','reason','textarea',{minlength:10,maxlength:500}),
    el('button',{type:'submit',class:'primary',text:'Consulter le contenu signalé'}));
  form.addEventListener('submit',async e=>{
    e.preventDefault();const reason=formValue(form).reason;
    async function load(before=null){
      const dialogToken=dialogEpoch;const data=await api('/v4/admin/reports/'+report.id+'/review',{method:'POST',body:{reason,...(before?{before_id:before}:{})}});
      if(dialogToken!==dialogEpoch||!$('#dialog').open)return false;
      const detail=el('div',{},el('p',{class:'case-text',text:data.report.reason}),el('p',{class:'hint',text:'Chaque consultation est tracée. Ne recopiez aucune donnée privée dans la réponse au déclarant.'}));
      const ctx=data.context;
      if(ctx.project)detail.append(el('h4',{text:ctx.project.title}),el('p',{class:'case-text',text:ctx.project.description}),el('p',{text:ctx.project.town}));
      if(ctx.project?.photos?.length)detail.append(el('p',{class:'hint',text:'Chaque consultation de photo est privée, liée à ce dossier et journalisée.'}),el('div',{class:'row'},...ctx.project.photos.map((id,index)=>el('a',{href:'/api/v4/photos/'+id+'?report_id='+report.id,target:'_blank',rel:'noopener',class:'outline',text:'Consulter la photo privée '+(index+1)}))));
      for(const m of ctx.messages)detail.append(el('article',{class:'item'},el('h4',{text:m.sender_name+' · message #'+m.id}),el('p',{class:'case-text',text:m.body}),privatePhotoControl(m,'/v4/admin/reports/'+report.id+'/messages',true),el('time',{class:'small muted',text:new Date(m.created_at).toLocaleString('fr-FR')})));
      if(!ctx.project&&!ctx.messages.length)detail.append(el('p',{text:'Le contenu n’est plus disponible ou aucun message ne figure dans cette période.'}));
      if(ctx.next_before_id)detail.append(button('Consulter les messages plus anciens',()=>action(()=>load(ctx.next_before_id))));
      detail.append(button('Répondre et clôturer le signalement',()=>adminDecision('Répondre au signalement #'+report.id,'/v4/admin/reports/'+report.id+'/resolve',true,'Réponse au déclarant · visible dans Assistance'),'primary'));
      showDialog('Signalement #'+report.id+' · '+reportKind(report.kind),detail);return data;
    }
    await action(()=>load());
  });
  showDialog('Examiner le signalement #'+report.id,form);
}
// Message notices can open a thread only if it appears in the account’s conversation list.
function notificationDestination(eventType,role){
 const requesterProjects=['new_application','application_withdrawn','review_published','review_rejected'];
 const professionalApplications=['application_reviewed','application_accepted','application_rejected','project_closed','project_cancelled','project_suspended','project_resumed','project_updated','project_intake_paused','project_intake_resumed'];
 const chat=['new_message','linked_conversation_paused','linked_conversation_changed'];
 const assistance=['support_resolved','support_question','report_resolved'];
 const professionalProfile=['proof_accepted','proof_rejected','declaration_siret','declaration_insurance','declaration_both','declaration_clear','profile_test_authorized','profile_review_required','profile_test_suspended'];
 const enterprise=['team_requested','team_removed','team_granted','team_paused','team_resumed','team_left','team_cancelled','linked_profile_paused','linked_profile_resumed'];
 if(role==='requester'&&requesterProjects.includes(eventType))return {view:'projects',label:'Voir mes projets'};
 if(role==='professional'&&professionalApplications.includes(eventType))return {view:'applications',label:'Voir mes candidatures'};
 if(chat.includes(eventType))return {view:'conversations',label:'Voir mes messages'};
 if(assistance.includes(eventType))return {view:'support',label:'Ouvrir l’assistance'};
 if(role==='professional'&&['subscription_changed','subscription_declined','test_access_activated','test_access_revoked'].includes(eventType))return {view:'subscription',label:'Voir mon abonnement'};
 if(role==='professional'&&professionalProfile.includes(eventType))return {view:'profile',label:'Voir mon profil'};
 if(role==='professional'&&enterprise.includes(eventType))return {view:'enterprise',label:'Voir mon entreprise'};
 if(['session_removed','account_suspended','account_restored','recovery_created','recovery_revoked','password_recovered','password_changed'].includes(eventType))return {view:'personal-data',label:'Voir mon compte'};
 return null;
}
function openNotificationReply(note){
 const epoch=renderEpoch,owner=appState.user;
 const content=el('div'),dialog=$('#dialog');
 const support=['support_resolved','support_question'].includes(note.event_type);
 showDialog(note.event_type==='support_question'?'Le support attend vos précisions':support?'Réponse à votre demande':'Réponse à votre signalement',content);
 const current=()=>epoch===renderEpoch&&owner===appState.user&&content.isConnected&&dialog.open;
 async function load(){
  let ticketId=null;
  clear(content).append(el('p',{role:'status',text:'Chargement de la réponse…'}));
  try{
   const data=await api('/notifications/'+note.id+'/reply');
   if(!current())return;
   if(support)ticketId=data.id;
   const title=support?'Demande #'+data.id+' · '+data.subject:'Signalement #'+data.id+' · '+reportKind(data.kind)+' #'+data.target_id;
   clear(content).append(el('h4',{text:title}),el('h4',{text:'Réponse de l’équipe'}),
    el('p',{class:'case-text',text:data.reply||'Dossier traité sans réponse écrite.'}),
    el('details',{},el('summary',{text:support?'Relire ma demande':'Relire mon signalement'}),el('p',{class:'case-text',text:data.request})));
  }catch(error){
   if(!current()||error.stale)return;
   clear(content).append(el('p',{role:'alert',text:error.message}));
   if(![401,403,404].includes(error.status))content.append(button('Réessayer',load));
  }
  if(current())content.append(button(note.event_type==='support_question'?'Compléter ma demande':'Voir mon assistance',()=>{dialog.close();go('support',{supportTicketId:ticketId})},'link'));
 }
 load();
}
function notificationShortcut(note){
 const actor=appState.user,epoch=renderEpoch;
 const destination=notificationDestination(note.event_type,actor.role);
 if(!destination)return null;
 const positiveId=value=>Number.isSafeInteger(value)&&value>0?value:null;
 const conversationId=note.event_type==='new_message'?positiveId(note.entity_id):null;
 const projectId=destination.view==='projects'?positiveId(note.target_project_id):null;
 const applicationId=destination.view==='applications'?positiveId(note.target_application_id):null;
 const reply=destination.view==='support'&&positiveId(note.id);
 const review=projectId&&['review_published','review_rejected'].includes(note.event_type);
 const label=note.event_type==='application_reviewed'&&applicationId?'Voir le suivi de la candidature':note.event_type?.startsWith('proof_')?'Voir mon justificatif':note.event_type?.startsWith('declaration_')?'Voir ma déclaration':review?'Voir mon avis':reply?'Lire la réponse':projectId?'Voir la candidature du projet':applicationId?'Voir cette candidature':conversationId?'Ouvrir la conversation':destination.label;
 return button(label,()=>{
  if(renderEpoch!==epoch||appState.user!==actor)return;
  if(reply)openNotificationReply(note);
  else if(note.event_type?.startsWith('team_')&&actor.role==='professional')go('enterprise',{focusTeam:true});
  else if(note.event_type?.startsWith('proof_')&&actor.role==='professional')proofDialog();
  else if(note.event_type?.startsWith('declaration_')&&actor.role==='professional')go('profile',{focusDeclaration:true});
  else if(projectId)projectDetail({id:projectId},review?{focusFeedback:true}:{candidateId:note.entity_id});
  else go(destination.view,{conversationId,applicationId,fromNotice:true});
 },'outline');
}
// The opt-in is scoped to this page and account. No background subscription or stored device ID.
const foregroundNotices=(()=>{
 let active=null,view=null;
 const tag='ucp-private-notice';
 const supported=()=>window.isSecureContext&&'Notification' in window&&'serviceWorker' in navigator&&typeof Notification.requestPermission==='function';
 const live=s=>!!s&&s===active&&s.actor===appState.user&&s.session===appState.csrf;
 function refresh(){
  if(view?.actor===appState.user&&view?.epoch===renderEpoch)view.paint();
 }
 function badge(value){
  const node=$('#signal-shortcut');
  if(!node)return;
  node.hidden=!live(active)||!value;
  node.textContent=node.hidden?'':value===1?'1 notification non lue':value+' notifications non lues';
 }
 function stop(){
  const s=active;active=null;
  if(s)clearTimeout(s.timer);
  badge(0);refresh();
 }
 function schedule(s,delay=30000){
  if(!live(s))return;
  clearTimeout(s.timer);
  if(!document.hidden&&navigator.onLine!==false)s.timer=setTimeout(()=>poll(s),delay);
 }
 async function display(s,test=false){
  if(!live(s)||document.hidden||s.muted)return;
  try{
   if(!supported()||Notification.permission!=='granted')throw Error();
   const registration=await navigator.serviceWorker.getRegistration('/');
   if(!live(s)||document.hidden||s.muted)return;
   if(!registration?.active||!registration.showNotification)throw Error();
   await registration.showNotification('Un Coup de Pouce',{tag,body:test?'Les alertes de cet appareil fonctionnent.':'Une nouvelle notification vous attend dans UCP.',icon:'/assets/icons/apple-180.png'});
  }catch{
   if(live(s)){s.system=false;s.note='Affichage système indisponible. Le compteur UCP reste actif.';refresh()}
  }
 }
 async function poll(s){
  if(!live(s)||s.busy||document.hidden||navigator.onLine===false)return;
  s.busy=true;
  try{
   const next=s.last===null?'':'?after='+s.last+'&revision='+encodeURIComponent(s.revision);
   const data=await api('/notification-signal'+next);
   if(!live(s))return;
   if(data.owner!==s.actor.id){stop();return}
   if(!Number.isSafeInteger(data.latest)||!data.settings||!Number.isInteger(data.unread))throw Error();
   const fresh=s.last!==null&&data.latest>s.last&&s.revision===data.settings.revision&&data.fresh&&!data.muted;
   s.revision=data.settings.revision;s.last=data.latest;s.muted=data.muted;s.failed=false;
   badge(data.unread);
   if(fresh&&!document.hidden){
    if(s.system)await display(s);
    if(live(s)&&!s.system)s.note='Nouvelle activité disponible dans UCP.';
   }
  }catch(err){if(live(s)){if(err.status===403)stop();else s.failed=true}}
  finally{s.busy=false;if(live(s)){refresh();schedule(s,s.failed?60000:30000)}}
 }
 function start(system=false){
  stop();
  const s=active={actor:appState.user,session:appState.csrf,last:null,revision:'',system,note:''};
  refresh();return poll(s);
 }
 function resume(){
  if(!live(active))return;
  clearTimeout(active.timer);refresh();
  if(!document.hidden&&navigator.onLine!==false)poll(active);
 }
 document.addEventListener('visibilitychange',resume);
 window.addEventListener('online',resume);
 window.addEventListener('offline',resume);
 window.addEventListener('pagehide',stop);
 function mount(host,settings,topics){
  const actor=appState.user,epoch=renderEpoch;
  if(!settings||!actor)return;
  const old=host.querySelector('details');
  if(old&&old.dataset.revision===settings.revision)return;
  const box=el('details',{class:'signal-settings'});
  box.dataset.revision=settings.revision;box.open=!!old?.open;
  const state=el('p',{class:'status-note',role:'status'});
  const controls=el('div',{class:'signal-actions'});
  const valid=()=>actor===appState.user&&epoch===renderEpoch&&view?.box===box;
  const counter=button('Activer le compteur',()=>valid()&&start());
  const enable=button('Autoriser les alertes sur cet appareil',async()=>{
   if(!valid()||enable.disabled)return;
   enable.disabled=true;
   try{
    const ok=Notification.permission==='granted'||await Notification.requestPermission()==='granted';
    if(!valid())return;
    if(ok)await start(true);
    else{refresh();state.textContent='Autorisation non accordée. Les notifications restent accessibles dans UCP.'}
   }catch{if(valid())state.textContent='Autorisation impossible. Vous pouvez choisir le compteur UCP.'}
   finally{enable.disabled=false}
  },'primary');
  const disable=button('Arrêter le suivi',()=>valid()&&stop());
  const test=button('Envoyer une alerte de test',()=>valid()&&display(active,true));
  controls.append(counter,enable,test,disable);
  function paint(){
   const s=live(active)?active:null,available=supported()&&Notification.permission!=='denied';
   counter.hidden=!!s;disable.hidden=!s;enable.hidden=!available||!!s?.system;test.hidden=!s?.system||!!s.muted||s.last===null;
   const mode=s?.system?'Alertes système et compteur actifs.':s?'Compteur actif.':'Suivi désactivé.';
   const detail=!s?'':navigator.onLine===false?'Hors connexion.':s.failed?'Actualisation impossible. Nouvelle tentative dans une minute.':s.last===null?'Synchronisation…':s.muted?'Plage silencieuse en cours.':s.note;
   state.textContent=[mode,detail,!available?'Les alertes système sont bloquées ou indisponibles. Vous pouvez utiliser le compteur.':''].filter(Boolean).join(' ');
  }
  view={actor,epoch,box,paint};paint();
  const checks=Object.keys(topics).filter(k=>k!=='all').map(k=>[k,el('input',{type:'checkbox',checked:settings.topics.includes(k)})]);
  const quiet=el('input',{type:'checkbox',checked:!!settings.start});
  const from=el('input',{type:'time',value:settings.start||'22:00',required:true});
  const to=el('input',{type:'time',value:settings.end||'08:00',required:true});
  const hours=el('div',{class:'signal-hours'},el('label',{},'Début',from),el('label',{},'Fin',to));
  function sync(){hours.hidden=from.disabled=to.disabled=!quiet.checked}
  quiet.addEventListener('change',sync);sync();
  const form=el('form',{},el('fieldset',{},el('legend',{text:'Sujets des alertes système'}),
   ...checks.map(([k,input])=>el('label',{class:'signal-check'},input,topics[k]))),
   el('label',{class:'signal-check'},quiet,'Plage silencieuse · heure de Paris'),hours,
   el('p',{class:'hint',text:'Ces réglages sont enregistrés pour votre compte. Le compteur inclut toutes les notifications non lues. Le sujet Chantiers et candidatures inclut les nouvelles missions de vos recherches avec alerte en arrière-plan.'}),
   el('button',{type:'submit',class:'outline',text:'Enregistrer mes préférences'}));
  form.addEventListener('submit',async e=>{
   e.preventDefault();if(!valid())return;
   const body={topics:checks.filter(([,input])=>input.checked).map(([k])=>k),revision:settings.revision,
    start:quiet.checked?from.value:null,end:quiet.checked?to.value:null};
   const saved=await action(()=>api('/account/notification-signal',{method:'PUT',body}),'Préférences enregistrées.');
   if(saved&&valid()){mount(host,saved,topics);if(live(active))resume()}
  });
  box.append(el('summary',{text:'Sujets, heures silencieuses et suivi dans cet onglet'}),state,
   el('p',{class:'small',text:'Le suivi de l’onglet est facultatif. Après activation, UCP vérifie les nouveautés toutes les 30 secondes dans cet onglet visible. Le suivi s’arrête au rechargement, à la fermeture ou à la déconnexion. Les alertes système ne contiennent aucun nom ni message.'}),controls,form);
  host.replaceChildren(box);
 }
 return {mount,badge,stop,session(){if(active&&!live(active))stop();if(view?.actor!==appState.user)view=null}};
})();
function mailDigest(valid,topics,openTopic){
 const box=el('details',{class:'mail-digest'});
 const period=field('Période','digest_period','select',{options:{week:'7 derniers jours',day:'Dernières 24 heures',all:'Toutes les dates'}});
 const checks=Object.entries(topics).filter(([k])=>k!=='all').map(([key,title])=>({key,title,input:el('input',{type:'checkbox',checked:true})}));
 const submit=el('button',{class:'outline',type:'submit',text:'Préparer mon récapitulatif'});
 const form=el('form',{},period,el('fieldset',{},el('legend',{text:'Sujets à inclure'}),checks.map(c=>el('label',{},c.input,c.title))),submit);
 const result=el('div',{class:'digest-result'}),info=el('p',{role:'status',class:'hint'});
 let turn=0;
 function reset(){turn++;clear(result);info.textContent='';submit.disabled=false}
 form.addEventListener('change',reset);
 form.addEventListener('submit',async e=>{
  e.preventDefault();if(!valid()||submit.disabled)return;
  reset();
  const body={period:period.querySelector('select').value,topics:checks.filter(c=>c.input.checked).map(c=>c.key)};
  if(!body.topics.length){info.textContent='Sélectionnez au moins un sujet.';return}
  const index=turn;submit.disabled=true;info.textContent='Préparation du récapitulatif…';
  try{
   const data=await api('/notifications/digest',{method:'POST',body});
   if(!valid()||index!==turn)return;
   info.textContent='Aperçu privé pour '+data.recipient+' · Aucun envoi.';
   const save=button('Télécharger le fichier .eml',()=>{
    if(!valid()||index!==turn)return;
    const url=URL.createObjectURL(new Blob([data.eml],{type:'message/rfc822'}));
    const a=el('a',{href:url,download:'UCP-recapitulatif.eml'});document.body.append(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
   });
   result.append(el('h3',{text:data.subject}),el('p',{class:'digest-copy',text:data.body}),save);
   const shortcuts=el('div',{class:'row'});
   for(const g of data.groups)if(g.count)shortcuts.append(button(g.label+' · Voir les non lues',()=>openTopic(g.topic),'link'));
   if(shortcuts.children.length)result.append(el('p',{class:'hint',text:'Ouvrir les notifications non lues de ce sujet, toutes dates confondues.'}),shortcuts);
  }catch(err){if(valid()&&index===turn&&!err.stale)info.textContent='Aperçu indisponible. Réessayez.'}
  finally{if(valid()&&index===turn)submit.disabled=false}
 });
 box.append(el('summary',{text:'Récapitulatif par e-mail · Simulation'}),el('p',{class:'small',text:'Choisissez les notifications non lues à compter. Le fichier s’ouvre dans une messagerie compatible. Il ne contient aucun texte de conversation. Les alertes de recherche sont suivies séparément.'}),form,info,result);
 return {box,reset};
}
function deliveryHistory(host,rows,remove){
 clear(host);
 if(!rows?.length)return;
 const reasons={accepted:'Accepté par le service du navigateur',expired:'Abonnement expiré ou supprimé. Réactivez les alertes.',temporary:'Service temporairement indisponible. Réessayez plus tard.',limited:'Envois limités. Patientez avant un nouveau test.',network:'Connexion interrompue. Réception inconnue.',authorization:'Autorisation refusée par le service. Contactez l’assistance.',rejected:'Envoi refusé. Vérifiez cet appareil.'};
 const names={mission:'Chantier',notice:'Notification',test:'Test'};
 const list=el('ol');
 for(const row of rows)list.append(el('li',{},el('strong',{text:names[row.kind]+' · '+new Date(row.created_at).toLocaleString('fr-FR',{dateStyle:'short',timeStyle:'short'})}),el('p',{text:reasons[row.outcome]||'État inconnu'})));
 host.append(el('h3',{text:'Derniers essais de cette session'}),el('p',{class:'hint',text:'Les dix derniers essais au maximum. Une acceptation ne confirme pas la réception sur votre écran.'}),list,button('Effacer cet historique',remove,'link'));
}
function deviceControls(valid){
 const historyBox=el('div',{class:'delivery-history'});
 const box=el('details',{class:'signal-settings push-settings'});
 const status=el('p',{class:'status-note',role:'status'});
 const actions=el('div',{class:'signal-actions device-actions'});
 const path='/account/push-device';
 let busy=false,version=0,settings,registration;
 const current=()=>valid()&&box.open;
 const supported=()=>window.isSecureContext&&'serviceWorker' in navigator&&'PushManager' in window&&'Notification' in window;
 const hint=el('p',{class:'hint'});
 const notices={accepted:'Dernier envoi accepté par le service du navigateur. La réception reste à vérifier sur l’appareil.',failed:'Dernier envoi refusé ou indisponible. Réessayez le test.'};
 async function run(fn){
  if(busy||!current())return;
  busy=true;const id=++version;
  actions.replaceChildren();status.textContent='Vérification en cours…';
  let note='';
  try{note=await fn()||''}
  catch(e){if(!e.stale)note=e.name==='NotAllowedError'?'Autorisation refusée. Les notifications internes restent disponibles.':e.status?e.message:'Service indisponible sur cet appareil. Vérifiez les autorisations du navigateur.'}
  finally{
   busy=false;
   if(valid()&&id===version)paint(note);
  }
 }
 async function load(){
  settings=registration=null;
  settings=await api(path);
  if(current()&&supported())registration=await navigator.serviceWorker.getRegistration('/');
 }
 async function enable(){
  const raw=settings.public_key.replace(/-/g,'+').replace(/_/g,'/');
  const key=Uint8Array.from(atob(raw+'='.repeat((4-raw.length%4)%4)),c=>c.charCodeAt(0));
  const consent=Notification.permission==='granted'||await Notification.requestPermission()==='granted';
  if(!consent)return 'Autorisation non accordée. Aucun appareil ajouté.';
  if(!current())return;
  let sub=await registration.pushManager.getSubscription();
  if(!current())return;
  if(!sub)sub=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
  if(!current())return;
  settings=await api(path,{method:'PUT',body:{key:settings.public_key,endpoint:sub.endpoint}});
  if(valid())foregroundNotices.stop();
  return 'Alertes activées pour cette session. Utilisez le test pour vérifier la réception.';
 }
 async function disable(all){
  settings=await api(path+(all?'?everywhere=true':''),{method:'DELETE'});
  if(!valid())return;
  if(registration?.pushManager){
   try{const sub=await registration.pushManager.getSubscription();if(sub&&valid())await sub.unsubscribe()}catch{return 'Envoi désactivé côté UCP. Vérifiez aussi les réglages du navigateur.'}
  }
  return all?'Envoi arrêté sur toutes vos sessions.':'Envoi arrêté sur cette session.';
 }
 async function test(){
  try{await api(path+'/test',{method:'POST'})}
  finally{if(valid())try{settings=await api(path)}catch{}}

  return 'Le service du navigateur a accepté le test. Vérifiez les notifications de votre appareil.';
 }
 function paint(note){
  actions.replaceChildren();
  deliveryHistory(historyBox,settings?.history,()=>run(async()=>{
   settings=await api(path+'/history',{method:'DELETE'});
   return 'Historique de cette session effacé.';
  }));
  const ready=settings?.public_key&&registration?.active&&registration?.pushManager;
  const blocked=supported()&&Notification.permission==='denied';
  const fallback=!settings?'Impossible de vérifier les appareils.':!settings.public_key?'Envoi en arrière-plan indisponible.':blocked?'Notifications bloquées dans le navigateur.':!ready?'Navigateur incompatible ou installation incomplète. Sur iPhone, ouvrez UCP depuis l’écran d’accueil.':'';
  const state=settings?.enabled?'Envoi activé pour cette session.':'Envoi désactivé pour cette session.';
  status.textContent=[note,settings?state:'',fallback].filter(Boolean).join(' ');
  hint.textContent=settings?[settings.devices+' / 5 sessions activées sur votre compte.',notices[settings.delivery]].filter(Boolean).join(' '):'';
  if(ready&&!blocked&&!settings.enabled)actions.append(button('Activer en arrière-plan',()=>run(enable),'primary'));
  if(settings?.enabled){
   if(ready&&!blocked)actions.append(button('Tester la réception',()=>run(test)));
   actions.append(button('Désactiver ici',()=>run(()=>disable(false))));
  }
  if(settings&&settings.devices>Number(settings.enabled))actions.append(button('Désactiver partout',()=>{
   actions.replaceChildren(button('Confirmer pour toutes mes sessions',()=>run(()=>disable(true)),'primary'),button('Annuler',()=>paint('')));
  }));
  actions.append(button('Vérifier à nouveau',()=>run(load)));
 }
 box.append(el('summary',{text:'Recevoir les alertes quand UCP est fermé'}),
  el('p',{class:'small',text:'Sur un appareil personnel, autorisez le service de notification de votre navigateur. UCP conserve un identifiant chiffré pour cette session. La déconnexion ou l’expiration de la session arrête les envois.'}),
  el('p',{class:'small',text:'Seul un avis générique apparaît à l’écran. Les sujets et heures silencieuses se règlent ci-dessous. Le test manuel ignore les heures silencieuses. La réception dépend du réseau et de votre appareil.'}),status,hint,actions,historyBox);
 box.addEventListener('toggle',()=>{if(current())return run(load)});
 return box;
}
async function renderNotifications(n,{showUnread=false}={}){
 const epoch=renderEpoch,actor=appState.user,valid=()=>epoch===renderEpoch;
 n.append(heading('Votre actualité UCP.','Retrouvez les candidatures, sélections, messages et réponses de l’assistance.'));
 const count=el('p',{id:'notification-total',class:'status-note','aria-live':'polite',text:'Chargement du compteur…'});
 const filter=field('Afficher les notifications','notification_filter','select',{required:false,options:{all:'Toutes',unread:'Non lues'}}),select=filter.querySelector('select');
 const topics={all:'Tous les sujets',projects:'Chantiers et candidatures',messages:'Messagerie',support:'Assistance',account:'Compte et accès'};
 const topicField=field('Sujet','notification_topic','select',{required:false,options:topics}),topic=topicField.querySelector('select');
 const initial=showUnread?{topic:'all',unread_only:true}:actor.notification_view;
 if(initial&&Object.hasOwn(topics,initial.topic))topic.value=initial.topic;
 if(initial?.unread_only)select.value='unread';
 const savedInfo=el('p',{class:'small muted',role:'status'});
 function describeView(){
  const view=actor.notification_view;
  savedInfo.textContent='À l’ouverture · '+(topics[view?.topic]||topics.all)+' · '+(view?.unread_only?'Non lues':'Toutes');
 }
 describeView();
 const remember=button('Mémoriser cette vue',async()=>{
  if(acting||remember.disabled||!valid())return;
  const body={topic:topic.value,unread_only:select.value==='unread'};
  const view=await action(()=>api('/account/notification-view',{method:'PUT',body}),'Vue enregistrée pour votre compte.');
  if(!view||appState.user!==actor)return;
  actor.notification_view=view;
  if(valid())describeView();
 },'link');
 const applied=el('p',{class:'hint'}),status=el('p',{class:'hint',role:'status',hidden:true}),list=el('div'),more=el('div');
 let cursor=null,requestEpoch=0,appliedFilter='all',appliedTopic='all',firstId=null,readers=new Map();
 const markAll=button('Tout marquer comme lu',async()=>{if(markAll.disabled||!firstId||topic.value!==appliedTopic||select.value!==appliedFilter)return;
  const suffix=(appliedTopic==='all'?'?':'?topic='+appliedTopic+'&')+'through_id='+firstId;
  const result=await action(()=>api('/notifications/read-all'+suffix,{method:'POST'}));if(result&&valid())await load(true)});markAll.disabled=true;
 const alertBox=el('section',{class:'panel search-alerts',hidden:true,'aria-label':'Alertes de chantier'});
 const signalHost=el('div');
 const digest=mailDigest(valid,topics,async key=>{
  if(!valid())return;
  topic.value=key;select.value='unread';
  if(await load(true)&&valid()){digest.box.open=false;topic.focus()}
 });
 n.append(deviceControls(valid),signalHost,digest.box,alertBox,count,el('div',{class:'row'},filter,topicField,button('Actualiser',()=>load(true)),markAll),el('div',{class:'row'},savedInfo,remember),applied,status,list,more);
 function counter(value,scoped){
  digest.reset();
  foregroundNotices.badge(value);
  const filtered=appliedTopic!=='all';
  count.textContent=value+' notification(s) non lue(s) au total'+(filtered?' · '+scoped+' pour ce sujet':'');
  markAll.disabled=value===0||!firstId||(filtered&&!scoped);
 }
 function empty(){if(!readers.size&&!list.querySelector('.notification-empty'))list.append(el('p',{class:'notification-empty muted',text:'Aucune notification dans cette page.'}))}
 function add(note){
  if(readers.has(note.id))return;
  const flag=el('span',{class:'chip '+(!note.read_at?'violet':''),text:note.read_at?'Lue':'Non lue'});
  const card=el('article',{class:'item notification-card'},note.project_title?el('h4',{text:note.project_title}):null,el('p',{text:note.message}),el('time',{class:'small muted',text:new Date(note.created_at).toLocaleString('fr-FR')}),flag);
  const actions=el('div',{class:'row notification-actions'});
  const shortcut=notificationShortcut(note);
  if(shortcut)actions.append(shortcut);
  let done=!!note.read_at;const read=button('Marquer comme lue',async()=>{
   if(done||!valid())return;
   const result=await action(()=>api('/notifications/'+note.id+'/read'+(appliedTopic==='all'?'':'?topic='+appliedTopic),{method:'POST'}));
   if(!result||!valid()||readers.get(note.id)!==finishRead)return;
   finishRead();if(Number.isInteger(result.unread))counter(result.unread,result.topic_unread);empty();
  });
  read.setAttribute('aria-label','Marquer comme lue : '+note.message);
  function finishRead(){done=true;read.remove();flag.textContent='Lue';flag.className='chip';if(appliedFilter==='unread'){card.remove();readers.delete(note.id)}}
  if(!done)actions.append(read);card.append(actions);readers.set(note.id,finishRead);list.append(card);
 }
 async function load(reset){
  if(!valid())return false;
  if(!reset&&!cursor)return false;
  if(!reset&&(select.value!==appliedFilter||topic.value!==appliedTopic))return load(true);
  const token=++requestEpoch,choice=select.value,subject=topic.value;markAll.disabled=true;remember.disabled=true;
  const query=new URLSearchParams();if(choice==='unread')query.set('unread_only','true');if(subject!=='all')query.set('topic',subject);if(!reset)query.set('before_id',cursor);
  status.hidden=false;status.textContent='Chargement des notifications…';clear(more);
  try{
   const encoded=query.toString();const data=await api('/notifications'+(encoded?'?'+encoded:''));if(!valid()||token!==requestEpoch)return false;
   if(!Array.isArray(data.items)||!Number.isInteger(data.unread)||(subject!=='all'&&!Number.isInteger(data.topic_unread)))throw Error('Réponse de notifications incomplète');
   if(reset){foregroundNotices.mount(signalHost,data.signal_settings,topics);drawSearchAlerts(alertBox,data.search_alerts,valid,()=>load(true));clear(list);readers=new Map();firstId=data.items[0]?.id||null}list.querySelector('.notification-empty')?.remove();
   appliedFilter=choice;appliedTopic=subject;
   markAll.textContent=subject==='all'?'Tout marquer comme lu':'Marquer comme lu · '+topics[subject];
   applied.textContent=choice==='unread'?'Affichage : notifications non lues.':'Affichage : toutes les notifications.';
   if(subject!=='all')applied.textContent+=' Sujet : '+topics[subject]+'.';
   remember.disabled=false;counter(data.unread,data.topic_unread);for(const note of data.items)add(note);cursor=data.next_before_id||null;empty();status.hidden=true;
   if(cursor)more.append(button('Voir les notifications plus anciennes',()=>load(false)));
   return {ok:true};
  }catch(e){
   if(e.stale||e.status===401||!valid()||token!==requestEpoch)return false;
   status.hidden=false;status.textContent='Impossible de charger les notifications. Les résultats précédents restent affichés.';
   more.append(button('Réessayer le chargement',()=>load(reset)));return false;
  }
 }
 select.addEventListener('change',()=>load(true));topic.addEventListener('change',()=>load(true));await load(true);
}
function betaProfileStatus(p){
 if(!p.approved)return 'review';
 if(!p.subscription_active)return 'activation';
 return 'active';
}
function betaProfileReviewAction(p){
 if(!p.approved)return button('Autoriser le profil en test',()=>ask(
  'Autoriser ce professionnel fictif ?',
  'Autoriser « '+p.name+' » à consulter les missions compatibles avec son métier et sa commune déclarés ? Ce contrôle est fictif et ne certifie pas son activité, son SIREN ou son assurance.',
  ()=>api('/admin/professionals/'+p.id+'/approve',{method:'POST'}),
  'Profil autorisé pour les tests.'),'outline');
 if(!p.subscription_active)return button('Activer les conversations de test',()=>ask(
  'Activer l’accès de test aux conversations ?',
  'L’accès aux échanges de « '+p.name+' » ne sera ouvert que si une candidature est sélectionnée et que les autres autorisations sont remplies. Aucun paiement réel.',
  ()=>api('/admin/professionals/'+p.id+'/activate-test-subscription',{method:'POST'}),
  'Accès aux conversations de test activé.'),'outline');
 return button('Retirer l’accès aux conversations',()=>ask(
  'Retirer l’accès de test aux conversations ?',
  'Les messages des candidatures sélectionnées de « '+p.name+' » seront temporairement inaccessibles. Le profil restera autorisé et ses données ne seront pas supprimées. Réactivation possible ensuite, sans paiement.',
  ()=>api('/admin/professionals/'+p.id+'/revoke-test-subscription',{method:'POST'}),
  'Accès aux conversations de test retiré.'),'outline');
}
function betaAdminOverview(m,queue){
 const panelNode=panel('Préparer les tests utilisateurs','Indicateurs calculés sur les données fictives de la préproduction, pas une liste de testeurs invités.');
 panelNode.classList.add('beta-admin-overview');
 const stats=[
  ['Comptes particuliers',m.requesters||0,'Tous les comptes existants, y compris historiques'],
  ['Profils à examiner',queue.filter(p=>betaProfileStatus(p)==='review').length,'Autorisation manuelle nécessaire'],
  ['Accès à activer',queue.filter(p=>betaProfileStatus(p)==='activation').length,'Profils approuvés, messagerie de test inactive'],
  ['Accès de test actifs',queue.filter(p=>betaProfileStatus(p)==='active').length,'Ne prouve pas la présence d’un testeur réel'],
  ['Sans profil déclaré',Math.max(0,(m.professionals||0)-queue.length),'Comptes professionnels sans profil déclaré, accès non validé']
 ];
 const metrics=el('div',{class:'beta-admin-metrics'});
 for(const [label,value,hint] of stats)metrics.append(el('div',{class:'beta-admin-metric'},
  el('strong',{text:String(value)}),el('span',{text:label}),el('small',{text:hint})));
 panelNode.append(metrics,el('p',{class:'hint',text:'Ces chiffres ne distinguent pas la prochaine cohorte des comptes historiques. Un accès actif n’atteste ni la connexion du testeur, ni une vérification professionnelle.'}));
 const steps=el('div',{class:'beta-admin-checklist'},
  el('h4',{text:'Contrôles manuels avant invitation'}),
  el('p',{text:'Accès externe Vercel et mot de passe Basic distribués séparément : non vérifié dans cette interface.'}),
  el('p',{text:'Paire de comptes distincts et parcours complet particulier → artisan : à revalider avec les futurs testeurs.'}),
  el('p',{text:'Sauvegarde Neon réelle et essai Android/iPhone physiques : restent à confirmer.'}));
 panelNode.append(steps,button('Examiner les retours et signalements',()=>go('moderation'),'outline'));
 return panelNode;
}
function betaAdminQueue(queue){
 const box=panel('Autorisation des profils professionnels','Les autorisations de test sont indépendantes du résultat du registre. Aucun paiement réel.');
 box.classList.add('beta-admin-queue');
 const states=[['all','Tous'],['review','À examiner'],['activation','Accès à activer'],['active','Accès actifs'],['registry','Registre à examiner'],['insurance','Échéances proches ou dépassées'],['correct','Corrections demandées'],['proof','Justificatifs à examiner']];
 const controls=el('div',{class:'beta-admin-filters',role:'group','aria-label':'Filtrer les autorisations de test'});
 const list=el('div',{class:'beta-admin-profile-list'}),summary=el('p',{class:'mini','aria-live':'polite'});
 let selected='all';
 function draw(){
  const items=queue.filter(p=>{
   const d=p.declaration;
   if(selected==='proof')return d?.sample?.state==='pending'&&d.sample.eligible;
   if(selected==='correct')return !!d?.correction;
   if(selected==='insurance')return ['soon','expired'].includes(d?.insurance_state);
   if(selected==='registry')return !!d&&(d.stale||d.last_failure||d.result!=='active');
   return selected==='all'||betaProfileStatus(p)===selected;
  });
  for(const item of controls.querySelectorAll('button'))item.setAttribute('aria-pressed',String(item.dataset.filter===selected));
  summary.textContent=items.length+' profil(s) affiché(s) sur '+queue.length+'.';
  clear(list);
  if(!items.length)list.append(el('p',{class:'muted small',text:'Aucun profil dans cette catégorie.'}));
  for(const p of items){
   const state=betaProfileStatus(p);
   const name=el('h4',{text:p.name}),meta=el('p',{class:'small muted',text:(trades[p.trade]||p.trade)+' · '+p.town});
   const status=el('span',{class:'chip '+(state==='active'?'green':state==='activation'?'violet':'amber'),
    text:state==='active'?'Accès aux conversations actif':state==='activation'?'Profil autorisé · accès à activer':'Profil à examiner'});
   const controls=[status,betaProfileReviewAction(p)];
   const sample=p.declaration?.sample;
   if(sample){
    controls.push(el('span',{class:'chip',text:sample.eligible?proofStates[sample.state]:'Justificatif · échéance ou correction à traiter'}));
    if(sample.eligible&&sample.state==='pending')controls.push(button('Examiner la pièce',()=>examineProof(p)));
   }
   if(p.approved)controls.push(button('Suspendre le profil',()=>ask(
    'Suspendre ce profil professionnel ?',
    'Cette suspension désactive l’autorisation professionnelle de test et les conversations de « '+p.name+' ». Les données existantes ne sont pas supprimées. Il faudra de nouveau autoriser le profil avant de réactiver son accès.',
    ()=>api('/admin/professionals/'+p.id+'/suspend',{method:'POST'}),
    'Profil suspendu en préproduction.'),'outline'));
   list.append(el('div',{class:'item beta-admin-profile'},name,meta,declarationAdmin(p),
    el('div',{class:'beta-admin-profile-actions'},...controls)));
  }
 }
 for(const [key,label] of states){const control=button(label,()=>{selected=key;draw()},'outline');
  control.dataset.filter=key;controls.append(control);}
 box.append(controls,summary,list);
 draw();
 return box;
}
async function renderSubscription(n){
 const data=await api('/subscription');
 const {pricing:p,state,revision,selected}=data;
 const business=p.plan==='enterprise';
 const states={missing:'Profil à compléter',review:'Profil à faire valider',inactive:'Accès inactif',pending:'Demande en attente',active:'Accès actif'};
 const events={requested:'Accès demandé',withdrawn:'Demande retirée',cancelled:'Accès résilié',activated:'Accès activé',revoked:'Accès retiré',declined:'Demande refusée',enterprise:'Passage en entreprise',manager_on:'Gestionnaire artisan activé',manager_off:'Gestionnaire artisan désactivé',added:'Profil ajouté',enabled:'Profil réactivé',disabled:'Profil désactivé',review:'Profil à revalider',suspended:'Profil suspendu'};
 const amount=v=>v+' € HT/mois';
 const date=s=>new Date(s).toLocaleString('fr-FR',{dateStyle:'medium',timeStyle:'short'});
 n.append(heading('Mon abonnement','Bêta privée · Les tarifs sont simulés. Aucune carte bancaire, aucun prélèvement.','Actualiser',()=>render()));
 const grid=el('div',{class:'subscription-grid'});
 const rights=panel('Mes conversations','La candidature reste gratuite. Pour échanger, vous devez être sélectionné et disposer d’un accès actif sur un profil autorisé.');
 rights.append(el('strong',{class:'chip violet',text:states[state]}),
  el('p',{text:selected===1?'1 sélection sur un projet en cours.':selected+' sélections sur des projets en cours.'}));
 function choice(operation,label,description,success){
  rights.append(button(label,()=>ask(label+' ?',description,()=>api('/subscription',{method:'POST',body:{operation,revision}}),success),operation==='request'?'primary':'outline'));
 }
 if(state==='active'){
  rights.append(button('Voir mes conversations',()=>go('conversations'),'primary'));
  choice('cancel','Résilier mon accès de test','Les conversations concernées seront bloquées immédiatement pour les deux participants. Vos messages et candidatures seront conservés. Une nouvelle validation sera nécessaire pour réactiver les échanges.','Accès de test résilié.');
 }else if(state==='pending'){
  rights.append(el('p',{text:'L’équipe UCP examine votre demande. Vous recevrez sa réponse dans vos notifications. Une modification de la formule annulera la demande.'}));
  choice('withdraw','Retirer ma demande','Aucun accès ne sera activé par cette demande. Vous pourrez en faire une autre.','Demande retirée.');
 }else if(state==='inactive'){
  if(data.history[0]?.kind==='declined')rights.append(el('p',{class:'hint',text:'Votre dernière demande a été refusée. L’assistance peut vous renseigner.'}),button('Contacter l’assistance',()=>go('support'),'link'));
  choice('request','Demander l’accès de test','Formule '+(business?'Entreprise':'Artisan')+' à '+amount(p.monthly_ht)+' en simulation. Un administrateur examinera votre demande. Aucun engagement ni paiement.','Demande envoyée à l’administration UCP.');
 }else rights.append(button('Voir mon profil',()=>go('profile'),'primary'));
 const quote=panel(business?'Formule Entreprise':'Formule Artisan','Estimation mensuelle hors taxes, sans prorata.');
 quote.append(el('strong',{class:'subscription-amount',text:amount(p.monthly_ht)}));
 if(business){
  quote.append(el('p',{text:'Base de '+p.base_ht+' € + '+p.active_artisans+' × '+p.per_active_artisan_ht+' € par profil actif.'}),
   el('p',{text:p.linked_artisans_active+' profil(s) lié(s) actif(s) · '+(p.manager_counted_as_artisan?'Gestionnaire artisan inclus':'Gestionnaire administratif gratuit')}),
   el('p',{class:'small',text:'Suspendre la lecture d’un salarié ne désactive pas son profil artisan.'}),
   button('Gérer les profils',()=>go('enterprise'),'link'));
 }else quote.append(el('p',{text:'Un seul profil artisan. Aucun frais par candidature ou conversation.'}));
 quote.append(el('p',{class:'hint',text:'Montant à payer aujourd’hui : 0 €.'}));
 grid.append(rights,quote);n.append(grid);
 const log=panel('Historique de mon abonnement','Les montants correspondent aux simulations enregistrées à chaque changement. Ce relevé ne constitue pas une facture.');
 const entries=el('div',{'aria-live':'polite'});
 const older=button('Afficher les événements précédents',async()=>{
  const page=await action(()=>api('/subscription?before='+cursor));
  if(!page||!older.isConnected)return;
  if(page.revision!==revision){msg('Votre abonnement a changé. Actualisez la page.','error');return}
  appendPage(page);
 });
 let cursor;
 function appendPage(page){
  for(const item of page.history){
   const plan=item.plan==='enterprise'?'Entreprise · '+item.quantity+' profil(s) actif(s)':'Artisan';
   entries.append(el('article',{class:'subscription-entry'},
    el('div',{},el('strong',{text:events[item.kind]||'Modification'}),el('p',{class:'small',text:date(item.created_at)+' · '+plan})),
    el('span',{text:amount(item.monthly_ht)})));
  }
  cursor=page.next_before;
  older.hidden=!cursor;
 }
 if(!data.history.length)entries.append(el('p',{text:'Aucun changement enregistré depuis le lancement du suivi.'}));
 appendPage(data);
 log.append(entries,older,button('Accéder à mon export de données',()=>go('personal-data'),'link'));n.append(log);
}

async function renderSubscriptionQueue(n){
 const data=await api('/admin/subscriptions');
 n.append(heading('Demandes d’abonnement',data.total+' en attente · Accès de test uniquement, sans paiement.','Actualiser',()=>render()));
 if(!data.items.length)n.append(el('p',{class:'panel',text:'Toutes les demandes ont été traitées.'}));
 if(data.total>data.items.length)n.append(el('p',{text:'Les 50 demandes les plus anciennes sont affichées. Les suivantes apparaîtront au fil des décisions.'}));
 for(const item of data.items){
  const card=panel(item.name+' · #'+item.owner_id,'Demande du '+new Date(item.created_at).toLocaleString('fr-FR'));
  const detail=(item.plan==='enterprise'?'Entreprise · '+item.quantity+' profil(s) actif(s)':'Artisan')+' · '+item.monthly_ht+' € HT/mois en simulation.';
  card.append(el('p',{text:detail}));
  for(const [operation,label] of [['approve','Activer les conversations'],['decline','Refuser la demande']]){
   const approve=operation==='approve';
   card.append(button(label,()=>ask(label+' pour '+item.name+' ?',detail+(approve?' Seuls les échanges autorisés après sélection seront accessibles.':' Le professionnel sera averti et pourra refaire une demande.'),
    ()=>api('/admin/subscriptions/'+item.owner_id,{method:'POST',body:{operation,revision:item.revision}}),
    approve?'Accès activé.':'Demande refusée.'),approve?'primary':'outline'));
  }
  n.append(card);
 }
 const catalog=panel('Catalogue Stripe TEST','Contrôle des trois prix mensuels en lecture seule. La vérification ne crée aucun abonnement et ne valide pas le régime de TVA.');
 if(!data.catalog_configured)catalog.append(el('p',{class:'hint',text:'Contrôle indisponible. La clé de lecture de test et les trois identifiants de prix doivent être configurés sur le serveur.'}));
 else{
  const result=el('div',{role:'status'});
  const check=button('Vérifier les prix de test',async()=>{
   if(acting)return;
   clear(result).append(el('p',{text:'Vérification en cours…'}));
   const report=await action(()=>api('/admin/subscriptions/catalog/check',{method:'POST',timeoutMs:30000}));
   if(!result.isConnected)return;
   clear(result);
   if(!report?.configured){result.append(el('p',{text:'Vérification indisponible. Aucun prix confirmé.'}));return}
   const names={artisan:'Artisan',base:'Base entreprise',profile:'Profil actif'};
   const states={unavailable:'Indisponible',invalid:'Prix inactif ou hors test',cycle:'Périodicité ou usage incompatible',amount:'Montant, devise ou calcul incompatible',matched:'Prix mensuel conforme à la simulation'};
   for(const item of report.items)result.append(el('p',{text:names[item.name]+' · '+item.expected_ht+' € HT attendus · '+states[item.status]}));
  });
  catalog.append(check,result);
 }
 n.append(catalog);

}

async function renderAdmin(n){
 n.append(heading('Le pouls de votre bêta.','Indicateurs calculés sur les données de test. Aucun chiffre commercial.'));
 const metrics=(await api('/admin/metrics')).counts;
 n.append(el('div',{class:'stat-grid'},...[['Demandes',metrics.projects],['Candidatures',metrics.applications],
  ['Mises en relation',metrics.accepted_applications],['Messages',metrics.messages]].map(([title,value])=>
  el('div',{class:'stat'},el('strong',{text:String(value??0)}),title))));
 if(Number.isInteger(metrics.pending_subscriptions))n.append(button('Demandes d’abonnement en attente ('+metrics.pending_subscriptions+')',()=>go('subscriptions')));
 const queue=(await api('/admin/queue')).items;
 n.append(betaAdminOverview(metrics,queue),trialOverview(),betaAdminQueue(queue));
 const audit=panel('Journal d’audit','Actions sensibles enregistrées par le serveur.');
 for(const item of(await api('/admin/audit')).items.slice(0,20))
  audit.append(el('p',{class:'mini',text:item.created_at+' · '+item.action+' · #'+item.target_id}));
 n.append(audit);
}
function classifyProject(p){let selected=[];const f=el('form',{},el('p',{text:p.description}),tradePicker(selected,v=>selected=v,true),field('Motif du classement','reason','textarea',{minlength:10,maxlength:500}),el('button',{type:'submit',class:'primary',text:'Confirmer les métiers'}));f.addEventListener('submit',async e=>{e.preventDefault();const r=await action(()=>api('/v4/admin/projects/'+p.id+'/classify',{method:'POST',body:{trades:selected,reason:formValue(f).reason}}),'Besoin classé et rendu accessible aux métiers concernés.');if(r){$('#dialog').close();render()}});showDialog('Classer ce besoin après lecture',f)}
function adminDecision(title,path,value,label='Motif de la décision',refresh=render,revision=undefined){
 const errorNote=el('p',{class:'status-note',role:'alert',hidden:true});
 const submit=el('button',{class:'primary',type:'submit',text:'Enregistrer la décision'});
 const reload=button('Actualiser le suivi',async()=>{if(!acting){$('#dialog').close();await refresh()}});
 reload.hidden=true;
 const f=el('form',{},field(label,'reason','textarea',{minlength:10,maxlength:500}),errorNote,submit,reload);
 f.addEventListener('submit',async e=>{
  e.preventDefault();if(acting||submit.disabled)return;
  const r=await action(async()=>{
   try{return await api(path,{method:'POST',body:{value,reason:formValue(f).reason,revision}})}
   catch(error){
    if(f.isConnected&&$('#dialog').open&&!error.stale){
     errorNote.textContent=error.message;errorNote.hidden=false;reload.hidden=false;
     if([403,404,409].includes(error.status))submit.disabled=true;
    }
    throw error;
   }
  },'Décision appliquée et journalisée.');
  if(r&&f.isConnected&&$('#dialog').open){$('#dialog').close();await refresh()}
 });
 showDialog(title,f);
}
async function renderModeration(n){n.append(heading('Un espace de confiance.','Signalez, examinez et agissez avec une trace de chaque décision.'));moderateReviews(n);await renderTicketList(n,true);const d=await api('/v4/admin');const reports=panel('Signalements à examiner');for(const r of d.reports.filter(x=>x.status==='open'))reports.append(el('div',{class:'item'},el('h4',{text:'Signalement #'+r.id+' · '+reportKind(r.kind)+' #'+r.target_id}),el('p',{text:r.reason}),button('Examiner le signalement',()=>reviewReport(r))));if(!d.reports.some(x=>x.status==='open'))reports.append(el('p',{text:'Aucun signalement ouvert.'}));n.append(reports);const projects=panel('Demandes publiées');for(const p of d.projects)projects.append(el('div',{class:'item line'},el('strong',{text:p.title}),p.trade==='inconnu'?button('Classer le besoin',()=>classifyProject(p)):null,button(p.hidden?'Rendre visible':'Masquer',()=>adminDecision('Modérer la demande','/v4/admin/projects/'+p.id+'/hide',!p.hidden))));n.append(projects);const users=panel('Comptes utilisateurs');for(const u of d.users.filter(x=>x.role!=='admin'))users.append(el('div',{class:'item line'},el('strong',{text:u.name}),el('span',{class:'small',text:u.role}),button(u.suspended?'Rétablir le compte':'Suspendre le compte',()=>adminDecision('Gérer le compte','/v4/admin/users/'+u.id+'/suspend',!u.suspended))));n.append(users)}
async function renderCatalog(n){n.append(heading('Tous les savoir-faire ont leur place.','Ajoutez ou mettez à jour les métiers sans modifier le code.'));const form=el('form',{},field('Identifiant stable','id','text',{placeholder:'etude-thermique'}),field('Nom du métier','label','text',{placeholder:'Étude thermique'}),field('Grande catégorie','group','text',{placeholder:'Études et expertise'}),field('Synonymes · séparés par des virgules','synonyms','text',{required:false}),el('button',{type:'submit',class:'primary',text:'Enregistrer ce métier'}));form.addEventListener('submit',async e=>{e.preventDefault();const d=formValue(form);d.synonyms=d.synonyms.split(',').map(x=>x.trim()).filter(Boolean);d.active=true;const r=await action(()=>api('/v4/admin/catalog',{method:'PUT',body:d}),'Métier enregistré.');if(r){await loadCatalog();render()}});n.append(el('section',{class:'panel'},form));const all=(await api('/v4/admin')).taxonomy;for(const t of all)n.append(el('div',{class:'item line'},el('strong',{text:t.label}),el('span',{class:'small muted',text:t.group_name+' · '+t.id}),button(t.active?'Désactiver':'Réactiver',async()=>{const r=await action(()=>api('/v4/admin/catalog',{method:'PUT',body:{id:t.id,label:t.label,group:t.group_name,synonyms:JSON.parse(t.synonyms),active:!t.active}}));if(r){await loadCatalog();render()}})))}

function teamPanel(target,data,team,refresh){
 const box=panel('Mes missions en équipe','Un gestionnaire peut vous confier la consultation des missions d’un profil. Vous gardez votre compte personnel. Les messages, candidatures à envoyer et paiements restent sous son contrôle.');
 const join=el('form',{},field('Code d’invitation','code','text',{minlength:32,maxlength:32}),
  el('button',{class:'primary',type:'submit',text:'Demander l’accès'}));
 join.querySelector('input').autocomplete='off';
 join.addEventListener('submit',async e=>{
  e.preventDefault();
  const result=await action(()=>api('/team/join',{method:'POST',body:formValue(join)}),'Accès demandé.');
  if(result&&join.isConnected){join.reset();await refresh()}
 });
 box.append(join,button('Actualiser les accès',refresh,'link'));
 for(const item of team.assignments){
  const block=el('article',{class:'item'},el('h4',{text:item.label+' · '+item.alias}));
  if(!item.available)block.append(el('p',{text:'Entreprise temporairement indisponible.'}));
  else if(!item.confirmed)block.append(el('p',{text:'En attente de validation. Communiquez cette référence au gestionnaire : '+item.reference}));
  else if(item.paused)block.append(el('p',{class:'hint',text:'Accès suspendu par le gestionnaire. Vos missions sont masquées.'}));
  else if(!item.jobs.length)block.append(el('p',{text:'Aucune mission en cours.'}));
  else {
   const list=el('div',{'aria-live':'polite'});
   const filter=el('select',{'aria-label':'Missions de '+item.alias},
    el('option',{value:'all',text:'Toutes les missions ('+item.jobs.length+')'}),
    ...['accepted','pending'].map(status=>el('option',{value:status,text:(status==='accepted'?'Retenues':'En attente')+' ('+item.jobs.filter(j=>j.status===status).length+')'})));
   function display(){
    clear(list);
    for(const job of item.jobs){
     if(filter.value&&filter.value!=='all'&&job.status!==filter.value)continue;
     list.append(el('p',{class:'case-text',text:job.title+' · '+job.town+' · '+(labels[job.status]||job.status)}));
    }
    if(!list.children.length)list.append(el('p',{text:'Aucune mission pour ce filtre.'}));
   }
   filter.addEventListener('change',display);display();block.append(filter,list);
  }
  const leave=item.confirmed?'Quitter ce profil':'Retirer ma demande';
  block.append(button(leave,()=>ask(leave+' ?',item.label+' · '+item.alias+'. Votre compte personnel est conservé. Une nouvelle invitation sera nécessaire pour revenir.',
   ()=>api('/team/'+item.id+'/leave',{method:'POST',body:{version:item.version}}),'Accès retiré.',refresh),'link'));
  box.append(block);
 }
 target.append(box);
 if(!data.members?.length)return;
 const manage=panel('Accès de mon équipe','Un compte en lecture seule par profil actif. Vérifiez la référence avec votre salarié avant de confirmer. La révocation retire ses accès à ce profil sans supprimer son compte personnel.');
 const grants=new Map(team.grants.map(g=>[g.linked_id,g]));
 const states=[['active','En lecture'],['requested','À vérifier'],['paused','En pause'],['invited','Invitations en cours'],['expired','Expirées'],['free','Sans accès']];
 const rows=data.members.map(x=>{
  const g=grants.get(x.id);
  const state=!g?'free':g.expired?'expired':!g.member?'invited':!g.confirmed?'requested':g.paused?'paused':'active';
  return {x,g,state};
 });
 const tabs=el('div',{class:'team-filters',role:'group','aria-label':'Filtrer les profils'});
 const cards=el('div');
 for(const [key,title] of [['all','Tous'],...states]){
  const count=rows.filter(r=>key==='all'||r.state===key).length;
  if(!count)continue;
  const tab=button(title+' ('+count+')',()=>{
   for(const b of tabs.children)b.setAttribute('aria-pressed',String(b===tab));
   for(const card of cards.children)card.hidden=key!=='all'&&card.dataset.state!==key;
  });
  tab.setAttribute('aria-pressed',String(key==='all'));tabs.append(tab);
 }
 manage.append(tabs,cards);
 for(const {x,g,state} of rows){
  const line=el('article',{class:'item','data-state':state},el('h4',{text:x.alias}));
  const change=operation=>api('/team/'+x.id,{method:'POST',body:{operation,version:g?.version||''}});
  if(g?.member){
   line.append(el('p',{text:g.member+(g.paused?' · Accès en pause':g.confirmed?' · Lecture seule':' · Référence à vérifier : '+g.version.slice(0,8))}));
   if(!g.confirmed)line.append(button('Accorder la lecture',()=>ask('Autoriser '+g.member+' ?','Confirmez uniquement si la référence '+g.version.slice(0,8)+' correspond à celle de votre salarié.',()=>change('confirm'),'Accès accordé.',refresh)));
   else {
    const title=g.paused?'Rétablir la lecture':'Suspendre la lecture';
    line.append(button(title,()=>ask(title+' pour '+g.member+' ?',x.alias+' · '+(g.paused?'Les missions en cours redeviendront visibles.':'Les missions seront masquées. Le profil reste actif et la facturation simulée ne change pas.'),()=>change(g.paused?'resume':'pause'),g.paused?'Lecture rétablie.':'Lecture suspendue.',refresh)));
   }
  }else if(g&&!g.expired)line.append(el('p',{text:'Invitation valable jusqu’au '+new Date(g.expires*1000).toLocaleString('fr-FR')+'. Code perdu ? Annulez puis recréez l’invitation.'}));
  else if(x.is_active){
   if(g?.expired)line.append(el('p',{text:'Invitation expirée.'}));
   line.append(button(g?.expired?'Renouveler l’invitation':'Créer une invitation',async()=>{
    const result=await action(()=>change('invite'));
    if(!result||!line.isConnected)return;
    const code=el('input',{readonly:'',value:result.code,'aria-label':'Code à transmettre',onFocus:e=>e.target.select()});
    const feedback=el('p',{role:'status'});
    const copy=button('Copier le code',async()=>{
     try{await navigator.clipboard.writeText(code.value);feedback.textContent='Code copié.'}
     catch{code.focus();code.select();feedback.textContent='Code sélectionné. Utilisez la commande Copier de votre appareil.'}
    });
    showDialog('Invitation pour '+x.alias,el('div',{},el('p',{text:'Copiez ce code maintenant. Il est valable 24 h et utilisable une fois dans Mon entreprise. Il ne sera plus affiché après fermeture.'}),code,copy,feedback));
    $('#dialog').addEventListener('close',()=>{code.value='';code.remove();if(line.isConnected)refresh()},{once:true});
   }));
  }else line.append(el('p',{text:'Profil inactif'}));
  if(g)line.append(button(g.confirmed?'Révoquer l’accès':g.member?'Refuser la demande':'Annuler l’invitation',()=>ask('Retirer cet accès ?','La référence et le code ne seront plus utilisables.',()=>change('remove'),'Accès retiré.',refresh),'link'));
  cards.append(line);
 }
 target.append(manage);
}

const registryLabels={
 active:'Établissement actif dans le registre',
 closed:'Établissement fermé dans le registre',
 ceased:'Unité légale cessée dans le registre',
 restricted:'Diffusion limitée ou non précisée. Vérification manuelle nécessaire.',
 not_found:'Aucun résultat public. Cela ne prouve pas une fermeture.',
 inconclusive:'Résultat insuffisant pour identifier cet établissement.'
};
const correctionLabels={siret:'SIRET',insurance:'échéance d’assurance',both:'SIRET et échéance d’assurance'};
function declarationFacts(d){
 if(!d)return el('p',{class:'small muted',text:'Aucune déclaration enregistrée.'});
 const note=el('div',{class:'registry-facts'});
 const date=t=>new Date(t*1000).toLocaleString('fr-FR');
 if(d.correction)note.append(el('strong',{text:'Correction demandée · '+correctionLabels[d.correction]}));
 if(d.last_failure)note.append(el('p',{class:'hint',text:'Service indisponible le '+date(d.last_failure)+'. Réessayez plus tard.'}));
 if(d.checked){
  note.append(el('p',{text:(d.last_failure?'Dernier résultat connu · ':'')+(registryLabels[d.result]||registryLabels.inconclusive)}),
   el('p',{class:'small muted',text:'API Recherche d’entreprises · '+date(d.checked)+(d.stale?' · Plus de 30 jours, à actualiser.':'')}));
 }else note.append(el('p',{class:'small muted',text:'Aucun résultat de registre disponible.'}));
 const label={missing:'Échéance d’assurance non renseignée',expired:'Échéance d’assurance dépassée',soon:'Échéance d’assurance dans 30 jours ou moins',declared:'Échéance d’assurance déclarée'};
 note.append(el('p',{text:(label[d.insurance_state]||label.missing)+(d.insurance_until?' · '+d.insurance_until.split('-').reverse().join('/'):'')}));
 return note;
}
const proofStates={pending:'En attente d’examen',accepted:'Pièce acceptée en simulation',rejected:'Pièce à remplacer'};
const proofReasons={unreadable:'Document illisible',identity:'Établissement différent',date:'Échéance différente',other:'Document inadapté'};
function sampleMention(a){
 if(!a.sample_reviewed_at)return null;
 return el('p',{class:'proof-mention',text:'Bêta · Attestation fictive examinée le '+new Date(a.sample_reviewed_at).toLocaleDateString('fr-FR')+'. Aucune couverture réelle vérifiée.'});
}
async function proofDialog(){
 const epoch=renderEpoch,token=dialogEpoch;
 const result=await action(()=>api('/insurance'));
 if(!result||epoch!==renderEpoch||token!==dialogEpoch)return;
 const {proof:p,declaration:d,eligible}=result;
 const box=el('div',{},el('p',{class:'hint',text:'Bêta privée. Utilisez uniquement une attestation inventée, sans donnée personnelle. Seuls votre compte et les administrateurs autorisés peuvent consulter cette pièce.'}));
 if(d)box.append(el('p',{text:'SIRET '+d.siret+' · '+(d.insurance_until?'Échéance du '+d.insurance_until.split('-').reverse().join('/'):'Échéance à renseigner')}));
 if(p){
  const view=el('div');
  const preview=button('Voir ma pièce',async()=>{
   if(view.children.length){clear(view);preview.textContent='Voir ma pièce';return}
   const data=await action(()=>api('/insurance/preview',{method:'POST',body:{revision:p.revision}}));
   if(!data||!view.isConnected||!$('#dialog').open)return;
   view.append(el('img',{class:'proof-picture',alt:'Ma pièce fictive',src:'data:image/jpeg;base64,'+data.image}));
   preview.textContent='Masquer ma pièce';
  });
  $('#dialog').addEventListener('close',()=>clear(view),{once:true});
  box.append(el('strong',{text:proofStates[p.state]}),el('p',{text:'Dépôt du '+new Date(p.submitted).toLocaleDateString('fr-FR')+(p.decided?' · Décision du '+new Date(p.decided).toLocaleDateString('fr-FR'):'')}));
  if(p.reason)box.append(el('p',{class:'hint',text:proofReasons[p.reason]}),button('Contacter l’assistance',()=>{$('#dialog').close();go('support')},'link'));
  box.append(el('p',{text:p.share&&eligible&&p.state==='accepted'?'Mention datée autorisée sur vos candidatures individuelles.':'Aucune mention visible sur vos candidatures.'}),
   preview,view,button('Supprimer la pièce',()=>ask('Supprimer le justificatif ?','La pièce et sa mention seront retirées. Votre déclaration sera conservée.',
    ()=>api('/insurance/remove',{method:'POST',body:{revision:p.revision}}),'Pièce retirée.',proofDialog),'link'));
 }
 if(!eligible)box.append(el('p',{class:'hint',text:'Avant le dépôt, enregistrez une échéance en cours de validité et traitez les éventuelles demandes de correction.'}));
 else{
  const file=el('input',{type:'file',accept:'image/jpeg,image/png',required:true});
  const fictional=el('input',{type:'checkbox',required:true});
  const share=el('input',{type:'checkbox'});
  const notice=el('p',{role:'alert'});
  const submit=el('button',{type:'submit',class:'primary',text:p?'Remplacer et soumettre à nouveau':'Soumettre pour examen'});
  const form=el('form',{class:'proof-form'},el('label',{},'Image JPEG ou PNG · 3 Mo et 12 mégapixels maximum',file),
   el('label',{class:'proof-check'},fictional,'Je confirme que cette pièce est fictive.'),
   el('label',{class:'proof-check'},share,'Après acceptation, afficher la date d’examen de cette attestation fictive sur mes candidatures individuelles. Le document restera privé.'),
   el('p',{class:'small',text:'Un remplacement supprime l’ancienne pièce et sa mention. Le changement de SIRET ou d’échéance les supprime également.'}),notice,submit);
  form.addEventListener('submit',async e=>{
   e.preventDefault();if(acting||submit.disabled)return;
   const source=file.files[0];
   if(!source||source.size>3000000||!['image/jpeg','image/png'].includes(source.type)){notice.textContent='Choisissez un JPEG ou un PNG de 3 Mo maximum.';return}
   const view=dialogEpoch;
   const body={declaration:d.revision,revision:p?.revision||'',fictional:fictional.checked,share:share.checked};
   submit.disabled=true;notice.textContent='Envoi en cours…';
   const saved=await action(async()=>{
    try{
     body.image=await new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(reader.result.split(',')[1]);
      reader.onerror=()=>reject(Error('Lecture du fichier impossible.'));
      reader.readAsDataURL(source);
     });
     if(view!==dialogEpoch||epoch!==renderEpoch||!form.isConnected||!$('#dialog').open)return null;
     return await api('/insurance',{method:'POST',body});
    }catch(error){notice.textContent=error.message;throw error}
   },'Pièce envoyée pour examen.');
   submit.disabled=false;
   if(saved&&view===dialogEpoch&&form.isConnected&&$('#dialog').open){$('#dialog').close();await proofDialog()}
  });
  box.append(form);
 }
 showDialog('Mon attestation fictive',box);
}
async function examineProof(p){
 const revision=p.declaration.sample.revision;
 const path='/admin/insurance/'+p.id;
 const epoch=renderEpoch,token=dialogEpoch;
 const data=await action(()=>api(path+'/open',{method:'POST',body:{revision}}));
 if(!data||epoch!==renderEpoch||token!==dialogEpoch)return;
 const image=el('img',{class:'proof-picture',alt:'Attestation fictive déposée par le professionnel'});
 const decision=field('Décision de simulation','result','select',{options:{'':'Choisir une décision',accepted:'Pièce lisible, établissement et échéance concordants',...proofReasons}});
 const select=decision.querySelector('select');
 const save=button('Confirmer la décision',()=>{
  if(!select.value){select.reportValidity();return}
  ask('Enregistrer cette décision ?',p.name+' · '+(proofReasons[select.value]||'Acceptation en simulation')+'. Le professionnel recevra une notification.',
   ()=>api(path+'/decide',{method:'POST',body:{revision,result:select.value}}),'Décision enregistrée.');
 },'primary');
 save.disabled=true;
 image.addEventListener('load',()=>{save.disabled=false});
 image.src='data:image/jpeg;base64,'+data.image;
 showDialog('Examen du justificatif · '+p.name,el('div',{},el('p',{text:'SIRET '+data.siret+' · Échéance '+data.until.split('-').reverse().join('/')}),
  el('p',{class:'hint',text:'Comparez la pièce aux deux éléments déclarés. Cette décision ne valide aucune assurance réelle.'}),image,decision,save));
 $('#dialog').addEventListener('close',()=>image.removeAttribute('src'),{once:true});
}

function declarationPanel(n,initial){
 const title=el('summary',{text:'SIRET et échéance d’assurance'});
 const panelNode=el('details',{class:'panel registry-panel',id:'trade-declaration'},title);
 const content=el('div');
 panelNode.append(content);n.append(panelNode);
 function paint(d){
  clear(content);
  title.textContent='SIRET et échéance d’assurance'+(d?.correction?' · Correction demandée':d?.insurance_state==='expired'?' · Échéance dépassée':d?.insurance_state==='soon'?' · Échéance proche':'');
  if(d?.correction)panelNode.open=true;
  const f=el('form',{},field('SIRET de test · 14 chiffres','siret','text',{minlength:14,maxlength:14,value:d?.siret||''}),
   field('Fin de validité déclarée (facultatif)','insurance_until','date',{required:false,value:d?.insurance_until||''}));
  const number=f.querySelector('[name=siret]'),insurance=f.querySelector('[name=insurance_until]');
  number.inputMode='numeric';number.pattern='[0-9]{14}';
  const save=el('button',{class:'primary',type:'submit',text:'Enregistrer la déclaration'});
  const notice=el('p',{class:'hint',role:'status',tabindex:'-1'});
  f.append(save);
  content.append(el('p',{class:'hint',text:'Données fictives uniquement. L’enregistrement contrôle la clé du SIRET et sa concordance avec votre SIREN, sans envoi externe.'}),
   f,notice);
  const check=button('Consulter le registre public',()=>{
   if(check.disabled||!d)return;
   ask('Consulter le registre public ?','Seul le SIRET '+d.siret+' sera envoyé à l’API Recherche d’entreprises de l’État. Le statut daté restera accessible à votre compte et à l’administration UCP. Aucun justificatif ne sera envoyé.',
    async()=>{
     const result=await api('/trade-declaration/check',{method:'POST',body:{siret:d.siret,consent:true}});
     if(panelNode.isConnected&&f.isConnected){
      if(number.value===d.siret&&insurance.value===(d.insurance_until||''))paint(result.declaration);
      else notice.textContent='Résultat enregistré pour la déclaration précédente. Votre nouvelle saisie est conservée.';
     }
     return result;
    },'',()=>{if(panelNode.isConnected)panelNode.querySelector('.registry-result').focus()});
  });
  const result=el('div',{class:'registry-result',tabindex:'-1'},el('h4',{text:d?'Déclaration enregistrée · '+d.siret:'Consultation facultative'}),declarationFacts(d),check,
   el('p',{class:'small muted',text:'Un établissement actif ne prouve ni votre lien avec l’entreprise ni la validité de votre assurance. Aucun badge ni droit supplémentaire n’est attribué.'}));
  content.append(result);
  if(d)content.append(button('Gérer mon attestation fictive',proofDialog),
   el('p',{class:'small',text:'Changer de SIRET ou d’échéance supprimera la pièce déposée et sa mention.'}));
  function changed(){
   const dirty=!d||number.value!==d.siret||insurance.value!==(d.insurance_until||'');
   check.disabled=dirty;
   notice.textContent=dirty?'Enregistrez la déclaration avant de consulter le registre.':'';
  }
  f.addEventListener('input',changed);changed();
  f.addEventListener('submit',async e=>{
   e.preventDefault();if(acting)return;
   const body={...formValue(f),revision:d?.revision||''};
   number.disabled=insurance.disabled=save.disabled=check.disabled=true;
   const result=await action(()=>api('/trade-declaration',{method:'POST',body}),'Déclaration enregistrée.');
   if(!panelNode.isConnected)return;
   if(result){paint(result.declaration);panelNode.querySelector('.registry-result').focus()}
   else{
    number.disabled=insurance.disabled=save.disabled=false;changed();
    notice.textContent=$('#alert').textContent||'Enregistrement non confirmé. Votre saisie est conservée.';
   }
  });
 }
 paint(initial);
}
function declarationAdmin(p){
 const d=p.declaration;
 if(!d)return el('p',{class:'small muted',text:'SIRET non déclaré'});
 const box=el('details',{class:'registry-admin'},el('summary',{text:'SIRET '+d.siret+(d.correction?' · Correction demandée':'')}),
  declarationFacts(d),el('p',{class:'small muted',text:'Aucune assurance ni identité certifiée. Les autorisations de test restent indépendantes.'}));
 const reason=field('Correction à demander','reason','select',{options:{siret:'SIRET',insurance:'Échéance d’assurance',both:'Les deux informations'}});
 const choice=reason.querySelector('select');
 function decide(key){
  const cancel=key==='clear';
  ask(cancel?'Lever la demande de correction ?':'Demander une correction ?',
   p.name+' · '+(cancel?'La demande sera levée.':'Élément à revoir : '+correctionLabels[key]+'.')+' Le professionnel recevra une notification interne.',
   ()=>api('/admin/professionals/'+p.id+'/declaration',{method:'POST',body:{revision:d.revision,reason:key}}),
   'Notification interne enregistrée.');
 }
 box.append(reason,button('Demander une correction',()=>decide(choice.value)));
 if(d.correction)box.append(button('Lever la demande',()=>decide('clear'),'link'));
 return box;
}

function shareReview(section,feedback){
 const url='/shared-reviews/'+feedback.application_id;
 const box=el('details',{},el('summary',{text:'Gérer mon avis visible dans le comparatif'}));
 const body=el('div');box.append(body);section.append(box);
 async function load(){
  const data=await action(()=>api(url));
  if(!data||!body.isConnected)return;
  clear(body);
  if(data.state){
   body.append(el('p',{role:'status',text:({pending:'En attente de modération',published:'Publié dans le comparatif',rejected:'Écarté par la modération',withdrawn:'Avis retiré'})[data.state]}),el('p',{class:'case-text',text:data.body}));
   if(['published','pending'].includes(data.state))body.append(button('Retirer mon avis',()=>ask('Retirer cet avis ?','Votre retour privé sera conservé. Le retrait de l’avis est définitif.',()=>api(url+'/withdraw',{method:'POST',body:{}}),'Avis retiré.',load)));
   return;
  }
  const consent=el('input',{type:'checkbox',required:true});
  const f=el('form',{},field('Nouveau commentaire sans nom ni coordonnées','comment','textarea',{minlength:20,maxlength:500}),
   el('label',{},consent,' J’accepte de partager ma note de '+feedback.rating+'/5 et ce nouveau texte avec les demandeurs qui comparent ce profil. Mon commentaire privé reste confidentiel.'),
   el('button',{type:'submit',class:'primary',text:'Soumettre à la modération'}));
  f.addEventListener('submit',async e=>{
   e.preventDefault();
   const payload={comment:formValue(f).comment,consent:consent.checked};
   if(await action(()=>api(url,{method:'POST',body:payload}),'Avis transmis.'))await load();
  });
  body.append(f);
 }
 box.addEventListener('toggle',()=>{if(box.open&&!body.childElementCount)load()});
}

function reviewList(a){
 if(!a.shared_reviews?.length)return null;
 return el('details',{},el('summary',{text:'Avis de test récents · '+a.shared_reviews.length}),
  el('p',{class:'hint',text:'Interactions déclarées après clôture. Travaux non vérifiés.'}),
  ...a.shared_reviews.map(r=>el('p',{class:'case-text',text:r.rating+'/5 · '+r.body})));
}

function moderateReviews(n){
 const box=el('details',{class:'panel'},el('summary',{text:'Modération des avis de test'})),body=el('div');
 box.append(body);n.append(box);
 async function load(){
  const data=await action(()=>api('/moderation/reviews'));
  if(!data||!body.isConnected)return;
  clear(body);
  body.append(el('p',{text:data.items.length?'Refusez les coordonnées, données personnelles et commentaires abusifs.':'Aucun avis à examiner.'}));
  for(const item of data.items){
   const pending=item.state==='pending';
   function decide(decision){
    ask(decision==='publish'?'Publier cet avis ?':'Écarter cet avis ?',item.body,
     ()=>api('/moderation/reviews/'+item.application_id+'/'+decision,{method:'POST',body:{}}),'Décision enregistrée.',load);
   }
   body.append(el('article',{class:'item'},el('h4',{text:(pending?'En attente':'Publié')+' · '+item.rating+'/5'}),
    el('p',{class:'case-text',text:item.body}),pending?button('Publier',()=>decide('publish')):null,
    button(pending?'Refuser':'Dépublier',()=>decide('reject'))));
  }
 }
 box.addEventListener('toggle',()=>{if(box.open)load()});
}


document.addEventListener('visibilitychange',()=>{
 const access=$('#team-access');
 if(access?.open)access.refreshTeam();
});
async function renderEnterprise(target){
  const data=await api('/enterprise');
  const access=el('details',{id:'team-access',class:'panel'},el('summary',{text:'Accès salariés et missions partagées'}));
  const content=el('div');access.append(content);target.append(access);
  let request=0, draftCode='';
  async function refresh(){
   const token=++request;
   const input=content.querySelector('input[name="code"]');
   if(input)draftCode=input.value;
   if(!access.open)draftCode='';
   clear(content);
   if(!access.isConnected||!access.open||document.visibilityState==='hidden')return;
   content.append(el('p',{role:'status',text:'Vérification des accès…'}));
   try{
    const team=await api('/team');
    if(token!==request||!access.isConnected||!access.open||document.visibilityState==='hidden')return;
    teamPanel(clear(content),data,team,refresh);
    content.querySelector('input[name="code"]').value=draftCode;
   }catch(err){
    if(token!==request||!access.isConnected||err.stale)return;
    clear(content).append(el('p',{role:'alert',text:'Impossible de vérifier les accès.'}),button('Réessayer',refresh));
   }
  }
  access.addEventListener('toggle',refresh);
  access.refreshTeam=refresh;
  const overview=panel('Entreprise multi-artisans fictive','Un gestionnaire pilote les candidatures. Les salariés invités consultent leurs missions avec leur compte professionnel. Facturation simulée.');
  if(!data.enterprise){
    const f=el('form');f.append(field('Nom fictif de l’entreprise','label','text',{minlength:3,placeholder:'Atelier UCP Test'}),
      el('button',{type:'submit',class:'primary',text:'Créer mon Entreprise de test'}));
    f.addEventListener('submit',async e=>{e.preventDefault();const result=await action(()=>api('/enterprise',{method:'POST',body:{...formValue(f),revision:data.revision}}),'Entreprise de démonstration créée.');if(result)await render()});
    if(data.preview)overview.append(el('p',{class:'hint',text:'En passant en entreprise, la simulation Artisan de '+data.preview.individual+' € HT/mois sera remplacée par une base de '+data.preview.base+' € HT/mois + '+data.preview.unit+' € par profil actif. Vos candidatures et sélections sont conservées.'+(data.request_pending?' Votre demande d’accès en cours sera annulée.':'')}));
    overview.append(el('p',{class:'hint',text:'Vous devez d’abord enregistrer votre profil de gestionnaire et obtenir l’approbation fictive de l’administrateur.'}),f);
    target.append(overview);return;
  }
  const pr=data.pricing;
  const impact=delta=>'Simulation après modification : '+pr.monthly_ht+' € → '+(pr.monthly_ht+delta*(pr.per_active_artisan_ht??15))+' € HT/mois.'+(data.request_pending?' Votre demande d’accès en cours sera annulée.':'');
  overview.append(button('Voir mon abonnement',()=>go('subscription'),'link'));
  overview.append(el('p',{text:data.enterprise.label}),
    el('div',{class:'line'},el('span',{class:'chip violet',text:pr.active_artisans+' profil(s) actif(s) dans la simulation'}),
      el('span',{class:'chip',text:pr.monthly_ht+' € HT/mois — SIMULATION'})),
    el('p',{class:'quiet',text:'Base de '+(pr.base_ht??20)+' € HT/mois + '+(pr.per_active_artisan_ht??15)+' € HT/mois par profil artisan actif. Aucun prorata ni prélèvement.'}));
  overview.append(el('p',{class:'quiet',text:pr.linked_artisans_active+' profils liés actifs · Gestionnaire artisan : '+(pr.manager_counted_as_artisan?'OUI (siège actif fictif)':'NON (gestion administrative seule)')}));
  overview.append(el('p',{class:'small',text:impact(pr.manager_counted_as_artisan?-1:1)}));
  overview.append(button(pr.manager_counted_as_artisan?'Désactiver mon siège artisan fictif':'Activer mon siège artisan fictif',async()=>{
    const result=await action(()=>api('/enterprise/manager-profile',{method:'POST',body:{active:!pr.manager_counted_as_artisan,revision:data.revision}}),'Mode gestionnaire de test actualisé, sans paiement.');
    if(result)await render();
  }));
  target.append(overview);
  const formBox=panel('Ajouter un profil artisan fictif','Un profil lié représente une spécialité gérée par le compte Entreprise ; aucun login supplémentaire n’est créé.');
  const specialties=[];
  const f=el('form');f.append(field('Alias du profil','alias','text',{minlength:3,placeholder:'Équipe menuiserie test'}),
    el('fieldset',{},el('legend',{text:'Métiers exercés (1 à 5)'}),tradePicker(specialties,()=>{},true)),
    field('Communes (séparées par des virgules)','zones','text',{placeholder:'Toulouse, Blagnac'}),
    el('button',{type:'submit',class:'primary',text:'Ajouter un profil de test'}));
  f.addEventListener('submit',async e=>{e.preventDefault();const v=formValue(f);if(!specialties.length){msg('Choisissez au moins un métier pour ce profil.','error');f.querySelector('input[type=search]').focus();return}const body={revision:data.revision,alias:v.alias,trades:[...specialties],zones:v.zones.split(',').map(x=>x.trim()).filter(Boolean)};const result=await action(()=>api('/enterprise/artisans',{method:'POST',body}),'Profil artisan fictif ajouté.');if(result)await render()});
  formBox.append(el('p',{class:'hint',text:impact(1)}),f);target.append(formBox);
  const profiles=panel('Artisans liés à l’entreprise','Désactiver un profil retire ses candidatures en attente et bloque le chat de ses candidatures sélectionnées. Les participants concernés sont informés dans leurs notifications internes.');
  if(!data.members.length)profiles.append(el('p',{class:'empty',text:'Aucun profil artisan lié à ce compte de test.'}));
  for(const x of data.members){
    const line=el('div',{class:'item'},el('h4',{text:x.alias}),el('p',{text:x.trades.map(x=>trades[x]||x).join(' · ')+' — '+x.zones.join(', ')}),
      el('span',{class:'chip',text:x.is_active?'Actif — facturation fictive':'Inactif — non comptabilisé'}));
    if(Number.isInteger(x.application_count)){
     line.append(el('p',{class:'small',text:x.application_count+(x.application_count>1?' candidatures':' candidature')+' au total · '+x.pending_count+' en attente · '+x.selected_count+(x.selected_count>1?' sélections':' sélection')+' sur des projets en cours.'}));
     if(x.application_count)line.append(button('Voir ses candidatures',()=>go('applications',{memberId:x.id})));
    }
    line.append(button(x.is_active?'Désactiver ce profil':'Réactiver ce profil',()=>ask(
      x.is_active?'Désactiver ce profil lié ?':'Réactiver ce profil lié ?',
      impact(x.is_active?-1:1)+' '+(x.is_active?(Number.isInteger(x.pending_count)?'Au dernier chargement : '+x.pending_count+' en attente, '+x.selected_count+' sélection(s) sur des projets en cours. ':'')+'Tout accès salarié à ce profil sera révoqué définitivement. Les candidatures en attente de « '+x.alias+' » seront retirées. Les sélections restent dans le suivi, mais leurs messages deviennent inaccessibles tant que ce profil est inactif. Les participants concernés recevront une notification interne. Aucun prélèvement réel.':'Les candidatures retirées ne seront pas rétablies. Le chat sera de nouveau contrôlé selon toutes les autorisations ; la réactivation ne garantit pas son ouverture. Les participants concernés recevront une notification interne. Aucun prélèvement réel.'),
      ()=>api(`/enterprise/artisans/${x.id}/set-active`,{method:'POST',body:{active:!x.is_active,revision:data.revision}})
    )));profiles.append(line);
  }
  target.append(profiles);
}

function recoveryPanel(sessions){
 const box=panel('Code de secours','Préparez un code avant d’oublier votre mot de passe. Il fonctionne une seule fois pendant 90 jours. Aucun e-mail ne sera envoyé.');
 const state=el('p',{role:'status'}),actions=el('div',{class:'row'});
 const date=value=>new Date(value*1000).toLocaleString('fr-FR');
 function paint(expires){
  state.textContent=expires?'Code actif jusqu’au '+date(expires)+'.':'Aucun code actif.';
  actions.replaceChildren(button(expires?'Remplacer le code':'Créer un code de secours',()=>manage('create')));
  if(expires)actions.append(button('Révoquer le code',()=>manage('revoke'),'link'));
 }
 function manage(operation){
  const create=operation==='create';
  const password=el('input',{type:'password',required:true,autocomplete:'current-password',maxlength:128});
  const submit=el('button',{type:'submit',class:'primary',text:create?'Générer le code':'Confirmer la révocation'});
  const notice=el('p',{role:'alert',class:'hint'});
  const form=el('form',{},el('p',{text:create?'Le nouveau code remplacera tout code précédent. Gardez-le hors de cet appareil.':'Le code actuel ne pourra plus servir à récupérer votre compte.'}),
    el('label',{},'Mot de passe actuel',password),notice,submit);
  const dialog=$('#dialog');
  showDialog(create?'Créer un code de secours':'Révoquer mon code',form);
  const epoch=dialogEpoch;
  const current=()=>epoch===dialogEpoch&&dialog.open&&form.isConnected;
  dialog.addEventListener('close',()=>{password.value='';if(!dialog.open&&form.isConnected)form.remove()},{once:true});
  form.addEventListener('submit',async e=>{
   e.preventDefault();
   if(acting||submit.disabled)return;
   submit.disabled=true;notice.textContent='Vérification en cours…';
   const body={operation,current_password:password.value};password.value='';
   const result=await action(async()=>{
    try{return await api('/account/recovery',{method:'POST',body})}
    catch(err){
     if(current())notice.textContent=err.retryable?'Résultat incertain. Actualisez Mon compte avant de recommencer.':err.message;
     throw err;
    }
   });
   if(!result){submit.disabled=false;return}
   if(box.isConnected)paint(result.expires);
   if(!current())return;
   if(!create){dialog.close();return}
   const value=el('input',{type:'text',readonly:'',autocomplete:'off',spellcheck:'false','aria-label':'Votre code de secours',value:result.code});
   const copy=button('Copier le code',async()=>{
    value.focus();value.select();
    try{await navigator.clipboard.writeText(value.value);notice.textContent='Code copié. Conservez-le dans un endroit sûr.'}
    catch{notice.textContent='Le code est sélectionné. Copiez-le manuellement.'}
   });
   notice.textContent='Ce code ne sera plus affiché après fermeture. Ne le communiquez à personne.';
   form.replaceChildren(notice,value,copy,button('J’ai conservé mon code',()=>dialog.close(),'primary'));
   value.focus();value.select();
   const discard=()=>{value.value='';window.removeEventListener('pagehide',discard)};
   dialog.addEventListener('close',discard,{once:true});
   window.addEventListener('pagehide',discard,{once:true});
  });
 }
 box.append(state,actions);
 paint(sessions.recovery_expires);
 return box;
}

function openRecovery(){
 const token=el('input',{type:'password',name:'token',autocomplete:'off',autocapitalize:'none',spellcheck:'false',minlength:20,maxlength:128,required:true});
 const next=el('input',{type:'password',name:'password',autocomplete:'new-password',minlength:12,maxlength:128,required:true});
 const confirm=el('input',{type:'password',autocomplete:'new-password',maxlength:128,required:true});
 const status=el('p',{role:'alert',class:'hint'});
 const submit=el('button',{type:'submit',class:'primary',text:'Réinitialiser mon mot de passe'});
 const form=el('form',{},el('p',{text:'Utilisez le code créé dans Mon compte ou le code temporaire fourni par l’opérateur de test. Toutes vos sessions seront fermées.'}),
  el('label',{},'Code de secours ou code temporaire',token),
  el('label',{},'Nouveau mot de passe (12 caractères minimum)',next),
  el('label',{},'Confirmer le nouveau mot de passe',confirm),status,submit,
  el('details',{},el('summary',{text:'Je n’ai pas de code'}),el('p',{text:'Si vous êtes encore connecté sur un autre appareil et connaissez votre mot de passe, créez un code dans Mon compte. Sinon, contactez la personne qui organise votre test. La préproduction ne distribue pas de codes par e-mail.'})));
 const dialog=$('#dialog');
 showDialog('Récupérer votre accès',form);
 const epoch=dialogEpoch;
 dialog.addEventListener('close',()=>{form.reset();if(!dialog.open&&form.isConnected)form.remove()},{once:true});
 form.addEventListener('submit',async e=>{
  e.preventDefault();
  if(acting||submit.disabled)return;
  if(next.value!==confirm.value){status.textContent='Les mots de passe doivent être identiques.';confirm.focus();return}
  submit.disabled=true;status.textContent='Réinitialisation en cours…';
  const body={token:token.value.trim(),password:next.value};
  const result=await action(async()=>{
   try{return await api('/v4/account/reset',{method:'POST',body})}
   catch(err){
    status.textContent=err.retryable?'Confirmation non reçue. Essayez de vous connecter avec votre nouveau mot de passe avant de recommencer.':err.message;
    throw err;
   }
  });
  submit.disabled=false;
  if(!result||dialogEpoch!==epoch||!dialog.open)return;
  form.reset();dialog.close();authTab(false);
  $('#login-form [name=password]').value='';
  msg('Mot de passe remplacé. Reconnectez-vous puis créez un nouveau code de secours.','success',false);
  $('#login-form [name=email]').focus();
 });
}

function passwordPanel(available){
 const box=panel('Mot de passe',available?'Enregistrez votre nouveau mot de passe, puis reconnectez-vous. Toutes les sessions seront fermées et tout code de secours sera invalidé.':'Le mot de passe de ce compte de démonstration est géré par l’opérateur.');
 if(!available)return box;
 const current=el('input',{name:'current_password',type:'password',autocomplete:'current-password',maxlength:128,required:true});
 const next=el('input',{name:'new_password',type:'password',autocomplete:'new-password',minlength:12,maxlength:128,required:true});
 const confirm=el('input',{type:'password',autocomplete:'new-password',required:true});
 const form=el('form',{},el('label',{},'Mot de passe actuel',current),el('label',{},'Nouveau mot de passe (12 caractères minimum)',next),
  el('label',{},'Confirmer le nouveau mot de passe',confirm),el('button',{type:'submit',class:'primary',text:'Changer mon mot de passe'}));
 const resetValidity=()=>confirm.setCustomValidity('');
 next.addEventListener('input',resetValidity);
 confirm.addEventListener('input',resetValidity);
 form.addEventListener('submit',async event=>{
  event.preventDefault();
  if(acting)return;
  if(next.value!==confirm.value){
   confirm.setCustomValidity('Les deux nouveaux mots de passe doivent être identiques.');
   confirm.reportValidity();
   return;
  }
  const result=await action(()=>api('/account/password',{method:'POST',body:formValue(form)}));
  form.reset();
  if(!result)return;
  await clearAccountSession();
  authTab(false);
  msg('Mot de passe modifié. Reconnectez-vous avec le nouveau mot de passe.','success');
 });
 box.append(form);
 return box;
}

function devicePanel(sessions){
 const list=el('details',{class:'account-history'},el('summary',{text:'Sessions ouvertes · '+sessions.active_sessions}),
  el('p',{class:'hint',text:'Une session correspond à une connexion. Le navigateur et l’appareil indiqués sont approximatifs. Plusieurs sessions peuvent appartenir au même appareil.'}));
 const when=t=>new Date(t*1000).toLocaleString('fr-FR');
 for(const device of sessions.devices){
  const block=el('article',{class:'item'},el('h4',{text:device.family+(device.current?' · Session actuelle':'')}),
   device.started?el('p',{class:'small',text:'Connexion le '+when(device.started)}):null,
   el('p',{class:'small',text:'Expiration le '+when(device.expires)}));
  if(!device.current&&device.reference){
   const remove=button('Déconnecter cette session',()=>ask('Déconnecter cette session ?',
    device.family+' · Expiration le '+when(device.expires)+'. Votre session actuelle restera ouverte.',
    ()=>api('/account/sessions/'+device.reference+'/revoke',{method:'POST'}),'Session déconnectée.'));
   remove.setAttribute('aria-label','Déconnecter cette session · '+device.family+' · expiration le '+when(device.expires));
   block.append(remove);
  }
  list.append(block);
 }
 list.append(button('Actualiser les sessions',()=>render(),'link'));
 return list;
}

async function renderPersonalData(target){
  target.append(heading('Mon compte','Retrouvez vos informations personnelles, les réglages de votre session et vos données.'));
  const box=panel('Mes informations','Données fictives uniquement dans cette préproduction privée.');
  const data=await api('/account/overview');
  const form=el('form',{},field('Votre nom affiché','name','text',{value:data.user.name,minlength:2,maxlength:100}),el('button',{type:'submit',text:'Enregistrer mon nom',class:'outline'}));form.addEventListener('submit',async e=>{e.preventDefault();const r=await action(()=>api('/v4/account',{method:'PUT',body:formValue(form)}),'Nom enregistré.');if(r){appState.user.name=r.name;render()}});box.append(form);
  box.append(el('p',{text:`Compte : ${data.user.name} · ${data.user.email} · rôle ${data.user.role}`}));
  if(data.user.login_alias)box.append(el('p',{text:'Identifiant de connexion : '+data.user.login_alias}));
  box.append(el('p',{text:`Projets personnels : ${data.counts.projects} · Candidatures : ${data.counts.applications} · Messages écrits : ${data.counts.messages}`}));
  const sessions=data.sessions;
  if(sessions.devices?.length)box.append(devicePanel(sessions));
  else box.append(el('p',{class:'quiet',text:`Sessions actives dans ce laboratoire : ${sessions.active_sessions}`}));
  if(sessions.active_sessions>1)box.append(button('Déconnecter les autres sessions',async()=>{
    const result=await action(()=>api('/account/sessions/revoke-others',{method:'POST'}),'Les autres sessions ont été invalidées.');
    if(result)await render();
  }));
  const log=panel('Mes actions de démonstration','Journal limité à vos 50 événements les plus récents ; aucune activité d’un autre compte.');
  if(!data.activity.length)log.append(el('p',{class:'empty',text:'Pas encore d’événement suivi.'}));
  const eventLabel={candidate_save:'Candidature ajoutée aux favoris privés',candidate_unsave:'Favori privé retiré',candidate_review:'Examen de candidature confirmé',proof_submitted:'Attestation fictive déposée',proof_removed:'Attestation retirée',proof_opened:'Pièce consultée',proof_accepted:'Pièce acceptée en simulation',proof_rejected:'Remplacement de pièce demandé',support_created:'Ouverture d’une demande',support_reopen:'Réouverture d’une demande',support_supplement:'Complément envoyé',support_reply:'Réponse au support',question_support:'Demande de précisions',subscription_requested:'Demande d’accès de test',subscription_withdrawn:'Demande retirée',subscription_cancelled:'Résiliation de test',subscription_activated:'Accès accordé',subscription_declined:'Demande refusée',registry_active:'Consultation du registre · établissement actif',registry_closed:'Consultation du registre · établissement fermé',registry_unavailable:'Registre indisponible',registry_not_found:'Aucun résultat public',registry_restricted:'Diffusion limitée',registry_ceased:'Entreprise cessée',registry_inconclusive:'Résultat inconclusif',session_removed:'Autres sessions déconnectées',password_changed:'Mot de passe modifié',password_recovered:'Accès récupéré par code',recovery_created:'Code de secours créé',recovery_revoked:'Code de secours révoqué',team_granted:'Lecture des missions accordée',team_removed:'Accès salarié retiré',team_invited:'Invitation créée',team_requested:'Accès demandé',review_submitted:'Avis soumis',review_withdrawn:'Avis retiré',trade_declared:'Déclaration professionnelle enregistrée'};
  for(const event of data.activity)log.append(el('p',{class:'mini',text:new Date(event.created_at).toLocaleString('fr-FR')+' · '+(eventLabel[event.action]||event.action+' · '+event.target_type+' #'+event.target_id)}));
  box.append(button('Télécharger mon export JSON local',async()=>{
    const epoch=renderEpoch;
    const exported=await action(()=>api('/account/export',{timeoutMs:60000}));
    if(!exported||epoch!==renderEpoch||!box.isConnected)return;
    const blob=new Blob([JSON.stringify(exported,null,2)],{type:'application/json'});
    const url=URL.createObjectURL(blob);const a=el('a',{href:url,download:'ucp-lab-donnees-fictives.json'});
    document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }));
  const history=el('details',{class:'account-history'},el('summary',{text:'Afficher mon historique d’activité'}),log);
  target.append(box,passwordPanel(sessions.password_change_available));
  if(sessions.recovery_available)target.append(recoveryPanel(sessions));
  target.append(history);
}
async function loadCatalog(){catalog=(await api('/catalog')).items;for(const t of catalog)trades[t.id]=t.label}
let entrySpace='requester';
function selectEntrySpace(role,focus=false){
 if(!['requester','professional'].includes(role))return;
 entrySpace=role;const pro=role==='professional';
 $('#space-requester').setAttribute('aria-pressed',String(!pro));$('#space-professional').setAttribute('aria-pressed',String(pro));
 $('#welcome-eyebrow').textContent=pro?'ESPACE PROFESSIONNEL':'ESPACE PARTICULIER';
 clear($('#welcome-title')).append(pro?'Les bons chantiers.':'Les bons pros.',el('br'),pro?'Pour votre ': 'Pour vos ',el('span',{text:pro?'savoir-faire.':'projets de travaux.'}));
 $('#welcome-description').textContent=pro?'Trouvez les projets accessibles dans vos métiers et vos communes. Proposez votre candidature et suivez vos échanges.':'Décrivez vos travaux, comparez les candidatures et choisissez avec qui échanger.';
 const steps=pro?['Présentez vos métiers et vos communes','Trouvez des projets adaptés','Suivez vos candidatures et vos échanges']:['Décrivez votre besoin','Comparez les candidatures reçues','Choisissez et échangez avec le professionnel'];
 clear($('#welcome-steps')).append(...steps.map((text,i)=>el('p',{},el('b',{text:'0'+(i+1)}),text)));
 $('#auth-title').textContent=pro?'Votre espace professionnel.':'Votre espace particulier.';
 $('#auth-space').textContent=pro?'Votre activité, vos candidatures et vos messages.':'Vos demandes, vos brouillons et vos échanges.';
 $('#register-form [name=role]').value=role;
 $('#login-form [name=email]').placeholder='Votre identifiant ou email de test';
 if(!appState.user)document.body.dataset.space=role;
 if(focus)$('#auth-title').focus();
}
$('#space-requester').addEventListener('click',()=>selectEntrySpace('requester'));
$('#space-professional').addEventListener('click',()=>selectEntrySpace('professional'));
$('#register-form [name=role]').addEventListener('change',e=>selectEntrySpace(e.target.value));
selectEntrySpace(location.pathname==='/professionnel'?'professional':'requester');
function authTab(register){$('#tab-login').classList.toggle('selected',!register);$('#tab-register').classList.toggle('selected',register);$('#login-form').hidden=register;$('#register-form').hidden=!register;msg('')}
$('#tab-login').addEventListener('click',()=>authTab(false));$('#tab-register').addEventListener('click',()=>authTab(true));
$('#login-form').addEventListener('submit',async e=>{e.preventDefault();const r=await action(()=>api('/login',{method:'POST',body:formValue(e.currentTarget)}));if(r){$('#login-form [name=password]').value='';appState.user={id:r.user_id,name:r.name,role:r.role,notification_view:r.notification_view};appState.projectFilters=null;appState.favoriteFilters=null;appState.csrf=r.csrf;appState.view=null;const token=renderEpoch+1;await render();if(token===renderEpoch)focusPageHeading()}});
$('#register-form').addEventListener('submit',async e=>{e.preventDefault();const d=formValue(e.currentTarget);const r=await action(()=>api('/register',{method:'POST',body:d}));if(r){$('#register-form [name=password]').value='';UCPAnalytics.track('account_created',{role:d.role});authTab(false);$('#login-form [name=email]').value=d.email;$('#login-form [name=password]').focus();msg('Votre compte de test est créé. Connectez-vous pour commencer.','success')}});
function clearAccountSession(){
 $('#login-form').reset();$('#register-form').reset();selectEntrySpace(entrySpace);
 $('#dialog').close();clear($('#dialog-content'));clear($('#view'));
 appState.user=null;appState.csrf=null;appState.view=null;appState.projectFilters=null;appState.favoriteFilters=null;
 stopDraft();UCPAnalytics.reset();
 return render();
}
$('#signal-shortcut').addEventListener('click',()=>go('notifications',{showUnread:true}));
$('#logout').addEventListener('click',async()=>{const r=await action(()=>api('/logout',{method:'POST'}));if(r)await clearAccountSession()});
$('#beta-start').addEventListener('click',openBetaGuide);
$('#beta-help').addEventListener('click',openBetaGuide);
// Keep the fragment reserved for routing, including while editing a draft.
$('.skip').addEventListener('click',event=>{
 if(event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return;
 event.preventDefault();
 if(!appState.user){$('#main').focus();return}
 setNavigationOpen(false);
 focusPageHeading();
});
$('.sidebar').addEventListener('focusout',event=>{
 const next=event.relatedTarget;
 if(next instanceof Element&&!event.currentTarget.contains(next))setNavigationOpen(false);
});
$('#navigation-toggle').addEventListener('click',()=>setNavigationOpen($('#navigation-toggle').getAttribute('aria-expanded')!=='true'));
document.addEventListener('pointerdown',event=>{
 const toggle=$('#navigation-toggle'),sidebar=$('.sidebar');
 if(toggle.getAttribute('aria-expanded')==='true'&&event.target instanceof Element&&!sidebar.contains(event.target))
  setNavigationOpen(false);
});
$('.sidebar').addEventListener('keydown',e=>{if(e.key==='Escape'&&$('#navigation-toggle').getAttribute('aria-expanded')==='true'){e.preventDefault();setNavigationOpen(false);$('#navigation-toggle').focus()}});
$('#dialog').addEventListener('close',()=>{if($('#dialog').open)return;const previous=dialogReturnFocus;dialogReturnFocus=null;if(previous===false)return;if(previous?.isConnected&&!previous.disabled&&!previous.closest('[hidden],dialog:not([open])'))previous.focus();else focusPageHeading()});
$('#dialog-close').addEventListener('click',()=>$('#dialog').close());
$('#release-notes').addEventListener('click',()=>{
 const details=el('div',{class:'release-notes-dialog'},
  el('p',{text:'Mise à jour du 30 décembre 2026 · Bêta privée'}),
  el('p',{text:'La liste des échanges se met à jour toutes les 30 secondes lorsque Messages est visible et au retour de la connexion. Le bouton « Actualiser les échanges » permet de vérifier plus tôt.'}),
  el('p',{text:'Dans Messages, filtrez les échanges avec des alertes non lues. Vous pouvez marquer les alertes du fil ouvert comme lues sans modifier celles des autres conversations.'}),
  el('p',{text:'Si vous envoyez un message pendant le chargement de la conversation, le fil se met à jour dès la fin de la lecture en cours. Votre message est envoyé une seule fois.'}),
  el('p',{text:'Dans un échange, « Écrire un message » rejoint la zone de saisie. « Retour aux échanges » retrouve la liste sans effacer votre texte tant que la messagerie reste ouverte.'}),
  el('p',{text:'Au clavier, activez « Aller au contenu » pour rejoindre le titre de la rubrique en cours sans quitter votre formulaire. Échap referme le menu mobile.'}),
  el('p',{text:'Depuis votre accueil, ouvrez un échange récent dans le détail de votre activité. Les particuliers peuvent aussi retrouver la dernière version de leur brouillon et examiner les candidatures en attente.'}),
  el('p',{text:'Dans Mon profil, consultez le statut public du SIRET de test après confirmation. Les corrections demandées par l’administration figurent dans Notifications.'}),
  el('ul',{},
   el('li',{text:'Dans Mon compte, créez un code de secours à usage unique et conservez-le hors de votre appareil. Si vous oubliez votre mot de passe, choisissez « Récupérer l’accès à mon compte » à la connexion.'}),
   el('li',{text:'Consultez les sessions ouvertes et déconnectez un navigateur précis. L’export des messages et photos se charge uniquement à votre demande.'}),
   el('li',{text:'Dans Notifications, choisissez un sujet et un état de lecture, puis cliquez sur « Mémoriser cette vue ». Les autres alertes restent disponibles.'}),
   el('li',{text:'Dans Mon entreprise, un gestionnaire peut inviter un salarié à consulter les missions de son profil. Il doit confirmer la référence de la demande avant de lui ouvrir l’accès.'}),
   el('li',{text:'Après la clôture du chantier, vous pouvez proposer un avis séparé de votre commentaire privé. Un modérateur l’examine avant son affichage dans les candidatures.'})
  ),
  el('details',{},el('summary',{text:'Changements précédents · 2 décembre 2026'}),
  el('ul',{},
   el('li',{text:'Assistance : recherchez vos demandes par numéro et par état, y compris les dossiers plus anciens.'}),
   el('li',{text:'Notifications : lisez directement la réponse à votre demande d’assistance ou à votre signalement et retrouvez le texte envoyé.'}),
   el('li',{text:'Accueil professionnel : retrouvez les sélections dont la messagerie est indisponible et ouvrez la candidature concernée.'}),
   el('li',{text:'Mes candidatures : filtrez les sélections par accès à la messagerie et retrouvez vos filtres après un échange ou un retrait.'}),
   el('li',{text:'Mes projets : ouvrez directement les candidatures en attente et poursuivez leur examen sur le même chantier après un refus.'}),
   el('li',{text:'Candidatures : choisissez un artisan depuis le comparatif et retrouvez le profil retenu dans la conversation.'}),
   el('li',{text:'Entreprise : choisissez les métiers de vos artisans par leur nom et consultez les candidatures de chaque profil depuis Mon entreprise.'}),
   el('li',{text:'Professionnels : filtrez les chantiers selon vos candidatures, enregistrez ce critère et retrouvez votre candidature depuis les résultats ou vos favoris.'}),
   el('li',{text:'Après la clôture d’un projet avec un professionnel sélectionné, retrouvez le retour privé depuis votre accueil ou depuis Mes projets. Vous pouvez ensuite relire votre évaluation.'}),
   el('li',{text:'Sur votre accueil, retrouvez les candidatures à examiner et ouvrez le chantier concerné. Une notification de message peut aussi vous conduire directement au bon échange.'}),
   el('li',{text:'Depuis les notifications et les tableaux de bord, ouvrez la candidature concernée. Dans Mes candidatures, combinez un statut avec le nom du chantier, la ville, le métier ou le nom de l’artisan.'}),
   el('li',{text:'Accueil particulier : une prochaine étape adaptée à vos annonces, brouillons ou conversations. Les statistiques sont dans « Voir toute mon activité ».'}),
   el('li',{text:'Accueil professionnel : accès direct aux chantiers et à l’action prioritaire selon votre profil et vos candidatures.'}),
   el('li',{text:'Dans une conversation, consultez la description, le budget, les dimensions et les photos du chantier sans perdre votre saisie.'}),
   el('li',{text:'Notifications : filtrez par sujet et marquez un seul sujet comme lu. Les nouvelles alertes arrivées depuis le chargement restent à lire.'}),
   el('li',{text:'Messagerie privée : retrouvez les 40 derniers messages, remontez les échanges précédents et conservez votre saisie quand vous changez de conversation dans cette rubrique.'}),
   el('li',{text:'Menu professionnel : quatre rubriques principales ; favoris, entreprise, compte et autres fonctions dans « Mon activité et réglages ».'}),
   el('li',{text:'Recherche : filtres particuliers et professionnels séparés ; métier et commune visibles en premier pour les professionnels.'}),
   el('li',{text:'Artisans : spécialités et zones plus lisibles ; informations détaillées repliables et vérifications non réalisées clairement signalées.'}),
   el('li',{text:'Artisans : ajout d’une photo facultative par réalisation textuelle enregistrée, accessible depuis les candidatures autorisées et leur comparateur. Les photos restent déclaratives et non certifiées.'}),
   el('li',{text:'Yahya : lorsqu’il améliore un brouillon existant, la proposition reprend le même brouillon sans créer de doublon ; photos privées, budget et dimensions sont conservés jusqu’à confirmation du demandeur.'}),
   el('li',{text:'Yahya : le bouton « Arrêter cette réponse » permet d’interrompre une attente sans perdre sa question. Après un échec du modèle 3B, « Essayer le modèle léger (1,5B) » relance la même question sans doublon ; les réponses trop vagues ou répétitives sont rejetées.'}),
   el('li',{text:'Yahya : sur un navigateur sans WebGPU, des raccourcis clairs ouvrent les rubriques UCP sans faire semblant de générer une réponse IA ; sur un appareil WebGPU sans Worker, le moteur tente une exécution directement dans la page.'}),
   el('li',{text:'Espace professionnel : quatre compteurs visibles dès l’accueil pour les chantiers accessibles, candidatures en attente, candidatures sélectionnées et conversations autorisées. Une information indisponible n’est jamais remplacée par un faux zéro.'}),
   el('li',{text:'Recherche professionnelle : filtres rapides « Dès que possible », « Dans le mois » et « 7 derniers jours » ; les métiers et communes déjà choisis restent inchangés.'}),
   el('li',{text:'Mes candidatures : cartes cliquables pour consulter les demandes en attente, sélectionnées ou terminées, avec accès direct aux candidatures sélectionnées depuis l’accueil.'}),
   el('li',{text:'Sur téléphone : un bouton « Installer UCP sur ce téléphone » ouvre la procédure PWA depuis le tableau de bord ; aucune installation automatique et pas de publication sur les stores.'}),
   el('li',{text:'Sur téléphone : les fenêtres s’ouvrent sans afficher immédiatement le clavier ; le menu se ferme au toucher extérieur, et les notifications de connexion disposent d’un bouton Masquer.'}),
   el('li',{text:'Accessibilité : navigation repliable aussi sur les fenêtres de 681 à 960 pixels CSS (dont le zoom à 200 % sur certains écrans), formulaires plus lisibles et états sélectionnés visibles en contraste renforcé.'}),
   el('li',{text:'Bêta privée : un guide de parcours distinct pour particuliers et professionnels et un formulaire de retour transmis à Assistance, sans paiement réel ni création automatique de compte.'}),
   el('li',{text:'Administration bêta : états des profils et accès aux conversations calculés sur les comptes de test, filtres en lecture seule, retrait ciblé des échanges et suspension du profil avec confirmation.'}),
   el('li',{text:'Messagerie mobile : un seul défilement pour la liste de conversations, sélection tactile lisible et saisie de message plus confortable.'}),
   el('li',{text:'Messagerie : recherche locale par projet ou interlocuteur et ouverture du fil sur clic explicite. Les droits restent vérifiés par le serveur à chaque accès.'}),
   el('li',{text:'Premier échange : la confirmation d’un professionnel, le raccourci sur une candidature sélectionnée et la notification de nouveau message ouvrent directement la conversation du projet.'}),
   el('li',{text:'Envoi de message : le bouton exige un texte non vide, indique les envois non confirmés et propose un réessai avec le même identifiant pour éviter les doublons. Aucun renvoi automatique.'}),
   el('li',{text:'Assistance : suivi des signalements filtrable par statut, pagination et compteurs limités aux dossiers chargés ; accès direct à l’assistance depuis les conversations.'}),
   el('li',{text:'Notifications : chaque événement reconnu propose un accès direct à la rubrique concernée (projets, candidatures, messages, assistance ou compte), sans exposer de dossier privé.'}),
   el('li',{text:'Navigation : le retour et l’avancement du navigateur fonctionnent entre les rubriques avec sauvegarde du brouillon avant de quitter.'}),
   el('li',{text:'Annonce de chantier : une liste des trois conditions nécessaires s’actualise pendant la saisie et le récapitulatif permet de revenir corriger les travaux ou les détails.'}),
   el('li',{text:'Mes projets : un tableau de suivi affiche vos brouillons et les annonces ouvertes, sélectionnées ou terminées avec des raccourcis qui appliquent les filtres correspondants.'}),
   el('li',{text:'Annonce de chantier : renseignez une surface, une longueur, une largeur ou une hauteur dans l’étape « Les détails ». Ces mesures facultatives sont enregistrées avec le brouillon, visibles dans le projet et modifiables avant sélection.'})
  ),
  ),
  el('p',{class:'small muted',text:'Version 2026.12.30. Les modifications concernent les espaces connectés. Une partie des informations est accessible après ouverture des sections repliables.'})
 );
 showDialog('Les nouveautés UX/UI d’UCP',details);
});
$('#privacy-open').addEventListener('click',()=>showDialog('Vos données dans cette version',el('div',{},el('p',{text:'Cette version privée conserve les comptes, projets et messages dans la base de cet environnement (PostgreSQL en préproduction, SQLite en local). N’utilisez que des données fictives. UCP conserve pour vos sessions la famille de navigateur et d’appareil ainsi que les horaires de connexion et d’expiration. Aucun enregistrement vidéo de votre navigation, traceur PostHog ni paiement n’est activé.'}),el('p',{text:'Les photos sont réencodées sans métadonnées GPS. Elles ne sont accessibles qu’à leur propriétaire, à la modération et au professionnel sélectionné autorisé.'}),el('p',{text:'L’export est disponible dans Mon compte. La suppression d’un compte ayant un historique nécessite une intervention opérateur. Les conditions et durées de conservation doivent être validées avant toute ouverture.'}))));
$('#reset-open').addEventListener('click',openRecovery);
const guidedHelp=(window.UCPAssistantAI||window.UCPGuidedHelp)?.create({
 local:window.UCPLocalAI||{status:()=>({configured:false,reason:'Moteur local introuvable.'}),send:async()=>{throw Error('Moteur local introuvable.')},reset:()=>{}},
 search:async filters=>{
  const actor=appState.user;
  if(actor?.role!=='professional')return false;
  const allowed=new Set(catalog.filter(t=>t.active!==false).map(t=>t.id));
  if(filters.trade&&!allowed.has(filters.trade))return false;
  const values={};
  for(const k of ['q','trade','town','timing','published_within','radius_km','budget_from','budget_to','sort'])if(filters[k]!=null&&filters[k]!=='')values[k]=filters[k];
  appState.projectFilters={owner:actor.id,values};
  $('#dialog').close();await go('projects');return true;
 },
 el,button,context:()=>{
  const actor=appState.user,role=actor?.role;
  return {actor,session:appState.csrf,role,catalog,wizardStep:currentDraft?wizardStep:null,
   draftContext:role==='requester'&&currentDraft?draftContent(currentDraft):null,
   searchContext:role==='professional'&&appState.projectFilters?.owner===actor.id?{...appState.projectFilters.values}:null};
 },
 show:content=>{
  showDialog('Yahya',content);
  $('#dialog-title').append(el('span',{class:'ai-chat-subtitle',text:'Assistant IA'}));
 },close:()=>$('#dialog').close(),
 navigate:async view=>{const allowed=appState.user?.role==='professional'?['profile','projects','favorites','applications','conversations','support']:['projects','conversations','support'];if(!allowed.includes(view))return;$('#dialog').close();await go(view)},
 apply:async proposal=>{
  const actor=appState.user,session=appState.csrf,previous=currentDraft,dialogToken=dialogEpoch;
  if(actor?.role!=='requester')return false;
  if(previous){const saved=await action(saveDraft);if(!saved)return false}
  if(actor!==appState.user||session!==appState.csrf||currentDraft!==previous||dialogToken!==dialogEpoch||!$('#dialog').open)return false;
  if(proposal.trades.some(id=>!catalog.some(t=>t.id===id&&t.active!==false)))return false;
  if(previous){
   // AI text can replace draft wording, never its identity, private photos, budget or version.
   const revised={...previous,title:proposal.title,description:proposal.description,
    town:proposal.town,trades:[...proposal.trades],timing:proposal.timing};
   const before=draftFingerprint(previous);
   stopDraft();$('#dialog').close();appState.view='projects';menu();startWizard(revised);
   const pending=draftState(currentDraft);
   pending.lastSaved=before;
   pending.changed=true;
   pending.observed=draftFingerprint(currentDraft);
   queueDraftAutosave(currentDraft);
   msg('La proposition de Yahya a été insérée dans votre brouillon existant. Vérifiez vos modifications avant de publier.','success',false);
   return true;
  }
  stopDraft();$('#dialog').close();appState.view='projects';menu();startWizard(proposal);return true;
 }
})||null;
function openGuidedHelp(){if(guidedHelp)guidedHelp.open();else msg('L’assistant n’a pas pu être chargé. Rechargez la page pour réessayer.','error')}

$('#chatbot-launcher').addEventListener('click',openGuidedHelp);
window.addEventListener('beforeunload',e=>{if(draftUnsaved()){e.preventDefault();e.returnValue=''}});
(async()=>{try{await loadCatalog();try{const me=await api('/session');appState.user=me;appState.csrf=me.csrf}catch{}await render()}catch(e){msg('Le serveur ne répond pas. Démarrez UCP puis rechargez cette page.','error')}})();

