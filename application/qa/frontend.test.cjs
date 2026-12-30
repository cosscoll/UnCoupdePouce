/* DOM simulation, not a real browser, rendering or accessibility audit. */
const {JSDOM}=require('jsdom');
const fs=require('node:fs');
const path=require('node:path');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const root=path.join(__dirname,'../backend/static');
const tick=()=>new Promise(r=>setTimeout(r,12));
async function boot(overrides={},configure=null,url='http://localhost:8765/#projects'){
 const dom=new JSDOM(fs.readFileSync(path.join(root,'index.html'),'utf8'),{url,runScripts:'outside-only'});
 const w=dom.window,calls=[];
 w.structuredClone=structuredClone;w.AbortSignal.timeout=AbortSignal.timeout;
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true};
 w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'))};
 w.crypto.randomUUID=crypto.randomUUID;
 const defaults={'/api/catalog':{items:JSON.parse(fs.readFileSync(path.join(root,'../taxonomy.json'),'utf8'))},'/api/session':{id:1,name:'Camille',role:'requester',csrf:'test-token'},'/api/projects':{items:[]},'/api/saved-searches':{items:[],limit:10},'/api/v4/drafts':{items:[]},'/api/my-profile':{profile:null},'/api/v4/reports':{items:[],next_before_id:null},'/api/v4/support':{items:[],next_before_id:null,categories:{other:'Autre demande'}},'/api/v4/admin/support':{items:[],next_before_id:null,categories:{other:'Autre demande'}}};
 w.fetch=async(url,opts={})=>{
  const call={url,method:opts.method||'GET',body:opts.body?JSON.parse(opts.body):null,headers:opts.headers};calls.push(call);
  let r=overrides[call.method+' '+url]??overrides[url]??defaults[url];
  if(typeof r==='function')r=await r(call);
  if(r===undefined)throw Error('Unhandled mock route: '+call.method+' '+url);
  return {ok:!(r.status>=400),status:r.status||200,json:async()=>r.data??r};
 };
 if(configure)configure(w);
 w.eval(fs.readFileSync(path.join(root,'analytics.js'),'utf8'));
 w.eval(fs.readFileSync(path.join(root,'guided-help.js'),'utf8'));
 new (require('node:vm').Script)(fs.readFileSync(path.join(root,'app.js'),'utf8')).runInContext(dom.getInternalVMContext());
 await tick();return {dom,w,calls,close:()=>w.close()};
}
function input(w,selector,value){const n=w.document.querySelector(selector);assert.ok(n,selector);n.value=value;n.dispatchEvent(new w.Event('input',{bubbles:true}));}
function submit(w,selector){w.document.querySelector(selector).dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));}

test('F46 conversations can be searched locally and opened only on explicit selection',async()=>{
 const x=await boot({
  '/api/session':{id:2,name:'Artisan',role:'professional',csrf:'pro-token'},
  '/api/conversations':{items:[
   {application_id:11,title:'Rénovation de salle de bains',peer:'Alice'},
   {application_id:12,title:'Réparation cuisine',peer:'Benoît',last_message_at:'2026-12-01T10:00:00Z'},
   {application_id:13,title:'Isolation toiture',peer:'Chloé'}
  ]},
  'GET /api/conversations/12/messages?limit=40':{items:[{id:52,sender_id:5,body:'Bonjour pour la cuisine.',created_at:'2026-11-05T14:00:00Z'}]}
 },null,'http://localhost:8765/professionnel#conversations');
 try{
  const d=x.w.document;
  assert.equal(d.querySelectorAll('.conversation-choice').length,3);
  assert.match(d.querySelector('.conversation-list').textContent,/aucun accusé de lecture/i);
  assert.equal(x.calls.filter(c=>c.url.includes('/messages')).length,0,'chat history is not fetched before selection');
  input(x.w,'.conversation-search-label input','cuisine');
  assert.equal(d.querySelectorAll('.conversation-choice').length,1);
  assert.match(d.querySelector('.conversation-list .conversation-count[role=status]').textContent,/1 conversation/);
  const selected=d.querySelector('.conversation-choice');
  assert.match(selected.getAttribute('aria-label'),/Dernier message le .*2026/);
  selected.click();await tick();
  assert.equal(selected.getAttribute('aria-pressed'),'true');
  assert.match(d.querySelector('.chat-log').textContent,/Bonjour pour la cuisine/);
  assert.ok(x.calls.some(c=>c.url==='/api/conversations/12/messages?limit=40'));
  input(x.w,'.conversation-search-label input','nom inexistant');
  assert.match(d.querySelector('.conversation-list').textContent,/Aucune conversation ne correspond/);
  assert.equal(d.querySelectorAll('.conversation-choice').length,0);
 }finally{x.close()}
});

test('confirming a professional opens the exact project conversation',async()=>{
 const project={id:91,title:'Cuisine fictive',description:'Description du projet fictif.',trade:'plomberie',town:'Toulouse',status:'open',photos:[]};
 const x=await boot({
  '/api/v4/projects/91':project,
  '/api/projects/91/applications':{items:[{id:12,status:'pending',professional_name:'Atelier fictif',trade:'plomberie',town:'Toulouse'}]},
  'POST /api/applications/12/accept':{ok:true,status:'accepted'},
  '/api/conversations':{items:[{application_id:11,title:'Autre chantier',peer:'Autre artisan'},{application_id:12,title:project.title,peer:'Atelier fictif'}]},
  'GET /api/conversations/12/messages?limit=40':{items:[]}
 },w=>{
  w.HTMLDialogElement.prototype.close=function(){this.open=false;w.setTimeout(()=>this.dispatchEvent(new w.Event('close')),0)};
 });
 try{
  const d=x.w.document;
  await x.w.projectDetail(project);
  savedButton(x.w,'Choisir ce professionnel','#view').click();
  assert.equal(x.calls.some(c=>c.method==='POST'),false);
  savedButton(x.w,'Confirmer','#dialog').click();await tick();
  assert.equal(d.querySelector('#dialog').open,false);
  assert.equal(x.w.location.hash,'#conversations');
  assert.match(d.querySelector('.chat').textContent,/Atelier fictif.*Cuisine fictive/);
  assert.equal(d.activeElement,d.querySelector('.chat h3'));
  assert.deepEqual(x.calls.filter(c=>c.url.includes('/messages?limit=')).map(c=>c.url),['/api/conversations/12/messages?limit=40']);
 }finally{x.close()}
});

test('a professional can see the selected exchange without gaining permission to send',async()=>{
 const x=await boot({
  '/api/session':{id:2,name:'Atelier',role:'professional',csrf:'pro-token'},
  '/api/my-applications':{items:[{id:12,title:'Cuisine fictive',trade:'plomberie',town:'Toulouse',status:'accepted',project_status:'selected',conversation_state:'test_access_required'}]},
  '/api/conversations':{items:[{application_id:12,title:'Cuisine fictive',peer:'Camille',subscription_active:false}]},
  'GET /api/conversations/12/messages?limit=40':{status:403,data:{detail:'Accès chat suspendu : abonnement de test inactif'}}
 },null,'http://localhost:8765/professionnel#applications');
 try{
  savedButton(x.w,'Consulter l’état de mes échanges','#view').click();await tick();
  const d=x.w.document;
  assert.match(d.querySelector('.chat-status').textContent,/abonnement de test inactif/);
  assert.equal(d.querySelector('.chat-compose button[type=submit]').disabled,true);
  assert.equal(x.calls.some(c=>c.method==='POST'),false);
 }finally{x.close()}
});

test('message notices open only threads still listed for this account',async()=>{
 const notice=(id,entity_id)=>({id,entity_id,event_type:'new_message',message:'Message de test',created_at:'2026-11-06T14:00:00Z'});
 const x=await boot({
  '/api/notifications':{items:[notice(31,99),notice(30,12)],unread:2,next_before_id:null},
  '/api/conversations':{items:[{application_id:12,title:'Cuisine fictive',peer:'Atelier fictif'}]},
  'GET /api/conversations/12/messages?limit=40':{items:[]}
 },null,'http://localhost:8765/particulier#notifications');
 try{
  const d=x.w.document;
  d.querySelector('#view article button').click();await tick();
  assert.match(d.querySelector('#view').textContent,/Cet échange n’est plus accessible/);
  assert.equal(x.calls.some(c=>c.url.includes('/messages?limit=')),false);
  await x.w.go('notifications');
  d.querySelectorAll('#view article')[1].querySelector('button').click();await tick();
  assert.equal(d.querySelector('.conversation-choice').getAttribute('aria-pressed'),'true');
  assert.deepEqual(x.calls.filter(c=>c.url.includes('/messages?limit=')).map(c=>c.url),['/api/conversations/12/messages?limit=40']);
 }finally{x.close()}
});

test('F46-F50 message composer rejects blank messages and explains safe network retry',async()=>{
 let attempts=0;
 const x=await boot({
  'GET /api/conversations/12/messages?limit=40':{items:[]},
  'POST /api/conversations/12/messages':()=>{if(++attempts===1)throw Error('réponse réseau perdue');return {id:8,ok:true}}
 });
 try{
  const holder=x.w.document.createElement('section');x.w.document.body.append(holder);
  await x.w.openChat(holder,{application_id:12,peer:'Atelier',title:'Cuisine'});
  const send=holder.querySelector('button[type=submit]'),textarea=holder.querySelector('textarea');
  assert.equal(send.disabled,true,'empty messages are never sendable');
  input(x.w,'body > section .chat-compose textarea','   ');
  assert.equal(send.disabled,true,'whitespace does not enable send');
  input(x.w,'body > section .chat-compose textarea','Bonjour, pouvez-vous examiner le chantier ?');
  assert.equal(send.disabled,false);
  submit(x.w,'body > section .chat-compose');await tick();
  assert.equal(attempts,1,'no automatic resend after an uncertain network result');
  assert.match(holder.querySelector('.chat-send-status').textContent,/Envoi non confirmé/);
  assert.equal(textarea.value,'Bonjour, pouvez-vous examiner le chantier ?');
  assert.match(send.textContent,/Réessayer/);
  assert.equal(send.disabled,false);
  submit(x.w,'body > section .chat-compose');await tick();
  const posts=x.calls.filter(c=>c.method==='POST');
  assert.equal(posts.length,2);
  assert.equal(posts[0].headers['Idempotency-Key'],posts[1].headers['Idempotency-Key']);
  assert.equal(textarea.value,'');
  assert.equal(send.disabled,true);
  assert.match(holder.querySelector('.chat-send-status').textContent,/confirmé par le serveur/);
  assert.match(holder.textContent,/Contacter l’assistance/);
 }finally{x.close()}
});

test('F49 support report filters are scoped to loaded own reports and preserve private text',async()=>{
 const x=await boot({
  '/api/v4/reports':{items:[
   {id:11,kind:'message',target_id:6,reason:'Signalement en cours <img src=x>',status:'open',created_at:'2026-11-05T10:00:00Z'},
   {id:10,kind:'conversation',target_id:3,reason:'Problème traité',status:'resolved',resolution:'Examen terminé.',created_at:'2026-11-04T10:00:00Z'}
  ],next_before_id:10},
  '/api/v4/reports?before_id=10':{items:[
   {id:9,kind:'project',target_id:4,reason:'Ancien incident',status:'open',created_at:'2026-11-03T10:00:00Z'}
  ],next_before_id:null}
 });
 try{
  await x.w.go('support');
  const d=x.w.document,view=d.querySelector('#view'),filter=view.querySelector('[name=report_filter]');
  const list=view.querySelector('.support-report-list');
  assert.equal(list.querySelectorAll('.panel').length,2);
  assert.equal(list.querySelector('img'),null);
  assert.match(list.textContent,/<img src=x>/);
  filter.value='resolved';filter.dispatchEvent(new x.w.Event('change'));
  assert.equal(list.querySelectorAll('.panel').length,1);
  assert.match(list.textContent,/Examen terminé/);
  assert.doesNotMatch(list.textContent,/Signalement en cours/);
  [...view.querySelectorAll('button')].find(b=>b.textContent==='Voir les signalements plus anciens').click();await tick();
  filter.value='open';filter.dispatchEvent(new x.w.Event('change'));
  assert.equal(list.querySelectorAll('.panel').length,2);
  assert.match(view.querySelector('.support-report-list').textContent,/Ancien incident/);
  assert.match(view.querySelector('.support-report-list').parentElement.querySelector('[aria-live]').textContent,/2 signalement/);
  assert.ok(x.calls.some(c=>c.url==='/api/v4/reports?before_id=10'));
 }finally{x.close()}
});

test('chat retry preserves idempotency key after lost response',async()=>{
 let attempts=0;
 const x=await boot({'GET /api/conversations/12/messages?limit=40':{items:[]},'POST /api/conversations/12/messages':()=>{if(++attempts===1)throw Error('response lost');return {id:3,ok:true}}});
 try{
  const holder=x.w.document.createElement('section');x.w.document.body.append(holder);
  await x.w.openChat(holder,{application_id:12,peer:'Atelier',title:'Projet fictif'});
  const field=holder.querySelector('textarea'),form=holder.querySelector('form');
  field.value='Bonjour';form.dispatchEvent(new x.w.Event('submit',{cancelable:true}));await tick();
  assert.equal(field.value,'Bonjour');
  form.dispatchEvent(new x.w.Event('submit',{cancelable:true}));await tick();
  const sent=x.calls.filter(c=>c.method==='POST');
  assert.equal(sent.length,2);assert.ok(sent[0].headers['Idempotency-Key']);
  assert.equal(sent[0].headers['Idempotency-Key'],sent[1].headers['Idempotency-Key']);
  assert.equal(field.value,'');
  field.value='Bonjour';form.dispatchEvent(new x.w.Event('submit',{cancelable:true}));await tick();
  assert.notEqual(x.calls.filter(c=>c.method==='POST')[2].headers['Idempotency-Key'],sent[0].headers['Idempotency-Key']);
 }finally{x.close()}
});

test('Yahya uses the existing requester draft identity and keeps private work during an AI rewrite',async()=>{
 let hooks,version=1;
 const initial={id:51,version:1,title:'Salle de bains à reprendre',
  description:'Je souhaite refaire la douche et le carrelage.',town:'Toulouse',
  trades:['plomberie'],timing:'month',budget_min:1200,budget_max:4500,
  dimensions:{surface_m2:12},photos:[84]};
 const proposed={title:'Changer la douche et la faïence',description:'Je souhaite remplacer la douche et refaire la faïence de la salle de bains.',
  town:'Blagnac',trades:['plomberie'],timing:'quarter',budget_min:null,budget_max:null,version:0,photos:[]};
 const x=await boot({
  'PUT /api/v4/drafts/51':()=>({id:51,version:++version})
 },w=>{w.UCPAssistantAI={create:received=>{hooks=received;return {sync(){},open(){}}}}});
 try{
  x.w.startWizard(initial);
  x.w.showDialog('Yahya',x.w.document.createElement('section'));
  assert.equal(await hooks.apply(proposed),true);
  assert.equal(x.w.document.querySelector('#dialog').open,false);
  assert.equal(x.w.document.querySelector('.wizard [name=title]').value,proposed.title);
  assert.match(x.w.document.querySelector('#alert').textContent,/brouillon existant/);
  const draft=x.w.eval('currentDraft');
  assert.equal(draft.id,51);
  assert.equal(draft.version,2,'the existing saved revision is retained');
  assert.deepEqual(Array.from(draft.photos),[84],'private photo ID is preserved');
  assert.equal(draft.dimensions.surface_m2,12);
  assert.equal(draft.budget_min,1200);
  assert.equal(draft.budget_max,4500);
  assert.equal(draft.town,'Blagnac');
  await x.w.saveDraft();
  const writes=x.calls.filter(c=>c.method==='PUT'&&c.url==='/api/v4/drafts/51');
  assert.equal(writes.length,2);
  assert.equal(writes[1].body.version,2);
  assert.equal(writes[1].body.title,proposed.title);
  assert.equal(writes[1].body.budget_min,1200);
  assert.equal(writes[1].body.dimensions.surface_m2,12);
  assert.equal(x.calls.filter(c=>c.method==='POST').length,0,'no new draft and no publication');
 }finally{x.close()}
});

test('F13 requester overview resumes a private draft and filters own projects by status',async()=>{
 const projects=[
  {id:11,title:'Salle de bains',status:'open',town:'Toulouse',trade:'plomberie',trades:['plomberie'],timing:'flexible'},
  {id:12,title:'Cuisine sélectionnée',status:'selected',town:'Blagnac',trade:'plomberie',trades:['plomberie'],timing:'month'},
  {id:13,title:'Projet terminé',status:'closed',town:'Toulouse',trade:'plomberie',trades:['plomberie'],timing:'quarter'}
 ];
 const drafts=[{id:23,version:1,title:'Réparer mon évier',description:'Je voudrais remplacer mon évier de cuisine.',town:'Blagnac',trades:['plomberie'],timing:'month',budget_min:null,budget_max:null,photos:[]}];
 const x=await boot({
  '/api/projects':{items:projects},'/api/v4/drafts':{items:drafts},
  '/api/projects?status=open&sort=newest':{items:[projects[0]]}
 });
 try{
  await x.w.go('projects');
  const cards=[...x.w.document.querySelectorAll('.project-status-card')];
  assert.equal(cards.length,4);
  assert.deepEqual(cards.map(c=>c.querySelector('.project-status-count').textContent),['1','1','1','1']);
  assert.ok(cards[0].textContent.includes('Brouillons'));
  cards[1].querySelector('button').click();await tick();
  assert.equal(x.w.document.querySelector('#view [name=status]').value,'open');
  assert.equal(x.w.document.querySelector('#view .count').textContent,'1 projet selon vos critères');
  assert.ok(x.calls.some(c=>c.url==='/api/projects?status=open&sort=newest'));
  cards[0].querySelector('button').click();
  assert.match(x.w.document.querySelector('.wizard [name=title]').value,/Réparer mon évier/);
 }finally{x.close()}
});

test('F09 and F12 wizard explains required fields and allows corrections from review',async()=>{
 let version=1;
 const draft={id:51,version:1,title:'Refaire ma salle de bains',description:'Je souhaite remplacer la douche et refaire la faïence.',town:'Blagnac',trades:['plomberie'],timing:'month',budget_min:null,budget_max:null,photos:[]};
 const x=await boot({'PUT /api/v4/drafts/51':()=>({id:51,version:++version})});
 try{
  x.w.startWizard(draft);
  const ready=()=>[...x.w.document.querySelectorAll('.wizard-readiness .ready')].length;
  assert.equal(ready(),3);
  assert.match(x.w.document.querySelector('.wizard-step-status').textContent,/Étape 1 sur 3/);
  input(x.w,'.wizard [name=title]','A');
  assert.equal(ready(),2,'missing title is explained before submit');
  input(x.w,'.wizard [name=title]','Refaire ma salle de bains');
  assert.equal(ready(),3);
  submit(x.w,'.wizard form');await tick();
  assert.match(x.w.document.querySelector('.wizard-step-status').textContent,/Étape 2 sur 3/);
  submit(x.w,'.wizard form');await tick();
  assert.match(x.w.document.querySelector('.wizard-step-status').textContent,/Étape 3 sur 3/);
  assert.ok([...x.w.document.querySelectorAll('.review-edit-actions button')].some(b=>b.textContent==='Modifier les détails'));
  [...x.w.document.querySelectorAll('.review-edit-actions button')].find(b=>b.textContent==='Modifier les détails').click();
  assert.match(x.w.document.querySelector('.wizard-step-status').textContent,/Étape 2 sur 3/);
  input(x.w,'.wizard [name=town]','Tournefeuille');
  submit(x.w,'.wizard form');await tick();
  assert.match(x.w.document.querySelector('.review').textContent,/Tournefeuille/);
  assert.ok(x.calls.some(c=>c.method==='PUT'&&c.body?.town==='Tournefeuille'),'change is saved with version before returning to review');
 }finally{x.close()}
});

test('guided publication uses three steps, CSRF, version and one publish',async()=>{
 let version=0;
 const x=await boot({'POST /api/v4/drafts':()=>({id:5,version:++version}),'PUT /api/v4/drafts/5':()=>({id:5,version:++version}),'POST /api/v4/drafts/5/publish':{id:9,status:'open'}});const {w,calls}=x;
 try{
  w.startWizard();input(w,'[name=title]','Rénover ma salle de bains');input(w,'.wizard [name=description]','Remplacer les équipements et les revêtements de la pièce.');
  const check=w.document.querySelector('input[value=plomberie]');check.checked=true;check.dispatchEvent(new w.Event('change',{bubbles:true}));
  submit(w,'.wizard form');await tick();assert.match(w.document.querySelector('.wizard h2').textContent,/Parlez-nous/,JSON.stringify({alert:w.document.querySelector('#alert').textContent,calls}));
  input(w,'[name=town]','Blagnac');submit(w,'.wizard form');await tick();assert.match(w.document.querySelector('.wizard h2').textContent,/Tout est prêt/);
  w.document.querySelector('[name=confirmed]').checked=true;submit(w,'.wizard form');submit(w,'.wizard form');await tick();
  const publish=calls.filter(x=>x.url.endsWith('/publish'));assert.equal(publish.length,1);assert.equal(publish[0].body.version,3);assert.equal(publish[0].headers['x-ucp-csrf'],'test-token');assert.match(w.document.querySelector('#alert').textContent,/publiée/);
 }finally{x.close()}
});

test('network failure retains the draft and permits retry',async()=>{
 const x=await boot({'POST /api/v4/drafts':()=>{throw Error('offline')}});try{
  x.w.startWizard();input(x.w,'[name=title]','Projet conservé');
  const b=[...x.w.document.querySelectorAll('button')].find(x=>x.textContent==='Enregistrer mon brouillon');b.click();await tick();
  assert.equal(x.w.document.querySelector('[name=title]').value,'Projet conservé');assert.match(x.w.document.querySelector('#alert').textContent,/Connexion interrompue/);assert.equal(b.disabled,false);
 }finally{x.close()}
});

test('professional picker excludes unknown and permits keyboard continuation',async()=>{
 const x=await boot();try{
  const holder=x.w.document.createElement('div');await x.w.renderProfile(holder);
  assert.equal(holder.querySelector('input[value=inconnu]'),null);
  x.w.document.body.append(holder);const c=holder.querySelector('input[value=plomberie]');c.checked=true;c.dispatchEvent(new x.w.Event('change',{bubbles:true}));
  assert.equal(x.w.document.activeElement.value,'plomberie');assert.equal(x.w.document.activeElement.closest('details').open,true);
 }finally{x.close()}
});

test('project text stays text even when it resembles executable markup',async()=>{
 const x=await boot({'/api/projects':{items:[{id:3,title:'<img src=x onerror=alert(1)>',description:'test',trade:'plomberie',town:'Toulouse',status:'open'}]}});try{
  assert.ok(x.w.document.querySelector('.project-row h3').textContent.includes('<img'));assert.equal(x.w.document.querySelector('.project-row img'),null);
 }finally{x.close()}
});

test('enterprise matching sends the linked application route',async()=>{
 const x=await boot({'/api/session':{id:2,name:'Pro',role:'professional',csrf:'abc'},'/api/v4/projects/8':{id:8,title:'Travaux de test',description:'Description fictive',town:'Toulouse',trades:['plomberie'],status:'open',photos:[],application_profiles:[{profile:'linked',linked_profile_id:4,alias:'Atelier',trades:['plomberie']}]},'POST /api/projects/8/apply-linked/4':{id:12},'/api/my-applications':{items:[]}});try{
  await x.w.projectDetail({id:8,matching_individual_profile:false,matching_linked_profile_id:4});
  [...x.w.document.querySelectorAll('button')].find(b=>b.textContent==='Proposer ma candidature').click();await tick();
  assert.ok(x.calls.some(c=>c.url==='/api/projects/8/apply-linked/4'));
 }finally{x.close()}
});

test('multi-trade candidacy requires an explicit current profile and sends only that profile',async()=>{
 const x=await boot({
  '/api/session':{id:2,name:'Pro',role:'professional',csrf:'abc'},
  '/api/v4/projects/8':{id:8,title:'Travaux de test',description:'Description fictive',town:'Toulouse',trades:['plomberie','electricite'],status:'open',photos:[],application_profiles:[
   {profile:'individual',trades:['plomberie']},
   {profile:'linked',linked_profile_id:7,alias:'Atelier électrique',trades:['electricite']},
  ]},
  'POST /api/projects/8/apply-linked/7':{id:12},
  '/api/my-applications':{items:[]},
 });
 try{
  await x.w.projectDetail({id:8,matching_linked_profile_id:4});
  const select=x.w.document.querySelector('[name="application-profile"]');
  assert.equal(select.value,'');assert.equal(select.required,true);
  assert.match(select.options[1].textContent,/Votre profil individuel.*Plomberie/i);
  assert.match(select.options[2].textContent,/Atelier électrique.*Électricité/i);
  submit(x.w,'#view form');
  assert.equal(x.calls.filter(call=>call.method==='POST').length,0);
  select.value='1';
  submit(x.w,'#view form');submit(x.w,'#view form');await tick();
  assert.deepEqual(x.calls.filter(call=>call.method==='POST').map(call=>call.url),['/api/projects/8/apply-linked/7']);
 }finally{x.close()}
});

test('catalog selection cannot mix unknown with precise trades',async()=>{
 const x=await boot();try{
  const picked=[];const n=x.w.tradePicker(picked,()=>{});x.w.document.body.append(n);
  for(const id of ['inconnu','plomberie']){const c=n.querySelector('input[value='+id+']');c.checked=true;c.dispatchEvent(new x.w.Event('change',{bubbles:true}));}
  assert.deepEqual(picked,['plomberie']);
 }finally{x.close()}
});

test('analytics is off by default and strips private properties',async()=>{
 const x=await boot();try{
  const got=[],a=x.w.UCPAnalytics;a.configure(event=>got.push(event));a.track('project_viewed');assert.equal(got.length,0);
  a.setConsent(true);a.track('project_viewed',{email:'private@example.com',body:'secret',town:'address',step:2});assert.equal(got.length,1);
  assert.deepEqual(Object.keys(got[0].properties).sort(),['$geoip_disable','$process_person_profile','distinct_id','environment','step','viewport'].sort());
  assert.equal(a.track('unknown_event'),false);a.reset();assert.equal(a.enabled(),false);
 }finally{x.close()}
});

test('a message report targets only that message and preserves text as text',async()=>{
 const x=await boot({'GET /api/conversations/12/messages?limit=40':{items:[{id:41,sender_id:2,body:'<img src=x onerror=alert(1)>',created_at:'2026-10-27T12:00:00Z'}]},'POST /api/v4/reports':{id:6,status:'open'}});
 try{
  const holder=x.w.document.createElement('section');x.w.document.body.append(holder);
  await x.w.openChat(holder,{application_id:12,peer:'Atelier',title:'Projet fictif'});
  assert.equal(holder.querySelector('.bubble img'),null);
  holder.querySelector('.report-message').click();
  input(x.w,'#dialog [name=reason]','Ce message fictif demande un examen.');submit(x.w,'#dialog form');await tick();
  const sent=x.calls.find(c=>c.method==='POST'&&c.url==='/api/v4/reports');
  assert.equal(sent.body.kind,'message');assert.equal(sent.body.target_id,41);
  assert.match(x.w.document.querySelector('#alert').textContent,/Assistance/);
 }finally{x.close()}
});

test('support shows own case response and requests older pages without leaking markup',async()=>{
 const x=await boot({'/api/v4/reports':{items:[{id:9,kind:'message',target_id:41,reason:'Ma demande de test',status:'resolved',resolution:'<script>private()</script>',created_at:'2026-10-27T12:00:00Z'}],next_before_id:9},'/api/v4/reports?before_id=9':{items:[],next_before_id:null}});
 try{
  [...x.w.document.querySelectorAll('#tabs button')].find(b=>b.textContent==='Assistance').click();await tick();
  assert.match(x.w.document.querySelector('#view').textContent,/Réponse disponible/);
  assert.match(x.w.document.querySelector('#view').textContent,/<script>private/);
  assert.equal(x.w.document.querySelector('#view script'),null);
  [...x.w.document.querySelectorAll('#view button')].find(b=>b.textContent.includes('plus anciens')).click();await tick();
  assert.ok(x.calls.some(c=>c.url==='/api/v4/reports?before_id=9'));
 }finally{x.close()}
});


test('admin beta overview separates real profile authorization states without inventing tester invitations',async()=>{
 const queue=[
  {id:10,name:'Artisan en attente',trade:'plomberie',town:'Toulouse',approved:0,subscription_active:0},
  {id:11,name:'Artisan validé',trade:'peinture',town:'Blagnac',approved:1,subscription_active:0},
  {id:12,name:'Artisan actif',trade:'electricite',town:'Toulouse',approved:1,subscription_active:1}
 ];
 const x=await boot({
  '/api/session':{id:99,name:'Admin test',role:'admin',csrf:'admin-token'},
  '/api/admin/metrics':{counts:{requesters:3,professionals:5,projects:2,applications:1,accepted_applications:1,messages:3}},
  '/api/admin/queue':{items:queue},
  '/api/admin/audit':{items:[]}
 });
 try{
  const d=x.w.document;
  await x.w.go('admin');
  assert.match(d.querySelector('#view').textContent,/Préparer les tests utilisateurs/);
  const metrics=[...d.querySelectorAll('.beta-admin-metric')].map(n=>n.textContent);
  assert.equal(metrics.length,5);
  assert.ok(metrics.some(x=>x.includes('1Profils à examiner')));
  assert.ok(metrics.some(x=>x.includes('1Accès à activer')));
  assert.ok(metrics.some(x=>x.includes('1Accès de test actifs')));
  assert.ok(metrics.some(x=>x.includes('3Comptes particuliers')));
  assert.ok(metrics.some(x=>x.includes('2Sans profil déclaré')));
  assert.ok([...d.querySelectorAll('.beta-admin-overview button')].some(b=>b.textContent==='Examiner les retours et signalements'));
  assert.match(d.querySelector('#view').textContent,/ne distinguent pas la prochaine cohorte/);
  assert.equal(d.querySelectorAll('.beta-admin-profile').length,3);
  assert.equal(x.calls.filter(c=>c.method!=='GET').length,0);
  const awaiting=[...d.querySelectorAll('.beta-admin-filters button')].find(b=>b.textContent==='Accès à activer');
  awaiting.click();
  assert.equal(awaiting.getAttribute('aria-pressed'),'true');
  assert.equal(d.querySelectorAll('.beta-admin-profile').length,1);
  assert.match(d.querySelector('.beta-admin-profile').textContent,/Artisan validé/);
  assert.equal(x.calls.filter(c=>c.method!=='GET').length,0);
  const active=[...d.querySelectorAll('.beta-admin-filters button')].find(b=>b.textContent==='Accès actifs');
  active.click();
  assert.equal(d.querySelectorAll('.beta-admin-profile').length,1);
  assert.match(d.querySelector('.beta-admin-profile').textContent,/Artisan actif/);
  assert.equal([...d.querySelectorAll('.beta-admin-profile button')].some(b=>b.textContent.includes('Activer l’accès')),false);
 }finally{x.close()}
});

test('admin beta grants messaging entitlement only after an explicit button with CSRF',async()=>{
 const x=await boot({
  '/api/session':{id:99,name:'Admin test',role:'admin',csrf:'admin-token'},
  '/api/admin/metrics':{counts:{professionals:1,projects:0,applications:0,accepted_applications:0,messages:0}},
  '/api/admin/queue':{items:[{id:74,name:'Artisan à activer',trade:'plomberie',town:'Toulouse',approved:1,subscription_active:0}]},
  '/api/admin/audit':{items:[]},
  'POST /api/admin/professionals/74/activate-test-subscription':{ok:true,payment:'NONE'}
 });
 try{
  const d=x.w.document;
  await x.w.go('admin');
  assert.equal(x.calls.filter(c=>c.method==='POST').length,0);
  const act=[...d.querySelectorAll('.beta-admin-profile button')].find(b=>b.textContent.includes('Activer les conversations'));
  assert.ok(act);act.click();
  assert.equal(d.querySelector('#dialog').open,true);
  assert.equal(x.calls.filter(c=>c.method==='POST').length,0,'a beta permission must be confirmed');
  [...d.querySelectorAll('#dialog button')].find(b=>b.textContent==='Confirmer').click();
  await tick();await tick();
  const writes=x.calls.filter(c=>c.method==='POST');
  assert.equal(writes.length,1);
  assert.equal(writes[0].url,'/api/admin/professionals/74/activate-test-subscription');
  assert.equal(writes[0].headers['x-ucp-csrf'],'admin-token');
 }finally{x.close()}
});

test('admin beta access revocation is reversible, confirmed and not a profile suspension',async()=>{
 const x=await boot({
  '/api/session':{id:99,name:'Admin test',role:'admin',csrf:'admin-token'},
  '/api/admin/metrics':{counts:{professionals:1}},
  '/api/admin/queue':{items:[{id:91,name:'Artisan actif',trade:'peinture',town:'Toulouse',approved:1,subscription_active:1}]},
  '/api/admin/audit':{items:[]},
  'POST /api/admin/professionals/91/revoke-test-subscription':{ok:true,profile_approved:true,test_access_active:false}
 });
 try{
  const d=x.w.document;
  await x.w.go('admin');
  const access=[...d.querySelectorAll('.beta-admin-profile button')].find(b=>b.textContent==='Retirer l’accès aux conversations');
  assert.ok(access);
  access.click();
  assert.equal(d.querySelector('#dialog').open,true);
  assert.match(d.querySelector('#dialog').textContent,/profil restera autorisé/);
  assert.equal(x.calls.filter(c=>c.method==='POST').length,0);
  d.querySelector('#dialog-close').click();
  assert.equal(x.calls.filter(c=>c.method==='POST').length,0);
  access.click();
  [...d.querySelectorAll('#dialog button')].find(b=>b.textContent==='Confirmer').click();
  await tick();await tick();
  const writes=x.calls.filter(c=>c.method==='POST');
  assert.equal(writes.length,1);
  assert.equal(writes[0].url,'/api/admin/professionals/91/revoke-test-subscription');
  assert.equal(writes[0].headers['x-ucp-csrf'],'admin-token');
 }finally{x.close()}
});

test('admin case content requires explicit reason and case review before showing the response action',async()=>{
 const x=await boot({'/api/session':{id:99,name:'Admin',role:'admin',csrf:'admin-token'},'/api/admin/metrics':{counts:{}},'/api/admin/queue':{items:[]},'/api/admin/audit':{items:[]},'/api/v4/admin':{reports:[{id:6,kind:'message',target_id:41,reason:'Un signalement fictif',status:'open'}],projects:[],users:[]},'POST /api/v4/admin/reports/6/review':{report:{reason:'Un signalement fictif'},context:{project:null,messages:[{id:41,sender_name:'Atelier',body:'<img src=x>',created_at:'2026-10-27T12:00:00Z'}],next_before_id:null}},'POST /api/v4/admin/reports/6/resolve':{ok:true}});
 try{
  await x.w.go('moderation');
  assert.equal(x.calls.some(c=>c.url.endsWith('/review')),false);
  [...x.w.document.querySelectorAll('#view button')].find(b=>b.textContent==='Examiner le signalement').click();
  assert.equal(x.calls.some(c=>c.url.endsWith('/review')),false);
  input(x.w,'#dialog [name=reason]','Examen nécessaire pour le dossier.');submit(x.w,'#dialog form');await tick();
  const reviewed=x.calls.find(c=>c.url.endsWith('/review'));
  assert.equal(reviewed.body.reason,'Examen nécessaire pour le dossier.');assert.equal(reviewed.headers['x-ucp-csrf'],'admin-token');
  assert.equal(x.w.document.querySelector('#dialog img'),null);assert.match(x.w.document.querySelector('#dialog').textContent,/<img src=x>/);
  [...x.w.document.querySelectorAll('#dialog button')].find(b=>b.textContent==='Répondre et clôturer le signalement').click();
  assert.match(x.w.document.querySelector('#dialog label').textContent,/visible dans Assistance/);
  input(x.w,'#dialog [name=reason]','Votre signalement a bien été examiné.');submit(x.w,'#dialog form');await tick();
  assert.ok(x.calls.some(c=>c.url.endsWith('/resolve')&&c.body.reason.includes('bien été examiné')));
 }finally{x.close()}
});

test('requester comparison selects two or three profiles, stays textual and shows actual team trades',async()=>{
 const x=await boot();try{
  const apps=[1,2,3,4].map(id=>({id,status:'pending',professional_name:'Atelier '+id,trade:'electricite',town:'Toulouse',trades:['plomberie'],service_zones:['Blagnac'],linked_artisan_alias:'<img src=x>',verification_status:'test_authorized',eligible_for_selection:true,submitted_at:'2026-10-27T12:00:00Z'}));
  const box=x.w.document.createElement('section');x.w.document.querySelector('#view').replaceChildren(box);x.w.renderCandidateCards(box,apps);
  const compare=[...box.querySelectorAll('button')].find(b=>b.textContent==='Comparer les profils sélectionnés'),checks=[...box.querySelectorAll('input[type=checkbox]')];
  assert.equal(compare.disabled,true);
  for(const c of checks.slice(0,3)){c.checked=true;c.dispatchEvent(new x.w.Event('change'));}
  assert.equal(compare.disabled,false);assert.equal(checks[3].disabled,true);
  compare.click();await tick();
  assert.equal(x.w.document.querySelectorAll('.comparison-card').length,3);assert.equal(x.w.document.querySelector('#dialog img'),null);
  const card=x.w.document.querySelector('.comparison-card');assert.match(card.textContent,/Plomberie/);assert.match(card.textContent,/Blagnac/);assert.doesNotMatch(card.textContent,/Électricité/);
  assert.match(x.w.document.querySelector('#dialog').textContent,/aucune certification réelle/);
  checks[0].checked=false;checks[0].dispatchEvent(new x.w.Event('change'));assert.equal(checks[3].disabled,false);
  checks[1].checked=false;checks[1].dispatchEvent(new x.w.Event('change'));assert.equal(compare.disabled,true);
 }finally{x.close()}
});

test('unavailable application does not offer a select button',async()=>{
 const x=await boot();try{
  const box=x.w.document.createElement('section');x.w.renderCandidateCards(box,[{id:1,status:'pending',professional_name:'Atelier',trade:'plomberie',town:'Toulouse',verification_status:'test_unavailable',eligible_for_selection:false}]);
  assert.equal([...box.querySelectorAll('button')].some(b=>b.textContent==='Choisir ce professionnel'),false);
  assert.match(box.textContent,/ne peut pas être sélectionnée/);
 }finally{x.close()}
});

function loadPWA(x){x.w.eval(fs.readFileSync(path.join(root,'pwa.js'),'utf8'))}
test('PWA registration is scoped, installation requires a user gesture and acceptance is not confirmation',async()=>{
 let registrations=[],prompts=0;
 const x=await boot({},w=>{
  Object.defineProperty(w,'isSecureContext',{value:true});w.matchMedia=()=>({matches:false,addEventListener(){}});
  Object.defineProperty(w.navigator,'serviceWorker',{value:{register:async(...args)=>{registrations.push(args)}}});
 });try{
  loadPWA(x);assert.equal(registrations[0][0],'/ucp-sw.js');assert.equal(registrations[0][1].scope,'/');assert.equal(registrations[0][1].updateViaCache,'none');
  const e=new x.w.Event('beforeinstallprompt',{cancelable:true});e.prompt=async()=>{prompts++};e.userChoice=Promise.resolve({outcome:'accepted'});
  x.w.dispatchEvent(e);assert.equal(e.defaultPrevented,true);assert.equal(prompts,0);
  x.w.document.querySelector('#install-app').click();
  const b=[...x.w.document.querySelectorAll('#dialog button')].find(b=>b.textContent==='Lancer l’installation');b.click();b.click();await tick();
  assert.equal(prompts,1);assert.match(x.w.document.querySelector('#alert').textContent,/Demande d’installation acceptée/);
  assert.equal(x.w.document.querySelector('#install-app').hidden,false);
  x.w.dispatchEvent(new x.w.Event('appinstalled'));assert.equal(x.w.document.querySelector('#install-app').hidden,true);
 }finally{x.close()}
});
test('F88 mobile install entry reuses the native prompt and hides only after browser confirmation',async()=>{
 let prompts=0;
 const x=await boot({},w=>{
  w.matchMedia=query=>({matches:query==='(max-width:960px)',addEventListener(){}});
 });
 try{
  loadPWA(x);
  const d=x.w.document,mobile=d.querySelector('#install-mobile'),regular=d.querySelector('#install-app');
  assert.ok(mobile,'a mobile entry is present in the logged-in workspace');
  assert.equal(mobile.closest('.accountbar-meta')!==null,true);
  assert.equal(mobile.hidden,false);
  assert.equal(regular.hidden,false);
  const e=new x.w.Event('beforeinstallprompt',{cancelable:true});
  e.prompt=async()=>{prompts++};e.userChoice=Promise.resolve({outcome:'accepted'});
  x.w.dispatchEvent(e);
  assert.equal(prompts,0,'install is never invoked automatically');
  mobile.focus();mobile.click();
  assert.equal(d.querySelector('#dialog').open,true);
  assert.match(d.querySelector('#dialog').textContent,/iPhone · Safari/);
  assert.equal(d.activeElement,d.querySelector('#dialog-title'),'mobile dialog does not immediately summon a keyboard');
  const install=[...d.querySelectorAll('#dialog button')].find(b=>b.textContent==='Lancer l’installation');
  assert.ok(install);
  install.click();install.click();await tick();
  assert.equal(prompts,1,'a user gesture invokes the prompt only once');
  assert.equal(mobile.hidden,false,'acceptance is not proof that the app was installed');
  x.w.dispatchEvent(new x.w.Event('appinstalled'));
  assert.equal(mobile.hidden,true);
  assert.equal(regular.hidden,true);
 }finally{x.close()}
});

test('F91 simulated 200% zoom uses compact navigation and avoids automatic keyboard focus',async()=>{
 const x=await boot({},w=>{
  w.matchMedia=query=>({matches:query==='(max-width:960px)',addEventListener(){}});
 });
 try{
  const d=x.w.document,toggle=d.querySelector('#navigation-toggle'),calls=x.calls.length;
  toggle.click();
  assert.equal(toggle.getAttribute('aria-expanded'),'true');
  const first=d.querySelector('#tabs button');
  first.focus();first.dispatchEvent(new x.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  assert.equal(toggle.getAttribute('aria-expanded'),'false');
  assert.equal(d.activeElement,toggle);
  const opener=d.querySelector('#install-help');opener.focus();
  const form=d.createElement('form'),entry=d.createElement('input');
  entry.name='answer';form.append(entry);
  x.w.showDialog('Zoom et saisie',form);
  assert.equal(d.activeElement,d.querySelector('#dialog-title'));
  assert.equal(d.querySelector('#dialog').getAttribute('aria-labelledby'),'dialog-title');
  d.querySelector('#dialog-close').click();
  assert.equal(d.activeElement,opener);
  assert.equal(x.calls.length,calls,'zoom interactions must not post or mutate data');
 }finally{x.close()}
});

test('F91 CSS reflow covers intermediate 681–960px viewports and forced-colors selection',()=>{
 const sheet=fs.readFileSync(path.join(root,'style.css'),'utf8');
 const marker=sheet.lastIndexOf('/* F91: reflow for 200% zoom');
 assert.ok(marker>0,'keep a separately auditable reflow rule');
 const reflow=sheet.slice(marker);
 assert.match(reflow,/@media \(min-width:681px\) and \(max-width:960px\)/);
 assert.match(reflow,/\.dashboard\{display:flex;flex-direction:column/);
 assert.match(reflow,/\.sidebar\[data-navigation-open="true"\] nav\{display:grid\}/);
 assert.match(reflow,/\.sidebar nav\{display:none/);
 assert.match(reflow,/\.messages\{display:block/);
 assert.match(reflow,/\.search-grid\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
 assert.match(reflow,/@media\(forced-colors:active\)/);
 assert.match(reflow,/\.conversation-choice\[aria-pressed="true"\]/);
});

test('mobile manual dialog avoids automatic input focus and returns focus to its opener',async()=>{
 const x=await boot({},w=>{w.matchMedia=query=>({matches:query==='(max-width:960px)',addEventListener(){}})});
 try{
  const d=x.w.document,opener=d.querySelector('#install-help');
  opener.focus();
  const form=d.createElement('form'),input=d.createElement('input');
  input.name='demo';form.append(input);
  x.w.showDialog('Une étape sur mobile',form);
  assert.equal(d.activeElement,d.querySelector('#dialog-title'));
  assert.equal(input.value,'');
  d.querySelector('#dialog-close').click();
  assert.equal(d.activeElement,opener);
  assert.equal(d.querySelector('#dialog').open,false);
 }finally{x.close()}
});

test('the mobile navigation closes on outside touch without changing page or saving a draft',async()=>{
 const x=await boot();
 try{
  const d=x.w.document,toggle=d.querySelector('#navigation-toggle'),initial=x.calls.length;
  toggle.click();
  assert.equal(toggle.getAttribute('aria-expanded'),'true');
  d.querySelector('#view').dispatchEvent(new x.w.Event('pointerdown',{bubbles:true}));
  assert.equal(toggle.getAttribute('aria-expanded'),'false');
  assert.equal(d.querySelector('.sidebar').dataset.navigationOpen,'false');
  assert.equal(x.calls.length,initial,'a dismissive gesture never calls the API');
  toggle.click();
  d.querySelector('#tabs button').dispatchEvent(new x.w.Event('pointerdown',{bubbles:true}));
  assert.equal(toggle.getAttribute('aria-expanded'),'true','touching a menu item does not prematurely collapse it');
 }finally{x.close()}
});

test('connection notices can be dismissed on a phone without replaying any writes',async()=>{
 const x=await boot({'GET /api/conversations/12/messages?limit=40':{items:[]}});
 try{
  loadPWA(x);
  const status=x.w.document.querySelector('#connection-status');
  x.w.dispatchEvent(new x.w.Event('offline'));
  assert.equal(status.hidden,false);
  assert.match(status.textContent,/hors connexion/);
  const dismiss=status.querySelector('.connection-dismiss');
  assert.ok(dismiss);
  dismiss.click();
  assert.equal(status.hidden,true);
  x.w.dispatchEvent(new x.w.Event('online'));
  assert.equal(status.hidden,false);
  assert.match(status.textContent,/rien n’a été envoyé/);
  assert.equal(status.querySelectorAll('button').length,1);
  assert.equal(x.calls.filter(c=>c.method!=='GET').length,0);
 }finally{x.close()}
});

test('manual installation help works without a service worker or install event',async()=>{
 const x=await boot();try{
  loadPWA(x);x.w.document.querySelector('#install-help').click();const text=x.w.document.querySelector('#dialog').textContent;
  assert.match(text,/iPhone · Safari/);assert.match(text,/Android/);assert.match(text,/sans téléchargement depuis un store/);
  assert.match(text,/connexion Internet/);assert.equal([...x.w.document.querySelectorAll('#dialog button')].some(b=>b.textContent==='Lancer l’installation'),false);
 }finally{x.close()}
});
test('standalone mode is detected without storing an installation flag',async()=>{
 const x=await boot({},w=>{w.matchMedia=()=>({matches:true,addEventListener(){}})});try{
  loadPWA(x);assert.equal(x.w.document.querySelector('#install-app').hidden,true);
  x.w.document.querySelector('#install-help').click();assert.match(x.w.document.querySelector('#dialog').textContent,/ouvert en mode application/);
 }finally{x.close()}
});
test('online/offline events preserve text and never replay writes',async()=>{
 const x=await boot({'GET /api/conversations/12/messages?limit=40':{items:[]}});try{
  loadPWA(x);const holder=x.w.document.createElement('section');x.w.document.body.append(holder);
  await x.w.openChat(holder,{application_id:12,peer:'Atelier',title:'Test'});holder.querySelector('textarea').value='Texte privé non envoyé';
  x.w.dispatchEvent(new x.w.Event('offline'));assert.match(x.w.document.querySelector('#connection-status').textContent,/hors connexion/);
  x.w.dispatchEvent(new x.w.Event('online'));assert.match(x.w.document.querySelector('#connection-status').textContent,/rien n’a été envoyé/);
  assert.equal(holder.querySelector('textarea').value,'Texte privé non envoyé');assert.equal(x.calls.filter(c=>c.method==='POST').length,0);
 }finally{x.close()}
});

for(const errorStatus of [0,403])test('chat recovers after '+(errorStatus?'revoked rights':'a network failure')+' without losing draft or replaying a message',async()=>{
 let reads=0,timers=[];
 const data={items:[{id:8,sender_id:2,body:'Message serveur déjà reçu',created_at:'2026-10-28T10:00:00Z'}]};
 const x=await boot({
  'GET /api/conversations/12/messages?limit=40':()=>data,
  'GET /api/conversations/12/messages?limit=40&after_id=8':()=>{
   if(++reads===1){if(!errorStatus)throw Error('offline');return {status:errorStatus,data:{detail:'Accès suspendu'}}}
   return {items:[]};
  }
 }, w=>{
  Object.defineProperty(w.document,'hidden',{value:false});w.setInterval=fn=>{timers.push(fn);return timers.length};w.clearInterval=()=>{};
 });try{
  const holder=x.w.document.createElement('section');x.w.document.body.append(holder);await x.w.openChat(holder,{application_id:12,peer:'Atelier',title:'Test'});
  holder.querySelector('textarea').value='Mon brouillon privé';timers[0]();await tick();
  assert.equal(holder.querySelector('textarea').value,'Mon brouillon privé');assert.equal(holder.querySelector('form').hidden,false);
  assert.equal(holder.querySelector('button[type=submit]').disabled,true);
  assert.equal(holder.querySelector('.chat-log').textContent.includes('Message serveur déjà reçu'),!errorStatus);
  const retry=[...holder.querySelectorAll('button')].find(b=>b.textContent==='Réessayer de charger les messages');assert.equal(retry.hidden,false);retry.click();await tick();
  assert.match(holder.querySelector('.chat-log').textContent,/Message serveur déjà reçu/);assert.equal(holder.querySelector('button[type=submit]').disabled,false);
  assert.equal(holder.querySelector('textarea').value,'Mon brouillon privé');assert.equal(x.calls.filter(c=>c.method==='POST').length,0);
 }finally{x.close()}
});
test('late failure from an old conversation cannot hide the current chat or stop its timer',async()=>{
 let finish,timers=[],cleared=[];
 const x=await boot({'GET /api/conversations/11/messages?limit=40':()=>new Promise(r=>finish=r),'GET /api/conversations/12/messages?limit=40':{items:[{sender_id:2,body:'Conversation actuelle',created_at:'2026-10-28T10:00:00Z'}]}},w=>{
  w.setInterval=fn=>{timers.push(fn);return timers.length};w.clearInterval=id=>cleared.push(id);
 });try{
  const holder=x.w.document.createElement('section');x.w.document.body.append(holder);
  const old=x.w.openChat(holder,{application_id:11,peer:'Ancien',title:'Ancien'});
  await x.w.openChat(holder,{application_id:12,peer:'Actuel',title:'Actuel'});const current=timers.length;
  finish({status:403,data:{detail:'Ancien accès révoqué'}});await old;
  assert.match(holder.textContent,/Conversation actuelle/);assert.doesNotMatch(holder.textContent,/Ancien accès révoqué/);
  assert.equal(cleared.includes(current),false);assert.equal(holder.querySelector('button[type=submit]').disabled,true,'empty compose field is not sendable');
 }finally{x.close()}
});

test('search sends combined criteria to server, explains the applying profile and resets filters',async()=>{
 const item={id:3,title:'Fuite fictive',description:'Description',trade:'plomberie',town:'Toulouse',status:'open',timing:'urgent',match:{profile:'linked',alias:'Équipe test',trades:['plomberie'],town:'Toulouse'}};
 const x=await boot({'/api/session':{id:2,name:'Pro',role:'professional',csrf:'abc'},'/api/projects':{items:[item],search_scope:'ready'},'/api/projects?q=fuite&trade=plomberie&town=Toulouse&timing=urgent&published_within=7&sort=oldest':{items:[item]},'/api/projects?sort=newest':{items:[item]}});
 try{
  input(x.w,'.project-search [name=q]','fuite');
  for(const [name,value] of Object.entries({trade:'plomberie',town:'Toulouse',timing:'urgent',published_within:'7',sort:'oldest'}))x.w.document.querySelector('.project-search [name='+name+']').value=value;
  submit(x.w,'.project-search');await tick();
  assert.ok(x.calls.some(c=>c.url.includes('q=fuite&trade=plomberie&town=Toulouse&timing=urgent&published_within=7&sort=oldest')));
  assert.match(x.w.document.querySelector('.match-reason').textContent,/Équipe test.*Plomberie.*Toulouse/);
  assert.match(x.w.document.querySelector('#view').textContent,/Le rayon exclut les distances inconnues/);
  [...x.w.document.querySelectorAll('.project-search button')].find(b=>b.textContent==='Effacer les filtres').click();await tick();
  assert.ok(x.calls.some(c=>c.url==='/api/projects?sort=newest'));assert.equal(x.w.document.querySelector('[name=q]').value,'');
 }finally{x.close()}
});
test('an empty search still offers the form and a failed request retains the last results',async()=>{
 const item={id:3,title:'Projet à conserver',description:'Description',trade:'plomberie',town:'Toulouse',status:'open'};
 const x=await boot({'/api/projects':{items:[item]},'/api/projects?q=panne&sort=newest':()=>{throw Error('offline')},'/api/projects?q=aucun&sort=newest':{items:[]}});
 try{
  input(x.w,'.project-search [name=q]','panne');submit(x.w,'.project-search');await tick();
  assert.match(x.w.document.querySelector('.project-row').textContent,/Projet à conserver/);assert.match(x.w.document.querySelector('.count').textContent,/résultats précédents/);
  input(x.w,'.project-search [name=q]','aucun');submit(x.w,'.project-search');await tick();
  assert.equal(x.w.document.querySelectorAll('.project-row').length,0);assert.ok(x.w.document.querySelector('.project-search'));
 }finally{x.close()}
});
test('unapproved professional sees an explanation without mission identifiers',async()=>{
 const x=await boot({'/api/session':{id:2,name:'Pro',role:'professional',csrf:'abc'},'/api/projects':{items:[],search_scope:'pending_review'}});
 try{assert.match(x.w.document.querySelector('#view').textContent,/profil attend son examen/);assert.equal(x.w.document.querySelectorAll('.project-row').length,0);}finally{x.close()}
});

test('general support creates a categorized case and displays its private response as text',async()=>{
 let created=false;
 const x=await boot({'/api/v4/support':{items:[],categories:{other:'Autre demande'}},'/api/v4/support?ticket_id=71':()=>({items:created?[{id:71,subject:'Question de test',category:'other',body:'Mon besoin entièrement fictif.',status:'resolved',response:'<script>never()</script>',created_at:'2026-10-28T10:00:00Z'}]:[],next_before_id:null,categories:{other:'Autre demande'}}),'POST /api/v4/support':()=>{created=true;return {id:71,status:'open'}}});
 try{
  await x.w.go('support');[...x.w.document.querySelectorAll('#view button')].find(b=>b.textContent==='Nouvelle demande d’assistance').click();
  input(x.w,'#dialog [name=subject]','Question de test');x.w.document.querySelector('#dialog [name=category]').value='other';
  input(x.w,'#dialog [name=body]','Mon besoin entièrement fictif.');submit(x.w,'#dialog form');await tick();await tick();
  const sent=x.calls.find(c=>c.method==='POST'&&c.url==='/api/v4/support');assert.equal(sent.body.category,'other');assert.equal(sent.headers['x-ucp-csrf'],'test-token');
  assert.equal(x.w.document.querySelector('[name=ticket_id]').value,'71');assert.match(x.w.document.querySelector('#alert').textContent,/Demande #71 enregistrée/);
  assert.match(x.w.document.querySelector('#view').textContent,/Question de test/);assert.match(x.w.document.querySelector('#view').textContent,/<script>never/);assert.equal(x.w.document.querySelector('#view script'),null);
 }finally{x.close()}
});
test('support failure keeps the form and never resends automatically',async()=>{
 const x=await boot({'POST /api/v4/support':()=>{throw Error('response lost')}});try{
  await x.w.go('support');[...x.w.document.querySelectorAll('#view button')].find(b=>b.textContent==='Nouvelle demande d’assistance').click();
  input(x.w,'#dialog [name=subject]','Demande à conserver');x.w.document.querySelector('#dialog [name=category]').value='other';input(x.w,'#dialog [name=body]','Texte privé non perdu lors de la panne.');
  submit(x.w,'#dialog form');await tick();
  assert.ok(x.w.document.querySelector('#dialog [role=alert]').textContent);assert.equal(x.w.document.querySelector('#dialog').open,true);assert.equal(x.w.document.querySelector('#dialog [name=body]').value,'Texte privé non perdu lors de la panne.');
  x.w.dispatchEvent(new x.w.Event('online'));await tick();assert.equal(x.calls.filter(c=>c.method==='POST').length,1);
 }finally{x.close()}
});
test('admin general support review is explicit and precedes its response action',async()=>{
 const x=await boot({'/api/session':{id:99,name:'Admin',role:'admin',csrf:'admin-token'},'/api/admin/metrics':{counts:{}},'/api/admin/queue':{items:[]},'/api/admin/audit':{items:[]},'/api/v4/admin':{reports:[],projects:[],users:[]},'/api/v4/admin/support':{items:[{id:71,subject:'Question de test',category:'other',status:'open',created_at:'2026-10-28T10:00:00Z'}],next_before_id:null,categories:{other:'Autre demande'}},'POST /api/v4/admin/support/71/review':{ticket:{id:71,subject:'Question de test',category:'other',body:'<img src=x>',owner_name:'Camille'}},'POST /api/v4/admin/support/71/resolve':{ok:true,status:'resolved'}});
 try{
  await x.w.go('moderation');assert.equal(x.calls.some(c=>c.url.endsWith('/71/review')),false);
  [...x.w.document.querySelectorAll('#view button')].find(b=>b.textContent==='Examiner la demande').click();
  input(x.w,'#dialog [name=reason]','Examen pour répondre au dossier.');submit(x.w,'#dialog form');await tick();
  assert.equal(x.w.document.querySelector('#dialog img'),null);assert.match(x.w.document.querySelector('#dialog').textContent,/<img src=x>/);
  [...x.w.document.querySelectorAll('#dialog button')].find(b=>b.textContent==='Répondre et clôturer la demande').click();
  assert.match(x.w.document.querySelector('#dialog label').textContent,/visible dans Assistance/);
  input(x.w,'#dialog [name=reason]','Votre demande de test a été examinée.');submit(x.w,'#dialog form');await tick();
  assert.ok(x.calls.some(c=>c.url.endsWith('/71/resolve')&&c.body.reason.includes('examinée')));
 }finally{x.close()}
});
test('session expiry clears private dialogs and the previous account view',async()=>{
 const x=await boot({'/api/expired-private-request':{status:401,data:{detail:'Session expirée'}}});try{
  x.w.document.querySelector('#view').textContent='Contenu privé du compte précédent';x.w.showDialog('Dossier privé',x.w.el('p',{text:'Corps privé du support'}));
  await assert.rejects(()=>x.w.api('/expired-private-request'),/session a expiré/);
  assert.equal(x.w.document.querySelector('#dialog').open,false);assert.equal(x.w.document.querySelector('#dialog-content').textContent,'');assert.equal(x.w.document.querySelector('#view').textContent,'');
  assert.equal(x.w.document.querySelector('#anonymous').hidden,false);
 }finally{x.close()}
});

test('wizard preserves optional budget, distinguishes explicit zero and refuses invalid autosave',async()=>{
 for(const minimum of ['', '0']){
  let version=0;
  const x=await boot({'POST /api/v4/drafts':()=>({id:61,version:++version}),'PUT /api/v4/drafts/61':()=>({id:61,version:++version})});
  try{
   x.w.startWizard();input(x.w,'.wizard [name=title]','Budget de test');input(x.w,'.wizard [name=description]','Travaux fictifs pour la recette du budget facultatif.');
   const trade=x.w.document.querySelector('.wizard input[value=plomberie]');trade.checked=true;trade.dispatchEvent(new x.w.Event('change',{bubbles:true}));submit(x.w,'.wizard form');await tick();
   input(x.w,'.wizard [name=budget_min]','-1');const leave=[...x.w.document.querySelectorAll('#tabs button')].find(b=>b.textContent==='Messages');leave.click();await tick();
   assert.equal(x.calls.filter(c=>c.method==='PUT').length,0);assert.match(x.w.document.querySelector('#alert').textContent,/Corrigez les montants/);
   input(x.w,'.wizard [name=budget_min]',minimum);input(x.w,'.wizard [name=budget_max]',minimum===''?'':'1200');submit(x.w,'.wizard form');await tick();
   const sent=x.calls.filter(c=>c.method==='PUT').at(-1).body;
   assert.equal(sent.budget_min,minimum===''?null:0);assert.equal(sent.budget_max,minimum===''?null:1200);
   const review=x.w.document.querySelector('.review');assert.match(review.textContent,/Budget indicatif/);assert.match(review.textContent,/Début souhaité/);
   if(minimum==='')assert.match(review.textContent,/Non renseigné/);else assert.match(review.textContent,/0/);
  }finally{x.close()}
 }
});
test('budget search sends explicit zero bounds and explains missing budgets',async()=>{
 const x=await boot({'/api/session':{id:2,name:'Artisan',role:'professional',csrf:'pro-token'},'/api/projects':{items:[],search_scope:'ready'},'/api/projects?budget_from=0&budget_to=0&sort=newest':{items:[]}});try{
  input(x.w,'.project-search [name=budget_from]','0');input(x.w,'.project-search [name=budget_to]','0');submit(x.w,'.project-search');await tick();
  assert.ok(x.calls.some(c=>c.url==='/api/projects?budget_from=0&budget_to=0&sort=newest'));
  assert.match(x.w.document.querySelector('.budget-filter-note').textContent,/sans budget sont exclus/);
 }finally{x.close()}
});
test('project editor sends numeric budget values and explicit null for a cleared bound',async()=>{
 const x=await boot({'PUT /api/projects/18':{ok:true}});try{
  x.w.editProject({id:18,title:'Budget de travaux fictif',description:'Description fictive suffisamment longue pour la modification.',trade:'plomberie',town:'Toulouse',budget_min:1000,budget_max:3000,content_version:3});
  input(x.w,'#dialog [name=budget_min]','');input(x.w,'#dialog [name=budget_max]','0');submit(x.w,'#dialog form');await tick();
  const sent=x.calls.find(c=>c.method==='PUT');assert.equal(sent.body.budget_min,null);assert.equal(sent.body.budget_max,0);assert.equal(sent.body.content_version,3);
 }finally{x.close()}
});

test('project edit conflict keeps the form and rebases only after the owner loads the published version',async()=>{
 const original={id:18,title:'Titre initial fictif',description:'Description initiale du projet fictif.',trade:'plomberie',town:'Toulouse',budget_min:null,budget_max:3000,content_version:0,status:'open'};
 const latest={...original,title:'Titre récent publié',description:'Description récente publiée pour le projet fictif.',budget_min:900,content_version:1};
 const x=await boot({
  '/api/v4/projects/18':latest,
  'PUT /api/projects/18':call=>call.body.content_version===0
   ?{status:409,data:{detail:{code:'project_content_conflict',message:'Cette annonce a été modifiée ailleurs. Votre saisie est conservée.'}}}
   :{ok:true,content_version:2},
 });try{
  x.w.editProject(original);
  const dialog=x.w.document.querySelector('#dialog'),form=dialog.querySelector('form');
  const save=form.querySelector('[type=submit]');
  const reload=[...form.querySelectorAll('button')].find(b=>b.textContent==='Charger la version actuelle');
  input(x.w,'#dialog [name=title]','Titre de ma fenêtre');
  submit(x.w,'#dialog form');await tick();
  assert.equal(form.elements.title.value,'Titre de ma fenêtre');
  assert.match(form.querySelector('[role=status]').textContent,/modifiée ailleurs/);
  assert.equal(save.disabled,true);
  assert.equal(x.w.document.activeElement,reload);
  assert.equal(x.calls.filter(c=>c.url==='/api/v4/projects/18').length,0);
  reload.click();await tick();
  assert.match(form.textContent,/Titre récent publié/);
  assert.equal(form.elements.title.value,'Titre de ma fenêtre');
  assert.equal(form.elements.description.value,latest.description);
  assert.equal(form.elements.budget_min.value,'900');
  assert.equal(save.disabled,false);
  assert.equal(x.calls.filter(c=>c.method==='PUT').length,1);
  submit(x.w,'#dialog form');await tick();
  const sent=x.calls.filter(c=>c.method==='PUT').at(-1).body;
  assert.deepEqual(sent,{title:'Titre de ma fenêtre',town:'Toulouse',description:latest.description,budget_min:900,budget_max:3000,trade:'plomberie',content_version:1});
  assert.equal(dialog.open,false);
 }finally{x.close()}
});

test('a new candidature freezes the town without losing the rest of a stale form',async()=>{
 const original={id:18,title:'Titre initial fictif',description:'Description initiale du projet fictif.',trade:'plomberie',town:'Toulouse',content_version:0,status:'open'};
 const latest={...original,content_editable:true,content_scope_locked:true};
 const x=await boot({
  '/api/v4/projects/18':latest,
  'PUT /api/projects/18':call=>call.body.town==='Balma'
   ?{status:409,data:{detail:{code:'project_scope_locked',message:'Une candidature a été reçue.'}}}
   :{ok:true,notified:1},
 });try{
  x.w.editProject(original);
  input(x.w,'#dialog [name=town]','Balma');
  input(x.w,'#dialog [name=description]','Ma nouvelle description du chantier.');
  submit(x.w,'#dialog form');await tick();
  const form=x.w.document.querySelector('#dialog form');
  assert.equal(form.elements.town.value,'Balma');
  savedButton(x.w,'Charger la version actuelle','#dialog').click();await tick();
  assert.equal(form.elements.town.value,'Toulouse');
  assert.equal(form.elements.town.readOnly,true);
  assert.equal(form.elements.description.value,'Ma nouvelle description du chantier.');
  assert.match(form.textContent,/les candidats en attente seront avertis/);
  submit(x.w,'#dialog form');await tick();
  assert.match(x.w.document.querySelector('#alert').textContent,/1 candidature/);
 }finally{x.close()}
});

test('the project update notification opens the professional candidature list without guessing an application ID',async()=>{
 const x=await boot({'/api/session':{id:2,name:'Pro',role:'professional',csrf:'abc'},
  '/api/notifications':{items:[{id:9,entity_id:82,event_type:'project_updated',message:'Une annonce a été modifiée.',created_at:'2026-11-05T12:00:00Z',read_at:null}],unread:1,next_before_id:null},
  '/api/my-applications':{items:[{id:81,title:'Autre chantier',trade:'plomberie',town:'Toulouse',status:'pending',project_status:'open'},
   {id:82,title:'Chantier modifié',trade:'plomberie',town:'Toulouse',status:'pending',project_status:'open'}]}});
 try{
  await x.w.go('notifications');await tick();
  savedButton(x.w,'Voir mes candidatures','#view').click();await tick();
  assert.equal(x.w.location.hash,'#applications');
  assert.match(x.w.document.querySelector('#view').textContent,/Chantier modifié/);
 }finally{x.close()}
});


test('previous wizard step refuses an invalid budget without discarding the entered value',async()=>{
 const x=await boot({'POST /api/v4/drafts':{id:61,version:1},'PUT /api/v4/drafts/61':{id:61,version:2}});
 try{
  x.w.startWizard({id:61,version:1,title:'Projet fictif',description:'Description suffisamment longue pour une demande fictive.',town:'Toulouse',trades:['plomberie'],timing:'flexible',photos:[]});
  submit(x.w,'.wizard form');await tick();
  input(x.w,'.wizard [name=budget_min]','-2');const count=x.calls.filter(c=>c.method==='PUT').length;
  [...x.w.document.querySelectorAll('.wizard button')].find(b=>b.textContent==='← Précédent').click();await tick();
  assert.equal(x.w.document.querySelector('.wizard [name=budget_min]').value,'-2');
  assert.equal(x.calls.filter(c=>c.method==='PUT').length,count);
  assert.match(x.w.document.querySelector('#alert').textContent,/Corrigez les montants/);
 }finally{x.close()}
});

test('requester cancellation requires confirmation and labels the archived project',async()=>{
 let cancelled=false;
 const project={id:42,title:'Chantier fictif',description:'Une description de test',trade:'plomberie',town:'Toulouse',status:'open',photos:[]};
 const x=await boot({
  '/api/projects':()=>({items:[{...project,status:cancelled?'closed':'open',cancelled}]}),
  '/api/v4/projects/42':project,
  '/api/projects/42/applications':{items:[]},
  'POST /api/projects/42/cancel':()=>{cancelled=true;return {ok:true,status:'closed',cancelled:true};},
 });
 try{
  await x.w.projectDetail(project);
  const findButton=name=>[...x.w.document.querySelectorAll('button')].find(b=>b.textContent===name);
  findButton('Annuler le projet').click();
  assert.match(x.w.document.querySelector('#dialog').textContent,/candidatures en attente prendront fin/);
  assert.ok(!x.calls.some(call=>call.url.endsWith('/cancel')));
  findButton('Fermer').click();
  assert.ok(!x.calls.some(call=>call.url.endsWith('/cancel')));
  findButton('Annuler le projet').click();findButton('Confirmer').click();await tick();
  assert.equal(x.calls.filter(call=>call.url.endsWith('/cancel')).length,1);
  assert.match(x.w.document.querySelector('.project-row').textContent,/Annulé/);
  assert.match(x.w.document.querySelector('#alert').textContent,/projet a été annulé/);
 }finally{x.close()}
});

test('suspended project shows its resume action and hides intake and candidate decisions',async()=>{
 const project={id:42,title:'Chantier fictif',description:'Une description de test',trade:'plomberie',town:'Toulouse',status:'open',photos:[],suspended:1,intake_version:2};
 const x=await boot({
  '/api/projects':{items:[project]},
  '/api/v4/projects/42':project,
  '/api/projects/42/applications':{items:[{id:81,professional_name:'Atelier fictif',status:'pending',trades:['plomberie'],service_zones:['Toulouse']}]},
  'POST /api/projects/42/suspension':{suspended:false,version:3},
 });
 try{
  await x.w.projectDetail(project);
  const findButton=name=>[...x.w.document.querySelectorAll('button')].find(b=>b.textContent===name);
  assert.ok(!findButton('Choisir ce professionnel'));
  assert.ok(!findButton('Ne pas retenir'));
  assert.ok(!findButton('Mettre les candidatures en pause'));
  findButton('Reprendre le projet').click();
  assert.match(x.w.document.querySelector('#dialog').textContent,/réglage précédent/);
  findButton('Confirmer').click();await tick();
  const writes=x.calls.filter(call=>call.method==='POST'&&call.url.endsWith('/suspension'));
  assert.deepEqual(writes.map(call=>call.body),[{suspended:false,version:2}]);
 }finally{x.close()}
});

test('cancellation notice opens candidature tracking and shows why the chat closed',async()=>{
 const x=await boot({
  '/api/session':{id:2,name:'Pro',role:'professional',csrf:'abc'},
  '/api/notifications':{unread:1,items:[{id:3,event_type:'project_cancelled',entity_id:42,message:'Le demandeur a annulé le chantier.',created_at:'2026-11-05T13:30:00Z'}]},
  '/api/my-applications':{items:[{id:42,title:'Chantier annulé',trade:'plomberie',town:'Toulouse',status:'accepted',project_status:'closed',project_cancelled:1,conversation_state:'closed'}]},
 });
 try{
  await x.w.go('notifications');
  [...x.w.document.querySelectorAll('button')].find(b=>b.textContent==='Voir mes candidatures').click();
  await tick();
  const card=x.w.document.querySelector('#application-42');
  assert.equal(x.w.location.hash,'#applications');
  assert.match(card.textContent,/Projet annulé par le demandeur/);
  assert.equal(card.querySelector('button'),null);
 }finally{x.close()}
});

test('application tracking distinguishes closed projects and filters without suggesting inaccessible messages',async()=>{
 const x=await boot({'/api/session':{id:2,name:'Pro',role:'professional',csrf:'abc'},'/api/my-applications':{items:[
  {id:31,title:'Projet fermé',trade:'plomberie',town:'Toulouse',status:'accepted',project_status:'closed',conversation_state:'closed'},
  {id:32,title:'Projet actif',trade:'plomberie',town:'Toulouse',status:'accepted',project_status:'selected',conversation_state:'test_access_required',linked_artisan_alias:'<img src=x>'},
  {id:33,title:'Projet en attente',trade:'plomberie',town:'Toulouse',status:'pending',project_status:'open',conversation_state:'not_selected'}
 ]}});try{
  await x.w.go('applications');assert.match(x.w.document.querySelector('#view').textContent,/Projet clôturé : les échanges sont fermés/);
  assert.match(x.w.document.querySelector('#view').textContent,/doit être activé par l’administrateur/);assert.equal(x.w.document.querySelector('#view img'),null);
  const select=x.w.document.querySelector('[name=application_status]');select.value='closed';select.dispatchEvent(new x.w.Event('change'));
  assert.match(x.w.document.querySelector('#view [aria-live]').textContent,/Projet fermé/);assert.doesNotMatch(x.w.document.querySelector('#view [aria-live]').textContent,/Projet actif/);
  assert.equal(x.w.document.querySelector('#view [aria-live] button'),null);
  select.value='accepted';select.dispatchEvent(new x.w.Event('change'));assert.match(x.w.document.querySelector('#view [aria-live]').textContent,/Projet actif/);
  select.value='withdrawn';select.dispatchEvent(new x.w.Event('change'));assert.match(x.w.document.querySelector('#view [aria-live]').textContent,/Aucune candidature pour ce filtre/);
 }finally{x.close()}
});

// Adversarial audit: delayed responses and changing interface permissions.
test('account password form confirms the new password and signs out after success',async()=>{
 const x=await boot({
  '/api/account/overview':{user:{name:'Camille',email:'camille-personnel@ucp.test',role:'requester'},counts:{projects:0,applications:0,messages:0},sessions:{active_sessions:2,password_change_available:true},activity:[]},
  'POST /api/account/password':{ok:true},
 },null,'http://localhost:8765/particulier#personal-data');
 try{
  const form=x.w.document.querySelector('[name=current_password]').form;
  const confirm=form.querySelector('input:not([name])');
  input(x.w,'[name=current_password]','Original-test-password');
  input(x.w,'[name=new_password]','Replacement-test-password');
  confirm.value='Different-test-password';
  form.dispatchEvent(new x.w.Event('submit',{cancelable:true}));await tick();
  assert.ok(confirm.validationMessage);
  assert.ok(!x.calls.some(call=>call.url==='/api/account/password'));
  confirm.value='Replacement-test-password';
  confirm.dispatchEvent(new x.w.Event('input',{bubbles:true}));
  form.dispatchEvent(new x.w.Event('submit',{cancelable:true}));await tick();
  assert.deepEqual(x.calls.filter(call=>call.url==='/api/account/password').map(call=>call.body),[
   {current_password:'Original-test-password',new_password:'Replacement-test-password'},
  ]);
  assert.equal(x.w.document.querySelector('#dashboard').hidden,true);
  assert.equal(x.w.document.querySelector('#login-form').hidden,false);
  assert.match(x.w.document.querySelector('#alert').textContent,/Mot de passe modifié/);
 }finally{x.close()}
});

test('audit: old account response cannot return private data after logout',async()=>{
 let finish;const x=await boot({'/api/slow-private':()=>new Promise(resolve=>finish=resolve),'POST /api/logout':{ok:true}});
 try{
  const pending=x.w.api('/slow-private').then(v=>({value:v}),e=>({error:e}));await tick();
  x.w.document.querySelector('#logout').click();await tick();finish({body:'Private previous account'});
  const result=await pending;assert.ok(result.error?.stale,'a successful stale response must be discarded');
 }finally{x.close()}
});
test('audit: delayed project detail never overwrites a newer navigation',async()=>{
 let finish;const x=await boot({'/api/v4/projects/91':()=>new Promise(resolve=>finish=resolve),'/api/projects/91/applications':{items:[]},'/api/notifications':{items:[]}});
 try{
  const pending=x.w.projectDetail({id:91});await tick();await x.w.go('notifications');
  finish({id:91,title:'Ancien projet privé',description:'Ancienne description privée.',trade:'plomberie',trades:['plomberie'],town:'Toulouse',status:'open',photos:[]});await pending;
  assert.doesNotMatch(x.w.document.querySelector('#view').textContent,/Ancien projet privé/);
  assert.match(x.w.document.querySelector('#view').textContent,/actualité/);
 }finally{x.close()}
});
test('audit: action completion preserves a comparison disabled while the request was pending',async()=>{
 let finish;const x=await boot();try{
  const box=x.w.document.querySelector('#view');x.w.renderCandidateCards(box,[{id:1,professional_name:'Pro un',status:'rejected',trade:'plomberie',town:'Toulouse'},{id:2,professional_name:'Pro deux',status:'rejected',trade:'plomberie',town:'Toulouse'}]);
  const checks=box.querySelectorAll('.candidate-choice input');for(const c of checks){c.checked=true;c.dispatchEvent(new x.w.Event('change'))}
  const compare=[...box.querySelectorAll('button')].find(b=>b.textContent==='Comparer les profils sélectionnés');assert.equal(compare.disabled,false);
  const pending=x.w.action(()=>new Promise(resolve=>finish=resolve));checks[0].checked=false;checks[0].dispatchEvent(new x.w.Event('change'));assert.equal(compare.disabled,true);
  finish({ok:true});await pending;assert.equal(compare.disabled,true);
 }finally{x.close()}
});

test('audit: existing candidature replaces the apply action even after withdrawal',async()=>{
 for(const status of ['pending','accepted','rejected','withdrawn']){
  const x=await boot({'/api/session':{id:2,name:'Pro',role:'professional',csrf:'abc'},'/api/v4/projects/91':{id:91,title:'Projet fictif',description:'Description fictive du projet.',trade:'plomberie',trades:['plomberie'],town:'Toulouse',status:'open',photos:[],own_application:{id:61,status}}});
  try{await x.w.projectDetail({id:91});assert.doesNotMatch(x.w.document.querySelector('#view').textContent,/Proposer ma candidature/);assert.match(x.w.document.querySelector('#view').textContent,/déjà enregistrée/);assert.ok([...x.w.document.querySelectorAll('#view button')].some(b=>b.textContent==='Voir ma candidature'))}finally{x.close()}
 }
});
test('audit: closed project does not offer an application and dialog has an accessible name',async()=>{
 const x=await boot({'/api/session':{id:2,name:'Pro',role:'professional',csrf:'abc'},'/api/v4/projects/91':{id:91,title:'Projet fictif',trade:'plomberie',trades:['plomberie'],town:'Toulouse',status:'closed',photos:[],own_application:null}});
 try{await x.w.projectDetail({id:91});assert.doesNotMatch(x.w.document.querySelector('#view').textContent,/Proposer ma candidature/);x.w.showDialog('Dossier de test',x.w.el('p',{text:'Texte'}));const d=x.w.document.querySelector('#dialog');assert.equal(x.w.document.getElementById(d.getAttribute('aria-labelledby')).textContent,'Dossier de test')}finally{x.close()}
});

test('audit: old unauthorized response cannot log out a newly connected account and passwords clear',async()=>{
 let finish;const x=await boot({'/api/old-session':()=>new Promise(resolve=>finish=resolve),'POST /api/logout':{ok:true},'POST /api/login':{user_id:8,name:'Second compte',role:'requester',csrf:'new-csrf'}});
 try{
  const pending=x.w.api('/old-session').catch(e=>e);await tick();
  input(x.w,'#login-form [name=password]','Old-test-password');x.w.document.querySelector('#logout').click();await tick();assert.equal(x.w.document.querySelector('#login-form [name=password]').value,'');
  input(x.w,'#login-form [name=email]','second@ucp.test');input(x.w,'#login-form [name=password]','New-fictional-password');submit(x.w,'#login-form');await tick();
  assert.equal(x.w.document.querySelector('#login-form [name=password]').value,'');
  finish({status:401,data:{detail:'Old session expired'}});const result=await pending;assert.equal(result.stale,true);
  assert.equal(x.w.document.querySelector('#dashboard').hidden,false);assert.match(x.w.document.querySelector('#actor-title').textContent,/Second compte/);
 }finally{x.close()}
});
test('audit: late support review cannot replace a dialog the administrator opened afterwards',async()=>{
 let finish;const x=await boot({'POST /api/v4/admin/support/7/review':()=>new Promise(resolve=>finish=resolve)});
 try{
  x.w.reviewSupportTicket(7,{other:'Autre'});input(x.w,'#dialog [name=reason]','Examen fictif du dossier.');submit(x.w,'#dialog form');await tick();
  x.w.showDialog('Autre dossier',x.w.el('p',{text:'Écran plus récent'}));finish({ticket:{subject:'Ancien dossier',body:'Corps privé retardé',category:'other'}});await tick();
  assert.match(x.w.document.querySelector('#dialog').textContent,/Écran plus récent/);assert.doesNotMatch(x.w.document.querySelector('#dialog').textContent,/Corps privé retardé/);
 }finally{x.close()}
});

test('declared showcase editor preserves a conflicting form and sends the correct linked scope and version',async()=>{
 const original={intro:'Présentation fictive à adapter.',works:[{title:'Réalisation fictive',description:'Description suffisamment longue et entièrement fictive.',trade:'peinture',year:2025}],version:3,scope:{name:'Équipe liée',trades:['peinture'],active:true}};
 const x=await boot({'/api/v4/showcase?linked_profile_id=7':original,'PUT /api/v4/showcase?linked_profile_id=7':{status:409,data:{detail:'Cette présentation a changé.'}}});try{
  await x.w.editShowcase(7);input(x.w,'#dialog [name=intro]','Ma saisie fictive à conserver.');submit(x.w,'#dialog form');await tick();
  const call=x.calls.find(c=>c.method==='PUT');assert.equal(call.url,'/api/v4/showcase?linked_profile_id=7');assert.equal(call.body.version,3);assert.equal(call.body.works[0].trade,'peinture');assert.equal(call.body.works[0].year,2025);
  assert.equal(x.w.document.querySelector('#dialog [name=intro]').value,'Ma saisie fictive à conserver.');assert.equal(x.w.document.querySelector('#dialog').open,true);
  x.w.dispatchEvent(new x.w.Event('online'));await tick();assert.equal(x.calls.filter(c=>c.method==='PUT').length,1);
 }finally{x.close()}
});
test('candidate comparison loads the two authorized showcases and renders declarations as text',async()=>{
 const x=await boot({'/api/projects/5/applications/31/showcase':{intro:'<script>never()</script>',works:[],profile_name:'Pro un'},'/api/projects/5/applications/32/showcase':{intro:'Présentation de l’équipe liée.',works:[{title:'Exemple fictif',description:'<img src=x onerror=never()>',trade:'peinture',year:2024}],profile_name:'Équipe liée'}});try{
  const box=x.w.document.querySelector('#view');x.w.renderCandidateCards(box,[{id:31,professional_name:'Pro un',status:'pending',trade:'plomberie',service_zones:[' TOULOUSE '],town:'Toulouse'},{id:32,professional_name:'Gestionnaire',linked_artisan_alias:'Équipe liée',status:'pending',trade:'peinture',town:'Toulouse'}],5,false,true,'Cuisine',false,{town:'Toulouse',trades:['plomberie','peinture']});
  assert.equal(x.calls.some(c=>c.url.endsWith('/showcase')),false);
  for(const c of box.querySelectorAll('.candidate-choice input')){c.checked=true;c.dispatchEvent(new x.w.Event('change'))}
  [...box.querySelectorAll('button')].find(b=>b.textContent==='Comparer les profils sélectionnés').click();await tick();
  const dialog=x.w.document.querySelector('#dialog');assert.match(dialog.textContent,/Présentation de l’équipe liée/);assert.match(dialog.textContent,/<script>never/);assert.equal(dialog.querySelector('script,img'),null);
  assert.equal(dialog.querySelectorAll('.comparison-card').length,2);assert.match(dialog.textContent,/Réalisations déclarées/);
  const picker=dialog.querySelector('[name=comparison_criterion]');
  const change=value=>{picker.value=value;picker.dispatchEvent(new x.w.Event('change'))};
  change('1');
  const current=()=>dialog.querySelector('.candidate-comparison:not([hidden])');
  assert.match(current().firstElementChild.textContent,/Commune déclarée/);
  assert.match(current().lastElementChild.textContent,/À confirmer avec le professionnel/);
  assert.match(current().textContent,/Métiers à confirmer/);
  change('2');assert.match(current().textContent,/<script>never/);assert.equal(current().querySelector('script'),null);
  change('3');assert.match(current().lastElementChild.textContent,/Exemple fictif/);
  change('4');assert.equal(current().children.length,2);
  change('0');assert.equal(current().querySelectorAll('button.primary').length,2);
  assert.equal(x.calls.filter(c=>c.url.endsWith('/showcase')).length,2);
 }finally{x.close()}
});
test('showcase editor limits works to six and supports explicit clearing without erasing the private legal profile',async()=>{
 const works=Array.from({length:6},(_,i)=>({title:'Réalisation '+i,description:'Exemple de chantier entièrement fictif à présenter.',trade:'plomberie',year:null}));
 const x=await boot({'/api/v4/showcase':{intro:'',works,version:1,scope:{name:'Pro',trades:['plomberie'],active:true}},'PUT /api/v4/showcase':{ok:true,version:2}});try{
  await x.w.editShowcase(null);const add=[...x.w.document.querySelectorAll('#dialog button')].find(b=>b.textContent==='Ajouter une réalisation');assert.equal(add.disabled,true);
  for(const b of [...x.w.document.querySelectorAll('#dialog button')].filter(b=>b.textContent==='Retirer de ce formulaire'))b.click();assert.equal(add.disabled,false);
  submit(x.w,'#dialog form');await tick();const body=x.calls.find(c=>c.method==='PUT').body;assert.equal(body.works.length,0);assert.equal(body.intro,'');assert.equal(body.version,1);
  assert.equal(x.calls.some(c=>c.url==='/api/profile'),false);
 }finally{x.close()}
});
test('saving a showcase cannot close a newer dialog',async()=>{
 let finish;const x=await boot({'/api/v4/showcase':{intro:'Texte fictif.',works:[],version:1,scope:{name:'Pro',trades:['plomberie'],active:true}},'PUT /api/v4/showcase':()=>new Promise(resolve=>finish=resolve)});try{
  await x.w.editShowcase(null);submit(x.w,'#dialog form');await tick();x.w.showDialog('Nouvelle fenêtre',x.w.el('p',{text:'Nouvel écran'}));finish({ok:true,version:2});await tick();
  assert.equal(x.w.document.querySelector('#dialog').open,true);assert.match(x.w.document.querySelector('#dialog').textContent,/Nouvel écran/);
 }finally{x.close()}
});

test('a pending showcase comparison is discarded when the chosen profiles change',async()=>{
 let finish;const x=await boot({'/api/projects/5/applications/31/showcase':()=>new Promise(resolve=>finish=resolve),'/api/projects/5/applications/32/showcase':{intro:'Exemple',works:[]}});try{
  const box=x.w.document.querySelector('#view');x.w.renderCandidateCards(box,[{id:31,professional_name:'Pro un',status:'rejected',trade:'plomberie',town:'Toulouse'},{id:32,professional_name:'Pro deux',status:'rejected',trade:'plomberie',town:'Toulouse'}],5);
  const checks=box.querySelectorAll('.candidate-choice input');for(const c of checks){c.checked=true;c.dispatchEvent(new x.w.Event('change'))}
  [...box.querySelectorAll('button')].find(b=>b.textContent==='Comparer les profils sélectionnés').click();await tick();checks[0].checked=false;checks[0].dispatchEvent(new x.w.Event('change'));
  finish({intro:'Ancienne sélection',works:[]});await tick();assert.equal(x.w.document.querySelector('#dialog').open,false);
 }finally{x.close()}
});

test('a failure loading linked showcase profiles never hides the editable professional profile',async()=>{
 let attempts=0;const x=await boot({'/api/my-profile':{profile:{trade:'plomberie',additional_trades:[],town:'Toulouse',service_zones:['Toulouse'],siren:'123456782',approved:true}},'/api/enterprise':()=>++attempts===1?{status:503,data:{detail:'Erreur temporaire'}}:{members:[{id:7,alias:'Équipe fictive',is_active:true}]}});
 try{
  await x.w.go('profile');assert.ok(x.w.document.querySelector('#view [name=siren]'));assert.match(x.w.document.querySelector('#view').textContent,/Modifier · Mon profil individuel/);
  input(x.w,'#view [name=town]','Blagnac');[...x.w.document.querySelectorAll('#view button')].find(b=>b.textContent==='Réessayer les profils liés').click();await tick();
  assert.equal(x.w.document.querySelector('#view [name=town]').value,'Blagnac');assert.match(x.w.document.querySelector('#view').textContent,/Équipe fictive/);
 }finally{x.close()}
});


test('F30 professional overview shows actionable verified counts and opens selected applications',async()=>{
 const pro={id:2,name:'Artisan',role:'professional',csrf:'pro-token'};
 const x=await boot({
  '/api/session':pro,
  '/api/projects':{items:[{id:3,title:'Salle de bains',status:'open',town:'Toulouse'}],search_scope:'ready'},
  '/api/my-applications':{items:[
   {id:9,title:'Chantier proposé',status:'pending',project_status:'open',town:'Toulouse',trade:'plomberie'},
   {id:10,title:'Chantier accepté',status:'accepted',project_status:'selected',town:'Toulouse',trade:'plomberie'},
   {id:11,title:'Chantier terminé',status:'accepted',project_status:'closed',town:'Toulouse',trade:'plomberie'}
  ]},
  '/api/conversations':{items:[{application_id:10,subscription_active:true,linked_profile_id:null},{application_id:11,subscription_active:false}]},
  '/api/my-profile':{profile:{approved:true,subscription_active:true}},
  '/api/notifications?unread_only=true':{unread:0,items:[]}
 },null,'http://localhost:8765/professionnel');
 try{
  await x.w.go('professional-home');
  const cards=[...x.w.document.querySelectorAll('.pro-quick-card')];
  assert.equal(cards.length,4);
  assert.deepEqual(cards.map(c=>c.querySelector('.pro-quick-count').textContent),['1','1','1','1']);
  assert.deepEqual(cards.map(c=>c.querySelector('.pro-quick-help').textContent),Array(4).fill('Données de votre compte'));
  assert.equal(x.calls.every(c=>c.method==='GET'),true,'overview must not mutate data');
  cards[2].querySelector('button').click();await tick();
  assert.equal(x.w.location.hash,'#applications');
  assert.equal(x.w.document.querySelector('[name=application_status]').value,'accepted');
  assert.match(x.w.document.querySelector('#view [aria-live]').textContent,/Chantier accepté/);
  assert.doesNotMatch(x.w.document.querySelector('#view [aria-live]').textContent,/Chantier proposé/);
 }finally{x.close()}
});

test('F30 professional quick overview does not fabricate unavailable counts',async()=>{
 const pro={id:2,name:'Artisan',role:'professional',csrf:'pro-token'};
 const x=await boot({
  '/api/session':pro,
  '/api/projects':{items:[{id:3,title:'Chantier',status:'open'}],search_scope:'ready'},
  '/api/my-applications':{status:503,data:{detail:'Service indisponible'}},
  '/api/conversations':{items:[]},
  '/api/my-profile':{profile:{approved:true}},
  '/api/notifications?unread_only=true':{unread:0,items:[]}
 },null,'http://localhost:8765/professionnel');
 try{
  await x.w.go('professional-home');
  const cards=[...x.w.document.querySelectorAll('.pro-quick-card')];
  assert.equal(cards[0].querySelector('.pro-quick-count').textContent,'1');
  assert.equal(cards[1].querySelector('.pro-quick-count').textContent,'—');
  assert.equal(cards[2].querySelector('.pro-quick-count').textContent,'—');
  assert.match(cards[1].textContent,/Indisponible/);
  assert.equal(cards[3].querySelector('.pro-quick-count').textContent,'0');
 }finally{x.close()}
});

test('F24-F25 quick mission searches retain selected trade and town and issue actual server filters',async()=>{
 const pro={id:2,name:'Artisan',role:'professional',csrf:'pro-token'};
 const item={id:13,title:'Fuite plomberie',description:'Travaux fictifs',status:'open',town:'Toulouse',trade:'plomberie',trades:['plomberie'],timing:'urgent'};
 const path='/api/projects?trade=plomberie&town=Toulouse';
 const x=await boot({
  '/api/session':pro,'/api/projects':{items:[item],search_scope:'ready'},
  [path+'&timing=urgent&sort=newest']:{items:[item]},
  [path+'&published_within=7&sort=newest']:{items:[]},
  [path+'&sort=newest']:{items:[item]}
 });
 try{
  const trade=x.w.document.querySelector('.project-search [name=trade]'),
        town=x.w.document.querySelector('.project-search [name=town]');
  trade.value='plomberie';town.value='Toulouse';
  const shortcut=label=>[...x.w.document.querySelectorAll('.pro-search-shortcuts button')].find(b=>b.textContent===label);
  assert.equal(shortcut('Tous les délais').getAttribute('aria-pressed'),'true');
  shortcut('Dès que possible').click();await tick();
  assert.equal(shortcut('Dès que possible').getAttribute('aria-pressed'),'true');
  assert.ok(x.calls.some(c=>c.url===path+'&timing=urgent&sort=newest'));
  shortcut('7 derniers jours').click();await tick();
  assert.ok(x.calls.some(c=>c.url===path+'&published_within=7&sort=newest'));
  assert.equal(trade.value,'plomberie');assert.equal(town.value,'Toulouse');
  shortcut('Tous les délais').click();await tick();
  assert.ok(x.calls.some(c=>c.url===path+'&sort=newest'));
  assert.equal(shortcut('Tous les délais').getAttribute('aria-pressed'),'true');
  assert.equal(x.calls.filter(c=>c.method!=='GET').length,0);
 }finally{x.close()}
});

test('F33 application status cards filter without displaying unrelated applications',async()=>{
 const pro={id:2,name:'Artisan',role:'professional',csrf:'pro-token'};
 const x=await boot({
  '/api/session':pro,
  '/api/my-applications':{items:[
   {id:51,title:'Chantier en attente',status:'pending',project_status:'open',town:'Toulouse',trade:'plomberie'},
   {id:52,title:'Chantier sélectionné',status:'accepted',project_status:'selected',town:'Balma',trade:'plomberie'},
   {id:53,title:'Chantier terminé',status:'accepted',project_status:'closed',town:'Toulouse',trade:'plomberie'}
  ]}
 });
 try{
  await x.w.go('applications');
  const cards=[...x.w.document.querySelectorAll('.application-filter-card')];
  assert.equal(cards.length,4);
  assert.deepEqual(cards.map(c=>c.querySelector('strong').textContent),['3','1','1','1']);
  cards[1].click();
  assert.equal(x.w.document.querySelector('[name=application_status]').value,'pending');
  assert.equal(cards[1].getAttribute('aria-pressed'),'true');
  assert.match(x.w.document.querySelector('#view [aria-live]').textContent,/Chantier en attente/);
  assert.doesNotMatch(x.w.document.querySelector('#view [aria-live]').textContent,/Chantier sélectionné/);
  cards[3].click();
  assert.match(x.w.document.querySelector('#view [aria-live]').textContent,/Chantier terminé/);
  cards[0].click();
  assert.equal(x.w.document.querySelectorAll('#view [aria-live] .panel').length,3);
 }finally{x.close()}
});

test('professional overview counts only active applications and conversations actually accessible',async()=>{
 const x=await boot({'/api/session':{id:2,name:'Pro',role:'professional',csrf:'abc'},'/api/projects':{items:[{id:91,title:'Mission autorisée',town:'Toulouse',trade:'plomberie',status:'open'}],search_scope:'ready'},'/api/my-applications':{items:[{id:1,title:'En attente',status:'pending',project_status:'open'},{id:2,title:'Historique clôturé',status:'pending',project_status:'closed'},{id:3,title:'Sélection active',status:'accepted',project_status:'selected'}]},'/api/conversations':{items:[{application_id:3,subscription_active:1,linked_profile_id:null},{application_id:4,subscription_active:0},{application_id:5,subscription_active:1,linked_profile_id:7,linked_active:0}]},'/api/notifications?unread_only=true':{unread:2,items:[{message:'Notification fictive',read_at:null}]},'/api/my-profile':{profile:{approved:true,subscription_active:true}}});try{
  await x.w.go('professional-home');const panels=[...x.w.document.querySelectorAll('.overview-grid>.panel')],get=title=>panels.find(p=>p.querySelector('h3').textContent===title);
  assert.equal(get('Missions ouvertes accessibles').querySelector('.overview-count').textContent,'1');
  assert.deepEqual([...get('Vos candidatures').querySelectorAll('dd')].map(n=>n.textContent),['1','1']);
  assert.equal(get('Conversations accessibles').querySelector('.overview-count').textContent,'1');assert.match(get('Conversations accessibles').textContent,/2 échange/);
  assert.equal(get('Notifications non lues').querySelector('.overview-count').textContent,'2');assert.match(get('Profil et accès de test').textContent,/autorisé pour les tests/);
  assert.equal(x.calls.some(c=>c.method!=='GET'),false);
 }finally{x.close()}
});
test('professional overview isolates a failed section, never invents a zero and retries only that source',async()=>{
 let attempts=0;const x=await boot({'/api/session':{id:2,name:'Pro',role:'professional',csrf:'abc'},'/api/projects':()=>++attempts===2?{status:503,data:{detail:'Erreur temporaire'}}:{items:[],search_scope:'ready'},'/api/my-applications':{items:[]},'/api/conversations':{items:[]},'/api/notifications?unread_only=true':{unread:3,items:[]}});try{
  await x.w.go('professional-home');const find=title=>[...x.w.document.querySelectorAll('.overview-grid>.panel')].find(p=>p.querySelector('h3').textContent===title);
  const failed=find('Missions ouvertes accessibles');assert.match(failed.textContent,/Information indisponible/);assert.equal(failed.querySelector('.overview-count'),null);
  assert.equal(find('Notifications non lues').querySelector('.overview-count').textContent,'3');const before=x.calls.length;
  [...failed.querySelectorAll('button')].find(b=>b.textContent==='Réessayer cette rubrique').click();await tick();
  assert.equal(x.calls.length,before+1);assert.equal(failed.querySelector('.overview-count').textContent,'0');
 }finally{x.close()}
});
test('professional overview navigation stays reserved to the professional menu',async()=>{
 const x=await boot();try{assert.equal([...x.w.document.querySelectorAll('#tabs button')].some(b=>b.textContent==='Vue d’ensemble'),false);await x.w.go('professional-home');assert.match(x.w.document.querySelector('#view').textContent,/réservée à l’espace professionnel/);assert.equal(x.calls.some(c=>c.url==='/api/my-applications'),false)}finally{x.close()}
});

test('a mission opened from the professional overview returns to that overview',async()=>{
 const project={id:91,title:'Mission fictive',description:'Description entièrement fictive de la mission.',trade:'plomberie',trades:['plomberie'],town:'Toulouse',status:'open',photos:[],own_application:null};
 const x=await boot({'/api/session':{id:2,name:'Pro',role:'professional',csrf:'abc'},'/api/projects':{items:[project],search_scope:'ready'},'/api/my-applications':{items:[]},'/api/conversations':{items:[]},'/api/notifications?unread_only=true':{unread:0,items:[]},'/api/v4/projects/91':project});try{
  await x.w.go('professional-home');[...x.w.document.querySelectorAll('#view button')].find(b=>b.textContent==='Consulter ce projet').click();await tick();
  const back=[...x.w.document.querySelectorAll('#view button')].find(b=>b.textContent==='← Vue d’ensemble');assert.ok(back);back.click();await tick();assert.ok(x.w.document.querySelector('.overview-grid'));
 }finally{x.close()}
});

test('F79 notices navigate to the correct account section without assuming private entity IDs',async()=>{
 const note=(id,event_type)=>({id,event_type,entity_id:987654,created_at:'2026-11-06T09:15:00Z',read_at:null,message:'Notification fictive '+id});
 const requester=await boot({
  '/api/notifications':{unread:2,items:[note(20,'new_application'),note(19,'new_message')],next_before_id:null}
 },null,'http://localhost:8765/#notifications');
 try{
  await requester.w.go('notifications');
  const cards=requester.w.document.querySelectorAll('#view article');
  assert.equal(cards.length,2);
  const projectButton=[...cards[0].querySelectorAll('button')].find(b=>b.textContent==='Voir mes projets');
  assert.ok(projectButton,'requester has contextual project navigation');
  assert.equal([...cards[0].querySelectorAll('button')].some(b=>/987654/.test(b.textContent)),false);
  projectButton.click();await tick();
  assert.equal(requester.w.location.hash,'#projects');
  assert.equal(requester.calls.some(c=>c.url.includes('987654')),false,'notification never fetches a guessed private detail');
 }finally{requester.close()}
 const professional=await boot({
  '/api/session':{id:2,name:'Pro',role:'professional',csrf:'test-token'},
  '/api/notifications':{unread:2,items:[note(18,'application_accepted'),note(17,'profile_review_required')],next_before_id:null},
  '/api/my-applications':{items:[]},
  '/api/my-profile':{profile:null}
 },null,'http://localhost:8765/#notifications');
 try{
  await professional.w.go('notifications');
  const cards=professional.w.document.querySelectorAll('#view article');
  assert.ok([...cards[0].querySelectorAll('button')].some(b=>b.textContent==='Voir mes candidatures'));
  assert.ok([...cards[1].querySelectorAll('button')].some(b=>b.textContent==='Voir mon profil'));
  [...cards[0].querySelectorAll('button')].find(b=>b.textContent==='Voir mes candidatures').click();await tick();
  assert.equal(professional.w.location.hash,'#applications');
 }finally{professional.close()}
});

test('notification center paginates unread history and marks only the selected notification',async()=>{
 const note=id=>({id,message:'Notification fictive '+id,created_at:'2026-10-28T10:00:00Z',read_at:null});
 const x=await boot({'/api/notifications':{unread:2,items:[note(9)],next_before_id:9},'/api/notifications?unread_only=true':{unread:2,items:[note(9)],next_before_id:9},'/api/notifications?unread_only=true&before_id=9':{unread:2,items:[note(8)],next_before_id:null},'POST /api/notifications/9/read':{ok:true,read_at:'2026-10-28T11:00:00Z',unread:1}});try{
  await x.w.go('notifications');const filter=x.w.document.querySelector('[name=notification_filter]');filter.value='unread';filter.dispatchEvent(new x.w.Event('change'));await tick();
  [...x.w.document.querySelectorAll('#view button')].find(b=>b.textContent==='Voir les notifications plus anciennes').click();await tick();assert.equal(x.w.document.querySelectorAll('#view article').length,2);
  [...x.w.document.querySelectorAll('#view article button')][0].click();await tick();assert.equal(x.w.document.querySelectorAll('#view article').length,1);assert.match(x.w.document.querySelector('#view').textContent,/1 notification\(s\) non lue/);
  assert.equal(x.calls.filter(c=>c.method==='POST').length,1);assert.equal(x.calls.find(c=>c.method==='POST').url,'/api/notifications/9/read');
 }finally{x.close()}
});
test('notification history preserves visible results and cursor after a page load failure',async()=>{
 let attempts=0;const x=await boot({'/api/notifications':{unread:2,items:[{id:9,message:'À conserver',created_at:'2026-10-28T10:00:00Z',read_at:null}],next_before_id:9},'/api/notifications?before_id=9':()=>++attempts===1?{status:503,data:{detail:'Panne temporaire'}}:{unread:2,items:[{id:8,message:'Page reprise',created_at:'2026-10-28T10:00:00Z',read_at:null}],next_before_id:null}});try{
  await x.w.go('notifications');[...x.w.document.querySelectorAll('#view button')].find(b=>b.textContent==='Voir les notifications plus anciennes').click();await tick();assert.match(x.w.document.querySelector('#view').textContent,/À conserver/);assert.match(x.w.document.querySelector('#view').textContent,/résultats précédents/);
  [...x.w.document.querySelectorAll('#view button')].find(b=>b.textContent==='Réessayer le chargement').click();await tick();assert.equal(x.w.document.querySelectorAll('#view article').length,2);
 }finally{x.close()}
});
test('an older unread filter response cannot replace a newer all-notifications result',async()=>{
 let finish;const x=await boot({'/api/notifications':{unread:0,items:[{id:9,message:'Notification déjà lue',read_at:'2026-10-28',created_at:'2026-10-28'}],next_before_id:null},'/api/notifications?unread_only=true':()=>new Promise(resolve=>finish=resolve)});try{
  await x.w.go('notifications');const filter=x.w.document.querySelector('[name=notification_filter]');filter.value='unread';filter.dispatchEvent(new x.w.Event('change'));await tick();filter.value='all';filter.dispatchEvent(new x.w.Event('change'));await tick();finish({unread:1,items:[{id:10,message:'Ancien résultat non lu',read_at:null,created_at:'2026-10-28'}]});await tick();
  assert.match(x.w.document.querySelector('#view').textContent,/Notification déjà lue/);assert.doesNotMatch(x.w.document.querySelector('#view').textContent,/Ancien résultat non lu/);
 }finally{x.close()}
});

test('marking all notifications read preserves the unread filter and refreshes its actual empty state',async()=>{
 let done=false;const note={id:9,message:'À lire',created_at:'2026-10-28',read_at:null};
 const x=await boot({'/api/notifications':{unread:1,items:[note],next_before_id:null},'/api/notifications?unread_only=true':()=>({unread:done?0:1,items:done?[]:[note],next_before_id:null}),'POST /api/notifications/read-all?through_id=9':()=>{done=true;return {ok:true,count:1,unread:0}}});try{
  await x.w.go('notifications');const filter=x.w.document.querySelector('[name=notification_filter]');filter.value='unread';filter.dispatchEvent(new x.w.Event('change'));await tick();
  const mark=[...x.w.document.querySelectorAll('#view button')].find(b=>b.textContent==='Tout marquer comme lu');mark.click();await tick();await tick();
  assert.equal(filter.value,'unread');assert.equal(mark.disabled,true);assert.equal(x.w.document.querySelectorAll('#view article').length,0);assert.match(x.w.document.querySelector('#view').textContent,/0 notification\(s\) non lue/);
  assert.equal(x.calls.find(c=>c.method==='POST').headers['x-ucp-csrf'],'test-token');
 }finally{x.close()}
});

const savedProSession={id:2,name:'Pro fictif',role:'professional',csrf:'pro-token'};
function savedButton(w,label,scope='.saved-searches'){return [...w.document.querySelectorAll(scope+' button')].find(b=>b.textContent===label)}
function chooseSaved(w,id){const s=w.document.querySelector('[name=saved_search]');s.value=String(id);s.dispatchEvent(new w.Event('change'))}

test('saved search persists entered criteria including zero and prevents a double submission',async()=>{
 let stored=[];
 const x=await boot({'/api/session':savedProSession,'/api/projects':{items:[],search_scope:'ready'},'/api/saved-searches':()=>({items:stored}),
 'POST /api/saved-searches':c=>{const item={id:6,...c.body};stored=[item];return item}});
 try{
  input(x.w,'.project-search [name=q]','fuite');input(x.w,'.project-search [name=application_scope]','unapplied');input(x.w,'.project-search [name=budget_from]','0');input(x.w,'.saved-searches [name=label]','Mes critères');
  submit(x.w,'.saved-searches form');submit(x.w,'.saved-searches form');await tick();await tick();
  const posts=x.calls.filter(c=>c.method==='POST');assert.equal(posts.length,1);assert.equal(posts[0].body.criteria.budget_from,0);assert.equal(posts[0].body.criteria.q,'fuite');assert.equal(posts[0].body.criteria.application_scope,'unapplied');assert.equal(posts[0].headers['x-ucp-csrf'],'pro-token');
  assert.equal(x.w.document.querySelector('[name=saved_search]').value,'6');assert.equal(x.w.document.querySelector('.project-search [name=q]').value,'fuite');assert.match(x.w.document.querySelector('.saved-searches').textContent,/1 \/ 10/);
 }finally{x.close()}
});

test('applying a stored search queries current authorized results with all its criteria',async()=>{
 const criteria={q:'fuite',trade:'plomberie',town:'Toulouse',application_scope:'unapplied',budget_from:0,sort:'oldest'};
 const path='/api/projects?q=fuite&trade=plomberie&town=Toulouse&application_scope=unapplied&budget_from=0&sort=oldest';
 const x=await boot({'/api/session':savedProSession,'/api/projects':{items:[],search_scope:'ready'},'/api/saved-searches':{items:[{id:6,label:'Toulouse',criteria}]},[path]:{items:[]}});
 try{
  chooseSaved(x.w,6);savedButton(x.w,'Appliquer la recherche').click();await tick();
  assert.ok(x.calls.some(c=>c.url===path));assert.equal(x.w.document.querySelector('.project-search [name=budget_from]').value,'0');assert.equal(x.w.document.querySelector('.project-search [name=q]').value,'fuite');
  assert.match(x.w.document.querySelector('.count').textContent,/0 projet/);assert.equal(x.calls.filter(c=>c.method!=='GET').length,0);
 }finally{x.close()}
});

test('a saved-search outage does not block project results or erase criteria on retry',async()=>{
 let rejectPending,attempts=0;
 const first=new Promise((resolve,reject)=>{rejectPending=reject});
 const project={id:7,title:'Projet à conserver',town:'Toulouse',trade:'plomberie',status:'open'};
 const x=await boot({'/api/session':savedProSession,'/api/projects':{items:[project],search_scope:'ready'},'/api/saved-searches':()=>++attempts===1?first:{items:[{id:6,label:'<img src=x onerror=oops()>',criteria:{}}]}});
 try{
  assert.match(x.w.document.querySelector('.project-list').textContent,/Projet à conserver/);input(x.w,'.project-search [name=q]','Ma saisie');rejectPending(Error('offline'));await tick();
  assert.match(x.w.document.querySelector('.saved-searches').textContent,/Impossible de charger/);savedButton(x.w,'Actualiser les recherches').click();await tick();
  assert.equal(x.w.document.querySelector('.project-search [name=q]').value,'Ma saisie');assert.match(x.w.document.querySelector('.project-list').textContent,/Projet à conserver/);assert.equal(x.w.document.querySelector('.saved-searches img'),null);assert.match(x.w.document.querySelector('[name=saved_search]').textContent,/<img src=x/);
 }finally{x.close()}
});

test('a rejected saved-search creation retains the chosen name and unsent search criteria',async()=>{
 const x=await boot({'/api/session':savedProSession,'/api/projects':{items:[],search_scope:'ready'},'POST /api/saved-searches':{status:409,data:{detail:'Une recherche porte déjà ce nom.'}}});
 try{
  input(x.w,'.project-search [name=q]','À conserver');input(x.w,'.saved-searches [name=label]','Nom existant');submit(x.w,'.saved-searches form');await tick();
  assert.equal(x.w.document.querySelector('.project-search [name=q]').value,'À conserver');assert.equal(x.w.document.querySelector('.saved-searches [name=label]').value,'Nom existant');assert.match(x.w.document.querySelector('#alert').textContent,/déjà ce nom/);
 }finally{x.close()}
});

test('deleting a stored search requires its confirmation and preserves the current search form',async()=>{
 let stored=[{id:6,label:'À supprimer',criteria:{q:'ancien'}}];
 const x=await boot({'/api/session':savedProSession,'/api/projects':{items:[],search_scope:'ready'},'/api/saved-searches':()=>({items:stored}),'DELETE /api/saved-searches/6':()=>{stored=[];return {ok:true}}});
 try{
  input(x.w,'.project-search [name=q]','Ma recherche actuelle');chooseSaved(x.w,6);savedButton(x.w,'Supprimer la recherche').click();assert.equal(x.calls.filter(c=>c.method==='DELETE').length,0);
  savedButton(x.w,'Supprimer','#dialog').click();await tick();await tick();
  assert.equal(x.calls.filter(c=>c.method==='DELETE').length,1);assert.equal(x.w.document.querySelector('.project-search [name=q]').value,'Ma recherche actuelle');assert.match(x.w.document.querySelector('.saved-searches').textContent,/0 \/ 10/);
 }finally{x.close()}
});

test('late saved-search results cannot replace a page visited afterwards',async()=>{
 let release;const pending=new Promise(resolve=>{release=resolve});
 const x=await boot({'/api/session':savedProSession,'/api/projects':{items:[],search_scope:'ready'},'/api/saved-searches':()=>pending,'/api/notifications':{items:[],unread:0,next_before_id:null}});
 try{
  await x.w.go('notifications');release({items:[{id:6,label:'Ancienne page privée',criteria:{}}]});await tick();
  assert.equal(x.w.document.querySelector('.saved-searches'),null);assert.doesNotMatch(x.w.document.querySelector('#view').textContent,/Ancienne page privée/);
 }finally{x.close()}
});

test('requester project navigation does not request or display professional saved searches',async()=>{
 const x=await boot();try{assert.equal(x.w.document.querySelector('.saved-searches'),null);assert.ok(!x.calls.some(c=>c.url==='/api/saved-searches'))}finally{x.close()}
});

test('unavailable stored options remain explicit and a failed application preserves previous results',async()=>{
 const criteria={trade:'ancien-metier',town:'Commune sans missions',published_within:14,sort:'newest'};
 const query='/api/projects?trade=ancien-metier&town=Commune+sans+missions&published_within=14&sort=newest';
 const project={id:7,title:'Derniers résultats autorisés',town:'Toulouse',trade:'plomberie',status:'open'};
 const x=await boot({'/api/session':savedProSession,'/api/projects':{items:[project],search_scope:'ready'},'/api/saved-searches':{items:[{id:6,label:'Ancien périmètre',criteria}]},[query]:{status:503,data:{detail:'Indisponible'}}});
 try{
  chooseSaved(x.w,6);savedButton(x.w,'Appliquer la recherche').click();await tick();
  assert.equal(x.w.document.querySelector('.project-search [name=trade]').value,'ancien-metier');assert.equal(x.w.document.querySelector('.project-search [name=town]').value,'Commune sans missions');assert.equal(x.w.document.querySelector('.project-search [name=published_within]').value,'14');
  assert.match(x.w.document.querySelector('.project-list').textContent,/Derniers résultats autorisés/);assert.match(x.w.document.querySelector('.count').textContent,/Recherche non appliquée/);assert.match(x.w.document.querySelector('.project-search [name=trade]').textContent,/critère enregistré/);
 }finally{x.close()}
});

function draftClock(w){
 const timers=new Map(),set=w.setTimeout.bind(w),clear=w.clearTimeout.bind(w);let id=100000;
 w.setTimeout=(fn,delay,...args)=>{if(delay!==1200)return set(fn,delay,...args);const key=++id;timers.set(key,()=>fn(...args));return key};
 w.clearTimeout=key=>{if(!timers.delete(key))clear(key)};
 return {size:()=>timers.size,fire(){assert.equal(timers.size,1);const [key,fn]=timers.entries().next().value;timers.delete(key);fn()}};
}
const resumedDraft={id:51,version:1,title:'Projet déjà enregistré',description:'Description fictive suffisamment détaillée pour une demande.',town:'Toulouse',trades:['plomberie'],timing:'flexible',budget_min:null,budget_max:null,photos:[]};
function draftButton(w,label,scope='.wizard'){return [...w.document.querySelectorAll(scope+' button')].find(b=>b.textContent===label)}

test('draft autosave waits for a pause, stores only the latest text and does not move focus',async()=>{
 let clock;const x=await boot({'POST /api/v4/drafts':{id:51,version:1}},w=>{clock=draftClock(w)});
 try{
  x.w.startWizard();const title=x.w.document.querySelector('.wizard [name=title]');title.focus();input(x.w,'.wizard [name=title]','Première saisie');input(x.w,'.wizard [name=title]','Dernière saisie');
  assert.equal(clock.size(),1);assert.equal(x.calls.filter(c=>c.method==='POST').length,0);clock.fire();await tick();
  const calls=x.calls.filter(c=>c.method==='POST');assert.equal(calls.length,1);assert.equal(calls[0].body.title,'Dernière saisie');assert.ok(calls[0].headers['Idempotency-Key'].length>=16);
  assert.equal(x.w.document.activeElement,title);assert.match(x.w.document.querySelector('.draft-save-status').textContent,/Brouillon enregistré/);assert.equal(clock.size(),0);
 }finally{x.close()}
});

test('manual continuation waits for an initial autosave then flushes text entered while it was pending',async()=>{
 let clock,release;
 const x=await boot({'POST /api/v4/drafts':()=>new Promise(resolve=>{release=resolve}),'PUT /api/v4/drafts/51':{id:51,version:2}},w=>{clock=draftClock(w)});
 try{
  x.w.startWizard();input(x.w,'.wizard [name=title]','Titre avant réponse');input(x.w,'.wizard [name=description]','Description fictive saisie avant la première sauvegarde.');
  const trade=x.w.document.querySelector('.wizard input[value=plomberie]');trade.checked=true;trade.dispatchEvent(new x.w.Event('change',{bubbles:true}));
  clock.fire();await tick();input(x.w,'.wizard [name=title]','Titre saisi pendant la sauvegarde');submit(x.w,'.wizard form');await tick();assert.equal(x.calls.filter(c=>c.method==='PUT').length,0);
  release({id:51,version:1});await tick();await tick();
  assert.equal(x.calls.filter(c=>c.method==='POST').length,1);const put=x.calls.find(c=>c.method==='PUT');assert.equal(put.body.title,'Titre saisi pendant la sauvegarde');assert.equal(put.body.version,1);assert.match(x.w.document.querySelector('.wizard h2').textContent,/Parlez-nous/);
 }finally{x.close()}
});

test('a lost creation response pauses autosave and explicit retry recovers the same intent before saving newer text',async()=>{
 let clock,attempts=0;
 const x=await boot({'POST /api/v4/drafts':()=>{if(++attempts===1)throw Error('response lost');return {id:51,version:1}},'PUT /api/v4/drafts/51':{id:51,version:2}},w=>{clock=draftClock(w)});
 try{
  x.w.startWizard();input(x.w,'.wizard [name=title]','Texte envoyé initialement');clock.fire();await tick();assert.match(x.w.document.querySelector('.draft-save-status').textContent,/non confirmé/);assert.equal(x.w.document.querySelector('#alert').textContent,'');
  input(x.w,'.wizard [name=title]','Texte conservé pendant la panne');assert.equal(clock.size(),0);draftButton(x.w,'Réessayer l’enregistrement').click();await tick();await tick();
  const creates=x.calls.filter(c=>c.method==='POST');assert.equal(creates.length,2);assert.deepEqual(creates[0].body,creates[1].body);assert.equal(creates[0].headers['Idempotency-Key'],creates[1].headers['Idempotency-Key']);
  const put=x.calls.find(c=>c.method==='PUT');assert.equal(put.body.title,'Texte conservé pendant la panne');assert.equal(put.body.version,1);assert.equal(x.w.document.querySelector('.wizard [name=title]').value,'Texte conservé pendant la panne');assert.match(x.w.document.querySelector('.draft-save-status').textContent,/Brouillon enregistré/);
 }finally{x.close()}
});

test('a draft version conflict stops automatic writes and offers a copy before explicitly loading the server version',async()=>{
 let clock;const server={...resumedDraft,title:'Version du compte à conserver',version:3};
 const x=await boot({'PUT /api/v4/drafts/51':{status:409,data:{detail:'Ce brouillon a changé dans une autre fenêtre.'}},'/api/v4/drafts':{items:[server]}},w=>{clock=draftClock(w)});
 try{
  x.w.startWizard(resumedDraft);input(x.w,'.wizard [name=title]','<img src=x> Ma copie locale');clock.fire();await tick();
  assert.match(x.w.document.querySelector('.draft-save-status').textContent,/aucun écrasement automatique/);input(x.w,'.wizard [name=title]','Ma saisie la plus récente');assert.equal(clock.size(),0);
  draftButton(x.w,'Récupérer ma saisie').click();assert.match(x.w.document.querySelector('#dialog textarea').value,/Ma saisie la plus récente/);assert.equal(x.w.document.querySelector('#dialog img'),null);
  draftButton(x.w,'Charger le brouillon du compte','#dialog').click();await tick();
  assert.equal(x.w.document.querySelector('.wizard [name=title]').value,server.title);assert.equal(x.calls.filter(c=>c.method==='PUT').length,1);assert.equal(clock.size(),0);
 }finally{x.close()}
});

test('invalid budget blocks automatic writes, then a correction can be saved without losing zero',async()=>{
 let clock,version=1;const x=await boot({'PUT /api/v4/drafts/51':()=>({id:51,version:++version})},w=>{clock=draftClock(w)});
 try{
  x.w.startWizard(resumedDraft);submit(x.w,'.wizard form');await tick();const initial=x.calls.filter(c=>c.method==='PUT').length;
  input(x.w,'.wizard [name=budget_min]','-1');clock.fire();await tick();assert.equal(x.calls.filter(c=>c.method==='PUT').length,initial);assert.equal(x.w.document.querySelector('.wizard [name=budget_min]').value,'-1');
  input(x.w,'.wizard [name=budget_min]','0');clock.fire();await tick();const last=x.calls.filter(c=>c.method==='PUT').at(-1);assert.equal(last.body.budget_min,0);assert.equal(last.body.version,2);assert.match(x.w.document.querySelector('.draft-save-status').textContent,/Brouillon enregistré/);
 }finally{x.close()}
});

test('a late autosave response after logout cannot restore private draft UI or issue another write',async()=>{
 let clock,release;const x=await boot({'POST /api/v4/drafts':()=>new Promise(resolve=>{release=resolve}),'POST /api/logout':{ok:true}},w=>{clock=draftClock(w)});
 try{
  x.w.startWizard();input(x.w,'.wizard [name=title]','Saisie privée de l’ancien compte');clock.fire();await tick();x.w.document.querySelector('#logout').click();await tick();
  release({id:51,version:1});await tick();assert.equal(x.w.document.querySelector('.wizard'),null);assert.equal(x.w.document.querySelector('#anonymous').hidden,false);assert.equal(x.calls.filter(c=>c.method==='PUT').length,0);assert.equal(clock.size(),0);assert.doesNotMatch(x.w.document.querySelector('#alert').textContent,/Saisie privée|Réponse ignorée/);
 }finally{x.close()}
});

test('leaving a draft warns only for unsaved or pending work, not a confirmed save',async()=>{
 let clock,release;const x=await boot({'PUT /api/v4/drafts/51':()=>new Promise(resolve=>{release=resolve})},w=>{clock=draftClock(w)});
 function warned(){const event=new x.w.Event('beforeunload',{cancelable:true});x.w.dispatchEvent(event);return event.defaultPrevented}
 try{
  x.w.startWizard(resumedDraft);assert.equal(warned(),false);input(x.w,'.wizard [name=title]','Modification non envoyée');assert.equal(warned(),true);clock.fire();await tick();assert.equal(warned(),true);
  release({id:51,version:2});await tick();assert.equal(warned(),false);
 }finally{x.close()}
});

test('searching the trade picker does not create an empty draft but selecting and removing a trade are saved',async()=>{
 let clock;const x=await boot({'POST /api/v4/drafts':{id:51,version:1},'PUT /api/v4/drafts/51':{id:51,version:2}},w=>{clock=draftClock(w)});
 try{
  x.w.startWizard();input(x.w,'.wizard input[aria-label="Rechercher un métier"]','plomb');assert.equal(clock.size(),0);
  const trade=x.w.document.querySelector('.wizard input[value=plomberie]');trade.checked=true;trade.dispatchEvent(new x.w.Event('change',{bubbles:true}));clock.fire();await tick();assert.deepEqual(x.calls.find(c=>c.method==='POST').body.trades,['plomberie']);
  x.w.document.querySelector('.wizard .selected-trades button').click();clock.fire();await tick();assert.deepEqual(x.calls.find(c=>c.method==='PUT').body.trades,[]);
 }finally{x.close()}
});

test('recovering a lost initial response cannot confirm or overwrite a draft changed in another window',async()=>{
 let clock,attempts=0;
 const x=await boot({'POST /api/v4/drafts':()=>{if(++attempts===1)throw Error('lost');return {id:51,version:1,changed_since_creation:true}}},w=>{clock=draftClock(w)});
 try{
  x.w.startWizard();input(x.w,'.wizard [name=title]','Ma copie privée à préserver');clock.fire();await tick();draftButton(x.w,'Réessayer l’enregistrement').click();await tick();
  assert.match(x.w.document.querySelector('.draft-save-status').textContent,/Conflit de version/);assert.doesNotMatch(x.w.document.querySelector('.draft-save-status').textContent,/Brouillon enregistré/);assert.equal(x.calls.filter(c=>c.method==='PUT').length,0);assert.equal(clock.size(),0);
  draftButton(x.w,'Récupérer ma saisie').click();assert.match(x.w.document.querySelector('#dialog textarea').value,/Ma copie privée à préserver/);assert.ok(draftButton(x.w,'Charger le brouillon du compte','#dialog'));
 }finally{x.close()}
});

test('a change-only title edit is synchronized before the draft autosave snapshot',async()=>{
 let clock;const x=await boot({'POST /api/v4/drafts':{id:51,version:1}},w=>{clock=draftClock(w)});
 try{
  x.w.startWizard();const title=x.w.document.querySelector('.wizard [name=title]');title.value='Modification par remplissage';title.dispatchEvent(new x.w.Event('change',{bubbles:true}));clock.fire();await tick();assert.equal(x.calls.find(c=>c.method==='POST').body.title,title.value);
 }finally{x.close()}
});

test('removing a draft photo waits for autosave and keeps the photo mutation version for the next write',async()=>{
 let clock,release,puts=0;
 const x=await boot({'PUT /api/v4/drafts/51':()=>{if(++puts===2)return new Promise(resolve=>{release=resolve});return {id:51,version:puts===1?2:5}},'DELETE /api/v4/photos/7':{ok:true,version:4}},w=>{clock=draftClock(w)});
 try{
  x.w.startWizard({...resumedDraft,photos:[7]});submit(x.w,'.wizard form');await tick();input(x.w,'.wizard [name=town]','Blagnac');clock.fire();await tick();draftButton(x.w,'Retirer').click();await tick();assert.equal(x.calls.filter(c=>c.method==='DELETE').length,0);
  release({id:51,version:3});await tick();await tick();assert.equal(x.calls.filter(c=>c.method==='DELETE').length,1);input(x.w,'.wizard [name=budget_min]','0');clock.fire();await tick();assert.equal(x.calls.filter(c=>c.method==='PUT').at(-1).body.version,4);
 }finally{x.close()}
});

test('project report photos appear only after motivated review and are not fetched automatically',async()=>{
 const x=await boot({'/api/session':{id:99,name:'Admin',role:'admin',csrf:'admin-token'},'/api/admin/metrics':{counts:{}},'/api/admin/queue':{items:[]},'/api/admin/audit':{items:[]},'POST /api/v4/admin/reports/6/review':{report:{reason:'Projet fictif signalé'},context:{project:{id:7,title:'Projet fictif',description:'Description fictive',town:'Toulouse',photos:[31,32]},messages:[],next_before_id:null}}});
 try{
  x.w.reviewReport({id:6,kind:'project',target_id:7});assert.equal(x.w.document.querySelector('#dialog a[href^="/api/v4/photos/"]'),null);
  input(x.w,'#dialog [name=reason]','Examen motivé des seules photos du dossier.');submit(x.w,'#dialog form');await tick();
  const links=[...x.w.document.querySelectorAll('#dialog a[href^="/api/v4/photos/"]')];assert.deepEqual(links.map(a=>a.getAttribute('href')),['/api/v4/photos/31?report_id=6','/api/v4/photos/32?report_id=6']);assert.ok(links.every(a=>a.target==='_blank'&&a.rel==='noopener'));
  assert.equal(x.w.document.querySelector('#dialog img'),null);assert.ok(!x.calls.some(c=>c.url.startsWith('/api/v4/photos/')));assert.match(x.w.document.querySelector('#dialog').textContent,/journalisée/);
 }finally{x.close()}
});

test('navigation menu exposes its state, closes after a successful choice and orients focus to the page',async()=>{
 const x=await boot({'/api/notifications':{items:[],unread:0,next_before_id:null}});
 try{
  const toggle=x.w.document.querySelector('#navigation-toggle');assert.equal(toggle.getAttribute('aria-controls'),'tabs');assert.equal(toggle.getAttribute('aria-expanded'),'false');assert.equal(x.w.document.querySelector('#navigation-current').textContent,'Mes projets');
  const label=x.w.document.getElementById(toggle.getAttribute('aria-labelledby'));
  assert.equal(label.textContent,'Menu');assert.equal(toggle.getAttribute('aria-describedby'),'navigation-current');
  toggle.click();assert.equal(toggle.getAttribute('aria-expanded'),'true');assert.equal(x.w.document.querySelector('.sidebar').dataset.navigationOpen,'true');
  assert.equal(toggle.getAttribute('aria-labelledby'),label.id);
  [...x.w.document.querySelectorAll('#tabs button')].find(b=>b.textContent==='Notifications').click();await tick();
  assert.equal(toggle.getAttribute('aria-expanded'),'false');assert.equal(x.w.document.querySelector('#navigation-current').textContent,'Notifications');assert.equal(x.w.document.activeElement,x.w.document.querySelector('#view h2'));assert.equal(x.w.document.activeElement.getAttribute('tabindex'),'-1');assert.equal(x.w.document.title,'Notifications · Un Coup de Pouce');assert.equal(x.w.document.querySelector('#view').hasAttribute('aria-live'),false);
 }finally{x.close()}
});

test('Escape closes the expanded navigation and restores focus to its toggle without navigating',async()=>{
 const x=await boot();try{
  const toggle=x.w.document.querySelector('#navigation-toggle');toggle.click();const tab=x.w.document.querySelector('#tabs button');tab.focus();const count=x.calls.length;
  tab.dispatchEvent(new x.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));assert.equal(toggle.getAttribute('aria-expanded'),'false');assert.equal(x.w.document.activeElement,toggle);assert.equal(x.calls.length,count);
 }finally{x.close()}
});

test('failed draft saving keeps the navigation open and does not discard the wizard or its text',async()=>{
 const x=await boot({'POST /api/v4/drafts':()=>{throw Error('offline')}});try{
  x.w.startWizard();input(x.w,'.wizard [name=title]','Texte à conserver');const toggle=x.w.document.querySelector('#navigation-toggle');toggle.click();[...x.w.document.querySelectorAll('#tabs button')].find(b=>b.textContent==='Messages').click();await tick();
  assert.equal(toggle.getAttribute('aria-expanded'),'true');assert.equal(x.w.document.querySelector('.wizard [name=title]').value,'Texte à conserver');assert.match(x.w.document.querySelector('#alert').textContent,/Connexion interrompue/);assert.equal(x.w.document.title,'Décrire mon projet · Un Coup de Pouce');
 }finally{x.close()}
});

test('a late navigation cannot steal focus after a newer page has loaded',async()=>{
 let release;const pending=new Promise(resolve=>{release=resolve});
 const x=await boot({'/api/v4/support':()=>pending,'/api/notifications':{items:[],unread:0,next_before_id:null}});try{
  const old=x.w.go('support');await tick();await x.w.go('notifications');const filter=x.w.document.querySelector('[name=notification_filter]');filter.focus();release({items:[],categories:{other:'Autre demande'},next_before_id:null});await old;await tick();
  assert.equal(x.w.document.activeElement,filter);assert.equal(x.w.document.title,'Notifications · Un Coup de Pouce');
 }finally{x.close()}
});

test('dialog focus enters its first field, survives content replacement and returns to the opener',async()=>{
 const x=await boot();try{
  const opener=x.w.document.createElement('button');opener.textContent='Modifier';opener.addEventListener('click',()=>x.w.editProject({id:7,title:'Projet fictif',town:'Toulouse',description:'Description fictive assez longue.',trade:'plomberie'}));x.w.document.querySelector('#view').append(opener);opener.focus();opener.click();
  assert.equal(x.w.document.activeElement,x.w.document.querySelector('#dialog [name=title]'));
  x.w.showDialog('Résultat de consultation',x.w.document.createElement('p'));assert.equal(x.w.document.activeElement,x.w.document.querySelector('#dialog-title'));
  x.w.document.querySelector('#dialog-close').click();assert.equal(x.w.document.activeElement,opener);
 }finally{x.close()}
});

test('closing a dialog whose opener disappeared falls back to the current page heading',async()=>{
 const x=await boot();try{
  const opener=x.w.document.createElement('button');x.w.document.querySelector('#view').append(opener);opener.focus();x.w.showDialog('Dossier fictif',x.w.document.createElement('p'));opener.remove();x.w.document.querySelector('#dialog-close').click();assert.equal(x.w.document.activeElement,x.w.document.querySelector('#view h2'));
 }finally{x.close()}
});

test('wizard changes orient focus to their heading and logout removes the workspace title',async()=>{
 const x=await boot({'POST /api/v4/drafts':{id:51,version:1},'POST /api/logout':{ok:true}});try{
  x.w.startWizard(resumedDraft);assert.equal(x.w.document.activeElement,x.w.document.querySelector('.wizard h2'));assert.equal(x.w.document.title,'Décrire mon projet · Un Coup de Pouce');x.w.document.querySelector('#logout').click();await tick();assert.equal(x.w.document.title,'Un Coup de Pouce · Votre espace travaux');assert.equal(x.w.document.querySelector('#dashboard').hidden,true);
 }finally{x.close()}
});

test('a confirmed dialog action returns keyboard orientation to the refreshed page',async()=>{
 const x=await boot();try{
  x.w.ask('Confirmer cette action fictive ?','Le contenu de la page sera actualisé.',async()=>({ok:true}));[...x.w.document.querySelectorAll('#dialog button')].find(b=>b.textContent==='Confirmer').click();await tick();await tick();assert.equal(x.w.document.querySelector('#dialog').open,false);assert.equal(x.w.document.activeElement,x.w.document.querySelector('#view h2'));
 }finally{x.close()}
});

test('successful sign-in orients focus inside the new workspace and clears the password',async()=>{
 const x=await boot({'/api/session':{status:401,data:{detail:'Connexion requise'}},'POST /api/login':{user_id:2,name:'Pro fictif',role:'professional',csrf:'new-session'},'/api/projects':{items:[],search_scope:'ready'}});try{
  input(x.w,'#login-form [name=email]','fictif@ucp.test');input(x.w,'#login-form [name=password]','Fictional-password!2026');submit(x.w,'#login-form');await tick();await tick();
  assert.equal(x.w.document.querySelector('#dashboard').hidden,false);assert.equal(x.w.document.activeElement,x.w.document.querySelector('#view h2'));assert.equal(x.w.document.querySelector('#login-form [name=password]').value,'');assert.equal(x.w.document.title,'Trouver des projets · Un Coup de Pouce');
 }finally{x.close()}
});

test('a delayed confirmation cannot close or steal focus from a newer dialog',async()=>{
 let finish;const pending=new Promise(resolve=>{finish=resolve});const x=await boot();try{
  x.w.ask('Ancienne confirmation','Action fictive en cours.',()=>pending);[...x.w.document.querySelectorAll('#dialog button')].find(b=>b.textContent==='Confirmer').click();await tick();x.w.document.querySelector('#dialog').close();
  const field=x.w.document.createElement('input');field.setAttribute('aria-label','Nouvelle saisie');x.w.showDialog('Nouveau dialogue',field);assert.equal(x.w.document.activeElement,field);finish({ok:true});await tick();await tick();
  assert.equal(x.w.document.querySelector('#dialog').open,true);assert.equal(x.w.document.querySelector('#dialog-title').textContent,'Nouveau dialogue');assert.equal(x.w.document.activeElement,field);
 }finally{x.close()}
});

const favoriteProject={id:28,title:'Mission fictive à retenir',description:'Description fictive',town:'Toulouse',trade:'plomberie',trades:['plomberie'],status:'open',timing:'flexible',is_favorite:false,match:{profile:'individual',trades:['plomberie'],town:'Toulouse'}};

test('favorite saves are single-flight and a lost response can be retried without applying',async()=>{
 let attempts=0;const x=await boot({'/api/session':savedProSession,'/api/projects':{items:[favoriteProject],search_scope:'ready'},'PUT /api/project-favorites/28':()=>{if(++attempts===1)throw Error('Réponse perdue');return {project_id:28,is_favorite:true}}});
 try{
  const b=x.w.document.querySelector('.favorite-toggle');assert.equal(b.getAttribute('aria-pressed'),'false');
  b.click();b.click();await tick();assert.equal(attempts,1);assert.equal(b.disabled,false);assert.equal(b.getAttribute('aria-pressed'),'false');
  b.click();await tick();assert.equal(attempts,2);assert.equal(b.getAttribute('aria-pressed'),'true');assert.match(b.textContent,/Retirer/);assert.ok(!x.calls.some(c=>c.url.includes('/apply')));
 }finally{x.close()}
});

test('favorites list never displays or opens unavailable project content and removes it idempotently',async()=>{
 let stored=[{project_id:28,available:false,project:null}];const x=await boot({'/api/session':savedProSession,'/api/project-favorites':()=>({items:stored,limit:50}),'DELETE /api/project-favorites/28':()=>{stored=[];return {project_id:28,is_favorite:false}}});
 try{
  await x.w.go('favorites');assert.match(x.w.document.querySelector('#view').textContent,/Projet indisponible/);assert.ok(![...x.w.document.querySelectorAll('#view button')].some(b=>b.textContent==='Voir le projet →'));
  x.w.document.querySelector('.favorite-toggle').click();await tick();assert.match(x.w.document.querySelector('#view').textContent,/Aucun favori/);assert.match(x.w.document.querySelector('.count').textContent,/0 \/ 50/);assert.equal(x.calls.filter(c=>c.method==='DELETE').length,1);
 }finally{x.close()}
});

test('favorites available project uses the current authorized detail and returns to favorites',async()=>{
 const x=await boot({'/api/session':savedProSession,'/api/project-favorites':{items:[{project_id:28,available:true,project:{...favoriteProject,is_favorite:true}}],limit:50},'/api/v4/projects/28':{...favoriteProject,photos:[]}});
 try{
  await x.w.go('favorites');assert.equal(x.w.document.title,'Mes favoris · Un Coup de Pouce');savedButton(x.w,'Voir le projet →','#view').click();await tick();assert.ok(x.calls.some(c=>c.url==='/api/v4/projects/28'));savedButton(x.w,'← Mes favoris','#view').click();await tick();
  assert.equal(x.w.document.activeElement.closest('article').id,'listed-project-28');
  assert.match(x.w.document.querySelector('.project-list').textContent,/Dernier chantier consulté/);
 }finally{x.close()}
});

test('failed favorite removal preserves its card and allows a retry',async()=>{
 const x=await boot({'/api/session':savedProSession,'/api/project-favorites':{items:[{project_id:28,available:true,project:{...favoriteProject,is_favorite:true}}],limit:50},'DELETE /api/project-favorites/28':{status:503,data:{detail:'Service indisponible'}}});
 try{await x.w.go('favorites');x.w.document.querySelector('.favorite-toggle').click();await tick();assert.match(x.w.document.querySelector('.project-list').textContent,/Mission fictive/);assert.equal(x.w.document.querySelector('.favorite-toggle').disabled,false);assert.match(x.w.document.querySelector('#alert').textContent,/indisponible/)}finally{x.close()}
});

test('late favorite listing cannot replace a newer page or introduce HTML',async()=>{
 let release;const pending=new Promise(r=>{release=r});const x=await boot({'/api/session':savedProSession,'/api/project-favorites':()=>pending,'/api/notifications':{items:[],unread:0,next_before_id:null}});
 try{const old=x.w.go('favorites');await tick();await x.w.go('notifications');release({items:[{project_id:28,available:true,project:{...favoriteProject,title:'<img src=x onerror=oops()>'}}],limit:50});await old;assert.equal(x.w.document.querySelector('#view img'),null);assert.doesNotMatch(x.w.document.querySelector('#view').textContent,/onerror/);assert.match(x.w.document.title,/Notifications/)}finally{x.close()}
});

test('a late favorite save cannot change the page or account visited afterwards',async()=>{
 let release;const pending=new Promise(r=>{release=r});const x=await boot({'/api/session':savedProSession,'/api/projects':{items:[favoriteProject],search_scope:'ready'},'PUT /api/project-favorites/28':()=>pending,'/api/notifications':{items:[],unread:0,next_before_id:null}});
 try{x.w.document.querySelector('.favorite-toggle').click();await tick();await x.w.go('notifications');release({project_id:28,is_favorite:true});await tick();assert.equal(x.w.document.querySelector('.favorite-toggle'),null);assert.match(x.w.document.title,/Notifications/)}finally{x.close()}
});

test('requesters have no professional favorite controls or favorite requests',async()=>{
 const x=await boot();try{assert.equal(x.w.document.querySelector('.favorite-toggle'),null);assert.ok(![...x.w.document.querySelectorAll('#tabs button')].some(b=>b.textContent==='Mes favoris'));assert.ok(!x.calls.some(c=>c.url.includes('project-favorites')))}finally{x.close()}
});

test('favorite titles are rendered as literal text and never as active markup',async()=>{
 const title='<img src=x onerror=oops()>';const x=await boot({'/api/session':savedProSession,'/api/project-favorites':{items:[{project_id:28,available:true,project:{...favoriteProject,title,is_favorite:true}}],limit:50}});
 try{await x.w.go('favorites');assert.equal(x.w.document.querySelector('.project-list img'),null);assert.equal(x.w.document.querySelector('.project-list h3').textContent,title);assert.equal(x.w.document.querySelector('.favorite-toggle').getAttribute('aria-label'),'Retirer des favoris · '+title)}finally{x.close()}
});

test('an application rate refusal preserves the project and waits for an explicit retry',async()=>{
 let attempts=0;const x=await boot({'/api/session':savedProSession,'/api/v4/projects/28':{...favoriteProject,photos:[],application_profiles:[{profile:'individual',trades:['plomberie']}]},'POST /api/projects/28/apply':()=>++attempts===1?{status:429,data:{detail:'Trop de candidatures rapprochées. Réessayez dans 60 s. Aucune nouvelle candidature n’a été enregistrée.'}}:{id:88},'/api/my-applications':{items:[]}});
 try{
  await x.w.projectDetail(favoriteProject);savedButton(x.w,'Proposer ma candidature','#view').click();await tick();
  assert.equal(attempts,1);assert.match(x.w.document.querySelector('#alert').textContent,/60 s/);assert.match(x.w.document.querySelector('#view').textContent,/Mission fictive/);assert.ok(savedButton(x.w,'Proposer ma candidature','#view'));assert.ok(!x.calls.some(c=>c.url==='/api/my-applications'));
  await tick();assert.equal(attempts,1);savedButton(x.w,'Proposer ma candidature','#view').click();await tick();assert.equal(attempts,2);assert.ok(x.calls.some(c=>c.url==='/api/my-applications'));
 }finally{x.close()}
});

test('restricted candidate details are explained in cards and in the comparison',async()=>{
 const x=await boot();try{
  const holder=x.w.document.createElement('section');x.w.document.querySelector('#view').replaceChildren(holder);
  x.w.renderCandidateCards(holder,[{id:1,professional_name:'Profil professionnel',status:'pending',trades:[],service_zones:[],public_details_restricted:true},{id:2,professional_name:'Atelier fictif',status:'pending',trades:['plomberie'],service_zones:['Toulouse']}]);
  assert.match(holder.textContent,/Certaines informations ont été masquées/);assert.match(holder.textContent,/Non affichés/);assert.match(holder.textContent,/Non affichées/);
  for(const check of holder.querySelectorAll('input[type=checkbox]')){check.checked=true;check.dispatchEvent(new x.w.Event('change'))}
  savedButton(x.w,'Comparer les profils sélectionnés','#view').click();await tick();assert.match(x.w.document.querySelector('#dialog-content').textContent,/Certaines informations ont été masquées/);assert.match(x.w.document.querySelector('#dialog-content').textContent,/Atelier fictif/);
 }finally{x.close()}
});

test('a withheld legacy presentation displays the unavailable state without exposing an error body',async()=>{
 const x=await boot({'/api/projects/10/applications/31/showcase':{status:404,data:{detail:'Présentation indisponible'}}});
 try{await x.w.openCandidateShowcase(10,{id:31,professional_name:'Profil professionnel'});assert.match(x.w.document.querySelector('#dialog-content').textContent,/présentation n’est plus disponible/);assert.equal(x.w.document.querySelector('#dialog').open,true)}finally{x.close()}
});

function helpButton(x,label){const b=[...x.w.document.querySelectorAll('.guided-helper button')].find(b=>b.textContent===label);assert.ok(b,label);return b}
async function helpSend(x,text){input(x.w,'.guided-helper textarea',text);submit(x.w,'.guided-helper form');await tick()}
async function prepareHelpProposal(x){
 x.w.openGuidedHelp();helpButton(x,'Préparer mon annonce').click();await helpSend(x,'Remplacer un évier et réparer une fuite dans la cuisine.');
 helpButton(x,'Plomberie').click();helpButton(x,'Confirmer les métiers').click();await helpSend(x,'Toulouse');helpButton(x,'Dans le mois').click();
}

test('requester chatbot prepares a proposal without writing or publishing before confirmation',async()=>{
 const x=await boot();try{
  const before=x.calls.length;assert.equal(x.w.document.querySelector('#chatbot-launcher').hidden,false);await prepareHelpProposal(x);
  assert.match(x.w.document.querySelector('.helper-proposal').textContent,/Remplacer un évier/);assert.equal(x.calls.length,before);
  helpButton(x,'Utiliser cette proposition').click();await tick();assert.equal(x.w.document.querySelector('#dialog').open,false);
  assert.match(x.w.document.querySelector('#view').textContent,/De quoi avez-vous besoin/);assert.equal(x.w.document.querySelector('#view [name=title]').value,'Remplacer un évier et réparer une fuite dans la cuisine');
  assert.ok(!x.calls.some(c=>c.method==='POST'));assert.ok(!x.calls.some(c=>c.url.endsWith('/publish')));
 }finally{x.close()}
});

test('chatbot refuses contact details and treats markup as literal conversation text',async()=>{
 const x=await boot();try{
  x.w.openGuidedHelp();await helpSend(x,'Appelez au ０６ １２ ３４ ５６ ７８');assert.match(x.w.document.querySelector('.guided-helper [role=status]').textContent,/Retirez les coordonnées/);assert.doesNotMatch(x.w.document.querySelector('.helper-log').textContent,/０６/);
  await helpSend(x,'<img src=x onerror=oops()>');assert.equal(x.w.document.querySelector('.guided-helper img'),null);assert.match(x.w.document.querySelector('.helper-log').textContent,/<img src=x/);
 }finally{x.close()}
});

test('trades require an explicit choice and unknown cannot be mixed with a precise trade',async()=>{
 const x=await boot();try{
  x.w.openGuidedHelp();helpButton(x,'Préparer mon annonce').click();await helpSend(x,'Remplacer un évier dans ma cuisine.');helpButton(x,'Confirmer les métiers').click();assert.match(x.w.document.querySelector('.guided-helper [role=status]').textContent,/Choisissez au moins un métier/);
  helpButton(x,'Plomberie').click();helpButton(x,'Je ne sais pas').click();assert.equal(helpButton(x,'Plomberie').getAttribute('aria-pressed'),'false');assert.equal(helpButton(x,'Je ne sais pas').getAttribute('aria-pressed'),'true');
  helpButton(x,'Plomberie').click();assert.equal(helpButton(x,'Je ne sais pas').getAttribute('aria-pressed'),'false');
 }finally{x.close()}
});

test('professional chatbot gives role-specific guidance and only navigates on explicit action',async()=>{
 const x=await boot({'/api/session':savedProSession,'/api/my-applications':{items:[]}});try{
  x.w.openGuidedHelp();assert.ok(![...x.w.document.querySelectorAll('.guided-helper button')].some(b=>b.textContent==='Préparer mon annonce'));
  const before=x.calls.length;helpButton(x,'Pourquoi le chat est bloqué ?').click();assert.match(x.w.document.querySelector('.helper-log').textContent,/je ne peux pas débloquer/);assert.equal(x.calls.length,before);
  helpButton(x,'Voir mes candidatures').click();await tick();assert.equal(x.w.document.querySelector('#dialog').open,false);assert.ok(x.calls.some(c=>c.url==='/api/my-applications'));
 }finally{x.close()}
});

test('chatbot conversation is reset on logout and never stored in browser persistence',async()=>{
 const x=await boot({'POST /api/logout':{ok:true}});try{
  x.w.openGuidedHelp();await helpSend(x,'Une question privée de recette');x.w.document.querySelector('#logout').click();await tick();
  assert.equal(x.w.document.querySelector('#chatbot-launcher').hidden,true);assert.equal(x.w.document.querySelector('.guided-helper'),null);assert.equal(x.w.localStorage.length,0);assert.equal(x.w.sessionStorage.length,0);
  x.w.openGuidedHelp();assert.equal(x.w.document.querySelector('.guided-helper'),null);
 }finally{x.close()}
});

test('a failed save keeps the existing wizard and the chatbot proposal available',async()=>{
 const x=await boot({'POST /api/v4/drafts':{status:503,data:{detail:'Enregistrement indisponible'}}});try{
  x.w.startWizard();input(x.w,'#view [name=title]','Mon brouillon initial');input(x.w,'#view [name=description]','La description initiale de mes travaux fictifs.');
  await prepareHelpProposal(x);helpButton(x,'Utiliser cette proposition').click();await tick();await tick();
  assert.equal(x.w.document.querySelector('#view [name=title]').value,'Mon brouillon initial');assert.equal(x.w.document.querySelector('#dialog').open,true);assert.match(x.w.document.querySelector('.helper-proposal').textContent,/Remplacer un évier/);assert.ok(!x.calls.some(c=>c.url.endsWith('/publish')));
 }finally{x.close()}
});

test('closing the chatbot while its previous draft saves cancels the later replacement',async()=>{
 let release;const pending=new Promise(r=>{release=r});const x=await boot({'POST /api/v4/drafts':()=>pending});try{
  x.w.startWizard();input(x.w,'#view [name=title]','Mon brouillon initial');input(x.w,'#view [name=description]','La description initiale de mes travaux fictifs.');
  await prepareHelpProposal(x);helpButton(x,'Utiliser cette proposition').click();await tick();x.w.document.querySelector('#dialog').close();release({id:601,version:1});await tick();await tick();
  assert.equal(x.w.document.querySelector('#view [name=title]').value,'Mon brouillon initial');assert.equal(x.w.document.querySelector('#dialog').open,false);
 }finally{x.close()}
});

test('chatbot history stays bounded and a restart discards the previous conversation',async()=>{
 const x=await boot();try{x.w.openGuidedHelp();for(let i=0;i<30;i++)await helpSend(x,'Question fictive numéro '+i);assert.ok(x.w.document.querySelectorAll('.helper-message').length<=24);helpButton(x,'Nouvelle conversation').click();assert.equal(x.w.document.querySelectorAll('.helper-message').length,1)}finally{x.close()}
});

test('chatbot saves an existing draft before transferring a fresh proposal without publishing',async()=>{
 const x=await boot({'POST /api/v4/drafts':{id:801,version:1}});try{
  x.w.startWizard();input(x.w,'#view [name=title]','Mon brouillon initial');input(x.w,'#view [name=description]','La description initiale de mes travaux fictifs.');
  await prepareHelpProposal(x);helpButton(x,'Utiliser cette proposition').click();helpButton(x,'Utiliser cette proposition').click();await tick();await tick();
  const writes=x.calls.filter(c=>c.method==='POST');assert.equal(writes.length,1);assert.equal(writes[0].body.title,'Mon brouillon initial');assert.equal(writes[0].body.description,'La description initiale de mes travaux fictifs.');assert.match(x.w.document.querySelector('#view [name=title]').value,/Remplacer un évier/);
 }finally{x.close()}
});

test('a delayed chatbot transfer cannot replace the page after logout',async()=>{
 let release;const pending=new Promise(r=>{release=r});const x=await boot({'POST /api/v4/drafts':()=>pending,'POST /api/logout':{ok:true}});try{
  x.w.startWizard();input(x.w,'#view [name=title]','Mon brouillon initial');input(x.w,'#view [name=description]','La description initiale de mes travaux fictifs.');
  await prepareHelpProposal(x);helpButton(x,'Utiliser cette proposition').click();await tick();
  x.w.eval('appState.user=null;appState.csrf=null;stopDraft();render()');release({id:802,version:1});await tick();await tick();assert.equal(x.w.document.querySelector('#dashboard').hidden,true);assert.equal(x.w.document.querySelector('.guided-helper'),null);assert.doesNotMatch(x.w.document.querySelector('#view').textContent,/Remplacer un évier/);
 }finally{x.close()}
});

test('chatbot appends new messages without replacing earlier log nodes',async()=>{
 const x=await boot();try{x.w.openGuidedHelp();const first=x.w.document.querySelector('.helper-message');await helpSend(x,'Comment fonctionne le budget ?');assert.equal(x.w.document.querySelector('.helper-message'),first);assert.match(x.w.document.querySelector('.helper-log').textContent,/ne vaut pas devis/)}finally{x.close()}
});

test('unavailable chatbot module leaves the core application usable',async()=>{
 const x=await boot({},w=>Object.defineProperty(w,'UCPGuidedHelp',{configurable:true,get:()=>undefined,set:()=>{}}));try{assert.equal(x.w.document.querySelector('#dashboard').hidden,false);assert.ok(x.w.document.querySelector('#view .project-search'),'la recherche de projets reste utilisable');x.w.openGuidedHelp();assert.match(x.w.document.querySelector('#alert').textContent,/assistant n’a pas pu être chargé/)}finally{x.close()}
});

const enterpriseEffectsData={enterprise:{id:4,label:'Entreprise fictive'},members:[{id:8,alias:'Equipe plomberie',trades:['plomberie'],zones:['Toulouse'],is_active:1}],pricing:{active_artisans:1,monthly_ht:35,linked_artisans_active:1,manager_counted_as_artisan:false}};

test('linked profile deactivation explains withdrawals and blocked messages before sending',async()=>{
 const x=await boot({'/api/session':savedProSession,'/api/enterprise':enterpriseEffectsData,'POST /api/enterprise/artisans/8/set-active':{ok:true}});try{
  await x.w.go('enterprise');savedButton(x.w,'Désactiver ce profil','#view').click();await tick();
  assert.match(x.w.document.querySelector('#dialog-content').textContent,/candidatures en attente.*retirées/);assert.match(x.w.document.querySelector('#dialog-content').textContent,/messages deviennent inaccessibles/);assert.ok(!x.calls.some(c=>c.url.endsWith('/set-active')));
  x.w.document.querySelector('#dialog-close').click();assert.ok(!x.calls.some(c=>c.url.endsWith('/set-active')));
  savedButton(x.w,'Désactiver ce profil','#view').click();savedButton(x.w,'Confirmer','#dialog-content').click();await tick();assert.equal(x.calls.filter(c=>c.url.endsWith('/set-active')).length,1);
 }finally{x.close()}
});

test('linked profile reactivation states that withdrawals and chat permissions are not restored implicitly',async()=>{
 const x=await boot({'/api/session':savedProSession,'/api/enterprise':{...enterpriseEffectsData,members:[{...enterpriseEffectsData.members[0],is_active:0}]}});try{
  await x.w.go('enterprise');savedButton(x.w,'Réactiver ce profil','#view').click();await tick();assert.match(x.w.document.querySelector('#dialog-content').textContent,/candidatures retirées ne seront pas rétablies/);assert.match(x.w.document.querySelector('#dialog-content').textContent,/ne garantit pas son ouverture/);assert.ok(!x.calls.some(c=>c.url.endsWith('/set-active')));
 }finally{x.close()}
});

test('professional entry changes onboarding and registration choice without changing any permissions',async()=>{
 const x=await boot({'/api/session':{status:401,data:{detail:'Connexion requise'}}},null,'http://localhost:8765/professionnel');
 try{
  const d=x.w.document;
  assert.equal(d.querySelector('#space-professional').getAttribute('aria-pressed'),'true');
  assert.match(d.querySelector('#auth-title').textContent,/professionnel/);
  assert.equal(d.querySelector('#register-form [name=role]').value,'professional');
  input(x.w,'#login-form [name=email]','saisie@ucp.test');
  d.querySelector('#space-requester').click();
  assert.equal(d.querySelector('#register-form [name=role]').value,'requester');
  assert.equal(d.querySelector('#login-form [name=email]').value,'saisie@ucp.test');
  assert.equal(x.calls.filter(c=>c.method==='POST').length,0);
  assert.equal(d.querySelector('#dashboard').hidden,true);
 }finally{x.close()}
});

test('requester starts on a personal dashboard with own active projects, drafts and real actions',async()=>{
 const x=await boot({'/api/projects':{items:[{id:31,title:'Mon chantier',status:'open',town:'Toulouse'},{id:32,title:'Ancien chantier',status:'closed',town:'Toulouse'}]},'/api/v4/drafts':{items:[{id:41,title:'Brouillon personnel',version:1,trades:[],photos:[]}]},'/api/conversations':{items:[]},'/api/notifications?unread_only=true':{unread:2,items:[{message:'Une candidature reçue'}]}},null,'http://localhost:8765/particulier');
 try{
  const d=x.w.document,panels=[...d.querySelectorAll('.requester-overview>.panel')];
  assert.equal(d.title,'Mon accueil · Un Coup de Pouce');
  assert.equal(panels.length,4);assert.equal(panels[0].querySelector('.overview-count').textContent,'1');
  assert.match(panels[1].textContent,/Brouillon personnel/);assert.doesNotMatch(panels[0].textContent,/Ancien chantier/);
  assert.equal(d.querySelector('body').dataset.space,'requester');
  assert.doesNotMatch(d.querySelector('#tabs').textContent,/Mes candidatures|Mon entreprise|Trouver des projets/);
  [...d.querySelectorAll('#view button')].find(b=>b.textContent==='Créer un projet').click();
  assert.ok(d.querySelector('.wizard'));assert.match(d.title,/Décrire mon projet/);
  assert.equal(x.calls.filter(c=>c.method==='POST').length,0);
 }finally{x.close()}
});

test('a saved draft can be resumed from the personal home without publishing it',async()=>{
 const draft={id:41,title:'Cuisine à rénover',description:'Remplacer les anciens équipements de cuisine.',town:'Toulouse',version:3,trades:['plomberie'],photos:[],timing:'month'};
 const x=await boot({'/api/v4/drafts':{items:[draft]},'/api/conversations':{items:[]},'/api/notifications?unread_only=true':{unread:0,items:[]}},null,'http://localhost:8765/particulier');
 try{
  [...x.w.document.querySelectorAll('#view button')].find(b=>b.textContent==='Reprendre ce brouillon').click();
  assert.equal(x.w.document.querySelector('.wizard [name=title]').value,draft.title);
  assert.equal(x.calls.filter(c=>c.method==='POST').length,0);
 }finally{x.close()}
});

test('a professional starts on the activity dashboard and can open real project search',async()=>{
 const x=await boot({'/api/session':{id:2,name:'Atelier',role:'professional',csrf:'pro-token'},'/api/projects':{items:[],search_scope:'ready'},'/api/my-applications':{items:[]},'/api/conversations':{items:[]},'/api/notifications?unread_only=true':{unread:0,items:[]}},null,'http://localhost:8765/professionnel');
 try{
  const d=x.w.document;assert.equal(d.title,'Vue d’ensemble · Un Coup de Pouce');
  assert.equal(d.body.dataset.space,'professional');assert.ok(d.querySelector('.overview-grid'));
  assert.doesNotMatch(d.querySelector('#tabs').textContent,/Mon accueil|Mes projets/);
  [...d.querySelectorAll('#tabs button')].find(b=>b.textContent==='Trouver des projets').click();await tick();
  assert.ok(d.querySelector('.project-search'));assert.equal(x.w.location.hash,'#projects');
  assert.equal(d.querySelector('[aria-current=page]').textContent,'Trouver des projets');
 }finally{x.close()}
});

test('a professional URL and forbidden view cannot turn a requester session into a professional',async()=>{
 const x=await boot({'/api/conversations':{items:[]},'/api/notifications?unread_only=true':{unread:0,items:[]}},null,'http://localhost:8765/professionnel#enterprise');
 try{
  const d=x.w.document;assert.equal(d.body.dataset.space,'requester');assert.equal(d.title,'Mon accueil · Un Coup de Pouce');
  assert.equal(d.querySelector('#actor-role').textContent,'ESPACE PARTICULIER');
  assert.equal(x.calls.some(c=>c.url==='/api/enterprise'||c.url==='/api/my-applications'),false);
 }finally{x.close()}
});

test('one failed dashboard section leaves other personal information usable and renders text safely',async()=>{
 const x=await boot({'/api/projects':{status:503,data:{detail:'Indisponible'}},'/api/v4/drafts':{items:[{id:41,title:'<img src=x onerror=unsafe()>',trades:[]}]},'/api/conversations':{items:[]},'/api/notifications?unread_only=true':{unread:0,items:[]}},null,'http://localhost:8765/particulier');
 try{
  const d=x.w.document;assert.equal(d.querySelectorAll('.requester-overview>.panel').length,4);
  assert.match(d.querySelector('.requester-overview').textContent,/momentanément indisponible/);
  assert.ok([...d.querySelectorAll('#view button')].some(b=>b.textContent==='Reprendre ce brouillon'));
  assert.equal(d.querySelector('.requester-overview img'),null);
 }finally{x.close()}
});

test('login accepts a short account identifier and sends it to the server without an email restriction',async()=>{
 const x=await boot({'/api/session':{status:401,data:{detail:'Connexion requise'}},'POST /api/login':{user_id:7,name:'Compte fictif',role:'requester',csrf:'alias-csrf'}});
 try{
  const f=x.w.document.querySelector('#login-form');
  assert.equal(f.elements.email.type,'text');
  input(x.w,'#login-form [name=email]','preview.part');input(x.w,'#login-form [name=password]','Demo-1234');
  assert.equal(f.checkValidity(),true);submit(x.w,'#login-form');await tick();
  const login=x.calls.find(c=>c.method==='POST'&&c.url==='/api/login');
  assert.equal(login.body.email,'preview.part');assert.equal(x.w.document.querySelector('#actor-role').textContent,'ESPACE PARTICULIER');
  assert.equal(f.elements.password.value,'');
 }finally{x.close()}
});

const intakeProject={id:41,title:'Chantier fictif en réception',description:'Description fictive suffisamment précise du chantier.',town:'Toulouse',trade:'plomberie',trades:['plomberie'],status:'open',photos:[],applications_paused:0,intake_version:4};

test('owner explicitly confirms intake pause and sends the loaded revision without closing the project',async()=>{
 const x=await boot({'/api/v4/projects/41':intakeProject,'/api/projects/41/applications':{items:[]},'POST /api/projects/41/application-intake':{paused:true,version:5}});
 try{
  await x.w.projectDetail({id:41});savedButton(x.w,'Mettre les candidatures en pause','#view').click();
  assert.match(x.w.document.querySelector('#dialog').textContent,/candidatures reçues restent conservées/);
  assert.equal(x.calls.some(c=>c.method==='POST'),false);
  x.w.document.querySelector('#dialog-close').click();assert.equal(x.calls.some(c=>c.method==='POST'),false);
  savedButton(x.w,'Mettre les candidatures en pause','#view').click();savedButton(x.w,'Confirmer','#dialog').click();await tick();
  const sent=x.calls.filter(c=>c.method==='POST');assert.equal(sent.length,1);
  assert.equal(sent[0].url,'/api/projects/41/application-intake');assert.deepEqual(sent[0].body,{paused:true,version:4});
  assert.equal(sent[0].headers['x-ucp-csrf'],'test-token');
 }finally{x.close()}
});

test('paused project offers explicit reopening and shows its current reception state',async()=>{
 const x=await boot({'/api/v4/projects/41':{...intakeProject,applications_paused:1,intake_version:7},'/api/projects/41/applications':{items:[]},'POST /api/projects/41/application-intake':{paused:false,version:8}});
 try{
  await x.w.projectDetail({id:41});assert.match(x.w.document.querySelector('#view').textContent,/Candidatures en pause/);
  assert.match(x.w.document.querySelector('#view').textContent,/Vous pouvez les rouvrir/);
  savedButton(x.w,'Rouvrir les candidatures','#view').click();assert.match(x.w.document.querySelector('#dialog').textContent,/conserve son état/);
  savedButton(x.w,'Confirmer','#dialog').click();await tick();
  assert.deepEqual(x.calls.find(c=>c.method==='POST').body,{paused:false,version:7});
 }finally{x.close()}
});

test('professional tracking explains a pause and still permits withdrawal of a pending application',async()=>{
 const x=await boot({'/api/session':savedProSession,'/api/my-applications':{items:[{id:33,title:'Chantier en pause',trade:'plomberie',town:'Toulouse',status:'pending',project_status:'open',project_paused:1,conversation_state:'not_selected'}]}});
 try{
  await x.w.go('applications');assert.match(x.w.document.querySelector('#view').textContent,/Votre candidature est conservée/);
  assert.ok(savedButton(x.w,'Retirer ma candidature','#view'));
  assert.equal([...x.w.document.querySelectorAll('#view button')].some(b=>b.textContent==='Ouvrir mes messages'),false);
 }finally{x.close()}
});

test('stale intake confirmation keeps the dialog and server error instead of inventing a successful transition',async()=>{
 const x=await boot({'/api/v4/projects/41':intakeProject,'/api/projects/41/applications':{items:[]},'POST /api/projects/41/application-intake':{status:409,data:{detail:'La réception a changé dans une autre fenêtre. Actualisez le projet.'}}});
 try{
  await x.w.projectDetail({id:41});savedButton(x.w,'Mettre les candidatures en pause','#view').click();savedButton(x.w,'Confirmer','#dialog').click();await tick();
  assert.equal(x.w.document.querySelector('#dialog').open,true);assert.match(x.w.document.querySelector('#alert').textContent,/autre fenêtre/);
  assert.equal(x.calls.filter(c=>c.method==='POST').length,1);assert.ok(savedButton(x.w,'Mettre les candidatures en pause','#view'));
 }finally{x.close()}
});

test('selected or closed projects never offer intake pause or reopening',async()=>{
 for(const status of ['selected','closed']){
  const x=await boot({'/api/v4/projects/41':{...intakeProject,status,applications_paused:1},'/api/projects/41/applications':{items:[]}});
  try{await x.w.projectDetail({id:41});assert.doesNotMatch(x.w.document.querySelector('#view').textContent,/Rouvrir les candidatures|Mettre les candidatures en pause|Candidatures en pause/)}finally{x.close()}
 }
});

test('floating assistant entry remains accessible without a header button',async()=>{
 const x=await boot();
 try{
  const launcher=x.w.document.querySelector('#chatbot-launcher');
  assert.ok(launcher,'floating assistant launcher exists');
  assert.equal(launcher.hidden,false,'visible to signed-in requester');
  assert.equal(launcher.getAttribute('aria-haspopup'),'dialog');
  launcher.click();await tick();
  assert.equal(x.w.document.querySelector('#dialog').open,true);
  assert.match(x.w.document.querySelector('#dialog-content').textContent,/assistant|aide|annonce|métier/i);
  x.w.document.querySelector('#dialog').close();
  await x.w.go('projects');await tick();
  assert.equal(launcher.hidden,false,'entry remains visible while navigating');
 }finally{x.close()}
});

test('Yahya displays Assistant IA below its name in launcher and chat header',async()=>{
 const x=await boot();
 try{
  const launcher=x.w.document.querySelector('#chatbot-launcher');
  assert.equal(launcher.querySelector('.chatbot-label-stack strong')?.textContent,'Yahya');
  assert.equal(launcher.querySelector('.chatbot-label-stack small')?.textContent,'Assistant IA');
  launcher.click();await tick();
  const heading=x.w.document.querySelector('#dialog-title');
  assert.equal(heading?.firstChild?.textContent,'Yahya');
  assert.equal(heading?.querySelector('.ai-chat-subtitle')?.textContent,'Assistant IA');
 }finally{x.close()}
});

test('header is minimal and account actions appear only in Mon compte for all roles',async()=>{
 for(const role of ['requester','professional','admin']){
  const x=await boot({'/api/session':{id:role==='requester'?1:role==='professional'?2:3,name:'Compte test',role,csrf:'csrf-test'},
    '/api/account/overview':{user:{name:'Compte test',email:'compte@ucp.test',role},counts:{projects:0,applications:0,messages:0},sessions:{active_sessions:1,password_change_available:false},activity:[]}});
  try{
   const header=x.w.document.querySelector('header.header');
   assert.equal(header.querySelectorAll('button').length,0,'no installation, logout or Yahya header buttons');
   assert.equal(x.w.document.querySelector('#account-actions').hidden,true);
   assert.ok(x.w.document.querySelector('#chatbot-launcher'));
   await x.w.go('personal-data');await tick();
   assert.equal(x.w.document.querySelector('#account-actions').hidden,false,'account actions visible in Mon compte');
   assert.equal(x.w.document.querySelector('#account-actions #install-app').textContent,'Installer UCP');
   assert.equal(x.w.document.querySelector('#account-actions #logout').textContent,'Se déconnecter');
   await x.w.go('support');await tick();
   assert.equal(x.w.document.querySelector('#account-actions').hidden,true,'actions not shown elsewhere');
  }finally{x.close()}
 }
});

test('UX audit: requester home prioritizes an unfinished draft but keeps activity accessible',async()=>{
 const draft={id:41,title:'Salle de bain',description:'Remplacer douche et carrelage',town:'Toulouse',version:1,trades:[],photos:[],timing:'flexible'};
 const x=await boot({'/api/projects':{items:[{id:31,title:'Projet publié',town:'Toulouse',status:'open'}]},
  '/api/v4/drafts':{items:[draft]},'/api/conversations':{items:[]},
  '/api/notifications?unread_only=true':{unread:1,items:[]}},null,'http://localhost:8765/particulier');
 try{
  const d=x.w.document;
  assert.equal(d.querySelector('.home-priority h3').textContent,'Une annonce à terminer');
  assert.equal(d.querySelector('.home-priority .primary').textContent,'Reprendre mon brouillon');
  assert.equal(d.querySelector('.home-overview').open,false);
  assert.equal(d.querySelectorAll('.requester-overview>.panel').length,4);
  d.querySelector('.home-priority .primary').click();
  assert.equal(d.querySelector('.wizard [name=title]').value,draft.title);
 }finally{x.close()}
});
test('UX audit: professional home gives a first-time artisan a profile action before searching',async()=>{
 const x=await boot({'/api/session':{id:2,name:'Artisan',role:'professional',csrf:'abc'},
 '/api/projects':{items:[],search_scope:'ready'},'/api/my-applications':{items:[]},
 '/api/conversations':{items:[]},'/api/my-profile':{profile:null},
 '/api/notifications?unread_only=true':{unread:0,items:[]}},null,'http://localhost:8765/professionnel');
 try{
  const d=x.w.document;
  assert.match(d.querySelector('.home-priority h3').textContent,/Complétez votre profil/);
  assert.equal(d.querySelector('.home-priority .primary').textContent,'Compléter mon profil');
  assert.equal(d.querySelector('.home-overview').open,false);
  assert.equal(d.querySelectorAll('.overview-grid>.panel').length,5);
  assert.equal(d.querySelectorAll('#tabs>.navlink').length,4);
  const more=d.querySelector('#tabs>.nav-secondary');
  assert.ok(more);assert.equal(more.open,false);
  assert.ok([...more.querySelectorAll('button')].some(b=>b.textContent==='Mon entreprise'));
  assert.ok([...more.querySelectorAll('button')].some(b=>b.textContent==='Notifications'));
  more.open=true;
  [...more.querySelectorAll('button')].find(b=>b.textContent==='Mon profil').click();
  await tick();assert.equal(d.querySelector('.nav-secondary').open,true);
  assert.equal(d.querySelector('#navigation-current').textContent,'Mon profil');
 }finally{x.close()}
});
test('UX audit: professional search starts with trade and commune; requester only filters their projects',async()=>{
 const r=await boot();
 try{
  assert.equal(r.w.document.querySelector('.search-core [name=trade]'),null);
  assert.equal(r.w.document.querySelector('.search-core [name=town]'),null);
  assert.ok(r.w.document.querySelector('.search-advanced [name=status]'));
  assert.equal(r.w.document.querySelector('.project-search [name=budget_from]'),null);
 }finally{r.close()}
 const p=await boot({'/api/session':{id:2,name:'Pro',role:'professional',csrf:'abc'},
 '/api/projects':{items:[],search_scope:'ready'}});
 try{
  assert.ok(p.w.document.querySelector('.search-core [name=trade]'));
  assert.ok(p.w.document.querySelector('.search-core [name=town]'));
  assert.ok(p.w.document.querySelector('.search-advanced [name=budget_from]'));
  assert.equal(p.w.document.querySelector('.search-advanced').open,false);
 }finally{p.close()}
});
test('UX audit: artist candidate cards favor skills and disclose unverifiable evidence without fake trust badges',async()=>{
 const x=await boot();
 try{
  const area=x.w.document.createElement('div');x.w.document.body.append(area);
  x.w.renderCandidateCards(area,[{
   id:5,professional_name:'Atelier fictif',trades:['plomberie'],town:'Toulouse',
   service_zones:['Toulouse','Blagnac'],status:'pending',verification_status:'test_authorized',
   submitted_at:'2026-11-05T10:00:00Z'
  }]);
  assert.equal(area.querySelector('.candidate-card-skill').textContent,'Plomberie');
  assert.match(area.querySelector('.candidate-card-zones').textContent,/Blagnac/);
  assert.match(area.querySelector('.candidate-verification').textContent,/non vérifiées/);
  assert.equal(area.querySelector('.candidate-more').open,false);
  assert.ok(area.querySelector('.candidate-more .candidate-facts'));
  assert.equal(area.querySelectorAll('.candidate-card').length,1);
 }finally{x.close()}
});
test('UX audit: browser history returns to the prior permitted page',async()=>{
 const x=await boot({'/api/notifications':{items:[],unread:0,next_before_id:null}});
 try{
  await x.w.go('notifications');
  await x.w.go('support');
  assert.equal(x.w.location.hash,'#support');
  x.w.history.back();
  await new Promise(resolve=>setTimeout(resolve,70));
  assert.equal(x.w.location.hash,'#notifications');
  assert.equal(x.w.document.querySelector('#navigation-current').textContent,'Notifications');
  assert.equal(x.w.document.title,'Notifications · Un Coup de Pouce');
 }finally{x.close()}
});
test('UX audit: account screen keeps install and logout after personal information and hides history by default',async()=>{
 const x=await boot({'/api/account/overview':{user:{name:'Camille',email:'camille@ucp.test',role:'requester'},counts:{projects:0,applications:0,messages:0},sessions:{active_sessions:1,password_change_available:false},activity:[]}});
 try{
  await x.w.go('personal-data');
  const d=x.w.document;
  assert.equal(d.querySelector('#view h2').textContent,'Mon compte');
  assert.equal(d.querySelector('#account-actions').previousElementSibling.id,'view');
  assert.equal(d.querySelector('.account-history').open,false);
  assert.ok(d.querySelector('#account-actions #install-app'));
  assert.ok(d.querySelector('#account-actions #logout'));
 }finally{x.close()}
});


test('beta admin suspension is still available separately from reversible chat access',async()=>{
 const x=await boot({
  '/api/session':{id:99,name:'Admin test',role:'admin',csrf:'admin-token'},
  '/api/admin/metrics':{counts:{professionals:1}},
  '/api/admin/queue':{items:[{id:91,name:'Atelier actif',trade:'peinture',town:'Toulouse',approved:1,subscription_active:1}]},
  '/api/admin/audit':{items:[]},
  'POST /api/admin/professionals/91/suspend':{ok:true}
 });
 try{
  await x.w.go('admin');
  const d=x.w.document,actions=[...d.querySelectorAll('.beta-admin-profile-actions button')];
  assert.ok(actions.some(b=>/Retirer l’accès aux conversations/.test(b.textContent)));
  const suspend=actions.find(b=>b.textContent==='Suspendre le profil');
  assert.ok(suspend);suspend.click();
  assert.equal(d.querySelector('#dialog').open,true);
  assert.match(d.querySelector('#dialog').textContent,/suspension désactive/);
  assert.equal(x.calls.filter(c=>c.method==='POST').length,0);
  d.querySelector('#dialog-close').click();
  assert.equal(x.calls.filter(c=>c.method==='POST').length,0);
  suspend.click();
  [...d.querySelectorAll('#dialog button')].find(b=>b.textContent==='Confirmer').click();
  await tick();await tick();
  const writes=x.calls.filter(c=>c.method==='POST');
  assert.equal(writes.length,1);
  assert.equal(writes[0].url,'/api/admin/professionals/91/suspend');
  assert.equal(writes[0].headers['x-ucp-csrf'],'admin-token');
 }finally{x.close()}
});

test('beta admin dashboard displays grounded access counts and read-only filters',async()=>{
 const x=await boot({
  '/api/session':{id:99,name:'Administrateur',role:'admin',csrf:'admin-token'},
  '/api/admin/metrics':{counts:{requesters:4,professionals:3,projects:2,applications:1,accepted_applications:0,messages:0}},
  '/api/admin/queue':{items:[
   {id:11,name:'Atelier à examiner',trade:'plomberie',town:'Toulouse',approved:0,subscription_active:0},
   {id:12,name:'Atelier à activer',trade:'plomberie',town:'Toulouse',approved:1,subscription_active:0},
   {id:13,name:'Atelier actif',trade:'plomberie',town:'Toulouse',approved:1,subscription_active:1}
  ]},
  '/api/admin/audit':{items:[]}
 });
 try{
  await x.w.go('admin');
  const d=x.w.document,root=d.querySelector('.beta-admin-overview'),filterBox=d.querySelector('.beta-admin-queue');
  assert.ok(root);assert.ok(filterBox);
  assert.match(root.textContent,/Comptes particuliers/);
  assert.match(root.textContent,/4/);
  assert.match(root.textContent,/Profils à examiner/);
  assert.match(root.textContent,/Accès à activer/);
  assert.match(root.textContent,/ne distinguent pas la prochaine cohorte/);
  assert.match(root.textContent,/non vérifié dans cette interface/);
  assert.equal(filterBox.querySelectorAll('.beta-admin-profile').length,3);
  const filters=[...filterBox.querySelectorAll('.beta-admin-filters button')];
  filters.find(b=>b.textContent==='Accès actifs').click();
  assert.equal(filterBox.querySelectorAll('.beta-admin-profile').length,1);
  assert.match(filterBox.querySelector('.beta-admin-profile').textContent,/Atelier actif/);
  assert.equal(filters.find(b=>b.textContent==='Accès actifs').getAttribute('aria-pressed'),'true');
  filters.find(b=>b.textContent==='À examiner').click();
  assert.match(filterBox.querySelector('.beta-admin-profile').textContent,/Atelier à examiner/);
  assert.equal(x.calls.filter(c=>c.method!=='GET').length,0);
 }finally{x.close()}
});
test('beta admin revocation requires deliberate confirmation and does not suspend identity',async()=>{
 const x=await boot({
  '/api/session':{id:99,name:'Administrateur',role:'admin',csrf:'admin-token'},
  '/api/admin/metrics':{counts:{}},
  '/api/admin/queue':{items:[{id:13,name:'Atelier actif',trade:'plomberie',town:'Toulouse',approved:1,subscription_active:1}]},
  '/api/admin/audit':{items:[]},
  'POST /api/admin/professionals/13/revoke-test-subscription':{ok:true,test_access_active:false,profile_approved:true}
 });
 try{
  await x.w.go('admin');
  const d=x.w.document,button=[...d.querySelectorAll('.beta-admin-profile-actions button')].find(b=>/Retirer l’accès/.test(b.textContent));
  assert.ok(button);
  button.click();
  assert.equal(d.querySelector('#dialog').open,true);
  assert.match(d.querySelector('#dialog').textContent,/profil restera autorisé/);
  assert.equal(x.calls.filter(c=>c.method==='POST').length,0,'opening confirmation must not modify data');
  d.querySelector('#dialog-close').click();
  assert.equal(x.calls.filter(c=>c.method==='POST').length,0,'closing the modal must not modify data');
  button.click();
  [...d.querySelectorAll('#dialog button')].find(b=>b.textContent==='Confirmer').click();
  await tick();await tick();
  const writes=x.calls.filter(c=>c.method==='POST');
  assert.equal(writes.length,1);
  assert.equal(writes[0].url,'/api/admin/professionals/13/revoke-test-subscription');
  assert.equal(writes[0].headers['x-ucp-csrf'],'admin-token');
 }finally{x.close()}
});
test('beta admin approval and activation also require explicit confirmations',async()=>{
 const x=await boot({
  '/api/session':{id:99,name:'Administrateur',role:'admin',csrf:'admin-token'},
  '/api/admin/metrics':{counts:{}},
  '/api/admin/queue':{items:[
   {id:11,name:'Atelier à examiner',trade:'plomberie',town:'Toulouse',approved:0,subscription_active:0},
   {id:12,name:'Atelier à activer',trade:'plomberie',town:'Toulouse',approved:1,subscription_active:0}]},
  '/api/admin/audit':{items:[]}
 });
 try{
  await x.w.go('admin');
  const d=x.w.document,buttons=[...d.querySelectorAll('.beta-admin-profile-actions button')];
  buttons.find(b=>b.textContent==='Autoriser le profil en test').click();
  assert.match(d.querySelector('#dialog').textContent,/ne certifie pas/);
  assert.equal(x.calls.filter(c=>c.method==='POST').length,0);
  d.querySelector('#dialog-close').click();
  buttons.find(b=>b.textContent==='Activer les conversations de test').click();
  assert.match(d.querySelector('#dialog').textContent,/Aucun paiement réel/);
  assert.equal(x.calls.filter(c=>c.method==='POST').length,0);
 }finally{x.close()}
});

test('private beta guide explains fictitious test data before login and never changes a user',async()=>{
 const x=await boot();
 try{
  const d=x.w.document;
  assert.ok(d.querySelector('#beta-start'));
  x.w.eval("appState.user=null;entrySpace='requester'");
  x.w.openBetaGuide();
  assert.match(d.querySelector('#dialog').textContent,/Parcours particulier/);
  assert.match(d.querySelector('#dialog').textContent,/travaux imaginaires/);
  assert.match(d.querySelector('#dialog').textContent,/Connectez-vous/);
  assert.equal(d.querySelector('#dialog .beta-step-action'),null);
  d.querySelector('#dialog-close').click();
  x.w.eval("entrySpace='professional'");
  x.w.openBetaGuide();
  assert.match(d.querySelector('#dialog').textContent,/validation manuelle de test/);
  assert.equal(x.calls.filter(c=>c.method!=='GET').length,0);
 }finally{x.close()}
});
test('requester beta guide opens the real projects page on explicit click',async()=>{
 const x=await boot();
 try{
  const d=x.w.document;
  d.querySelector('#beta-help').click();
  assert.equal(d.querySelectorAll('.beta-step').length,4);
  assert.match(d.querySelector('.beta-guide').textContent,/chantier inventé/);
  assert.equal(d.querySelectorAll('.beta-steps input[type=checkbox]').length,0);
  const open=[...d.querySelectorAll('.beta-step-action')].find(b=>b.textContent==='Créer une annonce');
  assert.ok(open);open.click();await tick();
  assert.equal(d.querySelector('#dialog').open,false);
  assert.equal(x.w.location.hash,'#projects');
  assert.match(d.querySelector('#view h2').textContent,/Mes projets/);
 }finally{x.close()}
});
test('professional beta guide shows the approval requirement and profile entry',async()=>{
 const x=await boot({
  '/api/session':{id:2,name:'Pro test',role:'professional',csrf:'pro-token'},
  '/api/projects':{items:[],search_scope:'profile_required'},
  '/api/my-applications':{items:[]},'/api/conversations':{items:[]},
  '/api/notifications?unread_only=true':{unread:0,items:[]}
 });
 try{
  const d=x.w.document;
  d.querySelector('#beta-help').click();
  assert.match(d.querySelector('.beta-guide').textContent,/validation manuelle de test/);
  assert.match(d.querySelector('.beta-guide').textContent,/aucun paiement réel/i);
  const open=[...d.querySelectorAll('.beta-step-action')].find(b=>b.textContent==='Ouvrir mon profil');
  assert.ok(open);open.click();await tick();
  assert.equal(x.w.location.hash,'#profile');
  assert.ok(x.calls.some(c=>c.url==='/api/my-profile'));
 }finally{x.close()}
});
test('beta feedback posts one private support ticket with CSRF and role',async()=>{
 const x=await boot({
  'POST /api/v4/support':{id:82,status:'open'},
  '/api/v4/support?ticket_id=82':{items:[{id:82,status:'open',subject:'Bêta UCP : Publication fictive',category:'other',created_at:'2026-12-03'}],next_before_id:null,categories:{other:'Autre demande'}}
 });
 try{
  const d=x.w.document;
  d.querySelector('#beta-help').click();
  [...d.querySelectorAll('.beta-guide-actions button')].find(b=>b.textContent==='Signaler un problème de test').click();
  input(x.w,'#dialog [name=subject]','Publication fictive');
  input(x.w,'#dialog [name=body]','Le titre ne s’affiche pas après la publication.');
  submit(x.w,'#dialog form');await tick();await tick();
  const writes=x.calls.filter(c=>c.method==='POST');
  assert.equal(writes.length,1);
  const sent=writes[0];
  assert.equal(sent.url,'/api/v4/support');
  assert.equal(sent.headers['x-ucp-csrf'],'test-token');
  assert.equal(sent.body.category,'other');
  assert.match(sent.body.subject,/^Bêta UCP : Publication/);
  assert.match(sent.body.body,/Parcours : particulier/);
  assert.equal(d.querySelector('#dialog').open,false);
  assert.equal(x.w.location.hash,'#support');assert.equal(d.querySelector('[name=ticket_id]').value,'82');
  assert.match(d.querySelector('.support-ticket-list').textContent,/En attente de réponse/);
 }finally{x.close()}
});
test('beta feedback preserves form contents after a server error',async()=>{
 const x=await boot({'POST /api/v4/support':{status:503,data:{detail:'Support temporairement indisponible'}}});
 try{
  const d=x.w.document;
  d.querySelector('#beta-help').click();
  [...d.querySelectorAll('.beta-guide-actions button')].find(b=>b.textContent==='Signaler un problème de test').click();
  input(x.w,'#dialog [name=subject]','Test de candidature');
  input(x.w,'#dialog [name=body]','Je ne vois pas la candidature dans mon tableau.');
  submit(x.w,'#dialog form');await tick();
  assert.equal(d.querySelector('#dialog').open,true);
  assert.equal(d.querySelector('#dialog [name=body]').value,'Je ne vois pas la candidature dans mon tableau.');
  assert.match(d.querySelector('#alert').textContent,/Support temporairement indisponible/);
  assert.equal(x.w.location.hash,'#projects');
 }finally{x.close()}
});

test('UX release: clearly labelled 2026-12-30 version and versioned static assets are present',async()=>{
 const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
 assert.match(html,/Échanges synchronisés · 30 décembre 2026/);
 assert.ok(html.includes('/assets/app.js?v=ucp-chat-list-20261230'));
 assert.ok(html.includes('/assets/style.css?v=ucp-chat-nav-20261221'));
 for(const name of ['analytics.js','local-ai.js','assistant-ai.js','pwa.js']){
  assert.ok(html.includes('/assets/'+name+'?v=ucp-admin-beta-20261106'),name+' should be release-versioned');
 }
 const x=await boot();
 try{
  const control=x.w.document.querySelector('#release-notes');
  assert.ok(control);
  assert.match(control.textContent,/Voir les changements/);
  control.click();
  assert.equal(x.w.document.querySelector('#dialog').open,true);
  assert.match(x.w.document.querySelector('#dialog-title').textContent,/nouveautés UX\/UI/);
  assert.match(x.w.document.querySelector('#dialog').textContent,/recherche/i);
  assert.match(x.w.document.querySelector('#dialog').textContent,/menu professionnel/i);
  assert.match(x.w.document.querySelector('#dialog').textContent,/modèle léger/);
  assert.match(x.w.document.querySelector('#dialog').textContent,/réessai avec le même identifiant/);
  assert.match(x.w.document.querySelector('#dialog').textContent,/Installer UCP sur ce téléphone/);
  assert.match(x.w.document.querySelector('#dialog').textContent,/toucher extérieur/);
  assert.match(x.w.document.querySelector('#dialog').textContent,/681 à 960 pixels/);
  assert.match(x.w.document.querySelector('#dialog').textContent,/Bêta privée : un guide de parcours/);
  assert.match(x.w.document.querySelector('#dialog').textContent,/2026\.12\.30/);
 }finally{x.close()}
});

test('F19: a closed selected project offers private feedback with explicit confirmation',async()=>{
 const project={id:72,title:'Salle de bains fictive',description:'Projet de rénovation fictif après mise en relation.',trade:'plomberie',trades:['plomberie'],town:'Toulouse',status:'closed',cancelled:0,photos:[],content_editable:false};
 const response={eligible:true,project_closed:true,cancelled:false,application_id:19,professional_name:'Artisan de test',feedback:null,visibility:'private_test'};
 const x=await boot({
  '/api/v4/projects/72':project,
  '/api/projects/72/applications':{items:[{id:19,professional_name:'Artisan de test',status:'accepted',trade:'plomberie',town:'Toulouse'}]},
  '/api/projects/72/feedback':response,
  'POST /api/projects/72/feedback':call=>({ok:true,visibility:'private_test',feedback:{application_id:19,rating:call.body.rating,comment:call.body.comment,created_at:'2026-11-06T10:00:00+00:00'}})
 });
 try{
  await x.w.projectDetail(project);
  const p=x.w.document.querySelector('.project-feedback'),form=p?.querySelector('form');
  assert.ok(form);
  assert.match(p.textContent,/retour.*privé|retour.*mise en relation/i);
  assert.match(p.textContent,/n’est pas une certification ni un avis public/i);
  form.elements.rating.value='4';
  form.elements.comment.value='Les échanges fictifs ont été clairs et les délais bien expliqués.';
  form.elements.collaboration_confirmed.checked=true;
  submit(x.w,'.feedback-form');
  await new Promise(resolve=>setTimeout(resolve,30));
  const sent=x.calls.filter(c=>c.url==='/api/projects/72/feedback'&&c.method==='POST');
  assert.equal(sent.length,1);
  assert.deepEqual(sent[0].body,{application_id:19,rating:4,comment:'Les échanges fictifs ont été clairs et les délais bien expliqués.',collaboration_confirmed:true});
  assert.equal(sent[0].headers['x-ucp-csrf'],'test-token');
  assert.equal(p.querySelector('.feedback-form'),null);
  assert.match(p.textContent,/Votre retour est enregistré/);
 }finally{x.close()}
});
test('F19: no feedback form after cancelled project or unselected closed project',async()=>{
 const project={id:72,title:'Projet de test',description:'Description fictive des travaux.',trade:'plomberie',trades:['plomberie'],town:'Toulouse',status:'closed',cancelled:1,photos:[]};
 const x=await boot({'/api/v4/projects/72':project,'/api/projects/72/applications':{items:[]}});
 try{
  await x.w.projectDetail(project);
  assert.equal(x.w.document.querySelector('.project-feedback'),null);
  assert.equal(x.calls.filter(c=>c.url==='/api/projects/72/feedback').length,0);
 }finally{x.close()}
 const uncancelled={...project,cancelled:0};
 const y=await boot({'/api/v4/projects/72':uncancelled,'/api/projects/72/applications':{items:[]},'/api/projects/72/feedback':{eligible:false,application_id:null,feedback:null}});
 try{
  await y.w.projectDetail(uncancelled);
  assert.equal(y.w.document.querySelector('.project-feedback'),null);
 }finally{y.close()}
});
test('F19: a saved private feedback is readable only on the requester project detail',async()=>{
 const project={id:72,title:'Projet fictif',description:'Rénovation et réparation fictives.',trade:'plomberie',trades:['plomberie'],town:'Toulouse',status:'closed',cancelled:0,photos:[]};
 const x=await boot({'/api/v4/projects/72':project,'/api/projects/72/applications':{items:[]},
 '/api/projects/72/feedback':{eligible:false,feedback:{application_id:7,rating:5,comment:'Les échanges fictifs se sont bien déroulés.',created_at:'2026-11-06T10:00:00+00:00'}}});
 try{
  await x.w.projectDetail(project);
  assert.equal(x.w.document.querySelector('.feedback-form'),null);
  assert.match(x.w.document.querySelector('.project-feedback').textContent,/5 \/ 5/);
  assert.match(x.w.document.querySelector('.project-feedback').textContent,/Ce retour fictif est privé/);
 }finally{x.close()}
});

test('F11: guided three-step project wizard keeps optional measurements in saved draft and preview',async()=>{
 let version=0;
 const x=await boot({
  'POST /api/v4/drafts':()=>({id:5,version:++version}),
  'PUT /api/v4/drafts/5':()=>({id:5,version:++version}),
 });
 try{
  const {w,calls}=x;
  w.startWizard();
  input(w,'.wizard [name=title]','Rénover une salle de bains fictive');
  input(w,'.wizard [name=description]','Je souhaite refaire une petite salle de bains fictive.');
  const trade=w.document.querySelector('.wizard input[value=plomberie]');
  trade.checked=true;trade.dispatchEvent(new w.Event('change',{bubbles:true}));
  submit(w,'.wizard form');await tick();
  assert.ok(w.document.querySelector('.wizard [name=surface_m2]'));
  assert.ok(w.document.querySelector('.wizard [name=length_m]'));
  assert.ok(w.document.querySelector('.wizard [name=width_m]'));
  assert.ok(w.document.querySelector('.wizard [name=height_m]'));
  const d=w.document.querySelector('.measurements-panel');
  assert.equal(d.open,false);
  d.open=true;
  input(w,'.wizard [name=surface_m2]','8.75');
  input(w,'.wizard [name=length_m]','3.5');
  input(w,'.wizard [name=width_m]','2.5');
  input(w,'.wizard [name=height_m]','2.4');
  submit(w,'.wizard form');await tick();
  const saved=calls.filter(c=>c.method==='PUT'&&c.url==='/api/v4/drafts/5').at(-1);
  assert.ok(saved);
  assert.deepEqual(saved.body.dimensions,{surface_m2:8.75,length_m:3.5,width_m:2.5,height_m:2.4});
  assert.match(w.document.querySelector('.wizard .review').textContent,/Surface estimée.*8,75 m²/);
  assert.match(w.document.querySelector('.wizard .review').textContent,/Longueur.*3,5 m/);
  assert.match(w.document.querySelector('.wizard .review').textContent,/Hauteur/);
 }finally{x.close()}
});

test('F11: dimension inputs can be entirely omitted and the final review says so',async()=>{
 const x=await boot({'POST /api/v4/drafts':{id:5,version:1},'PUT /api/v4/drafts/5':{id:5,version:2}});
 try{
  const w=x.w;
  w.startWizard();
  input(w,'.wizard [name=title]','Rénovation fictive du salon');
  input(w,'.wizard [name=description]','Je souhaite aménager et remettre en état une pièce.');
  const trade=w.document.querySelector('.wizard input[value=plomberie]');
  trade.checked=true;trade.dispatchEvent(new w.Event('change',{bubbles:true}));
  submit(w,'.wizard form');await tick();
  assert.equal(w.document.querySelector('.measurements-panel').open,false);
  submit(w,'.wizard form');await tick();
  assert.match(w.document.querySelector('.wizard .review').textContent,/Dimensions indicatives.*Non renseignées/s);
 }finally{x.close()}
});

test('F11: detail displays only stored dimensions, in the authorized project page',async()=>{
 const project={id:61,title:'Chantier fictif',description:'Une rénovation de la salle de bains fictive.',trade:'plomberie',trades:['plomberie'],town:'Toulouse',status:'open',photos:[],dimensions:{surface_m2:10.5,height_m:2.55}};
 const x=await boot({'/api/v4/projects/61':project,'/api/projects/61/applications':{items:[]}});
 try{
  await x.w.projectDetail(project);
  const panel=x.w.document.querySelector('.project-measurements');
  assert.ok(panel);
  assert.match(panel.textContent,/Surface estimée.*10,5 m²/);
  assert.match(panel.textContent,/Hauteur.*2,55 m/);
  assert.match(panel.textContent,/sans diagnostic ni validation technique/);
 }finally{x.close()}
});

test('F11: the existing project editor submits structured dimensions',async()=>{
 const project={id:61,title:'Rénovation fictive',description:'Description de travaux fictifs pour validation.',trade:'plomberie',town:'Toulouse',budget_min:null,budget_max:null,dimensions:{surface_m2:8.25},content_version:2,status:'open',content_scope_locked:false};
 const x=await boot({'PUT /api/projects/61':{ok:true,content_version:3,changed:true,notified:0}});
 try{
  x.w.editProject(project);
  const form=x.w.document.querySelector('#dialog form');
  assert.ok(form);
  assert.equal(form.elements.namedItem('surface_m2').value,'8.25');
  assert.equal(form.elements.namedItem('height_m').value,'');
  input(x.w,'#dialog [name=height_m]','2.4');
  submit(x.w,'#dialog form');await tick();
  const sent=x.calls.find(c=>c.method==='PUT'&&c.url==='/api/projects/61');
  assert.ok(sent);
  assert.deepEqual(sent.body.dimensions,{surface_m2:8.25,height_m:2.4});
  assert.equal(sent.body.content_version,2);
 }finally{x.close()}
});

test('F35: candidate showcase only creates a gated work image URL for supplied photo IDs',async()=>{
 const candidate={intro:'Rénovation déclarée',works:[
  {title:'Salle de bains fictive',trade:'plomberie',year:2025,description:'Rénovation de pièces et remplacement de sanitaires.',photo_id:71},
  {title:'Cuisine fictive',trade:'plomberie',description:'Autre chantier sans photo déclarée.'}],
 declaration:'Informations déclarées et non vérifiées.'};
 const x=await boot({'/api/projects/4/applications/22/showcase':candidate});
 try{
  await x.w.openCandidateShowcase(4,{id:22,professional_name:'Atelier fictif'});
  const dialog=x.w.document.querySelector('#dialog');
  const image=dialog.querySelector('.showcase-work-image');
  assert.ok(image);
  assert.equal(image.getAttribute('src'),'/api/projects/4/applications/22/showcase/photos/71');
  assert.match(image.getAttribute('alt'),/Salle de bains fictive/);
  assert.equal(dialog.querySelectorAll('.showcase-work-image').length,1);
  assert.match(dialog.textContent,/déclarées/);
  assert.equal(x.calls.filter(c=>c.url.includes('/showcase/photos/')).length,0);
 }finally{x.close()}
});
test('F35: private photo manager exposes a separate action for an existing linked realization',async()=>{
 const body={intro:'Profil fictif',works:[{title:'Peinture intérieure',description:'Rénovation intérieure fictive et décoration complète.',trade:'peinture',year:2024,photo_id:27}],version:3,scope:{name:'Équipe liée',trades:['peinture'],active:true}};
 const x=await boot({'/api/v4/showcase?linked_profile_id=7':body});
 try{
  await x.w.manageShowcasePhotos(7);
  const dialog=x.w.document.querySelector('#dialog');
  assert.match(dialog.textContent,/Photos des réalisations/);
  assert.ok(dialog.querySelector('img[src="/api/v4/showcase/photos/27"]'));
  assert.ok(dialog.querySelector('input[type=file][accept="image/jpeg,image/png,image/webp"]'));
  assert.ok([...dialog.querySelectorAll('button')].some(b=>b.textContent==='Supprimer cette photo'));
  const buttons=[...dialog.querySelectorAll('button')];
  buttons.find(b=>b.textContent==='Supprimer cette photo').click();
  assert.match(dialog.textContent,/Supprimer cette photo/);
  assert.equal(x.calls.some(c=>c.method==='DELETE'),false);
 }finally{x.close()}
});
test('F35: manager uploads a file to the exact saved work with version and linked scope',async()=>{
 let n=0;
 const base={intro:'Présentation fictive',works:[{title:'Peinture fictive',description:'Exemple de peinture intérieure entièrement fictif.',trade:'peinture',year:2025}],version:1,scope:{name:'Équipe peinture',trades:['peinture'],active:true}};
 const x=await boot({
  '/api/v4/showcase?linked_profile_id=7':()=>++n===1?base:{...base,version:2,works:[{...base.works[0],photo_id:77}]},
  'POST /api/v4/showcase/photos/0?linked_profile_id=7':{ok:true,photo_id:77,version:2}
 });
 try{
  await x.w.manageShowcasePhotos(7);
  const file=new x.w.File(['image fictive'],'test-photo.jpg',{type:'image/jpeg'});
  const control=x.w.document.querySelector('#dialog input[type=file]');
  Object.defineProperty(control,'files',{configurable:true,value:[file]});
  control.dispatchEvent(new x.w.Event('change',{bubbles:true}));
  await new Promise(resolve=>setTimeout(resolve,95));
  const sent=x.calls.find(c=>c.method==='POST');
  assert.ok(sent);
  assert.equal(sent.url,'/api/v4/showcase/photos/0?linked_profile_id=7');
  assert.equal(sent.body.version,1);
  assert.equal(sent.body.data,Buffer.from('image fictive').toString('base64'));
  assert.equal(sent.headers['x-ucp-csrf'],'test-token');
  assert.ok(x.w.document.querySelector('#dialog img[src="/api/v4/showcase/photos/77"]'));
 }finally{x.close()}
});
test('F35: editing text retains saved photo identity and removing work drops it explicitly',async()=>{
 const base={intro:'Texte fictif',works:[{title:'Cuisine fictive',description:'Pose de canalisations et sanitaires dans une cuisine.',trade:'plomberie',year:2025,photo_id:81}],version:3,scope:{name:'Atelier',trades:['plomberie'],active:true}};
 const x=await boot({'/api/v4/showcase':base,'PUT /api/v4/showcase':{ok:true,version:4}});
 try{
  await x.w.editShowcase(null);
  submit(x.w,'#dialog form');await tick();
  let sent=x.calls.filter(c=>c.method==='PUT');
  assert.equal(sent.length,1);
  assert.equal(sent[0].body.works[0].photo_id,81);
  assert.equal(sent[0].body.version,3);
 }finally{x.close()}
 const y=await boot({'/api/v4/showcase':base,'PUT /api/v4/showcase':{ok:true,version:4}});
 try{
  await y.w.editShowcase(null);
  [...y.w.document.querySelectorAll('#dialog button')].find(b=>b.textContent==='Retirer de ce formulaire').click();
  submit(y.w,'#dialog form');await tick();
  const sent=y.calls.find(c=>c.method==='PUT');
  assert.deepEqual(sent.body.works,[]);
 }finally{y.close()}
});
test('F35: comparisons keep each candidate photo in the right authorized scope',async()=>{
 const works=id=>({intro:'Profil fictif',works:[{title:'Travaux fictifs',description:'Réalisation de travaux déclarés fictifs.',trade:'plomberie',photo_id:id}]});
 const x=await boot({'/api/projects/5/applications/31/showcase':works(101),'/api/projects/5/applications/32/showcase':works(202)});
 try{
  const box=x.w.document.querySelector('#view');
  x.w.renderCandidateCards(box,[{id:31,professional_name:'Artisan A',status:'pending',trade:'plomberie',town:'Toulouse'},{id:32,professional_name:'Artisan B',status:'pending',trade:'plomberie',town:'Toulouse'}],5);
  for(const c of box.querySelectorAll('.candidate-choice input')){c.checked=true;c.dispatchEvent(new x.w.Event('change'))}
  [...box.querySelectorAll('button')].find(b=>b.textContent==='Comparer les profils sélectionnés').click();await tick();
  const images=[...x.w.document.querySelectorAll('#dialog .comparison-card img')].map(i=>i.getAttribute('src'));
  assert.deepEqual(images,['/api/projects/5/applications/31/showcase/photos/101','/api/projects/5/applications/32/showcase/photos/202']);
 }finally{x.close()}
});


test('professionals can combine application search terms and status and reset both',async()=>{
 const x=await boot({
  '/api/session':{id:2,name:'Pro',role:'professional',csrf:'abc'},
  '/api/my-applications':{items:[
   {id:31,title:'Rénovation cuisine',town:'Toulouse',trade:'plomberie',linked_artisan_alias:'Élodie',status:'pending',project_status:'open'},
   {id:32,title:'Peinture façade',town:'Blagnac',trade:'peinture',status:'accepted',project_status:'selected'}
  ]}
 },null,'http://localhost:8765/professionnel#applications');
 try{
  const d=x.w.document, search='[name=application_search]';
  const ids=()=>Array.from(d.querySelectorAll('#view .panel'),card=>card.id);
  assert.equal(ids().length,2);
  input(x.w,search,'ELODIE toulouse renov plomberie');
  assert.deepEqual(ids(),['application-31']);
  const status=d.querySelector('[name=application_status]');
  status.value='accepted';status.dispatchEvent(new x.w.Event('change'));
  assert.equal(ids().length,0);
  assert.match(d.querySelector('#view').textContent,/Aucune candidature pour ce filtre/);
  const reset=Array.from(d.querySelectorAll('button')).find(b=>b.textContent==='Effacer les filtres');
  reset.click();
  assert.equal(ids().length,2);
  assert.equal(status.value,'all');
  assert.equal(d.activeElement,d.querySelector(search));
  assert.equal(x.calls.filter(c=>c.url==='/api/my-applications').length,1);
 }finally{x.close()}
});

test('professional notice focuses the resolved application even when its project has a different ID',async()=>{
 const x=await boot({
  '/api/session':{id:2,name:'Pro',role:'professional',csrf:'abc'},
  '/api/notifications':{unread:1,items:[{id:9,event_type:'project_closed',entity_id:82,target_application_id:73,message:'Projet terminé',created_at:'2026-11-30'}]},
  '/api/my-applications':{items:[82,73].map(id=>({id,title:'Chantier '+id,town:'Toulouse',trade:'plomberie',status:'accepted',project_status:'closed'}))}
 },null,'http://localhost:8765/professionnel#notifications');
 try{
  savedButton(x.w,'Voir cette candidature','#view').click();await tick();
  assert.equal(x.w.document.activeElement.id,'application-73');
  assert.match(x.w.document.activeElement.textContent,/liée à la notification/);
  assert.doesNotMatch(x.w.document.querySelector('#application-82').textContent,/liée à la notification/);
 }finally{x.close()}
});

test('requester can open the notified candidate and return to notifications',async()=>{
 const x=await boot({
  '/api/notifications':{unread:1,items:[{id:9,event_type:'new_application',entity_id:17,target_project_id:42,message:'Nouvelle candidature',created_at:'2026-11-30'}]},
  '/api/v4/projects/42':{id:42,title:'Cuisine',town:'Toulouse',trade:'plomberie',photos:[],status:'open'},
  '/api/projects/42/applications':{items:[16,17].map(id=>({id,professional_name:'Artisan '+id,status:'pending'}))}
 },null,'http://localhost:8765/#notifications');
 try{
  savedButton(x.w,'Voir la candidature du projet','#view').click();await tick();
  assert.equal(x.w.document.activeElement.id,'candidate-17');
  assert.match(x.w.document.activeElement.textContent,/Artisan 17/);
  savedButton(x.w,'← Mes notifications','#view').click();await tick();
  assert.ok(savedButton(x.w,'Voir la candidature du projet','#view'));
  assert.equal(x.calls.filter(c=>c.method==='POST').length,0);
 }finally{x.close()}
});

test('a requester can retry a failed candidate shortcut from the dashboard',async()=>{
 let tries=0;
 const notice={id:9,event_type:'new_application',entity_id:17,target_project_id:42,message:'Candidature reçue',created_at:'2026-11-30'};
 const x=await boot({
  '/api/notifications?unread_only=true':{items:[notice],unread:1},
  '/api/conversations':{items:[]},
  '/api/v4/projects/42':()=>++tries===1?{status:503,data:{detail:'Indisponible'}}:{id:42,title:'Cuisine',town:'Toulouse',trade:'plomberie',photos:[],status:'open'},
  '/api/projects/42/applications':{items:[{id:17,professional_name:'Artisan 17',status:'pending'}]}
 },null,'http://localhost:8765/#requester-home');
 try{
  savedButton(x.w,'Voir la candidature du projet','#view').click();await tick();
  assert.equal(tries,1);
  savedButton(x.w,'Voir la candidature du projet','#view').click();await tick();
  assert.equal(x.w.document.activeElement.id,'candidate-17');
  savedButton(x.w,'← Mon accueil','#view').click();await tick();
  assert.ok(savedButton(x.w,'Voir la candidature du projet','#view'));
 }finally{x.close()}
});

test('requester priority opens only projects with pending decisions ahead of drafts',async()=>{
 const projects=[{id:5,title:'Cuisine',pending_review_count:2},{id:6,title:'Salle de bains',pending_review_count:1},{id:7,title:'Toiture',pending_review_count:0}].map(p=>({...p,status:'open',town:'Toulouse',trade:'plomberie'}));
 const x=await boot({'/api/projects':{items:projects},'/api/projects?status=awaiting_review&sort=newest':{items:projects.slice(0,2)},
  '/api/v4/drafts':{items:[{id:71,title:'Brouillon'}]},'/api/conversations':{items:[]},
  '/api/notifications?unread_only=true':{items:[],unread:0}},null,'http://localhost:8765/particulier');
 try{
  const d=x.w.document;
  assert.match(d.querySelector('.home-priority').textContent,/3 candidatures à examiner/);
  d.querySelector('.home-priority button').click();await tick();
  assert.equal(d.querySelector('[name=status]').value,'awaiting_review');
  assert.deepEqual([...d.querySelectorAll('.project-row h3')].map(n=>n.textContent),['Cuisine','Salle de bains']);
  assert.match(d.querySelector('.project-row').textContent,/2 candidatures à examiner/);
 }finally{x.close()}
});

test('both dashboards open the conversation named by the latest accessible message notice',async()=>{
 for(const role of ['professional','requester']){
  const calls=[];
  const x=await boot({
   '/api/session':{id:2,name:'Test',role,csrf:'abc'},
   '/api/projects':{items:[]},'/api/my-profile':{profile:{approved:1}},'/api/my-applications':{items:[]},
   '/api/conversations':{items:[{application_id:2,title:'Peinture',peer:'Charlie',subscription_active:0},{application_id:4,title:'Cuisine',peer:'Camille',subscription_active:1},{application_id:5,title:'Salon',peer:'Alex',subscription_active:1}]},
   '/api/notifications?unread_only=true':{unread:3,items:[2,5,4].map(id=>({id,event_type:'new_message',entity_id:id,message:'Nouveau message'}))},
   '/api/conversations/5/messages?limit=40':()=>{calls.push(5);return {items:[]}}
  },null,'http://localhost:8765/'+(role==='requester'?'particulier':'professionnel'));
  try{
   const priority=x.w.document.querySelector('.home-priority');
   assert.match(priority.textContent,/Salon · Alex/);
   assert.equal(calls.length,0);
   priority.querySelector('button').click();await tick();
   assert.deepEqual(calls,[5]);
   assert.equal(x.w.document.querySelector('.chat h3').textContent,'Alex');
  }finally{x.close()}
 }
});

test('requester home opens the feedback form, retries a transient failure and focuses the form heading',async()=>{
 const project={id:74,title:'Cuisine',town:'Toulouse',trade:'plomberie',status:'closed',photos:[],feedback_state:'available'};
 let tries=0;
 const x=await boot({'/api/projects':{items:[project]},'/api/conversations':{items:[]},
  '/api/notifications?unread_only=true':{items:[],unread:0},'/api/v4/projects/74':project,
  '/api/projects/74/applications':{items:[]},
  '/api/projects/74/feedback':()=>++tries===1?{status:503,data:{detail:'Indisponible'}}:{eligible:true,application_id:8,professional_name:'Artisan'}
 },null,'http://localhost:8765/particulier');
 try{
  const d=x.w.document;
  savedButton(x.w,'Donner mon retour privé','.home-priority').click();await tick();
  assert.equal(d.activeElement.textContent,'Retour privé indisponible');
  savedButton(x.w,'Réessayer de charger mon retour','#view').click();await tick();
  assert.equal(d.activeElement.textContent,'Votre retour sur la mise en relation');
  assert.equal(d.querySelectorAll('.project-feedback form').length,1);
  assert.equal(x.calls.filter(c=>c.method==='POST').length,0);
 }finally{x.close()}
});

test('saved feedback stays available from Mes projets after the home invitation disappears',async()=>{
 const project={id:76,title:'Pose de carrelage',town:'Toulouse',trade:'carrelage',status:'closed',photos:[],feedback_state:'saved'};
 const x=await boot({'/api/projects':{items:[project]},'/api/conversations':{items:[]},
  '/api/notifications?unread_only=true':{items:[],unread:0},'/api/v4/projects/76':project,
  '/api/projects/76/applications':{items:[]},'/api/projects/76/feedback':{eligible:false,feedback:{rating:4,comment:'Bon suivi du chantier.'}}
 },null,'http://localhost:8765/particulier');
 try{
  assert.equal(savedButton(x.w,'Donner mon retour privé','.home-priority'),undefined);
  await x.w.go('projects');
  savedButton(x.w,'Relire mon retour privé','#view').click();await tick();
  const d=x.w.document;
  assert.equal(d.activeElement.textContent,'Votre retour est enregistré');
  assert.match(d.querySelector('.project-feedback').textContent,/4 \/ 5/);
  assert.equal(d.querySelector('.project-feedback form'),null);
 }finally{x.close()}
});

test('discovery and favorites open the exact application without describing it as a notification',async()=>{
 const project={id:7,title:'Cuisine',trade:'plomberie',town:'Toulouse',status:'open',own_application:{id:18,status:'withdrawn'}};
 const x=await boot({'/api/session':{id:2,name:'Artisan',role:'professional',csrf:'abc'},
  '/api/projects':{items:[project],search_scope:'ready'},
  '/api/project-favorites':{items:[{project_id:7,available:true,project}],limit:50},
  '/api/my-applications':{items:[{id:18,title:'Cuisine',trade:'plomberie',town:'Toulouse',status:'withdrawn',project_status:'open'}]}});
 try{
  for(const view of ['projects','favorites']){
   await x.w.go(view);
   savedButton(x.w,'Ma candidature · Retirée','#view').click();await tick();
   assert.equal(x.w.document.activeElement.id,'application-18');
   assert.doesNotMatch(x.w.document.activeElement.textContent,/notification/);
  }
 }finally{x.close()}
});

test('a successful application focuses the server-returned application rather than the project ID',async()=>{
 const project={id:82,title:'Isolation',town:'Toulouse',trade:'plomberie',trades:['plomberie'],photos:[],status:'open',application_profiles:[{profile:'individual',trades:['plomberie']}]};
 const x=await boot({'/api/session':{id:2,name:'Artisan',role:'professional',csrf:'abc'},
  '/api/v4/projects/82':project,'POST /api/projects/82/apply':{id:17,status:'pending'},
  '/api/my-applications':{items:[82,17].map(id=>({id,title:'Chantier '+id,town:'Toulouse',trade:'plomberie',status:'pending',project_status:'open'}))}});
 try{
  await x.w.projectDetail(project);
  savedButton(x.w,'Proposer ma candidature','#view').click();await tick();
  assert.equal(x.w.document.activeElement.id,'application-17');
  assert.equal(x.calls.filter(c=>c.method==='POST').length,1);
 }finally{x.close()}
});

test('application tracking opens current listing details and returns focus to the same candidature',async()=>{
 const project={id:82,title:'Isolation modifiée',town:'Toulouse',trade:'plomberie',photos:[],status:'open',own_application:{id:17,status:'pending'}};
 const x=await boot({'/api/session':{id:2,name:'Artisan',role:'professional',csrf:'abc'},
  '/api/v4/projects/82':project,'/api/my-applications':{items:[{id:17,viewable_project_id:82,title:'Isolation modifiée',town:'Toulouse',trade:'plomberie',status:'pending',project_status:'open'}]}});
 try{
  await x.w.go('applications');
  savedButton(x.w,'Relire l’annonce','#view').click();await tick();
  assert.equal(x.w.document.querySelector('#view h2').textContent,'Isolation modifiée');
  savedButton(x.w,'← Mes candidatures','#view').click();await tick();
  assert.equal(x.w.document.activeElement.id,'application-17');
  assert.equal(x.calls.filter(c=>c.method==='POST').length,0);
 }finally{x.close()}
});

test('enterprise member link and status filters distinguish two identical artisan aliases',async()=>{
 const members=[8,9].map(id=>({...enterpriseEffectsData.members[0],id,application_count:1,pending_count:1,selected_count:0}));
 const items=[8,9,null].map((id,i)=>({id:i+1,title:'Chantier '+i,trade:'plomberie',town:'Toulouse',status:'pending',project_status:'open',linked_profile_id:id,linked_artisan_alias:id?'Equipe plomberie':null}));
 const x=await boot({'/api/session':savedProSession,'/api/enterprise':{...enterpriseEffectsData,members},'/api/my-applications':{items}});
 try{
  await x.w.go('enterprise');
  const d=x.w.document;
  [...d.querySelectorAll('#view button')].filter(b=>b.textContent==='Voir ses candidatures')[1].click();await tick();
  const selection=d.querySelector('[name=application_member]');
  assert.equal(selection.value,'9');
  const cards=()=>[...d.querySelectorAll('#view section[id^=application-]')].map(c=>c.id);
  assert.deepEqual(cards(),['application-2']);
  assert.equal(d.querySelector('.application-filter-card strong').textContent,'1');
  selection.value='individual';selection.dispatchEvent(new x.w.Event('change'));
  assert.deepEqual(cards(),['application-3']);
  savedButton(x.w,'Effacer les filtres','#view').click();
  assert.equal(cards().length,3);
 }finally{x.close()}
});

test('enterprise profile creation submits the chosen trade code from the catalogue',async()=>{
 let posted;
 const x=await boot({'/api/session':savedProSession,'/api/enterprise':enterpriseEffectsData,'POST /api/enterprise/artisans':call=>{posted=call.body;return {id:7}}});
 try{
  await x.w.go('enterprise');
  const f=x.w.document.querySelector('[name=alias]').closest('form');
  f.querySelector('[name=alias]').value='Equipe plomberie';
  f.querySelector('[name=zones]').value='Toulouse, Blagnac';
  f.querySelector('input[type=checkbox][value=plomberie]').click();
  f.dispatchEvent(new x.w.Event('submit',{bubbles:true,cancelable:true}));await tick();
  assert.deepEqual(posted,{alias:'Equipe plomberie',trades:['plomberie'],zones:['Toulouse','Blagnac']});
 }finally{x.close()}
});

test('rereading a project preserves team, status and text filters on return',async()=>{
 const items=[8,9].map(id=>({id,title:'Cuisine',trade:'plomberie',town:'Toulouse',status:'pending',project_status:'open',linked_profile_id:id,linked_artisan_alias:'Atelier',viewable_project_id:id+10}));
 const x=await boot({'/api/session':savedProSession,'/api/my-applications':{items},'/api/v4/projects/19':{id:19,title:'Cuisine',town:'Toulouse',trade:'plomberie',status:'open',own_application:{id:9,status:'pending'},photos:[]}});
 try{
  await x.w.go('applications',{memberId:9});
  const d=x.w.document, status=d.querySelector('[name=application_status]');
  status.value='pending';status.dispatchEvent(new x.w.Event('change'));
  input(x.w,'[name=application_search]','cui');
  savedButton(x.w,'Relire l’annonce','#view').click();await tick();
  savedButton(x.w,'← Mes candidatures','#view').click();await tick();
  assert.equal(d.querySelector('[name=application_member]').value,'9');
  assert.equal(d.querySelector('[name=application_status]').value,'pending');
  assert.equal(d.querySelector('[name=application_search]').value,'cui');
  assert.equal(d.activeElement.id,'application-9');
  assert.equal(d.querySelector('#application-8'),null);
 }finally{x.close()}
});

test('conversation history and incoming messages meet in order, and drafts stay with their recipient',async()=>{
 const route='/api/conversations/12/messages?limit=40';
 const message=id=>({id,sender_id:2,body:'Message '+id,created_at:'2026-12-01T10:00:00Z'});
 let poll;
 const x=await boot({
  '/api/conversations':{items:[
   {application_id:12,title:'Cuisine',peer:'Alice'},
   {application_id:13,title:'Toiture',peer:'Louis',subscription_active:0}
  ]},
  [route]:{items:[message(40),message(41)],next_before_id:40},
  [route+'&before_id=40']:{items:[message(39)]},
  [route+'&after_id=41']:{items:[message(42)],more_recent:true},
  [route+'&after_id=42']:{items:[message(43)]},
  '/api/conversations/13/messages?limit=40':{status:403,data:{detail:'Accès suspendu'}}
 },w=>{
  Object.defineProperty(w.document,'hidden',{value:false});
  w.setInterval=fn=>{poll=fn;return 1};w.clearInterval=()=>{};
 },'http://localhost:8765/particulier#conversations');
 try{
  const w=x.w,d=w.document;
  const [first,second]=d.querySelectorAll('.conversation-choice');
  assert.match(second.textContent,/Accès de test inactif/);
  first.click();await tick();
  savedButton(w,'Afficher les messages précédents','.chat').click();await tick();
  const log=d.querySelector('.chat-log');
  Object.defineProperties(log,{scrollHeight:{value:950},clientHeight:{value:200}});
  log.scrollTop=100;
  poll();await tick();
  assert.equal(log.scrollTop,100);
  const jump=savedButton(w,'Aller aux nouveaux messages','.chat');
  assert.equal(jump.hidden,false);jump.click();
  assert.equal(log.scrollTop,950);assert.equal(d.activeElement,log);
  savedButton(w,'Afficher les messages suivants','.chat').click();await tick();
  assert.deepEqual([...d.querySelectorAll('.chat-log .case-text')].map(n=>n.textContent),[39,40,41,42,43].map(n=>'Message '+n));
  assert.equal(x.calls.filter(c=>c.url===route).length,1);
  input(w,'.chat textarea','Bonjour Alice');
  second.click();await tick();
  assert.equal(d.querySelector('.chat textarea').value,'');
  assert.equal(d.querySelector('.chat-log').textContent,'');
  first.click();await tick();
  assert.equal(d.querySelector('.chat textarea').value,'Bonjour Alice');
  assert.match(d.querySelector('.chat-send-status').textContent,/Brouillon retrouvé/);
  assert.equal(x.calls.some(c=>c.method==='POST'),false);
 }finally{x.close()}
});

test('confirmation of an in-flight message preserves the following draft',async()=>{
 let confirm;
 const x=await boot({
  '/api/conversations/12/messages?limit=40':{items:[]},
  'POST /api/conversations/12/messages':()=>new Promise(resolve=>{confirm=resolve})
 });
 try{
  const w=x.w,d=w.document,holder=d.createElement('section');d.body.append(holder);
  await w.openChat(holder,{application_id:12,peer:'Alice',title:'Cuisine'});
  input(w,'.chat-compose textarea','Premier message');submit(w,'.chat-compose');
  await tick();input(w,'.chat-compose textarea','Deuxième message');
  confirm({id:9});await tick();
  assert.equal(holder.querySelector('textarea').value,'Deuxième message');
  assert.equal(x.calls.filter(c=>c.method==='POST').length,1);
 }finally{x.close()}
});

test('notification topic selection scopes the counter, bulk action and unread filter',async()=>{
 const note={id:19,event_type:'new_message',message:'Message du chantier',created_at:'2026-12-01'};
 let marked=false;
 const x=await boot({
  '/api/notifications':{unread:3,items:[note]},
  '/api/notifications?topic=messages':{unread:3,topic_unread:1,items:[note]},
  '/api/notifications?unread_only=true&topic=messages':()=>({unread:marked?2:3,topic_unread:marked?0:1,items:marked?[]:[note]}),
  'POST /api/notifications/read-all?topic=messages&through_id=19':()=>{marked=true;return {ok:true}}
 });
 try{
  await x.w.go('notifications');
  const w=x.w,d=w.document;
  for(const [name,value] of [['notification_topic','messages'],['notification_filter','unread']]){
   const select=d.querySelector('[name='+name+']');select.value=value;select.dispatchEvent(new w.Event('change'));await tick();
  }
  assert.match(d.querySelector('#view').textContent,/3 notification.*1 pour ce sujet/);
  const mark=savedButton(w,'Marquer comme lu · Messagerie','#view');mark.click();await tick();await tick();
  assert.ok(mark.disabled);assert.equal(d.querySelectorAll('#view article').length,0);
  assert.match(d.querySelector('#view').textContent,/2 notification.*0 pour ce sujet/);
  assert.equal(x.calls.filter(c=>c.method==='POST').length,1);
 }finally{x.close()}
});

test('chat brief ignores a late response and retries without losing the current draft',async()=>{
 let finish,attempts=0;
 const x=await boot({
  '/api/conversations/12/messages?limit=40':{items:[]},
  '/api/v4/projects/71':()=>{
   if(++attempts===1)return new Promise(resolve=>{finish=resolve});
   if(attempts===2)return {status:503,data:{detail:'Service momentanément indisponible'}};
   return {id:71,title:'Réfection cuisine',description:'Reprise du mur.',trade:'plomberie',town:'Toulouse',status:'selected',photos:[7],budget_min:500,dimensions:{surface_m2:12}};
  }
 });
 try{
  const w=x.w,d=w.document,holder=d.createElement('section');d.body.append(holder);
  await w.openChat(holder,{application_id:12,project_id:71,peer:'Alice',title:'Cuisine'});
  input(w,'.chat-compose textarea','Brouillon de réponse');
  const open=[...holder.querySelectorAll('button')].find(b=>b.textContent==='Consulter le chantier');
  open.click();await tick();d.querySelector('#dialog').close();
  open.click();await tick();assert.match(d.querySelector('#dialog-content').textContent,/momentanément indisponible/);
  finish({title:'Ancienne réponse',photos:[]});await tick();assert.doesNotMatch(d.querySelector('#dialog-content').textContent,/Ancienne réponse/);
  savedButton(w,'Réessayer','#dialog').click();await tick();
  assert.match(d.querySelector('#dialog-content').textContent,/Réfection cuisine.*Toulouse.*Reprise du mur.*500.*12 m²/);
  assert.equal(d.querySelector('#dialog a').getAttribute('href'),'/api/v4/photos/7');
  assert.equal(holder.querySelector('textarea').value,'Brouillon de réponse');
  assert.equal(x.calls.filter(c=>c.method==='POST').length,0);
 }finally{x.close()}
});

test('choose the exact team member from the comparison, go back, then confirm and open its conversation',async()=>{
 const x=await boot({
  'POST /api/applications/82/accept':{ok:true},
  '/api/conversations':{items:[{application_id:82,title:'Toiture',peer:'Atelier',linked_artisan_alias:'Équipe zinc'}]},
  '/api/conversations/82/messages?limit=40':{items:[]}
 });
 try{
  const w=x.w,d=w.document,box=d.querySelector('#view');
  const apps=[{id:80,status:'pending',eligible_for_selection:false,professional_name:'Inactif'},
   {id:82,status:'pending',professional_name:'Atelier',linked_artisan_alias:'Équipe zinc'}];
  w.renderCandidateCards(box,apps,null,false,true,'Toiture');
  for(const c of box.querySelectorAll('.candidate-choice input')){c.checked=true;c.dispatchEvent(new w.Event('change'))}
  savedButton(w,'Comparer les profils sélectionnés','#view').click();await tick();
  assert.equal(d.querySelectorAll('.comparison-card .primary').length,1);
  savedButton(w,'Choisir Atelier · Équipe zinc','#dialog').click();
  assert.match(d.querySelector('#dialog-content').textContent,/Atelier · Équipe zinc.*Toiture/);
  savedButton(w,'Revenir au comparatif','#dialog').click();
  assert.equal(d.querySelectorAll('.comparison-card').length,2);
  assert.equal(x.calls.filter(c=>c.method==='POST').length,0);
  savedButton(w,'Choisir Atelier · Équipe zinc','#dialog').click();
  savedButton(w,'Confirmer','#dialog').click();await tick();
  assert.deepEqual(x.calls.filter(c=>c.method==='POST').map(c=>c.url),['/api/applications/82/accept']);
  assert.match(d.querySelector('.chat').textContent,/Profil retenu : Équipe zinc/);
  input(w,'.conversation-search-label input','equipe zinc');
  assert.equal(d.querySelectorAll('.conversation-choice').length,1);
 }finally{x.close()}
});

test('requester review queue stays on the chantier after a refusal and keeps the history available',async()=>{
 const project={id:71,title:'Toiture',town:'Toulouse',trade:'plomberie',status:'open',photos:[],pending_review_count:1};
 const apps=[{id:81,professional_name:'Atelier A',status:'rejected'},{id:82,professional_name:'Atelier B',status:'pending'}];
 let reads=0;
 const x=await boot({
  '/api/projects':{items:[project]},
  '/api/projects?status=awaiting_review&sort=newest':{items:[project]},
  '/api/v4/projects/71':project,
  '/api/projects/71/applications':()=>{reads++;return {items:apps}},
  'POST /api/applications/82/reject':()=>{apps[1].status='rejected';return {ok:true}}
 });
 try{
  const w=x.w,d=w.document,visible=()=>[...d.querySelectorAll('.candidate-card')].filter(card=>!card.hidden);
  savedButton(w,'Examiner','.project-status-overview').click();await tick();
  savedButton(w,'Examiner les candidatures','.project-list').click();await tick();
  assert.equal(d.activeElement,d.querySelector('.candidate-review-status'));
  assert.deepEqual(visible().map(c=>c.id),['candidate-82']);
  savedButton(w,'Voir toutes les candidatures','#view').click();
  assert.equal(visible().length,2);
  const historical=d.querySelector('#candidate-81 input');historical.click();
  savedButton(w,'Afficher uniquement les candidatures en attente','#view').click();
  assert.equal(historical.checked,false);
  savedButton(w,'Ne pas retenir','#candidate-82').click();
  assert.match(d.querySelector('#dialog-content').textContent,/Atelier B.*Toiture/);
  assert.equal(x.calls.some(c=>c.method==='POST'),false);
  savedButton(w,'Confirmer','#dialog').click();await tick();await tick();
  assert.equal(reads,2);
  assert.equal(visible().length,0);
  assert.match(d.activeElement.textContent,/Toutes les candidatures ont été traitées/);
  savedButton(w,'Voir toutes les candidatures','#view').click();assert.equal(visible().length,2);
  assert.equal(x.calls.filter(c=>c.method==='POST').length,1);
 }finally{x.close()}
});

test('a concurrent candidate decision can be refreshed from the confirmation without replaying the refusal',async()=>{
 const project={id:27,title:'Cuisine',trade:'plomberie',town:'Toulouse',status:'open',photos:[]};
 let reads=0;
 const x=await boot({
  '/api/v4/projects/27':project,
  '/api/projects/27/applications':()=>({items:[{id:52,professional_name:'Atelier',status:++reads===1?'pending':'withdrawn'}]}),
  'POST /api/applications/52/reject':{status:409,data:{detail:'Candidature déjà traitée'}}
 });
 try{
  const w=x.w,d=w.document;await w.projectDetail(project,{reviewPending:true});
  savedButton(w,'Ne pas retenir','#candidate-52').click();savedButton(w,'Confirmer','#dialog').click();await tick();
  assert.match(d.querySelector('#dialog [role=alert]').textContent,/déjà traitée/);
  assert.equal(savedButton(w,'Confirmer','#dialog').disabled,true);
  savedButton(w,'Actualiser les candidatures','#dialog').click();await tick();
  assert.equal(d.querySelector('#dialog').open,false);assert.match(d.activeElement.textContent,/Toutes les candidatures ont été traitées/);
  savedButton(w,'Voir toutes les candidatures','#view').click();assert.match(d.querySelector('#candidate-52').textContent,/Retirée/);
  assert.equal(x.calls.filter(c=>c.method==='POST').length,1);
 }finally{x.close()}
});

test('professional can distinguish available and blocked chats and return to the filtered team',async()=>{
 const base={status:'accepted',town:'Toulouse',project_status:'selected',trade:'plomberie',linked_profile_id:5,linked_artisan_alias:'Équipe un'};
 const items=[{...base,id:12,title:'Cuisine',conversation_state:'available'},{...base,id:13,title:'Annexe',conversation_state:'linked_inactive'},
  {...base,id:14,title:'Clos',project_status:'closed',conversation_state:'closed'},{...base,id:15,title:'Attente',status:'pending'}];
 const x=await boot({'/api/session':{id:2,name:'Pro',role:'professional',csrf:'test'},
  '/api/my-applications':{items},'/api/conversations':{items:[{application_id:12,title:'Cuisine',peer:'Camille'}]},
  '/api/conversations/12/messages?limit=40':{items:[]}},null,'http://localhost:8765/professionnel#applications');
 try{
  const w=x.w,d=w.document;
  const select=(name,value)=>{const s=d.querySelector('[name='+name+']');s.value=value;s.dispatchEvent(new w.Event('change'))};
  select('application_member','5');select('application_status','chat_blocked');
  assert.deepEqual([...d.querySelectorAll('[id^=application-]')].filter(n=>n.matches('.panel')).map(n=>n.id),['application-13']);
  assert.ok(savedButton(w,'Voir le profil dans Mon entreprise','#application-13'));
  select('application_status','chat_ready');input(w,'[name=application_search]','cuis');
  savedButton(w,'Ouvrir mes messages','#application-12').click();await tick();
  savedButton(w,'← Revenir à mes candidatures','#view').click();await tick();
  assert.equal(d.activeElement.id,'application-12');
  for(const [name,value] of [['application_member','5'],['application_search','cuis'],['application_status','chat_ready']])
   assert.equal(d.querySelector('[name='+name+']').value,value);
 }finally{x.close()}
});

for(const conflict of [false,true])test('withdrawal preserves the filtered list after '+(conflict?'a concurrent selection':'a confirmed withdrawal'),async()=>{
 let status='pending';
 const x=await boot({'/api/session':{id:2,name:'Pro',role:'professional',csrf:'test'},
  '/api/my-applications':()=>({items:[{id:41,title:'Toiture',linked_profile_id:9,linked_artisan_alias:'Équipe zinc',town:'Toulouse',trade:'plomberie',status,project_status:'open'}]}),
  'POST /api/applications/41/withdraw':()=>{status=conflict?'accepted':'withdrawn';return conflict?{status:409,data:{detail:'Candidature déjà traitée'}}:{ok:true}}
 },null,'http://localhost:8765/professionnel#applications');
 try{
  const w=x.w,d=w.document;
  const s=d.querySelector('[name=application_status]');s.value='pending';s.dispatchEvent(new w.Event('change'));
  input(w,'[name=application_search]','zinc');
  savedButton(w,'Retirer ma candidature','#application-41').click();
  assert.match(d.querySelector('#dialog-content').textContent,/Toiture.*Équipe zinc/);
  assert.equal(x.calls.some(c=>c.method==='POST'),false);
  savedButton(w,'Confirmer','#dialog').click();await tick();
  if(conflict){
   assert.equal(savedButton(w,'Confirmer','#dialog').disabled,true);
   assert.match(d.querySelector('#dialog [role=alert]').textContent,/déjà traitée/);
   savedButton(w,'Actualiser le suivi','#dialog').click();await tick();
  }
  assert.equal(d.querySelector('#dialog').open,false);assert.equal(d.querySelector('#application-41'),null);
  assert.equal(d.querySelector('[name=application_status]').value,'pending');assert.equal(d.querySelector('[name=application_search]').value,'zinc');
  assert.equal(x.calls.filter(c=>c.method==='POST').length,1);
 }finally{x.close()}
});

test('professional home groups blocked active selections and opens only those applications',async()=>{
 const app=(id,title,status,conversation_state,project_status='selected')=>({id,title,status,conversation_state,project_status,town:'Toulouse',trade:'plomberie'});
 const items=[app(1,'Cuisine','accepted','test_access_required'),app(2,'Toiture','accepted','project_suspended'),
  app(3,'Salon','accepted','available'),app(4,'Clôturé','accepted','closed','closed')];
 const x=await boot({'/api/session':{id:2,name:'Artisan',role:'professional',csrf:'test'},
  '/api/my-applications':{items},'/api/my-profile':{profile:{approved:1}},'/api/conversations':{items:[{application_id:3,subscription_active:1}]},
  '/api/notifications?unread_only=true':{items:[],unread:0}},null,'http://localhost:8765/professionnel#professional-home');
 try{
  const w=x.w,d=w.document;assert.match(d.querySelector('.home-priority').textContent,/2 sélections/);
  savedButton(w,'Voir les sélections concernées','.home-priority').click();await tick();
  assert.equal(d.querySelector('[name=application_status]').value,'chat_blocked');
  assert.deepEqual([...d.querySelectorAll('#view .panel[id]')].map(e=>e.id),['application-1','application-2']);
 }finally{x.close()}
});

test('professional home opens the only available conversation directly when there is no unread notice',async()=>{
 const x=await boot({'/api/session':{id:2,name:'Artisan',role:'professional',csrf:'test'},
  '/api/my-applications':{items:[]},'/api/my-profile':{profile:{approved:1}},'/api/notifications?unread_only=true':{items:[],unread:0},
  '/api/conversations':{items:[{application_id:5,subscription_active:1,title:'Plafond',peer:'Camille'}]},
  '/api/conversations/5/messages?limit=40':{items:[]}},null,'http://localhost:8765/professionnel#professional-home');
 try{
  const w=x.w,d=w.document;assert.match(d.querySelector('.home-priority').textContent,/Plafond · Camille/);
  savedButton(w,'Ouvrir la conversation','.home-priority').click();await tick();
  assert.equal(d.activeElement,d.querySelector('.chat h3'));assert.match(d.activeElement.textContent,/Camille/);
 }finally{x.close()}
});

test('the notification opens its exact reply, allows a retry and keeps the original list',async()=>{
 const ticket={id:71,event_type:'support_resolved',entity_id:21,message:'Assistance',created_at:'2026-12-02'};
 const report={...ticket,id:72,event_type:'report_resolved',message:'Signalement'};
 let attempts=0,finish;
 const x=await boot({'/api/notifications':{unread:2,items:[ticket,report]},
  '/api/notifications/71/reply':()=>new Promise(resolve=>{finish=resolve}),
  '/api/notifications/72/reply':()=>++attempts===1?{status:503,data:{detail:'Réponse indisponible'}}:
   {id:21,kind:'message',target_id:17,reply:'Réponse au signalement',request:'<img src=x>'}
 },null,'http://localhost:8765/particulier#notifications');
 try{
  const w=x.w,d=w.document;
  const buttons=[...d.querySelectorAll('#view button')].filter(b=>b.textContent==='Lire la réponse');
  buttons[0].click();await tick();d.querySelector('#dialog').close();
  buttons[1].click();await tick();savedButton(w,'Réessayer','#dialog').click();await tick();
  finish({id:21,subject:'Ancienne demande privée',reply:'Ancienne réponse'});await tick();
  const content=d.querySelector('#dialog-content');
  assert.match(content.textContent,/Signalement #21 · Message #17.*Réponse au signalement/);
  assert.doesNotMatch(content.textContent,/Ancienne demande/);assert.equal(content.querySelector('img'),null);
  assert.equal(content.querySelector('details').textContent.includes('<img src=x>'),true);
  assert.equal(x.calls.filter(c=>c.method==='POST').length,0);
  assert.equal(w.location.hash,'#notifications');
 }finally{x.close()}
});

test('ticket search preserves the loaded page on a failed older page and ignores an obsolete response',async()=>{
 const ticket=id=>({id,subject:'Dossier '+id,category:'other',created_at:'2026-12-02',status:'open',body:'Ma question'});
 const page=(ids,cursor)=>({items:ids.map(ticket),next_before_id:cursor,categories:{other:'Autre'}});
 let attempts=0,finish;
 const x=await boot({'/api/v4/support':page([91],null),'/api/v4/support?status=open':page([70],70),
  '/api/v4/support?status=open&before_id=70':()=>++attempts===1?{status:503,data:{detail:'Hors ligne'}}:page([32],null),
  '/api/v4/support?status=open&ticket_id=32':()=>new Promise(resolve=>{finish=resolve})
 },null,'http://localhost:8765/particulier#support');
 try{
  const w=x.w,d=w.document,search=d.querySelector('[name=ticket_id]').form;
  d.querySelector('[name=ticket_status]').value='open';
  const send=()=>search.dispatchEvent(new w.Event('submit',{cancelable:true,bubbles:true}));
  send();await tick();
  savedButton(w,'Voir les demandes plus anciennes','#view').click();await tick();
  assert.match(d.querySelector('.support-ticket-list').textContent,/Dossier 70/);
  savedButton(w,'Réessayer les demandes','#view').click();await tick();
  assert.deepEqual([...d.querySelectorAll('.support-ticket-list article h4')].map(n=>n.textContent),['#70 · Dossier 70','#32 · Dossier 32']);
  input(w,'[name=ticket_id]','32');send();await tick();
  savedButton(w,'Afficher toutes mes demandes','#view').click();await tick();
  finish(page([32],null));await tick();
  assert.match(d.querySelector('.support-ticket-list').textContent,/Dossier 91/);
  assert.doesNotMatch(d.querySelector('.support-ticket-list').textContent,/Dossier 32/);
 }finally{x.close()}
});

test('moderation can locate a ticket across states without opening its private details',async()=>{
 const ticket={id:71,subject:'Question exemple',category:'other',status:'open',created_at:'2026-12-02'};
 const page=items=>({items,categories:{other:'Autre demande'},next_before_id:null});
 let resolved=false;
 const url='/api/v4/admin/support?status=all&ticket_id=71&category=other';
 const x=await boot({'/api/session':{id:99,name:'Admin',role:'admin',csrf:'admin-token'},
  '/api/v4/admin':{reports:[],projects:[],users:[]},'/api/v4/admin/support':page([]),
  [url]:()=>page([{...ticket,status:resolved?'resolved':'open'}]),
  'POST /api/v4/admin/support/71/review':{ticket:{...ticket,body:'Ma demande privée',owner_name:'Camille'}},
  'POST /api/v4/admin/support/71/resolve':()=>{resolved=true;return {ok:true}}
 });
 try{
  const w=x.w,d=w.document;await w.go('moderation');
  const status=d.querySelector('[name=ticket_status]');status.value='all';
  d.querySelector('[name=ticket_category]').value='other';input(w,'[name=ticket_id]','71');submit(w,'#view form');await tick();
  assert.match(d.querySelector('.support-ticket-list').textContent,/Question exemple/);
  assert.equal(x.calls.filter(c=>c.method==='POST').length,0);
  savedButton(w,'Examiner la demande','#view').click();input(w,'#dialog textarea','Je vérifie cette demande.');submit(w,'#dialog form');await tick();
  savedButton(w,'Répondre et clôturer la demande','#dialog').click();input(w,'#dialog textarea','Voici la réponse du support.');submit(w,'#dialog form');await tick();
  assert.equal(status.value,'all');assert.equal(d.querySelector('[name=ticket_id]').value,'71');
  assert.match(d.querySelector('.support-ticket-list').textContent,/Réponse disponible/);
  assert.equal(savedButton(w,'Examiner la demande','#view'),undefined);
  assert.equal(x.calls.filter(c=>c.url===url).length,2);
 }finally{x.close()}
});


test('returning from a chantier restores filtered results and handles a chantier leaving the list',async()=>{
 let visible=true;
 const chantier={...favoriteProject,id:28},first={...favoriteProject,id:29};
 const x=await boot({'/api/session':savedProSession,'/api/projects':{items:[first,chantier]},
  '/api/projects?q=mission&sort=newest':()=>({items:visible?[first,chantier]:[first]}),
  '/api/v4/projects/28':{...chantier,photos:[]}});
 try{
  const w=x.w,d=w.document;
  input(w,'.project-search [name=q]','mission');submit(w,'.project-search');await tick();
  for(const available of [true,false]){
   d.querySelector('#listed-project-28 .project-open').click();await tick();
   visible=available;savedButton(w,'← Trouver des projets','#view').click();await tick();
   assert.equal(d.querySelector('.project-search [name=q]').value,'mission');
   if(available)assert.equal(d.activeElement,d.querySelector('#listed-project-28 .project-open'));
   else{assert.equal(d.activeElement,d.querySelector('#view .count'));assert.match(d.activeElement.textContent,/ne figure plus/)}
  }
 }finally{x.close()}
});

test('an interrupted candidacy can be verified without sending another application',async()=>{
 for(const registered of [true,false]){
  const item={id:72,title:'Mission fictive',status:'pending',project_status:'open',trade:'plomberie',town:'Toulouse'};
  let checks=0;
  const x=await boot({'/api/session':savedProSession,'/api/v4/projects/28':{...favoriteProject,photos:[],application_profiles:[{profile:'individual',trades:['plomberie']}]},
   'POST /api/projects/28/apply':()=>{throw Error('connection lost')},
   '/api/projects/28/my-application':()=>++checks===1?{status:503,data:{detail:'Réessayez'}}:{application:registered?{id:72,status:'pending'}:null},
   '/api/my-applications':{items:[item]}});
  try{
   const w=x.w,d=w.document;
   await w.projectDetail(favoriteProject);
   const send=savedButton(w,'Proposer ma candidature','#view');
   send.click();await tick();assert.equal(send.disabled,true);
   const verify=savedButton(w,'Vérifier ma candidature','#view');
   verify.click();await tick();assert.equal(send.disabled,true);
   verify.click();await tick();
   assert.equal(x.calls.filter(c=>c.method==='POST').length,1);
   if(registered)assert.equal(d.activeElement.id,'application-72');
   else{assert.equal(send.disabled,false);assert.equal(d.activeElement,send);assert.match(d.querySelector('#view').textContent,/Aucune candidature de votre compte/)}
  }finally{x.close()}
 }
});

test('checking an uncertain refusal retries the read and never repeats the decision',async()=>{
 for(const persisted of [false,true]){
  const project={id:27,title:'Cuisine',trade:'plomberie',town:'Toulouse',status:'open',photos:[]};
  let reads=0;
  const x=await boot({'/api/v4/projects/27':project,'/api/projects/27/applications':()=>{
   reads++;
   if(reads===2)return {status:503,data:{detail:'Lecture indisponible'}};
   return {items:[{id:52,professional_name:'Atelier',status:persisted&&reads>1?'rejected':'pending'}]};
  },'POST /api/applications/52/reject':()=>{throw Error('interrompu')}});
  try{
   const w=x.w,d=w.document;await w.projectDetail(project,{reviewPending:true});
   savedButton(w,'Ne pas retenir','#candidate-52').click();savedButton(w,'Confirmer','#dialog').click();await tick();
   const verify=savedButton(w,'Vérifier la décision','#dialog');
   assert.equal(verify.hidden,false);assert.equal(savedButton(w,'Confirmer','#dialog').disabled,true);
   verify.click();await tick();assert.match(d.querySelector('#dialog [role=alert]').textContent,/vérification n’a pas abouti/);
   verify.click();await tick();await tick();
   assert.equal(d.querySelector('#dialog').open,false);
   assert.match(d.querySelector('#alert').textContent,persisted?/Refus confirmé/:/toujours en attente/);
   assert.equal(x.calls.filter(c=>c.method==='POST').length,1);
  }finally{x.close()}
 }
});

test('searching the current conversation ignores late results and retries the same older page',async()=>{
 let finish,attempts=0;
 const row=body=>({body,sender_id:1,created_at:'2026-12-04T10:00:00Z'});
 const x=await boot({'/api/conversations/12/messages?limit=40':{items:[]},
  'POST /api/conversations/12/messages/search':({body})=>{
   if(body.text==='ancien')return new Promise(resolve=>{finish=resolve});
   if(!body.before_id)return {items:[row('Premier résultat')],next_before_id:45};
   assert.equal(body.before_id,45);return ++attempts===1?{status:503,data:{detail:'Réessayez'}}:{items:[row('<b>Deuxième résultat</b>')],next_before_id:null};
  }});
 try{
  const w=x.w,d=w.document,holder=d.createElement('section');d.querySelector('#view').append(holder);
  await w.openChat(holder,{application_id:12,peer:'Atelier',title:'Cuisine'});
  savedButton(w,'Rechercher dans cet échange','#view').click();
  for(const term of ['ancien','résultat']){
   input(w,'#dialog [name=message_search]',term);submit(w,'#dialog form');await tick();
  }
  finish({items:[row('Réponse dépassée')],next_before_id:null});await tick();
  savedButton(w,'Résultats plus anciens','#dialog').click();await tick();
  assert.equal(d.querySelectorAll('.message-search-results article').length,1);
  savedButton(w,'Réessayer la recherche','#dialog').click();await tick();
  const results=d.querySelector('.message-search-results');
  assert.equal(results.children.length,2);assert.equal(results.querySelector('b'),null);
  assert.doesNotMatch(results.textContent,/dépassée/);
  assert.deepEqual(Array.from(results.querySelectorAll('mark'),m=>m.textContent),['résultat','résultat']);
  const picker=d.querySelector('#dialog select');
  picker.value='2';picker.dispatchEvent(new w.Event('change'));
  assert.equal(d.activeElement,results.children[1]);
  results.children[1].querySelector('button').click();
  assert.equal(d.activeElement,picker);
  input(w,'#dialog [name=message_search]','nouveau');
  assert.equal(results.children.length,0);
  assert.equal(picker.options.length,1);
  savedButton(w,'Effacer la recherche','#dialog').click();
  assert.equal(d.activeElement.name,'message_search');
  assert.equal(d.activeElement.value,'');
 }finally{x.close()}
});

test('professional favorites filter authorized data only and preserve a zero budget',async()=>{
 const items=[
  {available:true,project:{...favoriteProject,title:'Réfection',town:'Saint-Orens',budget_min:0}},
  {available:true,project:{...favoriteProject,id:29,timing:'urgent',own_application:{id:5,status:'pending'}}},
  {available:false,project_id:30,project:{title:'Masqué'}}];
 const x=await boot({'/api/session':savedProSession,'/api/project-favorites':{items,limit:50}});
 try{
  await x.w.go('favorites');
  const d=x.w.document,mode=d.querySelector('[name=favorite_filter]');
  const visible=()=>Array.from(d.querySelectorAll('#view .project-row:not([hidden])'),r=>r.id);
  for(const [key,id] of Object.entries({new:28,budget:28,urgent:29,applied:29,unavailable:30})){
   mode.value=key;mode.dispatchEvent(new x.w.Event('change'));
   assert.deepEqual(visible(),['listed-project-'+id]);
  }
  input(x.w,'[name=favorite_query]','masque');
  assert.deepEqual(visible(),[]);
  savedButton(x.w,'Effacer les filtres','#view').click();
  input(x.w,'[name=favorite_query]','saint orens refection');
  assert.deepEqual(visible(),['listed-project-28']);
  assert.doesNotMatch(d.querySelector('.project-list').textContent,/Masqué/);
 }finally{x.close()}
});

test('account overview avoids the bulk export and erases the one-time value on close',async()=>{
 const x=await boot({
  '/api/account/overview':{user:{name:'Test',email:'test@account.example',role:'requester'},
   counts:{projects:4,applications:0,messages:2},sessions:{active_sessions:1,recovery_available:true,password_change_available:true},activity:[]},
  'POST /api/account/recovery':{ok:true,code:'temporary-fixture-code-only',expires:1900000000}
 });
 try{
  const w=x.w,d=w.document;
  await w.go('personal-data');
  assert.match(d.querySelector('#view').textContent,/Projets personnels : 4/);
  assert.ok(!x.calls.some(c=>c.url==='/api/account/export'));
  savedButton(w,'Créer un code de secours','#view').click();
  input(w,'#dialog input','fictitious-test-password');
  submit(w,'#dialog form');await tick();
  const code=d.querySelector('#dialog input[readonly]');
  assert.equal(code.value,'temporary-fixture-code-only');
  d.querySelector('#dialog').close();
  assert.equal(code.value,'');
  assert.ok(!d.querySelector('#dialog input[readonly]'));
  assert.ok(savedButton(w,'Révoquer le code','#view'));
 }finally{x.close()}
});

test('recovery requires matching passwords and sends only the code and replacement',async()=>{
 const x=await boot({'/api/session':{status:401,data:{detail:'Session fermée'}},'POST /api/v4/account/reset':{ok:true}});
 try{
  const w=x.w,d=w.document;
  d.querySelector('#reset-open').click();
  const [code,next,confirm]=d.querySelectorAll('#dialog input');
  code.value='  test-only-token-123456789  ';next.value='new-test-password';confirm.value='other-test-password';
  submit(w,'#dialog form');await tick();
  assert.ok(!x.calls.some(c=>c.url==='/api/v4/account/reset'));
  confirm.value=next.value;submit(w,'#dialog form');await tick();
  const sent=x.calls.filter(c=>c.url==='/api/v4/account/reset');
  assert.equal(sent.length,1);
  assert.deepEqual(sent[0].body,{token:'test-only-token-123456789',password:'new-test-password'});
  assert.equal(d.querySelector('#dialog').open,false);
  assert.equal(code.value,'');assert.equal(next.value,'');
 }finally{x.close()}
});

test('notification defaults apply on entry and change only when saved',async()=>{
 const x=await boot({
  '/api/session':{id:1,name:'Test',role:'requester',csrf:'test',notification_view:{topic:'messages',unread_only:true}},
  '/api/notifications?unread_only=true&topic=messages':{unread:2,topic_unread:0,items:[]},
  '/api/notifications?unread_only=true&topic=account':{unread:2,topic_unread:0,items:[]},
  'PUT /api/account/notification-view':({body})=>body
 });
 try{
  const w=x.w,d=w.document;
  await w.go('notifications');
  const select=d.querySelector('[name=notification_topic]');
  assert.equal(select.value,'messages');
  assert.equal(d.querySelector('[name=notification_filter]').value,'unread');
  select.value='account';select.dispatchEvent(new w.Event('change'));await tick();
  assert.ok(!x.calls.some(c=>c.method==='PUT'));
  savedButton(w,'Mémoriser cette vue','#view').click();await tick();
  assert.deepEqual(x.calls.find(c=>c.method==='PUT').body,{topic:'account',unread_only:true});
 }finally{x.close()}
});

test('session management offers only remote sessions and asks before revoking one',async()=>{
 const devices=[{current:true,family:'Mac',expires:1900000000},{current:false,family:'Android',expires:1900000050,reference:'a'.repeat(32)}];
 const url='/api/account/sessions/'+devices[1].reference+'/revoke';
 const x=await boot({
  '/api/account/overview':{user:{name:'Test',email:'test@account.example',role:'professional'},counts:{projects:0,applications:0,messages:0},sessions:{active_sessions:2,devices},activity:[]},
  ['POST '+url]:{ok:true}
 });
 try{
  const w=x.w,d=w.document;
  await w.go('personal-data');
  const actions=[...d.querySelectorAll('#view button')].filter(b=>b.textContent==='Déconnecter cette session');
  assert.equal(actions.length,1);actions[0].click();
  assert.match(d.querySelector('#dialog').textContent,/Android/);
  assert.ok(!x.calls.some(c=>c.url===url));
  savedButton(w,'Confirmer','#dialog').click();await tick();
  assert.equal(x.calls.filter(c=>c.url===url).length,1);
 }finally{x.close()}
});

test('registry lookup requires a saved declaration and explicit confirmation',async()=>{
 const check='/api/trade-declaration/check';
 const declaration={siret:'12345678200010',insurance_until:'2020-01-01',insurance_state:'expired'};
 const x=await boot({'/api/session':savedProSession,['POST '+check]:{declaration:{...declaration,checked:1700000000,result:'active'}}});
 try{
  const w=x.w,d=w.document;
  w.declarationPanel(d.querySelector('#view'),declaration);
  const scope='#trade-declaration',control=()=>savedButton(w,'Consulter le registre public',scope);
  assert.match(d.querySelector(scope).textContent,/Échéance dépassée/);
  input(w,scope+' input[name=siret]','12345678200028');
  assert.equal(control().disabled,true);
  input(w,scope+' input[name=siret]',declaration.siret);
  control().click();
  assert.ok(!x.calls.some(c=>c.url===check));
  savedButton(w,'Confirmer','#dialog').click();await tick();
  assert.deepEqual(x.calls.find(c=>c.url===check).body,{siret:declaration.siret,consent:true});
  assert.match(d.querySelector(scope).textContent,/Établissement actif dans le registre/);
  assert.equal(d.querySelector('#dialog').open,false);
 }finally{x.close()}
});

test('admin can distinguish insurance alerts from pending corrections without changing rights',async()=>{
 const x=await boot();
 try{
  const w=x.w,d=w.document;
  const profile={trade:'plomberie',town:'Toulouse',approved:true,subscription_active:true};
  const queue=w.betaAdminQueue([
   {...profile,id:1,name:'Atelier A',declaration:{insurance_state:'expired',siret:'12345678200010'}},
   {...profile,id:2,name:'Atelier B',declaration:{insurance_state:'declared',siret:'12345678200028',correction:'siret'}}]);
  d.querySelector('#view').append(queue);
  savedButton(w,'Échéances proches ou dépassées','.beta-admin-filters').click();
  assert.match(queue.querySelector('.beta-admin-profile-list').textContent,/Atelier A/);
  assert.doesNotMatch(queue.querySelector('.beta-admin-profile-list').textContent,/Atelier B/);
  savedButton(w,'Corrections demandées','.beta-admin-filters').click();
  assert.match(queue.querySelector('.beta-admin-profile-list').textContent,/Atelier B/);
  assert.ok(!x.calls.some(c=>c.method==='POST'));
 }finally{x.close()}
});

test('team access keeps the panel open and clears missions on pause',async()=>{
 let paused=false;
 const x=await boot({'/api/session':savedProSession,'/api/enterprise':enterpriseEffectsData,
  '/api/team':()=>({grants:[{linked_id:8,member:'Salarié',confirmed:1,version:'current',paused}],
   assignments:[{id:13,alias:'Profil',label:'Atelier',confirmed:1,available:1,paused,jobs:paused?[]:[{title:'Salle de bain',town:'Lyon',status:'pending'}]}]}),
  'POST /api/team/8':()=>{paused=true;return {ok:true}}
 });
 try{
  await x.w.go('enterprise',{focusTeam:true});await tick();
  const panel=x.w.document.querySelector('#team-access');
  assert.ok(panel.open);
  assert.match(panel.textContent,/Salle de bain/);
  savedButton(x.w,'Suspendre la lecture','#team-access').click();
  savedButton(x.w,'Confirmer','#dialog').click();await tick();
  assert.deepEqual(x.calls.find(c=>c.url==='/api/team/8').body,{operation:'pause',version:'current'});
  assert.ok(panel.open);
  assert.doesNotMatch(panel.textContent,/Salle de bain/);
  assert.ok(savedButton(x.w,'Rétablir la lecture','#team-access'));
 }finally{x.close()}
});

test('subscription prompts for confirmation and sends only the operation and current revision',async()=>{
 let pending=false;
 const x=await boot({'/api/session':savedProSession,
  '/api/subscription':()=>({state:pending?'pending':'inactive',selected:0,revision:pending?9:8,pricing:{plan:'individual',monthly_ht:29},history:[]}),
  'POST /api/subscription':()=>{pending=true;return {ok:true}}
 });
 try{
  await x.w.go('subscription');
  const view=x.w.document.querySelector('#view');
  assert.match(view.textContent,/29 € HT/);
  savedButton(x.w,'Demander l’accès de test','#view').click();
  assert.equal(pending,false);
  savedButton(x.w,'Confirmer','#dialog').click();await tick();
  assert.deepEqual(x.calls.find(c=>c.method==='POST'&&c.url==='/api/subscription').body,{operation:'request',revision:8});
  assert.ok(savedButton(x.w,'Retirer ma demande','#view'));
 }finally{x.close()}
});

test('admin queue displays disabled test catalogue and targets the requested profile',async()=>{
 const x=await boot({'/api/session':{id:99,name:'Admin',role:'admin',csrf:'admin-token'},
  '/api/admin/metrics':{counts:{}},'/api/admin/queue':{items:[]},'/api/admin/audit':{items:[]},
  '/api/admin/subscriptions':{total:1,items:[{owner_id:15,name:'Pro test',revision:3,created_at:'2026-12-15T12:00:00Z',plan:'enterprise',quantity:2,monthly_ht:50}],catalog_configured:false},
  'POST /api/admin/subscriptions/15':{ok:true}
 });
 try{
  await x.w.go('subscriptions');
  assert.match(x.w.document.querySelector('#view').textContent,/Contrôle indisponible/);
  savedButton(x.w,'Activer les conversations','#view').click();
  savedButton(x.w,'Confirmer','#dialog').click();await tick();
  assert.deepEqual(x.calls.find(c=>c.url==='/api/admin/subscriptions/15').body,{operation:'approve',revision:3});
  assert.ok(!x.calls.some(c=>c.url.includes('/catalog/check')));
 }finally{x.close()}
});

test('support clarification uses the current revision and keeps the original ticket',async()=>{
 const ticket={id:41,category:'project',subject:'Chantier de test',body:'Quelle commune choisir ?',created_at:'2026-12-15T12:00:00Z',status:'open'};
 const page={items:[ticket],categories:{project:'Un projet'},tracking:{41:{revision:1,latest:'question',updated_at:ticket.created_at}},overview:{total:1,waiting:1,action:0,reopened:0}};
 const x=await boot({'/api/v4/support':page,'/api/v4/support/41/history':{items:[{revision:1,kind:'question',message:'Quelle est votre commune ?',created_at:ticket.created_at}]},
  'POST /api/v4/support/41/follow-up':{ok:true},'/api/v4/support?ticket_id=41':{...page,tracking:{41:{revision:2,latest:'reply',updated_at:ticket.created_at}}}});
 try{
  const w=x.w,d=w.document;await w.go('support');
  savedButton(w,'Répondre au support','#view').click();await tick();
  assert.match(d.querySelector('#dialog').textContent,/Quelle est votre commune/);
  input(w,'#dialog textarea','Le projet est à Toulouse.');submit(w,'#dialog form');await tick();
  assert.deepEqual(x.calls.find(c=>c.url==='/api/v4/support/41/follow-up').body,{revision:1,message:'Le projet est à Toulouse.'});
  assert.equal(d.querySelector('[name=ticket_id]').value,'41');
  assert.equal(savedButton(w,'Répondre au support','#view'),undefined);
 }finally{x.close()}
});

test('support thread prevents a stale response after another decision',async()=>{
 const ticket={id:17,subject:'Question exemple',body:'Un détail supplémentaire',category:'other',created_at:'2026-12-15',status:'resolved',response:'Réponse du support.'};
 const x=await boot({'/api/v4/support':{items:[ticket],tracking:{17:{revision:1,latest:'answer',updated_at:ticket.created_at}},categories:{other:'Autre demande'}},
  '/api/v4/support/17/history':{items:[{kind:'reopen',revision:2,message:'Nouveau détail',created_at:ticket.created_at}]}});
 try{
  await x.w.go('support');
  savedButton(x.w,'Demander un réexamen','#view').click();await tick();
  assert.equal(savedButton(x.w,'Envoyer au support','#dialog').disabled,true);
  assert.ok(savedButton(x.w,'Actualiser le dossier','#dialog'));
 }finally{x.close()}
});

test('insurance upload requires fictional data and display consent starts off',async()=>{
 const x=await boot({'/api/session':savedProSession,'/api/insurance':{eligible:true,proof:null,declaration:{siret:'12345678200010',insurance_until:'2099-12-31',revision:'a'.repeat(32)}}});
 try{
  await x.w.proofDialog();
  const inputs=x.w.document.querySelectorAll('#dialog input[type=checkbox]');
  assert.equal(inputs.length,2);
  assert.equal(inputs[0].required,true);
  assert.equal(inputs[1].required,false);
  assert.equal(inputs[1].checked,false);
  assert.equal(x.w.sampleMention({}),null);
  assert.match(x.w.sampleMention({sample_reviewed_at:'2026-12-16T11:00:00Z'}).textContent,/Aucune couverture réelle vérifiée/);
 }finally{x.close()}
});

test('private favorites compare only bookmarked candidates without a review notification',async()=>{
 const x=await boot();
 try{
  const w=x.w,d=w.document,holder=d.createElement('section');d.body.append(holder);
  const items=[1,2,3].map(id=>({id,professional_name:'Atelier '+id,status:'pending',trade:'plomberie',town:'Toulouse',tracking_revision:1,saved:id<3}));
  w.renderCandidateCards(holder,items,null,false,true,'Cuisine');
  [...holder.querySelectorAll('button')].find(b=>b.textContent==='Comparer mes favoris').click();await tick();
  assert.equal(d.querySelectorAll('#dialog .comparison-card').length,2);
  assert.doesNotMatch(d.querySelector('#dialog').textContent,/Atelier 3/);
  assert.equal(x.calls.filter(c=>c.url.endsWith('/tracking')).length,0);
 }finally{x.close()}
});
test('review notification expands the right timeline and supports the reviewed filter',async()=>{
 const items=[1,2].map(id=>({id,status:'pending',title:'Cuisine '+id,trade:'plomberie',town:'Lyon',project_status:'open',submitted_at:'2026-12-10',reviewed_at:id===1?'2026-12-11':null}));
 const x=await boot({'/api/session':savedProSession,'/api/my-applications':{items}});
 try{
  const w=x.w,d=w.document;
  await w.go('applications',{applicationId:1,fromNotice:true});
  assert.equal(d.querySelector('#application-1 details.application-history').open,true);
  const filter=d.querySelector('[name=application_status]');
  filter.value='reviewed';filter.dispatchEvent(new w.Event('change'));
  assert.ok(d.querySelector('#application-1'));assert.equal(d.querySelector('#application-2'),null);
 }finally{x.close()}
});

test('pro can choose an empty service town and switch a private search alert on and off',async()=>{
 let alerts={};
 const x=await boot({'/api/session':savedProSession,'/api/projects':{items:[],search_scope:'ready',service_towns:['Balma']},
  '/api/saved-searches':()=>({items:[{id:7,label:'Balma',criteria:{town:'Balma',sort:'best_fit'}}],alerts}),
  'POST /api/saved-searches/7/alert':c=>{
   alerts=c.body.operation==='enable'?{'7':'current'}:{};
   return {ok:true};
  }});
 try{
  const d=x.w.document;
  assert.ok(d.querySelector('.project-search [name=town] option[value=Balma]'));
  assert.ok(d.querySelector('.project-search [name=sort] option[value=best_fit]'));
  chooseSaved(x.w,7);
  savedButton(x.w,'Activer l’alerte').click();await tick();await tick();
  savedButton(x.w,'Désactiver l’alerte').click();await tick();await tick();
  const posts=x.calls.filter(c=>c.method==='POST'&&['enable','disable'].includes(c.body?.operation));
  assert.equal(posts.length,2);
  assert.equal(posts[0].body.operation,'enable');assert.equal(posts[1].body.revision,'current');
  assert.ok(savedButton(x.w,'Activer l’alerte'));
 }finally{x.close()}
});

test('radius is numeric in private saved searches and can be dropped independently',async()=>{
 const x=await boot({'/api/session':savedProSession,
  '/api/projects':{items:[],search_scope:'ready',distance_origin:{town:'Toulouse',insee:'31555'}},
  '/api/projects?radius_km=25&sort=nearest':{items:[],unknown_distance:1},
  '/api/projects?sort=nearest':{items:[]},
  'POST /api/saved-searches':c=>({id:9,...c.body})});
 try{
  const w=x.w,d=w.document;
  d.querySelector('.project-search [name=radius_km]').value='25';
  d.querySelector('.project-search [name=sort]').value='nearest';
  submit(w,'.project-search');await tick();
  assert.match(d.querySelector('#view').textContent,/distance est inconnue/);
  input(w,'.saved-searches [name=label]','Mes environs');submit(w,'.saved-searches form');await tick();
  assert.equal(x.calls.find(c=>c.method==='POST').body.criteria.radius_km,25);
  [...d.querySelectorAll('button')].find(b=>b.textContent==='Retirer seulement le rayon').click();await tick();
  assert.ok(x.calls.some(c=>c.url==='/api/projects?sort=nearest'));
 }finally{x.close()}
});

test('confirmation uses only the declared town and five digits and supports removal',async()=>{
 let insee=null;
 const x=await boot({'/api/session':savedProSession,
  '/api/projects':()=>({items:[],search_scope:'ready',distance_origin:{town:'Toulouse',insee}}),
  'POST /api/commune-centres/0':()=>{insee='31555';return {ok:true,insee}},
  'DELETE /api/commune-centres/0':()=>{insee=null;return {ok:true}}});
 try{
  const w=x.w,d=w.document;
  input(w,'.commune-control input','31000');submit(w,'.commune-control form');await tick();await tick();
  const post=x.calls.find(c=>c.method==='POST');
  assert.deepEqual(post.body,{town:'Toulouse',postal:'31000'});
  assert.match(d.querySelector('.commune-control summary').textContent,/31555/);
  [...d.querySelectorAll('.commune-control button')].find(b=>b.textContent==='Retirer la confirmation').click();await tick();await tick();
  assert.equal(insee,null);
  assert.ok(x.calls.some(c=>c.method==='DELETE'&&c.url==='/api/commune-centres/0'));
 }finally{x.close()}
});

test('foreground counter is opt-in and stops without changing inbox preferences',async()=>{
 const settings={topics:['projects','account'],revision:'',start:null,end:null};
 const x=await boot({'/api/notifications':{items:[],unread:2,signal_settings:settings},
  '/api/notification-signal':{owner:1,settings,unread:2,latest:7,fresh:false,muted:false},
  'PUT /api/account/notification-signal':c=>({...c.body,revision:'updated'})},
  w=>Object.defineProperty(w.document,'hidden',{value:false}),'http://localhost:8765/#notifications');
 try{
  const w=x.w,d=w.document;
  const control=label=>[...d.querySelectorAll('.signal-actions button')].find(b=>b.textContent===label);
  assert.ok(d.querySelector('#signal-shortcut').hidden);
  assert.equal(x.calls.filter(c=>c.url==='/api/notification-signal').length,0);
  control('Activer le compteur').click();await tick();
  assert.match(d.querySelector('#signal-shortcut').textContent,/2 notifications/);
  control('Arrêter le suivi').click();assert.ok(d.querySelector('#signal-shortcut').hidden);
  d.querySelector('.signal-settings form > label input').click();
  submit(w,'.signal-settings form');await tick();
  const write=x.calls.find(c=>c.method==='PUT');
  assert.equal(write.body.start,'22:00');assert.equal(write.body.end,'08:00');
  assert.equal(write.url,'/api/account/notification-signal');
  assert.equal(write.headers['x-ucp-csrf'],'test-token');
 }finally{x.close()}
});

test('refusing browser alerts does not start polling or remove the internal inbox',async()=>{
 const x=await boot({'/api/notifications':{items:[],unread:0,signal_settings:{topics:[],revision:'',start:null,end:null}}},
  w=>{
   Object.defineProperty(w,'isSecureContext',{value:true});
   Object.defineProperty(w.navigator,'serviceWorker',{value:{}});
   w.Notification={permission:'default',requestPermission:async()=> 'denied'};
  },'http://localhost:8765/#notifications');
 try{
  const d=x.w.document;
  d.querySelector('.signal-actions .primary').click();await tick();
  assert.match(d.querySelector('.signal-settings:not(.push-settings)').textContent,/Autorisation non accordée/);
  assert.ok(d.querySelector('[name=notification_topic]'));
  assert.ok(!x.calls.some(c=>c.url.startsWith('/api/notification-signal')));
 }finally{x.close()}
});

test('worker always displays generic text and opens only the private inbox',async()=>{
 const handlers={},shown=[],opened=[];
 const self={addEventListener:(k,fn)=>handlers[k]=fn,registration:{showNotification:(title,body)=>shown.push({title,body})},clients:{openWindow:path=>opened.push(path)}};
 require('node:vm').runInNewContext(fs.readFileSync(path.join(root,'ucp-sw.js'),'utf8'),{self});
 const waitUntil=()=>{};
 handlers.push({data:{message:'confidentiel'},waitUntil});
 assert.equal(shown.length,1);assert.ok(!JSON.stringify(shown).includes('confidentiel'));
 handlers.notificationclick({notification:{...shown[0].body,close(){}},waitUntil});
 assert.deepEqual(opened,['/#notifications']);
});

test('background delivery is disabled until requested and supports local opt-out',async()=>{
 const pub='BA'+'A'.repeat(85),state={public_key:pub,enabled:false,devices:0};
 let subscribed=0,removed=0;
 const sub={endpoint:'https://fcm.googleapis.com/fcm/send/fictional-device-00001',unsubscribe:async()=>removed++};
 const x=await boot({'/api/notifications':{items:[],unread:0},
  '/api/account/push-device':state,
  'PUT /api/account/push-device':{...state,devices:1,enabled:true},
  'DELETE /api/account/push-device':state},w=>{
   Object.defineProperty(w,'isSecureContext',{value:true});
   w.PushManager=class {};w.Notification={permission:'granted'};
   const pushManager={getSubscription:async()=>subscribed?sub:null,subscribe:async()=>{subscribed++;return sub}};
   Object.defineProperty(w.navigator,'serviceWorker',{value:{getRegistration:async()=>({active:true,pushManager})}});
  },'http://localhost:8765/#notifications');
 try{
  const d=x.w.document,box=d.querySelector('.push-settings');
  assert.equal(subscribed,0);box.open=true;await tick();await tick();
  assert.equal(subscribed,0);
  box.querySelector('.primary').click();await tick();await tick();
  assert.equal(subscribed,1);
  assert.equal(x.calls.find(c=>c.method==='PUT').body.endpoint,sub.endpoint);
  [...box.querySelectorAll('button')].find(b=>b.textContent==='Désactiver ici').click();await tick();await tick();
  assert.equal(removed,1);
 }finally{x.close()}
});

test('digest preview respects topic choices and disappears when filters change',async()=>{
 const x=await boot({'/api/notifications':{items:[],unread:2},
  'POST /api/notifications/digest':{subject:'2 notifications non lues',body:'Messagerie — 2',recipient:'prive@ucp.invalid',groups:[{label:'Messagerie',topic:'messages',count:2}],eml:'Subject: UCP'}},
  null,'http://localhost:8765/#notifications');
 try{
  const w=x.w,d=w.document;
  const checks=d.querySelectorAll('.mail-digest input');
  for(const item of checks)item.checked=item.parentElement.textContent.includes('Messagerie');
  submit(w,'.mail-digest form');await tick();
  const post=x.calls.find(c=>c.method==='POST');
  assert.equal(post.body.topics.join(','),'messages');
  assert.equal(post.body.period,'week');
  assert.match(d.querySelector('.digest-result').textContent,/Messagerie — 2/);
  d.querySelector('[name=digest_period]').dispatchEvent(new w.Event('change',{bubbles:true}));
  assert.equal(d.querySelector('.digest-result').textContent,'');
  assert.equal(x.calls.filter(c=>c.method==='POST').length,1);
 }finally{x.close()}
});

test('beta guide restores device results and opens a prefilled private report',async()=>{
 const x=await boot({'/api/beta/trials':{items:[{step:1,device:'android',state:'blocked',revision:2}]}});
 try{
  const d=x.w.document;d.querySelector('#beta-help').click();
  const select=d.querySelector('[name=trial_device]');
  select.value='android';select.dispatchEvent(new x.w.Event('change'));await tick();
  assert.equal(d.querySelector('[name=trial_0]').value,'blocked');
  d.querySelector('.trial-step button').click();
  assert.match(d.querySelector('.beta-feedback-form [name=subject]').value,/Android/);
  assert.ok(!x.calls.some(c=>c.method==='POST'));
 }finally{x.close()}
});

test('device checks require explicit reporting and preserve the revision when retesting',async()=>{
 const x=await boot({'/api/beta/checks':{items:[]},
  'PUT /api/beta/checks':c=>({items:[{...c.body,revision:'saved',updated_at:'2026-12-17T09:00:00Z',build:'test'}]})});
 try{
  const w=x.w,d=w.document;
  d.querySelector('#beta-help').click();
  [...d.querySelectorAll('.trial-progress button')].find(b=>b.textContent==='Mes essais sur appareil').click();await tick();
  const box=d.querySelector('.check-sheet');
  assert.ok(box);
  assert.equal(x.calls.filter(c=>c.method==='PUT').length,0);
  for(const [k,v] of Object.entries({scenario:'keyboard',browser:'chrome',version:'130',width:'390',device:'computer',state:'blocked'}))
   input(w,'.check-sheet [name='+k+']',v);
  submit(w,'.check-sheet form');await tick();
  const redo=[...box.querySelectorAll('button')].find(b=>b.textContent==='Refaire cet essai');
  redo.click();
  assert.equal(box.querySelector('[name=state]').value,'');
  input(w,'.check-sheet [name=state]','passed');submit(w,'.check-sheet form');await tick();
  const changes=x.calls.filter(c=>c.method==='PUT');
  assert.equal(changes[1].body.revision,'saved');
  assert.equal(changes[1].body.width,390);
 }finally{x.close()}
});

test('pro search asks for a bounded page and carries its publication cutoff',async()=>{
 const x=await boot({'/api/session':savedProSession,
  '/api/projects':{items:[],search_scope:'ready',pagination:{total:22,page:1,pages:2,first:1,last:20,snapshot_id:31}},
  '/api/projects?sort=newest&page=2&snapshot_id=31':{items:[],search_scope:'ready',pagination:{total:22,page:2,pages:2,first:21,last:22,snapshot_id:31}}});
 try{
  const d=x.w.document;
  assert.equal(x.calls.find(c=>c.url==='/api/projects').headers['X-UCP-Projects'],'page');
  [...d.querySelectorAll('.project-pages button')].find(b=>b.textContent==='Suivante').click();await tick();
  assert.match(d.querySelector('.project-pages').textContent,/Page 2 sur 2/);
  assert.match(d.querySelector('#view').textContent,/21 à 22 sur 22/);
 }finally{x.close()}
});

test('Long inboxes filter all results before drawing pages of twenty',async()=>{
 for(const view of ['applications','conversations']){
  const items=Array.from({length:43},(_,i)=>({id:i+1,application_id:i+1,title:'Plomberie '+(i+1),
   peer:'Alice',status:'accepted',project_status:'selected',conversation_state:'available',
   town:'Toulouse',trade:'plomberie',subscription_active:1}));
  const x=await boot({'/api/session':{id:2,name:'Artisan',role:'professional',csrf:'pro-token'},
   '/api/my-applications':{items},'/api/conversations':{items}},null,'http://localhost:8765/professionnel#'+view);
  try{
   const d=x.w.document,apps=view==='applications';
   const rows=()=>d.querySelectorAll(apps?'[id^="application-"].panel':'.conversation-choice');
   const search=apps?'input[name="application_search"]':'.conversation-search-label input';
   const next=()=>d.querySelector('nav[aria-label^="Pages des"] button:last-child').click();
   assert.equal(rows().length,20);
   next();next();
   assert.equal(rows().length,3);
   input(x.w,search,'plomberie 12');
   assert.equal(rows().length,1);
   assert.match(rows()[0].textContent,/Plomberie 12/);
   input(x.w,search,'');
   assert.equal(rows().length,20);
   assert.match(rows()[0].textContent,/Plomberie 1(?:\D|$)/);
   assert.equal(x.calls.filter(c=>c.url.includes('/messages')).length,0);
  }finally{x.w.close()}
 }
});

test('Home uses complete counts, previews three threads and leaves history private until opened',async()=>{
 for(const role of ['requester','professional']){
  const pro=role==='professional';
  const items=[44,43,42,1].map(id=>({application_id:id,subscription_active:id===43?0:1,title:'Mission '+id,peer:'Camille'}));
  const x=await boot({'/api/session':{id:2,name:'Alex',role,csrf:'test'},
   '/api/my-applications':{items:[],pending_count:90,accepted_count:104,reviewed_count:32,blocked_count:4},
   '/api/my-profile':{profile:{approved:1}},'/api/notifications?unread_only=true':{items:[{id:22,event_type:'new_message',entity_id:1,message:'Message'}],unread:1},
   '/api/conversations':{items,total:104,accessible_count:100},'/api/v4/drafts':{items:[]},
   '/api/conversations/44/messages?limit=40':{items:[]}},null,pro?'http://localhost:8765/professionnel#professional-home':'http://localhost:8765/#requester-home');
  try{
   const d=x.w.document,rows=d.querySelectorAll('.home-thread');
   assert.equal(rows.length,3);
   assert.match(rows[1].textContent,/Échange suspendu/);
   assert.equal(rows[0].parentNode.querySelector('.overview-count').textContent,pro?'100':'104');
   assert.match(d.querySelector('.home-priority').textContent,/Mission 1 · Camille/);
   assert.equal(x.calls.find(c=>c.url==='/api/conversations').headers['X-UCP-Inbox'],'home');
   if(pro)assert.deepEqual([...d.querySelectorAll('.overview-totals dd')].map(e=>e.textContent),['90','104']);
   assert.ok(!x.calls.some(c=>c.url.includes('/messages')));
   rows[0].querySelector('button').click();await tick();
   assert.ok(x.calls.some(c=>c.url==='/api/conversations/44/messages?limit=40'));
   assert.equal(x.calls.filter(c=>c.url==='/api/conversations').at(-1).headers['X-UCP-Inbox'],undefined);
  }finally{x.close()}
 }
});

test('Requester home retrieves the latest draft only on explicit resume',async()=>{
 const fresh={id:41,title:'Titre actualisé',description:'Nouvelle cuisine',town:'Toulouse',version:4,trades:['plomberie'],photos:[],timing:'month'};
 const x=await boot({'/api/v4/drafts':{total:18,items:[{id:41,title:'Titre initial'}]},
  '/api/v4/drafts/41':fresh,'/api/projects':{active_count:35,items:[]},
  '/api/conversations':{items:[]},'/api/notifications?unread_only=true':{unread:0,items:[]}},null,'http://localhost:8765/particulier');
 try{
  const d=x.w.document;
  assert.equal(x.calls.find(c=>c.url==='/api/v4/drafts').headers['X-UCP-Drafts'],'home');
  assert.equal(x.calls.find(c=>c.url==='/api/projects').headers['X-UCP-Projects'],'requester-home');
  assert.equal(x.calls.filter(c=>c.url==='/api/v4/drafts/41').length,0);
  assert.deepEqual([...d.querySelectorAll('.requester-overview .overview-count')].slice(0,2).map(n=>n.textContent),['35','18']);
  d.querySelector('.home-priority .primary').click();await tick();
  assert.equal(d.querySelector('.wizard [name=title]').value,fresh.title);
  assert.equal(x.calls.filter(c=>c.url==='/api/v4/drafts/41').length,1);
  assert.ok(x.calls.every(c=>c.method==='GET'));
 }finally{x.close()}
});

test('skip navigation preserves the current draft and closes the mobile menu without dispatching a route',async()=>{
 const x=await boot();
 try{
  const {w,calls}=x,d=w.document;
  w.startWizard();
  input(w,'.wizard [name=title]','Cuisine en cours');
  const hash=w.location.hash,n=calls.length;
  const toggle=d.querySelector('#navigation-toggle');
  toggle.click();
  const skip=d.querySelector('.skip');
  skip.focus();skip.click();await tick();
  assert.equal(w.location.hash,hash);
  assert.equal(calls.length,n);
  assert.equal(d.querySelector('.wizard [name=title]').value,'Cuisine en cours');
  assert.equal(toggle.getAttribute('aria-expanded'),'false');
  assert.equal(d.activeElement,d.querySelector('#view h2')||d.querySelector('#view h3')||d.querySelector('#main'));
  toggle.click();d.querySelector('#tabs button').focus();
  assert.equal(toggle.getAttribute('aria-expanded'),'true');
  skip.focus();
  assert.equal(toggle.getAttribute('aria-expanded'),'false');
 }finally{x.close()}
});

test('conversation shortcuts restore focus without reloading or sending the draft',async()=>{
 const x=await boot({'/api/conversations':{items:[{application_id:7,title:'Cuisine',peer:'Camille',subscription_active:1}]},
  '/api/conversations/7/messages?limit=40':{items:[]}},null,'http://localhost:8765/particulier#conversations');
 try{
  const w=x.w,d=w.document,choice=d.querySelector('.conversation-choice');
  choice.click();await tick();
  const calls=x.calls.length,field=d.querySelector('.chat-compose textarea');
  savedButton(w,'Écrire un message','.thread-shortcuts').click();
  assert.equal(d.activeElement,field);
  input(w,'.chat-compose textarea','Mon texte en cours');
  savedButton(w,'Retour aux échanges','.chat-help-actions').click();
  assert.equal(d.activeElement,choice);
  choice.click();
  assert.equal(d.activeElement,d.querySelector('.chat h3'));
  assert.equal(d.querySelector('.chat-compose textarea'),field);
  input(w,'.conversation-search-label input','Autre projet');
  savedButton(w,'Retour aux échanges','.thread-shortcuts').click();
  assert.equal(d.activeElement,d.querySelector('.conversation-search-label input'));
  assert.equal(field.value,'Mon texte en cours');
  assert.equal(x.calls.length,calls);
 }finally{x.close()}
});

for(const history of [false,true]){
 test('a confirmed send during '+(history?'history pagination':'polling')+' refreshes once from the latest cursor',async()=>{
  const path='/api/conversations/12/messages',page=path+'?limit=40';
  const msg=id=>({id,sender_id:id===23?1:2,body:'Message '+id,created_at:'2026-12-29T10:00:00Z'});
  let release,poll;
  const delayed=new Promise(resolve=>{release=resolve});
  const waiting=page+(history?'&before_id=21':'&after_id=21');
  const next=page+(history?'&after_id=21':'&after_id=22');
  const x=await boot({
   [page]:{items:[msg(21)],next_before_id:21},
   [waiting]:()=>delayed,
   [next]:{items:history?[msg(22),msg(23)]:[msg(23)]},
   ['POST '+path]:{id:23,ok:true}
  },w=>{
   Object.defineProperty(w.document,'hidden',{value:false});
   w.setInterval=fn=>{poll=fn;return 1};w.clearInterval=()=>{};
  });
  try{
   const w=x.w,d=w.document,holder=d.createElement('section');
   d.body.append(holder);
   await w.openChat(holder,{application_id:12,peer:'Atelier',title:'Cuisine'});
   if(history)savedButton(w,'Afficher les messages précédents','body > section').click();
   else poll();
   await tick();
   assert.equal(x.calls.filter(c=>c.url===waiting).length,1);
   input(w,'body > section .chat-compose textarea','Message 23');
   submit(w,'body > section .chat-compose');await tick();
   assert.match(holder.querySelector('.chat-send-status').textContent,/confirmé/);
   assert.equal(x.calls.filter(c=>c.url===next).length,0);
   input(w,'body > section .chat-compose textarea','Mon prochain message');
   release({items:[msg(history?20:22)]});await tick();await tick();
   assert.equal(x.calls.filter(c=>c.url===next).length,1);
   assert.equal(x.calls.filter(c=>c.method==='POST'&&c.url===path).length,1);
   assert.equal(holder.querySelector('textarea').value,'Mon prochain message');
   assert.deepEqual([...holder.querySelectorAll('.bubble .case-text')].map(n=>n.textContent),
    (history?[20,21,22,23]:[21,22,23]).map(id=>'Message '+id));
  }finally{x.dom.window.close()}
 });
}

test('personal chat alerts filter the list without acknowledging an open thread and retain late arrivals',async()=>{
 const path='/api/conversations/12', route=path+'/messages?limit=40';
 const x=await boot({
  '/api/conversations':{items:[
   {application_id:12,title:'Cuisine',peer:'Alice',unread_alerts:2},
   {application_id:13,title:'Toiture',peer:'Louis',unread_alerts:0},
   {application_id:14,title:'Bain',peer:'Louise',unread_alerts:1}
  ]},
  [route]:{items:[],alerts:{count:2,through_id:71}},
  ['POST '+path+'/notifications/read?through_id=71']:{count:2,unread:2,alerts:{count:1,through_id:73}},
  ['POST '+path+'/notifications/read?through_id=73']:{count:1,unread:1,alerts:{count:0,through_id:null}}
 },null,'http://localhost:8765/particulier#conversations');
 try{
  const w=x.w,d=w.document,choices=()=>[...d.querySelectorAll('.conversation-choice')];
  assert.equal(choices().length,3);
  assert.match(choices()[0].getAttribute('aria-label'),/2 alertes non lues/);
  const filter=savedButton(w,'Avec alertes non lues','.conversation-list');
  filter.click();
  assert.equal(choices().length,2);
  choices()[0].click();await tick();
  assert.equal(x.calls.filter(c=>c.method==='POST').length,0);
  assert.equal(x.calls.find(c=>c.url===route).headers['X-UCP-Thread-Alerts'],'1');
  input(w,'.chat textarea','À conserver');
  savedButton(w,'Marquer 2 alertes comme lues','.chat').click();await tick();
  assert.match(choices()[0].textContent,/1 alerte non lue/);
  assert.match(d.querySelector('.chat').textContent,/nouvelles alertes/);
  savedButton(w,'Marquer 1 alerte comme lue','.chat').click();await tick();
  assert.equal(choices().length,1);assert.match(choices()[0].textContent,/Bain/);
  assert.equal(d.querySelector('.chat textarea').value,'À conserver');
  filter.click();assert.equal(choices().length,3);
  assert.equal(choices()[0].getAttribute('aria-pressed'),'true');
  assert.equal(x.calls.filter(c=>c.method==='POST').length,2);
 }finally{x.close()}
});

test('conversation list refresh preserves draft and search, pauses when hidden and closes a removed thread',async()=>{
 let listPoll,hidden=false,round=0,stopped=false;
 const alice={application_id:12,title:'Cuisine',peer:'Alice',subscription_active:1,unread_alerts:0};
 const louis={application_id:13,title:'Toiture',peer:'Louis',subscription_active:1,unread_alerts:1};
 const x=await boot({
  '/api/conversations':()=>({items:[[alice],[louis,alice],[louis]][Math.min(round++,2)]}),
  '/api/conversations/12/messages?limit=40':{items:[{id:15,body:'Rendez-vous',sender_id:2,created_at:'2026-12-30T10:00:00Z'}]},
  '/api/conversations/12/messages?limit=40&after_id=15':{items:[]}
 },w=>{
  Object.defineProperty(w.document,'hidden',{get:()=>hidden});
  w.setInterval=(fn,ms)=>{if(ms===30000)listPoll=fn;return ms};
  w.clearInterval=id=>{if(id===30000)stopped=true};
 },'http://localhost:8765/particulier#conversations');
 try{
  const w=x.w,d=w.document;
  d.querySelector('.conversation-choice').click();await tick();
  input(w,'.chat textarea','À garder');
  input(w,'.conversation-search-label input','cui');
  hidden=true;await listPoll();assert.equal(round,1);
  hidden=false;d.dispatchEvent(new w.Event('visibilitychange'));await tick();
  assert.equal(round,2);
  assert.equal(d.querySelector('.chat textarea').value,'À garder');
  assert.equal(d.querySelector('.conversation-search-label input').value,'cui');
  assert.equal(d.querySelectorAll('.conversation-choice').length,1);
  input(w,'.conversation-search-label input','');
  assert.equal(d.querySelectorAll('.conversation-choice').length,2);
  assert.match(d.querySelector('.conversation-choice').textContent,/Toiture.*1 alerte/);
  assert.equal(d.querySelector('[aria-pressed=true].conversation-choice').textContent.includes('Cuisine'),true);
  await listPoll();
  assert.equal(d.querySelector('.chat textarea'),null);
  assert.doesNotMatch(d.querySelector('.chat').textContent,/Rendez-vous/);
  assert.equal(x.calls.filter(c=>c.method==='POST').length,0);
  await w.go('projects');
  assert.equal(stopped,true);
  w.dispatchEvent(new w.Event('online'));await tick();
  assert.equal(round,3);
 }finally{x.close()}
});

test('first conversation appears on reconnect and a failed reload retains the list',async()=>{
 let count=0;
 const x=await boot({'/api/conversations':()=>{
   if(++count===1)return {items:[]};
   if(count===3)throw Error('offline');
   return {items:[{application_id:10,title:'Peinture',peer:'Lou'}]};
 }},w=>Object.defineProperty(w.document,'hidden',{value:false}),'http://localhost:8765/particulier#conversations');
 try{
  const w=x.w,d=w.document;
  assert.match(d.querySelector('.conversation-list').textContent,/Pas encore de conversation/);
  w.dispatchEvent(new w.Event('online'));await tick();
  assert.match(d.querySelector('.conversation-choice').textContent,/Peinture/);
  const refresh=savedButton(w,'Actualiser les échanges','.conversation-list');
  refresh.click();await tick();
  assert.equal(refresh.disabled,false);
  assert.match(d.querySelector('.conversation-list').textContent,/Actualisation impossible/);
  assert.match(d.querySelector('.conversation-choice').textContent,/Peinture/);
  refresh.click();await tick();
  assert.match(d.querySelector('.conversation-list').textContent,/Liste des échanges actualisée/);
 }finally{x.close()}
});
