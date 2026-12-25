
const SUPABASE_URL='https://eaapffhepvbfcryayipx.supabase.co';
const SUPABASE_KEY='sb_publishable_TP0UobkURSjVgu5QU7neRA_dfBfVMrN';
const APP_PUBLIC_URL='https://limi-friskis.github.io/friskis-borg-player/';
const KEY='friskis-training-passes';
const AUTH_KEY='friskis-training-auth';
const SETTINGS_KEY='friskis-training-settings';
let auth=JSON.parse(localStorage.getItem(AUTH_KEY)||'null');
let currentProfile=null, profiles=[];
let registries={activities:[],models:[],values:[],descriptions:[],moments:[]};
let registryErrors=[];
let settings=Object.assign({prestart:10,soundPrestart:true,soundBlock:false},JSON.parse(localStorage.getItem(SETTINGS_KEY)||'{}'));

let passes=[], active=null, elapsed=0, running=false, timer=null, online=true;
let liveSession=null;
let anonymousProToken=null;
let autoProEnabled=false;
let preparedPass=null;
let clockBaseMs=0, clockAnchorLocalMs=null;
let musicImportDraft=null;
let liveView=localStorage.getItem('friskis-live-view')||'clean';
let cueKey='', prestartTimer=null;
const SESSION_KEY='friskis-active-session';
const app=document.querySelector('#app');
const brandTitle=document.querySelector('#brandTitle');
const brandSub=document.querySelector('#brandSub');
const homeBtn=document.querySelector('#home');

const sec=t=>{let [m,s]=String(t).split(':').map(Number);return (m||0)*60+(s||0)};
const fmt=s=>`${Math.floor(Math.max(0,s)/60)}:${String(Math.max(0,s)%60).padStart(2,'0')}`;
function color(b){b=+b;if(b<=9)return'#7DD3FC';if(b<=12)return'#2563EB';if(b<=14)return'#22C55E';if(b<=17)return'#FACC15';if(b<=19)return'#EF4444';return'#5B0A0A'}
function total(p){return p.parts.reduce((a,x)=>a+sec(x.time),0)}
function setBrand(title='FRISKIS TRAINING PLAYER',sub='BETA 1.04'){brandTitle.textContent=title;brandSub.innerHTML=sub;brandSub.style.display=sub?'block':'none'}
function setAppBrand(){setBrand('FRISKIS TRAINING PLAYER','BETA 1.04')}
function setHomeButton(show=true){homeBtn.style.display=show?'inline-block':'none'}
function cache(){localStorage.setItem(KEY,JSON.stringify(passes))}
function loadCache(){try{return JSON.parse(localStorage.getItem(KEY)||'[]')}catch{return[]}}

function headers(extra={}) {
  return {
    'apikey': SUPABASE_KEY,
    'Authorization': 'Bearer '+(auth?.access_token||SUPABASE_KEY),
    'Content-Type':'application/json',
    ...extra
  };
}
let refreshSessionPromise=null;
function jwtExpiryMs(token){
  try{
    const payload=JSON.parse(atob(token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));
    return payload.exp?payload.exp*1000:0;
  }catch{return 0}
}
function sessionNeedsRefresh(){
  if(!auth?.access_token||!auth?.refresh_token)return false;
  const exp=jwtExpiryMs(auth.access_token);
  return !!exp && exp-Date.now()<60000;
}
async function refreshAuthSession(){
  if(!auth?.refresh_token)throw new Error('Din session har gått ut. Logga in igen för att fortsätta.');
  if(refreshSessionPromise)return refreshSessionPromise;
  refreshSessionPromise=(async()=>{
    try{
      const fresh=await authFetch('token?grant_type=refresh_token',{method:'POST',body:JSON.stringify({refresh_token:auth.refresh_token})});
      if(!fresh?.access_token)throw new Error('Kunde inte förnya sessionen');
      auth={...auth,...fresh,user:fresh.user||auth.user};
      localStorage.setItem(AUTH_KEY,JSON.stringify(auth));
      return auth;
    }catch(e){
      auth=null;currentProfile=null;profiles=[];localStorage.removeItem(AUTH_KEY);
      throw new Error('Din session har gått ut. Logga in igen för att fortsätta.');
    }finally{
      refreshSessionPromise=null;
    }
  })();
  return refreshSessionPromise;
}
async function api(path,opts={},retry=true) {
  if(auth && sessionNeedsRefresh())await refreshAuthSession();
  const res=await fetch(SUPABASE_URL+'/rest/v1/'+path,{...opts,headers:headers(opts.headers||{})});
  const text=await res.text();
  const expired=res.status===401 || /JWT expired|PGRST303/i.test(text);
  if(!res.ok && expired && retry && auth?.refresh_token){
    await refreshAuthSession();
    return api(path,opts,false);
  }
  if(!res.ok){
    if(expired){
      auth=null;currentProfile=null;profiles=[];localStorage.removeItem(AUTH_KEY);
      throw new Error('Din session har gått ut. Logga in igen för att fortsätta.');
    }
    throw new Error(text||('HTTP '+res.status));
  }
  return text?JSON.parse(text):null;
}
async function authFetch(path,opts={}){
  const res=await fetch(SUPABASE_URL+'/auth/v1/'+path,{...opts,headers:{'apikey':SUPABASE_KEY,'Content-Type':'application/json',...(opts.headers||{})}});
  const data=await res.json().catch(()=>({})); if(!res.ok)throw new Error(data.msg||data.error_description||data.message||'Inloggning misslyckades'); return data;
}
async function markOwnProfileActive(){
  if(!auth?.access_token)return;
  try{
    await api('rpc/mark_own_profile_active',{method:'POST',headers:{'Prefer':'return=minimal'},body:'{}'});
  }catch(e){console.warn('Kunde inte markera profilen som aktiv',e)}
}
async function signIn(){
  const email=document.querySelector('#loginEmail')?.value.trim(), password=document.querySelector('#loginPassword')?.value||'';
  try{
    auth=await authFetch('token?grant_type=password',{method:'POST',body:JSON.stringify({email,password})});
    localStorage.setItem(AUTH_KEY,JSON.stringify(auth));
    await markOwnProfileActive();
    await loadProfiles();
    if(currentProfile && !currentProfile.is_active){
      auth=null;currentProfile=null;profiles=[];localStorage.removeItem(AUTH_KEY);
      alert('Ditt konto är inaktiverat. Kontakta en administratör.');
      login();
      return;
    }
    await loadRegistries();
    await loadPasses();
  } catch(e){alert(e.message)}
}
function signOut(){auth=null;currentProfile=null;profiles=[];localStorage.removeItem(AUTH_KEY);loadPasses()}
async function loadProfiles(){
  if(!auth){currentProfile=null;profiles=[];return []}
  try{
    profiles=await api('profiles?select=user_id,display_name,email,role,is_active,onboarding_complete,last_login_at,created_at&order=display_name.asc')||[];
    currentProfile=profiles.find(p=>p.user_id===auth.user?.id)||null;
    return profiles;
  }catch(e){
    console.warn('Kunde inte ladda användarprofiler',e);currentProfile=null;profiles=[];return [];
  }
}
function roleLabel(role){return ({instructor:'Instruktör',admin:'Admin',super_user:'Super User'})[role]||role||'Instruktör'}
function isSuper(){return currentProfile?.role==='super_user'}
function isAdmin(){return ['admin','super_user'].includes(currentProfile?.role)}
function canEditPass(p){return !!auth && (p?.owner_id===auth.user?.id || isSuper())}
function ownerName(p){const pr=profiles.find(x=>x.user_id===p?.owner_id);return pr?.display_name||((p?.owner_id===auth?.user?.id)?(currentProfile?.display_name||auth?.user?.email):'Okänd ägare')}
function login(){stop();setAppBrand();setHomeButton(true);app.innerHTML=`<div class="loginbox"><h1>Logga in</h1><p class="muted">Publika pass kan köras utan konto. Inloggning krävs för att skapa och redigera.</p><input id="loginEmail" type="email" placeholder="E-post"><input id="loginPassword" type="password" placeholder="Lösenord" onkeydown="if(event.key==='Enter')signIn()"><div class="login-links"><button class="linkbtn" onclick="requestPasswordReset()">Glömt lösenord?</button></div><div class="actions"><button class="primary" onclick="signIn()">LOGGA IN</button><button onclick="list()">AVBRYT</button></div></div>`}

async function requestPasswordReset(){
  const email=(document.querySelector('#loginEmail')?.value||prompt('Ange din e-postadress:')||'').trim();
  if(!email)return;
  try{
    await authFetch('recover?redirect_to='+encodeURIComponent(APP_PUBLIC_URL),{method:'POST',body:JSON.stringify({email})});
    alert('Om adressen finns registrerad skickas en länk för att välja ett nytt lösenord.');
  }catch(e){alert('Kunde inte skicka återställningslänken: '+e.message)}
}

function parseAuthCallback(){
  const raw=(location.hash||'').replace(/^#/,'');
  if(!raw)return null;
  const q=new URLSearchParams(raw);
  const type=q.get('type');
  const access_token=q.get('access_token');
  const refresh_token=q.get('refresh_token');
  if(!access_token || !['invite','recovery','signup'].includes(type))return null;
  return {type,access_token,refresh_token};
}

function showSetPassword(callback){
  stop();setAppBrand();setHomeButton(false);
  const heading=callback.type==='recovery'?'Välj ett nytt lösenord':'Välkommen – välj ditt lösenord';
  app.innerHTML=`<div class="loginbox"><h1>${heading}</h1><p class="muted">Lösenordet ska vara minst 8 tecken.</p><input id="newPassword1" type="password" placeholder="Nytt lösenord"><input id="newPassword2" type="password" placeholder="Upprepa lösenord" onkeydown="if(event.key==='Enter')completePasswordSetup()"><div class="actions"><button class="primary" onclick="completePasswordSetup()">SPARA LÖSENORD</button></div></div>`;
  window.pendingAuthCallback=callback;
}

async function completePasswordSetup(){
  const cb=window.pendingAuthCallback;
  const p1=document.querySelector('#newPassword1')?.value||'',p2=document.querySelector('#newPassword2')?.value||'';
  if(p1.length<8){alert('Välj ett lösenord med minst 8 tecken.');return}
  if(p1!==p2){alert('Lösenorden är inte lika.');return}
  try{
    const res=await fetch(SUPABASE_URL+'/auth/v1/user',{method:'PUT',headers:{'apikey':SUPABASE_KEY,'Authorization':'Bearer '+cb.access_token,'Content-Type':'application/json'},body:JSON.stringify({password:p1})});
    const data=await res.json().catch(()=>({}));
    if(!res.ok)throw new Error(data.msg||data.message||'Kunde inte spara lösenordet');
    auth={access_token:cb.access_token,refresh_token:cb.refresh_token,user:data};
    localStorage.setItem(AUTH_KEY,JSON.stringify(auth));
    history.replaceState(null,'',location.pathname+location.search);
    await markOwnProfileActive();
    await loadProfiles();await loadRegistries();await loadPasses();
    alert('Lösenordet är sparat. Du är nu inloggad.');
  }catch(e){alert(e.message)}
}

async function loadRegistries(){
  registryErrors=[];
  const specs=[
    ['activities','activity_types?select=id,code,name,is_active,sort_order&order=sort_order.asc'],
    ['models','intensity_models?select=id,code,name,value_mode,unit_label,is_active,sort_order&order=sort_order.asc'],
    ['values','intensity_values?select=id,intensity_model_id,code,label,numeric_value,min_value,max_value,color_hex,text_color_hex,description,is_active,sort_order&order=sort_order.asc'],
    ['descriptions','block_description_suggestions?select=id,text,is_active,sort_order&order=sort_order.asc'],
    ['moments','block_moment_suggestions?select=id,text,is_active,sort_order&order=sort_order.asc']
  ];
  const results=await Promise.allSettled(specs.map(([,path])=>api(path)));
  results.forEach((r,i)=>{
    const key=specs[i][0];
    if(r.status==='fulfilled') registries[key]=r.value||[];
    else { registries[key]=[]; registryErrors.push(key+': '+(r.reason?.message||'okänt fel')); }
  });
  if(registryErrors.length) console.warn('Registerfel',registryErrors);
  return registryErrors.length===0;
}

async function showPassStats(){
 if(!isAdmin())return;
 statsFinish(false);stop();setAppBrand();setHomeButton(true);
 app.innerHTML=`${userTools()}<h1>Passstatistik</h1><p class="muted">Registrerade pass efter minst 2 minuters aktiv körning. Kortare pass registreras när de slutförs.</p><div id="passStats">Laddar…</div>`;
 try{
  const rows=await api('pass_playbacks?select=id,pass_name,activity_name,mode,started_at,active_seconds,planned_seconds,status&order=started_at.desc&limit=500')||[];
  const complete=rows.filter(x=>x.status==='completed').length;
  const box=document.querySelector('#passStats');if(!box)return;
  box.innerHTML=`<div class="stats-summary"><div><b>${rows.length}</b><span>Registrerade</span></div><div><b>${complete}</b><span>Slutförda</span></div><div><b>${rows.length-complete}</b><span>Avbrutna / ofullständiga</span></div></div><div class="adminbox user-admin-scroll"><table class="admin-table"><thead><tr><th>Start</th><th>Pass</th><th>Aktivitet</th><th>Läge</th><th>Aktiv tid</th><th>Status</th><th></th></tr></thead><tbody>${rows.map(r=>`<tr><td>${fmtDateTime(r.started_at)}</td><td>${escAttr(r.pass_name)}</td><td>${escAttr(r.activity_name||'')}</td><td>${r.mode==='pro'?'Pro':'Standard'}</td><td>${fmt(r.active_seconds||0)}</td><td>${r.status==='completed'?'Slutfört':r.status==='aborted'?'Avbrutet':'Ofullständigt'}</td><td>${isSuper()?`<button class="smallbtn" onclick="deletePassStat('${r.id}')">Radera</button>`:''}</td></tr>`).join('')}</tbody></table></div>`;
 }catch(e){const box=document.querySelector('#passStats');if(box)box.textContent='Kunde inte hämta statistik: '+e.message;}
}
async function deletePassStat(id){if(!isSuper()||!confirm('Radera denna statistikpost permanent?'))return;try{await api('pass_playbacks?id=eq.'+encodeURIComponent(id),{method:'DELETE'});showPassStats()}catch(e){alert('Kunde inte radera: '+e.message)}}

function userTools(){
  const name=currentProfile?.display_name||auth?.user?.email||'Användare';
  return `<div class="toplinks">
    ${auth&&isAdmin()?`<button class="iconbtn" title="Användare" aria-label="Användare" onclick="showUsers()">♙</button><button class="iconbtn" title="Statistik" aria-label="Statistik" onclick="showPassStats()">▥</button><button class="iconbtn" title="Register" aria-label="Register" onclick="showRegisters()">☷</button>`:''}
    <button class="iconbtn" title="Inställningar" aria-label="Inställningar" onclick="showSettings()">⚙</button>
    <button class="iconbtn" title="Hjälp" aria-label="Hjälp" onclick="showHelp()">?</button>
    ${auth?`<details class="usermenu"><summary>👤 ${escAttr(name)} ▾</summary><div class="usermenu-pop"><div><b>${escAttr(name)}</b><small>${roleLabel(currentProfile?.role)}</small></div><button onclick="signOut()">Logga ut</button></div></details>`:`<button onclick="login()">LOGGA IN</button>`}
  </div>`
}


function musicDurationText(seconds){seconds=Math.max(0,Math.round(+seconds||0));return fmt(seconds)}
function parseMusicDuration(value){
  const s=String(value||'').trim();
  if(/^\d+$/.test(s))return +s;
  const m=s.match(/^(\d+):([0-5]?\d)$/);return m?(+m[1]*60 + +m[2]):0;
}
function musicCounts(items){
  const tracks=items.filter(x=>x.type==='track').length, pauses=items.filter(x=>x.type==='pause').length;
  const total=items.reduce((n,x)=>n+(+x.duration_sec||0),0);return {tracks,pauses,total};
}
let musicSelectedFiles=[];
function showMusicImport(){
  if(!auth){login();return}
  if(!isSuper()){alert('Filimport kräver Super User.');return}
  stop();setBrand('FRISKIS TRAINING PLAYER','FILIMPORT · BETA 1.04');setHomeButton(true);musicImportDraft=null;musicSelectedFiles=[];
  app.innerHTML=`${userTools()}<div class="music-import-shell"><div class="music-step">1 AV 3 · FILER</div><h1>Skapa pass från fil</h1><p class="muted">Importera träningsscheman eller musiklistor som PDF, PNG, JPG eller WEBP. Sidnummer används för att sortera schemat.</p>
  <div class="music-upload-card"><label class="music-drop" id="musicDropZone" for="musicScreenshots" ondragenter="musicDragEnter(event)" ondragover="musicDragOver(event)" ondragleave="musicDragLeave(event)" ondrop="musicDrop(event)"><b>📄 Dra filer hit eller klicka för att välja</b><span>PDF, PNG, JPG, WEBP · högst 10 filer</span></label><input id="musicScreenshots" class="sr-only" type="file" accept="application/pdf,image/png,image/jpeg,image/webp" multiple onchange="setMusicFiles(this.files)"><div id="musicFilePreview" class="music-file-preview"></div></div>
  <div class="music-upload-card"><h3>Terrängpass från två underlag</h3><p class="muted">Har du en separat musiklista och ett handskrivet schema? Använd kombinerad import för att matcha dem låt för låt.</p><button onclick="showCombinedTerrainImport()">KOMBINERA MUSIKLISTA + TRÄNINGSSCHEMA</button></div>
  <div class="actions"><button class="primary" id="analyzeMusicBtn" onclick="analyzeMusicScreenshots()">ANALYSERA FILER</button><button onclick="list()">AVBRYT</button></div><div class="muted music-privacy">Filerna skickas för AI-analys men sparas inte som filer i Training Player.</div></div>`;
}
let combinedMusicFiles=[],combinedScheduleFiles=[];
function showCombinedTerrainImport(){
 if(!isSuper())return;
 setBrand('FRISKIS TRAINING PLAYER','FILIMPORT · BETA 1.04');setHomeButton(true);
 app.innerHTML=`${userTools()}<div class="music-import-shell"><div class="music-step">TERRÄNGPASS · TVÅ UNDERLAG</div><h1>Kombinera musik och träningsschema</h1><p class="muted">En låt motsvarar ett intervall. Låtarnas tider gäller; schemat ger moment och föreslagen intensitet. Granska alltid AI-tolkningen.</p><div class="music-upload-card"><label><b>1. Musiklista (PDF eller bild)</b></label><input type="file" accept="application/pdf,image/*" multiple onchange="combinedMusicFiles=[...this.files]"></div><div class="music-upload-card"><label><b>2. Träningsschema (PDF eller bild)</b></label><input type="file" accept="application/pdf,image/*" multiple onchange="combinedScheduleFiles=[...this.files]"><p class="muted">Handskrivna scheman utan tydliga tabeller kan behöva kompletteras manuellt.</p></div><div class="actions"><button class="primary" id="combinedAnalyze" onclick="analyzeCombinedTerrain()">ANALYSERA OCH MATCHA</button><button onclick="showMusicImport()">TILLBAKA</button></div></div>`;
}
function terrainSuggestedBorg(row,previous=12){
 const direct=scheduleMidpoint(row?.borg);if(direct!=null)return Math.max(6,Math.min(20,direct));
 const t=[row?.moment,row?.description,row?.instruction].filter(Boolean).join(' ').toLowerCase();
 if(/nedvarv|återhämt|vila|uppvärm|lätt|lätta|nedför/.test(t))return /nedvarv|vila/.test(t)?9:11;
 if(/brant|mycket tung|sprint|max/.test(t))return 18;
 if(/tung|backe|uppför|motstånd/.test(t))return 16;
 if(/öka|kadens|tempo|snabb/.test(t))return 14;
 return previous;
}
async function combinedUploads(files,importMode){
 if(!files.length||files.length>10||files.some(f=>!validMusicImageFile(f)||f.size>10*1024*1024))throw Error('Välj 1–10 PDF- eller bildfiler, högst 10 MB per fil.');
 const uploads=[];for(const f of files)uploads.push({name:f.name,data_url:f.type==='application/pdf'||/\.pdf$/i.test(f.name)?await fileAsDataUrl(f):await optimizedImageDataUrl(f)});
 return musicImportEdge({files:uploads,title_hint:'',import_mode:importMode});
}
async function analyzeCombinedTerrain(){
 const btn=document.querySelector('#combinedAnalyze');if(!combinedMusicFiles.length||!combinedScheduleFiles.length){alert('Välj både musiklista och träningsschema.');return}
 btn.disabled=true;btn.textContent='ANALYSERAR…';
 try{
  const music=await combinedUploads(combinedMusicFiles,'terrain_music');
  const tracks=(music.items||[]).filter(x=>x.type==='track');
  if(!tracks.length)throw Error('Kunde inte identifiera låtar i musiklistan.');
  let schedule=null,warning='';
  try{schedule=await combinedUploads(combinedScheduleFiles,'terrain_notes')}catch(e){warning='Schemat kunde inte tolkas automatiskt: '+e.message}
  const rows=schedule?.schedule_rows||[];
  if(!rows.length)warning=warning||'Det handskrivna schemat gav inga träningsmoment. Kontrollera bilderna och fyll i manuellt.';
  const numbers=tracks.map(x=>Number(x.track_number));
  const hasNumbers=tracks.every(x=>Number.isInteger(Number(x.track_number))&&Number(x.track_number)>0);
  const uniqueNumbers=hasNumbers&&new Set(numbers).size===numbers.length;
  const rowNumbers=rows.map(r=>Number(r.row_number));
  const numberedRows=rows.every(r=>Number.isInteger(Number(r.row_number))&&Number(r.row_number)>0);
  const rowByNumber=new Map(numberedRows?rows.map(r=>[Number(r.row_number),r]):[]);
  const warnings=[...(music.warnings||[])];
  if(!uniqueNumbers)warnings.push('Låtnumreringen är ofullständig eller innehåller dubbletter. Kontrollera ordningen.');
  if(rows.length!==tracks.length)warnings.push(`Antal låtar (${tracks.length}) skiljer sig från antal träningsmoment (${rows.length}).`);
  if(!numberedRows&&rows.length)warnings.push('Alla träningsmoment saknar läsbara nummer. Matchning sker efter ordning.');
  let previous=12,unmatched=0,unreadable=0;
  const items=tracks.map((x,i)=>{
   const row=numberedRows&&uniqueNumbers?rowByNumber.get(Number(x.track_number)):rows[i];
   if(!row)unmatched++;
   const rawMoment=String(row?.moment||row?.description||'').trim();
   const direct=scheduleMidpoint(row?.borg);
   const inferred=!!rawMoment&&/(nedvarv|återhämt|vila|uppvärm|lätt|lätta|nedför|brant|tung|sprint|max|backe|uppför|motstånd|öka|kadens|tempo|snabb|raksträcka)/i.test(rawMoment);
   if(row&&!rawMoment&&direct==null)unreadable++;
   const borg=direct!=null?Math.max(6,Math.min(20,direct)):inferred?terrainSuggestedBorg(row,previous):null;
   if(borg!=null)previous=borg;
   return {...x,_id:crypto.randomUUID(),terrainBorg:borg,terrainMoment:rawMoment,terrainNeedsReview:borg==null||!row,order:i+1};
  });
  if(unmatched)warnings.push(`${unmatched} låtar saknar matchande träningsmoment.`);
  if(unreadable)warnings.push(`${unreadable} schemarader saknar tolkbar instruktion.`);
  musicImportDraft={title:music.source_title||'Terrängpass',items,terrainMode:true,combinedMode:true,combinedWarning:[warning,...warnings].filter(Boolean).join(' '),combinedScheduleCount:rows.length,deduplicated_count:music.deduplicated_count||0,screenshot_count:combinedMusicFiles.length};
  showMusicImportPreview();
 }catch(e){alert('Kombinerad import misslyckades: '+e.message);btn.disabled=false;btn.textContent='ANALYSERA OCH MATCHA'}
}
function validMusicImageFile(f){return f&&(/^(image\/(png|jpeg|webp)|application\/pdf)$/i.test(f.type)||/\.pdf$/i.test(f.name))}
function setMusicFiles(files){const incoming=[...(files||[])];if(!incoming.length)return;
 if(incoming.some(f=>!validMusicImageFile(f))){alert('Endast PDF, PNG, JPG och WEBP stöds.');return}
 if(incoming.length>10){alert('Välj högst 10 filer.');return}
 if(incoming.some(f=>f.size>10*1024*1024)){alert('Varje fil får vara högst 10 MB.');return}
 musicSelectedFiles=incoming;previewMusicFiles(incoming);
}
function musicDragEnter(e){e.preventDefault();e.stopPropagation();document.querySelector('#musicDropZone')?.classList.add('drag-over')}
function musicDragOver(e){e.preventDefault();e.stopPropagation();if(e.dataTransfer)e.dataTransfer.dropEffect='copy';document.querySelector('#musicDropZone')?.classList.add('drag-over')}
function musicDragLeave(e){e.preventDefault();e.stopPropagation();const z=document.querySelector('#musicDropZone');if(z&&!z.contains(e.relatedTarget))z.classList.remove('drag-over')}
function musicDrop(e){
  e.preventDefault();e.stopPropagation();document.querySelector('#musicDropZone')?.classList.remove('drag-over');
  const files=e.dataTransfer?.files;if(files?.length)setMusicFiles(files);
}
function previewMusicFiles(files){
 const box=document.querySelector('#musicFilePreview');if(!box)return;box.innerHTML='';
 files.forEach((f,i)=>{const pdf=f.type==='application/pdf'||/\.pdf$/i.test(f.name);const u=pdf?null:URL.createObjectURL(f);
 const el=document.createElement('div');el.className='music-file';el.innerHTML=`${pdf?'<span style="font-size:28px">📄</span>':`<img src="${u}" alt="Fil ${i+1}">`}<div><b>Fil ${i+1}</b><small>${escAttr(f.name)} · ${Math.round(f.size/1024)} KB</small></div>`;box.appendChild(el);
 if(u)el.querySelector('img').onload=()=>URL.revokeObjectURL(u);
 });
}
function fileAsDataUrl(f){return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=reject;r.readAsDataURL(f)})}
async function optimizedImageDataUrl(file){
  const raw=await new Promise((ok,bad)=>{const r=new FileReader();r.onload=()=>ok(r.result);r.onerror=bad;r.readAsDataURL(file)});
  const img=await new Promise((ok,bad)=>{const i=new Image();i.onload=()=>ok(i);i.onerror=bad;i.src=raw});
  const max=1800,scale=Math.min(1,max/Math.max(img.width,img.height)),w=Math.round(img.width*scale),h=Math.round(img.height*scale);
  const c=document.createElement('canvas');c.width=w;c.height=h;c.getContext('2d').drawImage(img,0,0,w,h);
  return c.toDataURL('image/jpeg',.88);
}
async function musicImportEdge(payload,retry=true){
  if(auth&&sessionNeedsRefresh())await refreshAuthSession();
  const res=await fetch(SUPABASE_URL+'/functions/v1/music-import',{method:'POST',headers:{'apikey':SUPABASE_KEY,'Authorization':'Bearer '+auth.access_token,'Content-Type':'application/json'},body:JSON.stringify(payload)});
  const text=await res.text();
  if((res.status===401||/JWT expired/i.test(text))&&retry&&auth?.refresh_token){await refreshAuthSession();return musicImportEdge(payload,false)}
  let data={};try{data=text?JSON.parse(text):{}}catch{data={error:text}}
  if(!res.ok)throw new Error(data.error||data.message||('HTTP '+res.status));return data;
}
async function analyzeMusicScreenshots(){
 if(!isSuper())return;const files=[...musicSelectedFiles];if(!files.length){alert('Välj minst en fil.');return}
 const btn=document.querySelector('#analyzeMusicBtn');btn.disabled=true;btn.textContent='ANALYSERAR…';
 try{
  const uploads=[];for(const f of files)uploads.push({name:f.name,data_url:f.type==='application/pdf'||/\.pdf$/i.test(f.name)?await fileAsDataUrl(f):await optimizedImageDataUrl(f)});
  const data=await musicImportEdge({files:uploads,title_hint:''});
  if(data.schedule_rows?.length){scheduleImportDraft={title:data.source_title,rows:data.schedule_rows,items:data.items||[],pages:data.pages||[],model:null};chooseScheduleIntensity();return}
  musicImportDraft={title:data.source_title||'Importerad musiklista',items:(data.items||[]).map((x,i)=>({...x,_id:crypto.randomUUID(),order:i+1})),deduplicated_count:data.deduplicated_count||0,screenshot_count:files.length};
  if(!musicImportDraft.items.length)throw Error('Inga träningsrader eller musikposter hittades.');
  showMusicImportPreview();
 }catch(e){alert('Kunde inte analysera filerna: '+e.message);btn.disabled=false;btn.textContent='ANALYSERA FILER'}
}
let scheduleImportDraft=null;
function scheduleImportPageOrder(){
 const d=scheduleImportDraft;const box=document.querySelector('#schedulePageOrder');if(!box)return;
 box.innerHTML=d.pages.map((p,i)=>`<div class="music-file"><span>📄</span><div><b>${escAttr(p.name)}</b><small>Sidnummer: <input style="width:70px" type="number" value="${p.page_number??''}" placeholder="okänt" onchange="scheduleImportDraft.pages[${i}].page_number=this.value===''?null:Number(this.value)"></small></div></div>`).join('');
}
function sortSchedulePages(){
 const d=scheduleImportDraft;
 // Each extracted row retains its source filename; stable order within each file.
 d.pages.sort((a,b)=>a.page_number!=null&&b.page_number!=null?a.page_number-b.page_number:a.page_number!=null?-1:b.page_number!=null?1:a.original_index-b.original_index);
 const rank=new Map(d.pages.map((p,i)=>[p.name,i]));d.rows=d.rows.map((r,i)=>({...r,_original:i})).sort((a,b)=>(rank.get(a.source_file)??999)-(rank.get(b.source_file)??999)||a._original-b._original);
 d.rows.forEach(r=>{const page=d.pages.find(p=>p.name===r.source_file);r.source_page=page?.page_number??null});chooseScheduleIntensity();
}
// The import opens directly in the existing editor after model selection.
// No database write occurs until the user clicks SPARA PASS.
function scheduleMidpoint(value){
 if(value==null||String(value).trim()==='')return null;
 if(typeof value==='number')return Number.isFinite(value)?Math.round(value):null;
 const t=String(value).replace(/[–—−]/g,'-').replace(/,/g,'.').trim();
 const match=t.match(/^(\d+(?:\.\d+)?)\s*(?:-|till)\s*(\d+(?:\.\d+)?)$/i);
 if(match)return Math.round((Number(match[1])+Number(match[2]))/2);
 const n=Number(t);return Number.isFinite(n)?Math.round(n):null;
}
function chooseScheduleIntensity(){
 const d=scheduleImportDraft;if(!d)return;
 const borg=d.rows.some(r=>scheduleMidpoint(r.borg)!=null);
 const ftp=d.rows.some(r=>r.ftp_percent!=null&&r.ftp_percent!=='');
 if(!borg&&!ftp){alert('Inga Borg- eller FTP-värden hittades. Kontrollera underlaget.');return}
 if(borg&&ftp){
  setBrand('FRISKIS TRAINING PLAYER','FILIMPORT · BETA 1.04');setHomeButton(true);
  app.innerHTML=`<div class="music-import-shell" style="max-width:680px;margin:8vh auto"><div class="music-step">VÄLJ INTENSITETSMODELL</div><h1>Borg och FTP har upptäckts</h1><p class="muted">Vilken intensitetsmodell vill du använda för det importerade passet?</p><div class="actions"><button class="primary" onclick="openImportedSchedule('borg')">BORG (6–20)</button><button class="primary" onclick="openImportedSchedule('ftp')">% FTP</button><button onclick="showMusicImport()">AVBRYT</button></div></div>`;
 }else openImportedSchedule(borg?'borg':'ftp');
}
function openImportedSchedule(modelCode){
 const d=scheduleImportDraft;if(!d||!isSuper())return;
 const model=registries.models.find(m=>m.code===modelCode);
 if(!model){alert('Intensitetsmodellen saknas i registervården.');return}
 if(!d.rows.length||d.rows.some(r=>!Number.isInteger(r.duration_sec)||r.duration_sec<=0)){
  alert('En eller flera tidsrader saknar giltig tid.');return;
 }
 const activity=registries.activities.find(x=>x.code==='spinning')||registries.activities[0];
 const allowed=registries.values.filter(v=>v.intensity_model_id===model.id&&v.is_active!==false&&v.numeric_value!=null).map(v=>+v.numeric_value);
 const parts=d.rows.map((r,i)=>{
  const raw=scheduleMidpoint(r.borg);
  const borg=raw==null?12:allowed.length?allowed.reduce((best,n)=>Math.abs(n-raw)<Math.abs(best-raw)?n:best,allowed[0]):Math.max(6,Math.min(20,raw));
  return {id:Date.now()+i+Math.random(),time:fmt(r.duration_sec),borg,intensity:modelCode==='ftp'?ftpIntensityCode(r.ftp_percent??0,model.id):'',moment:r.moment||'',instruction:[r.description,r.rpm?'RPM '+r.rpm:''].filter(Boolean).join(' · ')};
 });
 if((modelCode==='borg'&&d.rows.some(r=>scheduleMidpoint(r.borg)==null))||(modelCode==='ftp'&&d.rows.some(r=>r.ftp_percent==null))){
  if(!confirm('Några intensitetsvärden saknas. Fortsätta med standardvärden för dessa rader?'))return;
 }
 active={i:null,p:{id:null,name:d.title||'Importerat träningspass',parts,owner_id:auth.user.id,visibility:'private',activity_type_id:activity?.id||null,intensity_model_id:model.id,remote:false}};
 scheduleImportDraft=null;setAppBrand();setHomeButton(true);drawEdit();
}
function ftpIntensityCode(value,modelId){
 const v=registries.values.filter(x=>x.intensity_model_id===modelId&&x.is_active!==false).sort(regSort);
 if(!v.length)return '';
 const exact=v.find(x=>x.numeric_value!=null&&+x.numeric_value===+value);
 if(exact)return exact.code;
 const range=v.find(x=>(x.min_value==null||value>=+x.min_value)&&(x.max_value==null||value<=+x.max_value));
 return (range||v[0]).code;
}
function musicPreviewRow(x,i){
  return `<tr data-music-row="${i}"><td class="music-order">${i+1}</td><td><select onchange="musicImportDraft.items[${i}].type=this.value;showMusicImportPreview()"><option value="track" ${x.type==='track'?'selected':''}>Låt</option><option value="pause" ${x.type==='pause'?'selected':''}>PAUSE</option></select></td><td>${x.type==='track'?`<input value="${escAttr(x.artist||'')}" oninput="musicImportDraft.items[${i}].artist=this.value">`:''}</td><td>${x.type==='track'?`<input value="${escAttr(x.title||'')}" oninput="musicImportDraft.items[${i}].title=this.value">`:'<b>PAUSE</b>'}</td><td><input class="music-time-input" value="${musicDurationText(x.duration_sec)}" onblur="musicImportDraft.items[${i}].duration_sec=parseMusicDuration(this.value);this.value=musicDurationText(musicImportDraft.items[${i}].duration_sec);refreshMusicStats()"></td><td>${x.confidence!=null&&x.confidence<.8?'<span class="music-review">Kontrollera</span>':'<span class="music-ok">OK</span>'}</td><td><button class="iconbtn small danger" onclick="removeMusicItem(${i})">×</button></td></tr>`;
}
function setTerrainMusicMode(checked){
 if(!musicImportDraft)return;
 musicImportDraft.terrainMode=!!checked;
 showMusicImportPreview();
}
function createTerrainDraftFromMusic(){
 if(musicImportDraft?.combinedMode&&musicImportDraft.items.some(x=>x.type==='track'&&(x.terrainBorg==null||!String(x.terrainMoment||'').trim()))){alert('Komplettera Borg och moment för alla låtar innan du öppnar passet i editorn.');return;}
 if(!isSuper()||!musicImportDraft)return;
 const items=musicImportDraft.items.filter(x=>x.type==='track');
 if(!items.length||items.some(x=>!(+x.duration_sec>0))){alert('Alla låtar måste ha giltiga tider.');return}
 const model=registries.models.find(x=>x.code==='borg');
 if(!model){alert('Borg-modellen saknas i registret.');return}
 const spin=registries.activities.find(x=>x.code==='spinning')||registries.activities[0];
 const allowed=registries.values.filter(v=>v.intensity_model_id===model.id&&v.is_active!==false&&v.numeric_value!=null).map(v=>+v.numeric_value);
 const parts=items.map((x,i)=>{
  const raw=Number(x.terrainBorg??12),borg=allowed.length?allowed.reduce((best,n)=>Math.abs(n-raw)<Math.abs(best-raw)?n:best,allowed[0]):Math.max(6,Math.min(20,raw));
  const label=musicTrackDescription(x);
  return {id:Date.now()+i+Math.random(),time:fmt(+x.duration_sec),borg,intensity:'',moment:String(x.terrainMoment||'').trim(),instruction:label,presentation_mode:'terrain',music_labels:[label],music_refs:[]};
 });
 active={i:null,p:{id:null,name:musicImportDraft.title||'Terrängpass',parts,owner_id:auth.user.id,visibility:'private',activity_type_id:spin?.id||null,intensity_model_id:model.id,remote:false}};
 musicImportDraft=null;setAppBrand();setHomeButton(true);drawEdit();
}
function showMusicImportPreview(){
  if(!musicImportDraft){showMusicImport();return}
  setBrand('FRISKIS TRAINING PLAYER','FILIMPORT · BETA 1.04');setHomeButton(true);const c=musicCounts(musicImportDraft.items);
  app.innerHTML=`${userTools()}<div class="music-import-shell wide"><div class="music-step">2 AV 3 · GRANSKA</div><div class="toprow"><div><h1>${escAttr(musicImportDraft.title)}</h1><div class="muted">Kontrollera AI-tolkningen innan passet skapas.${musicImportDraft.deduplicated_count?` · ${musicImportDraft.deduplicated_count} överlappande poster togs bort.`:''}</div></div><div id="musicStats" class="music-stats"><b>${c.tracks} låtar</b><span>${c.pauses} pauser</span><span>${fmt(c.total)}</span></div></div>
  ${musicImportDraft.combinedMode?`<p class="muted"><b>Matchning:</b> ${musicImportDraft.items.length} låtar · ${musicImportDraft.combinedScheduleCount} schemarader. ${escAttr(musicImportDraft.combinedWarning||"Borg-värden utan angiven siffra är förslag, inte uppmätta värden.")}</p>`:""}
  <label class="music-terrain-choice"><input type="checkbox" ${musicImportDraft.terrainMode?'checked':''} onchange="setTerrainMusicMode(this.checked)"> En låt per intervall – skapa Terrängprofil (Borg)</label>
  ${musicImportDraft.terrainMode?`<p class="muted">Fyll i eller justera Borg och terrängmoment för varje låt. Låttiderna blir intervalltider. Passet öppnas i editorn utan att sparas.</p><div class="music-preview-table"><table class="admin-table"><thead><tr><th>#</th><th>Låt</th><th>Tid</th><th>Borg</th><th>Terräng / moment</th></tr></thead><tbody>${musicImportDraft.items.filter(x=>x.type==='track').map((x,i)=>`<tr><td>${i+1}</td><td>${escAttr(musicTrackDescription(x))}</td><td>${musicDurationText(x.duration_sec)}</td><td><input type="number" min="6" max="20" style="width:75px" value="${x.terrainBorg==null?'':Number(x.terrainBorg)}" onchange="musicImportDraft.items.find(y=>y._id==='${x._id}').terrainBorg=this.value===''?null:Math.max(6,Math.min(20,Number(this.value)));"></td><td><input placeholder="T.ex. Raksträcka, Backe – sittande" value="${escAttr(x.terrainMoment||'')}" oninput="musicImportDraft.items.find(y=>y._id==='${x._id}').terrainMoment=this.value"></td></tr>`).join('')}</tbody></table></div>`:`<div class="music-preview-table"><table class="admin-table"><thead><tr><th>#</th><th>Typ</th><th>Artist</th><th>Titel</th><th>Tid</th><th>Status</th><th></th></tr></thead><tbody>${musicImportDraft.items.map(musicPreviewRow).join('')}</tbody></table></div>`}
  <div class="music-preview-actions"><button onclick="addMusicItem('track')">+ LÅT</button><button onclick="addMusicItem('pause')">+ PAUSE</button><span class="spacer"></span><button onclick="showMusicImport()">TILLBAKA</button><button class="primary" onclick="${musicImportDraft.terrainMode?'createTerrainDraftFromMusic()':'createPassFromMusic()'}">${musicImportDraft.terrainMode?'ÖPPNA I EDITORN':'SKAPA PASS'}</button></div></div>`;
}
function refreshMusicStats(){const el=document.querySelector('#musicStats');if(!el)return;const c=musicCounts(musicImportDraft.items);el.innerHTML=`<b>${c.tracks} låtar</b><span>${c.pauses} pauser</span><span>${fmt(c.total)}</span>`}
function removeMusicItem(i){musicImportDraft.items.splice(i,1);showMusicImportPreview()}
function addMusicItem(type){musicImportDraft.items.push({_id:crypto.randomUUID(),type,artist:'',title:'',duration_sec:type==='pause'?10:180,confidence:1});showMusicImportPreview()}
function musicTrackDescription(x){
  const title=String(x?.title||'').trim(),artist=String(x?.artist||'').trim();
  if(title&&artist)return `${title} – ${artist}`;
  return title||artist||'Okänd låt';
}
function buildWorkoutPartsFromMusic(items,timelineIds){
  const hasPauses=items.some(x=>x.type==='pause'),parts=[],first=intensityValues({intensity_model_id:registries.models.find(x=>x.code==='borg')?.id})[0];
  const base=()=>({id:Date.now()+Math.random(),time:'2:00',borg:12,intensity:first?.code||'',moment:'',instruction:'',music_refs:[],music_labels:[]});
  if(!hasPauses){
    items.forEach((x,i)=>{if(x.type!=='track')return;const p=base();p.time=fmt(x.duration_sec);const label=musicTrackDescription(x);p.instruction=label;p.music_refs=[timelineIds[i]];p.music_labels=[label];parts.push(p)});
    return parts;
  }
  let group=base(),groupSeconds=0,descriptions=[];
  const flush=()=>{if(!groupSeconds)return;group.time=fmt(groupSeconds);group.instruction=descriptions.join(' · ');parts.push(group);group=base();groupSeconds=0;descriptions=[]};
  items.forEach((x,i)=>{
    if(x.type==='pause'){
      flush();const p=base();p.time=fmt(x.duration_sec);p.borg=9;p.moment='Paus';p.instruction='PAUSE';p.music_refs=[timelineIds[i]];p.music_labels=[`PAUSE · ${fmt(x.duration_sec)}`];parts.push(p);return;
    }
    const label=musicTrackDescription(x);groupSeconds+=+x.duration_sec||0;group.music_refs.push(timelineIds[i]);group.music_labels.push(label);descriptions.push(label);
  });flush();return parts;
}
async function uniqueImportedPassName(baseName){
  const base=String(baseName||'Importerad musiklista').trim()||'Importerad musiklista';
  const names=new Set((passes||[]).map(p=>String(p.name||'').trim()));
  try{
    const rows=await api('passes?select=name');
    (rows||[]).forEach(r=>names.add(String(r.name||'').trim()));
  }catch(e){console.warn('Kunde inte kontrollera passnamn centralt',e)}
  if(!names.has(base))return base;
  let n=2;while(names.has(`${base}_${n}`))n++;
  return `${base}_${n}`;
}
async function createPassFromMusic(){
  if(!isSuper()||!musicImportDraft)return;
  const items=musicImportDraft.items.map((x,i)=>({...x,order:i+1,duration_sec:+x.duration_sec||0}));
  if(!items.length||items.some(x=>x.duration_sec<=0)){alert('Alla rader måste ha en giltig tid.');return}
  const importId=crypto.randomUUID(),timelineIds=items.map(()=>crypto.randomUUID()),trackIds=items.map(x=>x.type==='track'?crypto.randomUUID():null);
  const starts=[];let cursor=0;items.forEach(x=>{starts.push(cursor);cursor+=x.duration_sec});
  try{
    await api('music_imports',{method:'POST',headers:{'Prefer':'return=minimal'},body:JSON.stringify({id:importId,created_by:auth.user.id,source:'fitnessplayer_screenshot',source_title:musicImportDraft.title,status:'approved',screenshot_count:musicImportDraft.screenshot_count||0})});
    const tracks=items.map((x,i)=>x.type==='track'?{id:trackIds[i],import_id:importId,artist:x.artist||'',title:x.title||'',duration_sec:x.duration_sec,sort_order:i+1,confidence:x.confidence??null}:null).filter(Boolean);
    if(tracks.length)await api('music_tracks',{method:'POST',headers:{'Prefer':'return=minimal'},body:JSON.stringify(tracks)});
    const timeline=items.map((x,i)=>({id:timelineIds[i],import_id:importId,type:x.type,track_id:trackIds[i],duration_sec:x.duration_sec,sort_order:i+1,start_sec:starts[i],end_sec:starts[i]+x.duration_sec,source_screenshot:x.source_screenshot||null,source_order:x.source_order||null,confidence:x.confidence??null}));
    await api('music_timeline_items',{method:'POST',headers:{'Prefer':'return=minimal'},body:JSON.stringify(timeline)});
    const spin=registries.activities.find(x=>x.code==='spinning')||registries.activities[0],borg=registries.models.find(x=>x.code==='borg')||registries.models[0];
    const parts=buildWorkoutPartsFromMusic(items,timelineIds);if(!parts.length)throw new Error('Musiklistan innehåller inga låtar att skapa pass från.');
    const passName=await uniqueImportedPassName(musicImportDraft.title);
    const passDraft={id:null,name:passName,parts,owner_id:auth.user.id,visibility:'private',activity_type_id:spin?.id||null,intensity_model_id:borg?.id||null,remote:false,music_import:{id:importId,title:musicImportDraft.title,track_count:items.filter(x=>x.type==='track').length,pause_count:items.filter(x=>x.type==='pause').length,total_sec:cursor}};
    const saved=await upsertPass(passDraft,true);
    await api('pass_music',{method:'POST',headers:{'Prefer':'return=minimal'},body:JSON.stringify({pass_id:saved.id,import_id:importId})});
    saved.music_import=passDraft.music_import;passes.unshift(saved);cache();musicImportDraft=null;active={p:structuredClone(saved),i:0};drawEdit();
  }catch(e){console.error(e);alert('Kunde inte skapa passet: '+e.message)}
}

async function fetchAutoProSetting(opts={}){
  const rows=await api('app_config?key=eq.auto_pro_all_passes&select=value',opts);
  autoProEnabled=rows?.[0]?.value===true;
  return autoProEnabled;
}
async function showSettings(){
  setAppBrand();setHomeButton(true);
  let autoProRow='';
  if(isSuper()){
    try{
      await fetchAutoProSetting();
      autoProRow=`<div class="settingrow"><span><b>Öppna alla pass för Pro-anslutning</b><br><small>Öppnar centralt sparade pass för anslutning när instruktören väljer passet. Super Users har fortsatt åtkomst till Pro under piloten.</small></span><input type="checkbox" ${autoProEnabled?'checked':''} onchange="updateAutoProSetting(this)"></div>`;
    }catch(e){autoProRow=`<div class="settingrow"><span>Automatiskt Pro-läge kunde inte läsas: ${escAttr(e.message)}. Kontrollera databasinstallationen.</span></div>`}
  }
  app.innerHTML=`<div class="settingsbox"><h1>Inställningar</h1><div class="settingrow"><span>Förstart</span><select onchange="settings.prestart=+this.value;saveSettings()"><option value="10" ${settings.prestart==10?'selected':''}>10 sekunder</option><option value="0" ${settings.prestart==0?'selected':''}>Direktstart</option></select></div><div class="settingrow"><span>Ljud under förstart</span><input type="checkbox" ${settings.soundPrestart?'checked':''} onchange="settings.soundPrestart=this.checked;saveSettings()"></div><div class="settingrow"><span>Ljud vid blockbyte</span><input type="checkbox" ${settings.soundBlock?'checked':''} onchange="settings.soundBlock=this.checked;saveSettings()"></div>${autoProRow}<div class="actions"><button class="primary" onclick="list()">KLAR</button></div><div class="copyright">© 2026 LiMi Equus AB. Alla rättigheter förbehållna.</div></div>`;
}
async function updateAutoProSetting(input){
  if(!isSuper())return;
  const wanted=input.checked;input.disabled=true;
  try{
    await api('app_config?key=eq.auto_pro_all_passes',{method:'PATCH',headers:{'Prefer':'return=representation'},body:JSON.stringify({value:wanted})});
    await fetchAutoProSetting();
    if(autoProEnabled!==wanted)throw new Error('Inställningen kunde inte sparas.');
  }catch(e){input.checked=!wanted;alert('Kunde inte spara Pro-inställningen: '+e.message)}
  finally{input.disabled=false}
}
function saveSettings(){localStorage.setItem(SETTINGS_KEY,JSON.stringify(settings))}
function showHelp(){setAppBrand();setHomeButton(true);app.innerHTML=`<div class="helpbox"><h1>Friskis Training Player</h1><p><b>Beta 1.04</b></p><p>Skapa, redigera och kör träningspass med valbar aktivitet och intensitetsmodell. Borg använder exakta nivåer och FTP zoner i % FTP.</p><p class="muted">Admin och Super User kan under Registervård administrera aktiviteter, intensitetsmodeller, intensitetsvärden, moment och beskrivningsförslag.</p><p class="muted">Publika pass kan köras utan inloggning. Inloggning krävs för att skapa eller redigera pass.</p><h3>Om</h3><p>Utvecklad av LiMi Equus AB</p><div class="copyright">© 2026 LiMi Equus AB. Alla rättigheter förbehållna.</div><div class="actions"><button class="primary" onclick="list()">MINA PASS</button></div></div>`}

function fmtDateTime(value){
  if(!value)return '—';
  try{return new Intl.DateTimeFormat('sv-SE',{dateStyle:'short',timeStyle:'short'}).format(new Date(value))}
  catch{return value}
}
async function sendPasswordReset(email){
  if(!email)return;
  if(!confirm('Skicka en länk för nytt lösenord till '+email+'?'))return;
  try{
    await authFetch('recover?redirect_to='+encodeURIComponent(APP_PUBLIC_URL),{method:'POST',body:JSON.stringify({email})});
    alert('Länk för nytt lösenord skickad till '+email+'.');
  }catch(e){alert('Kunde inte skicka länken: '+e.message)}
}
async function resendInvite(email){
  if(!email)return;
  if(!confirm('Skicka en ny inbjudan till '+email+'?'))return;
  try{
    const res=await fetch(SUPABASE_URL+'/functions/v1/invite-user',{method:'POST',headers:{'apikey':SUPABASE_KEY,'Authorization':'Bearer '+auth.access_token,'Content-Type':'application/json'},body:JSON.stringify({email,resend:true,redirect_to:APP_PUBLIC_URL})});
    const data=await res.json().catch(()=>({}));
    if(!res.ok)throw new Error(data.error||data.message||'Kunde inte skicka ny inbjudan');
    alert('Ny inbjudan skickad till '+email+'.');
  }catch(e){alert('Kunde inte skicka ny inbjudan: '+e.message)}
}

async function showUsers(){
  if(!auth){login();return}
  await loadProfiles();
  if(!isAdmin()){alert('Du saknar behörighet till användaradministrationen.');list();return}
  stop();setAppBrand();setHomeButton(true);
  const editable=isSuper();
  app.innerHTML=`${userTools()}<div class="toprow"><div><h1>Användare</h1><div class="muted">${editable?'Hantera användare, roller och status.':'Översikt över registrerade användare.'}</div></div><button class="primary" onclick="showInviteUser()">+ BJUD IN ANVÄNDARE</button></div>
  <div class="adminbox user-admin-scroll"><table class="admin-table"><thead><tr><th>Namn / e-post</th><th>Roll</th><th>Status</th><th>Senast inloggad</th><th>Åtgärder</th></tr></thead><tbody>
  ${profiles.map(p=>{
    const status=!p.is_active?'Inaktiv':p.onboarding_complete?'Aktiv':'Inbjuden';
    const cls=!p.is_active?'inactive':p.onboarding_complete?'active':'invited';
    const email=p.email||'';
    const actions=[];
    if(p.user_id!==auth.user?.id){
      if(!p.onboarding_complete && p.is_active && email) actions.push(`<button class="smallbtn" onclick="resendInvite('${escAttr(email)}')">Ny inbjudan</button>`);
      if(p.onboarding_complete && email) actions.push(`<button class="smallbtn" onclick="sendPasswordReset('${escAttr(email)}')">Nytt lösenord</button>`);
      if(editable) actions.push(`<button class="smallbtn" onclick="toggleUserActive('${p.user_id}',${!p.is_active})">${p.is_active?'Inaktivera':'Aktivera'}</button>`);
    }
    return `<tr>
      <td><b>${escAttr(p.display_name||'Namnlös')}</b>${p.user_id===auth.user?.id?' <span class="badge">Du</span>':''}<div class="user-email">${escAttr(email||'Ingen e-post sparad')}</div></td>
      <td>${editable&&p.user_id!==auth.user?.id?`<select onchange="updateUserRole('${p.user_id}',this.value)"><option value="instructor" ${p.role==='instructor'?'selected':''}>Instruktör</option><option value="admin" ${p.role==='admin'?'selected':''}>Admin</option><option value="super_user" ${p.role==='super_user'?'selected':''}>Super User</option></select>`:`<span class="badge">${roleLabel(p.role)}</span>`}</td>
      <td><span class="status ${cls}">${status}</span></td>
      <td class="nowrap">${fmtDateTime(p.last_login_at)}</td>
      <td><div class="user-actions">${actions.join('')}</div></td>
    </tr>`;
  }).join('')}
  </tbody></table></div>`;
}

function showInviteUser(){
  if(!auth||!isAdmin())return;
  app.innerHTML=`${userTools()}<div class="loginbox"><h1>Bjud in användare</h1><p class="muted">Användaren får ett mejl och väljer själv sitt lösenord.</p><input id="inviteName" type="text" placeholder="Namn"><input id="inviteEmail" type="email" placeholder="E-post"><div class="field" style="margin-top:10px"><label>Roll</label><select id="inviteRole"><option value="instructor">Instruktör</option><option value="admin">Admin</option>${isSuper()?'<option value="super_user">Super User</option>':''}</select></div><div class="actions"><button class="primary" onclick="inviteUser()">SKICKA INBJUDAN</button><button onclick="showUsers()">AVBRYT</button></div></div>`;
}

async function inviteUser(){
  const email=document.querySelector('#inviteEmail')?.value.trim();
  const display_name=document.querySelector('#inviteName')?.value.trim();
  const role=document.querySelector('#inviteRole')?.value||'instructor';
  if(!email){alert('Ange e-postadress.');return}
  try{
    const res=await fetch(SUPABASE_URL+'/functions/v1/invite-user',{method:'POST',headers:{'apikey':SUPABASE_KEY,'Authorization':'Bearer '+auth.access_token,'Content-Type':'application/json'},body:JSON.stringify({email,display_name,role,redirect_to:APP_PUBLIC_URL})});
    const data=await res.json().catch(()=>({}));
    if(!res.ok)throw new Error(data.error||data.message||'Kunde inte skicka inbjudan');
    alert('Inbjudan skickad till '+email+'.');
    await loadProfiles();showUsers();
  }catch(e){alert('Kunde inte bjuda in användaren: '+e.message)}
}

async function updateUserRole(userId,role){
  if(!isSuper())return;
  try{await api('profiles?user_id=eq.'+encodeURIComponent(userId),{method:'PATCH',headers:{'Prefer':'return=minimal'},body:JSON.stringify({role})});await loadProfiles();showUsers()}catch(e){alert('Kunde inte ändra roll: '+e.message)}
}
async function toggleUserActive(userId,value){
  if(!isSuper())return;
  const owns=passes.some(p=>p.remote&&p.owner_id===userId);
  if(!value&&owns){alert('Användaren äger fortfarande pass. Byt ägare på passen innan användaren inaktiveras.');return}
  try{await api('profiles?user_id=eq.'+encodeURIComponent(userId),{method:'PATCH',headers:{'Prefer':'return=minimal'},body:JSON.stringify({is_active:value})});await loadProfiles();showUsers()}catch(e){alert('Kunde inte ändra status: '+e.message)}
}


const registerTabs=[
  {key:'activities',label:'Aktiviteter'},
  {key:'models',label:'Intensitetsmodeller'},
  {key:'moments',label:'Moment'},
  {key:'descriptions',label:'Beskrivningar'}
];
let activeRegisterTab='activities';
let activeIntensityModelId=null;

function safeCode(s){
  return String(s||'').trim().toLowerCase().replace(/[åä]/g,'a').replace(/ö/g,'o').replace(/[^a-z0-9]+/g,'_').replace(/^_+|_+$/g,'');
}
function regSort(a,b){return (+a.sort_order||0)-(+b.sort_order||0)}
function registerRowActions(kind,id,isActive){
  return `<div class="reg-actions">
    <button class="smallbtn" onclick="saveRegisterRow('${kind}','${id}')">Spara</button>
    <button class="smallbtn" onclick="toggleRegisterRow('${kind}','${id}',${!isActive})">${isActive?'Inaktivera':'Aktivera'}</button>
  </div>`;
}
async function showRegisters(tab=activeRegisterTab){
  if(!auth||!isAdmin()){alert('Du saknar behörighet till registervården.');list();return}
  activeRegisterTab=tab;
  await loadRegistries();
  stop();setAppBrand();setHomeButton(true);
  app.innerHTML=`${userTools()}
    <div class="toprow"><div><h1>Registervård</h1><div class="muted">Gemensamma register för Training Player. Inaktivera hellre än att radera sådant som redan kan användas i pass.</div></div></div>
    <div class="register-tabs">${registerTabs.map(t=>`<button class="${t.key===tab?'active':''}" onclick="showRegisters('${t.key}')">${t.label}</button>`).join('')}</div>
    <div id="registerPane"></div>`;
  renderRegisterPane();
}

function renderRegisterPane(){
  const pane=document.querySelector('#registerPane');
  if(!pane)return;
  if(activeRegisterTab==='activities') pane.innerHTML=renderActivitiesRegister();
  else if(activeRegisterTab==='models') pane.innerHTML=renderModelsRegister();
  else if(activeRegisterTab==='moments') pane.innerHTML=renderTextRegister('moments','Moment');
  else pane.innerHTML=renderTextRegister('descriptions','Beskrivning');
}

function renderActivitiesRegister(){
  const rows=[...registries.activities].sort(regSort);
  return `<div class="adminbox register-box">
    <div class="register-head"><div><h2>Aktiviteter</h2><div class="muted">Exempel: Spinning, Indoor Walking.</div></div><button class="primary smallbtn" onclick="addRegisterRow('activities')">+ NY AKTIVITET</button></div>
    <div class="user-admin-scroll"><table class="admin-table register-table"><thead><tr><th>Namn</th><th>Kod</th><th>Ordning</th><th>Status</th><th></th></tr></thead><tbody>
    ${rows.map(r=>`<tr data-reg-kind="activities" data-id="${r.id}">
      <td><input data-f="name" value="${escAttr(r.name||'')}"></td>
      <td><input data-f="code" value="${escAttr(r.code||'')}"></td>
      <td><input data-f="sort_order" type="number" value="${+r.sort_order||0}"></td>
      <td><span class="status ${r.is_active?'active':'inactive'}">${r.is_active?'Aktiv':'Inaktiv'}</span></td>
      <td>${registerRowActions('activities',r.id,!!r.is_active)}</td></tr>`).join('')}
    </tbody></table></div></div>`;
}

function renderModelsRegister(){
  const rows=[...registries.models].sort(regSort);
  if(!activeIntensityModelId || !rows.some(r=>r.id===activeIntensityModelId)) activeIntensityModelId=rows[0]?.id||null;
  return `<div class="adminbox register-box">
    <div class="register-head"><div><h2>Intensitetsmodeller</h2><div class="muted">Borg använder exakta nivåer. FTP använder zoner/intervall i % FTP.</div></div><button class="primary smallbtn" onclick="addRegisterRow('models')">+ NY MODELL</button></div>
    <div class="user-admin-scroll"><table class="admin-table register-table"><thead><tr><th>Namn</th><th>Kod</th><th>Typ</th><th>Enhet</th><th>Ordning</th><th>Status</th><th></th></tr></thead><tbody>
    ${rows.map(r=>`<tr data-reg-kind="models" data-id="${r.id}">
      <td><input data-f="name" value="${escAttr(r.name||'')}"></td>
      <td><input data-f="code" value="${escAttr(r.code||'')}"></td>
      <td><select data-f="value_mode"><option value="exact" ${r.value_mode==='exact'?'selected':''}>Exakt</option><option value="zone" ${r.value_mode==='zone'?'selected':''}>Zon</option><option value="range" ${r.value_mode==='range'?'selected':''}>Intervall</option></select></td>
      <td><input data-f="unit_label" value="${escAttr(r.unit_label||'')}"></td>
      <td><input data-f="sort_order" type="number" value="${+r.sort_order||0}"></td>
      <td><span class="status ${r.is_active?'active':'inactive'}">${r.is_active?'Aktiv':'Inaktiv'}</span></td>
      <td><div class="reg-actions">${registerRowActions('models',r.id,!!r.is_active)}${isSuper()?`<button class="smallbtn" onclick="copyIntensityModel('${r.id}')">Kopiera</button>`:''}<button class="smallbtn value-button ${activeIntensityModelId===r.id?'selected':''}" onclick="activeIntensityModelId='${r.id}';renderRegisterPane()">Värden</button></div></td>
    </tr>`).join('')}
    </tbody></table></div>
    ${activeIntensityModelId?renderIntensityValues(activeIntensityModelId):''}
  </div>`;
}

// Beta 1.03: copy model and values as an unsaved draft; nothing is written until Save.
let intensityCopyDraft=null;
function copyIntensityModel(id){
 if(!isSuper())return;
 const source=registries.models.find(m=>m.id===id);if(!source)return;
 const baseCode=safeCode(source.code||source.name)||'modell';
 let code=baseCode+'_kopia',n=2;
 while(registries.models.some(m=>m.code===code)){code=baseCode+'_kopia_'+n++;}
 intensityCopyDraft={sourceId:id,name:(source.name||'Modell')+' – kopia',code,value_mode:source.value_mode||'exact',unit_label:source.unit_label||'',is_active:source.is_active!==false,sort_order:Math.max(0,...registries.models.map(m=>+m.sort_order||0))+10,values:registries.values.filter(v=>v.intensity_model_id===id).sort(regSort).map(v=>({label:v.label||'',code:v.code||'',numeric_value:v.numeric_value,min_value:v.min_value,max_value:v.max_value,description:v.description||'',color_hex:v.color_hex||'#888888',text_color_hex:v.text_color_hex||'#ffffff',sort_order:v.sort_order||0,is_active:v.is_active!==false}))};
 renderIntensityCopyDraft();
}
function closeIntensityCopyDraft(){intensityCopyDraft=null;document.querySelector('#intensityCopyOverlay')?.remove()}
function renderIntensityCopyDraft(){
 const d=intensityCopyDraft;if(!d)return;
 document.querySelector('#intensityCopyOverlay')?.remove();
 const overlay=document.createElement('div');overlay.id='intensityCopyOverlay';
 overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.84);z-index:99999;overflow:auto;padding:22px;box-sizing:border-box';
 overlay.innerHTML=`<div class="adminbox register-box" style="max-width:1100px;margin:0 auto;padding:22px"><h2>Kopiera intensitetsmodell</h2><p class="muted">Kopian skapas först när du klickar på SPARA KOPIA. Originalet ändras inte.</p>
 <div class="meta-grid"><div class="field"><label>Namn</label><input data-copy="name" value="${escAttr(d.name)}"></div><div class="field"><label>Kod</label><input data-copy="code" value="${escAttr(d.code)}"></div><div class="field"><label>Typ</label><select data-copy="value_mode"><option value="exact" ${d.value_mode==='exact'?'selected':''}>Exakt</option><option value="zone" ${d.value_mode==='zone'?'selected':''}>Zon</option><option value="range" ${d.value_mode==='range'?'selected':''}>Intervall</option></select></div><div class="field"><label>Enhet</label><input data-copy="unit_label" value="${escAttr(d.unit_label)}"></div></div>
 <div style="overflow-x:auto;margin-top:18px"><table class="admin-table register-table"><thead><tr><th>Etikett</th><th>Kod</th><th>Värde</th><th>Från</th><th>Till</th><th>Beskrivning</th><th>Färg</th><th>Textfärg</th><th>Ordning</th></tr></thead><tbody>${d.values.map((v,i)=>`<tr data-copy-value="${i}">${['label','code','numeric_value','min_value','max_value','description','color_hex','text_color_hex','sort_order'].map(f=>`<td><input data-cf="${f}" ${['numeric_value','min_value','max_value','sort_order'].includes(f)?'type="number" step="any"':''} value="${escAttr(v[f]??'')}" style="min-width:${f==='description'?'135':'65'}px"></td>`).join('')}</tr>`).join('')}</tbody></table></div>
 <div class="actions" style="margin-top:20px"><button class="primary" id="saveIntensityCopyBtn" onclick="saveIntensityCopyDraft()">SPARA KOPIA</button><button onclick="closeIntensityCopyDraft()">AVBRYT</button></div></div>`;
 document.body.appendChild(overlay);
}
async function saveIntensityCopyDraft(){
 if(!isSuper()||!intensityCopyDraft)return;
 const overlay=document.querySelector('#intensityCopyOverlay');if(!overlay)return;
 const d=intensityCopyDraft;
 const field=f=>overlay.querySelector(`[data-copy="${f}"]`)?.value?.trim()||'';
 const name=field('name'),code=safeCode(field('code')),value_mode=field('value_mode'),unit_label=field('unit_label');
 if(!name||!code){alert('Ange både namn och kod.');return}
 if(registries.models.some(m=>m.code===code)){alert('Koden används redan. Välj en unik kod.');return}
 const values=[...overlay.querySelectorAll('[data-copy-value]')].map((tr,i)=>{
  const v={...d.values[i]};
  for(const f of ['label','code','numeric_value','min_value','max_value','description','color_hex','text_color_hex','sort_order']){
   const raw=tr.querySelector(`[data-cf="${f}"]`)?.value??'';
   v[f]=['numeric_value','min_value','max_value','sort_order'].includes(f)?(raw.trim()===''?null:Number(raw)):raw.trim();
  }
  return v;
 });
 if(values.some(v=>!v.label||!v.code)){alert('Alla nivåer behöver etikett och kod.');return}
 const btn=overlay.querySelector('#saveIntensityCopyBtn');btn.disabled=true;btn.textContent='SPARAR…';
 let createdId=null;
 try{
  const inserted=await api('intensity_models',{method:'POST',headers:{Prefer:'return=representation'},body:JSON.stringify({name,code,value_mode,unit_label,is_active:d.is_active,sort_order:d.sort_order})});
  createdId=inserted?.[0]?.id;
  if(!createdId)throw Error('Modellen skapades men inget ID returnerades. Kontrollera Supabase.');
  if(values.length){await api('intensity_values',{method:'POST',headers:{Prefer:'return=minimal'},body:JSON.stringify(values.map(v=>({...v,intensity_model_id:createdId})))});}
  closeIntensityCopyDraft();await loadRegistries();activeIntensityModelId=createdId;renderRegisterPane();
 }catch(e){
  // Avoid an incomplete model if copying the values fails. Never touch the source model.
  if(createdId){try{await api('intensity_models?id=eq.'+encodeURIComponent(createdId),{method:'DELETE',headers:{Prefer:'return=minimal'}})}catch(_){alert('En ofullständig kopia kan finnas i registret. Kontrollera innan du försöker igen.')}}
  alert('Kunde inte spara kopian: '+e.message);
  if(btn){btn.disabled=false;btn.textContent='SPARA KOPIA'}
 }
}

function renderIntensityValues(modelId){
  const model=registries.models.find(m=>m.id===modelId);
  const rows=registries.values.filter(v=>v.intensity_model_id===modelId).sort(regSort);
  const zoned=model?.value_mode==='zone'||model?.value_mode==='range';
  const unit=model?.unit_label||'';
  return `<div class="intensity-values">
    <div class="register-head"><div><h3>Värden – ${escAttr(model?.name||'')}</h3><div class="muted">${zoned?`Zon/intervall anges med Från och Till${unit?' i '+escAttr(unit):''}.`:'Exakta nivåer anges i Värde.'} Färgerna är endast presentation.</div></div><button class="smallbtn" onclick="addIntensityValue('${modelId}')">+ NYTT VÄRDE</button></div>
    ${model?.code==='ftp'?`<div class="muted" style="margin:0 0 10px"><b>Förslag:</b> FTP-zonerna är ett diskussionsunderlag och kan ändras av Admin/Super User när Friskis har fastställt nivåerna.</div>`:''}
    <div class="user-admin-scroll"><table class="admin-table register-table values-table"><thead><tr><th>Etikett</th><th>Kod</th>${zoned?`<th>Från ${escAttr(unit)}</th><th>Till ${escAttr(unit)}</th>`:'<th>Värde</th>'}<th>Beskrivning</th><th>Färg</th><th>Text</th><th>Ordning</th><th>Status</th><th></th></tr></thead><tbody>
    ${rows.map(r=>`<tr data-reg-kind="values" data-id="${r.id}">
      <td><input data-f="label" value="${escAttr(r.label||'')}"></td>
      <td><input data-f="code" value="${escAttr(r.code||'')}"></td>
      ${zoned?`<td><input data-f="min_value" type="number" step="0.1" value="${r.min_value??''}" placeholder="Ingen"></td><td><input data-f="max_value" type="number" step="0.1" value="${r.max_value??''}" placeholder="Ingen"></td>`:`<td><input data-f="numeric_value" type="number" step="0.1" value="${r.numeric_value??''}"></td>`}
      <td><input data-f="description" value="${escAttr(r.description||'')}"></td>
      <td><input data-f="color_hex" class="color-text" value="${escAttr(r.color_hex||'#888888')}"><input data-color-for="color_hex" type="color" value="${escAttr(r.color_hex||'#888888')}" oninput="this.previousElementSibling.value=this.value"></td>
      <td><input data-f="text_color_hex" class="color-text" value="${escAttr(r.text_color_hex||'#ffffff')}"><input data-color-for="text_color_hex" type="color" value="${escAttr(r.text_color_hex||'#ffffff')}" oninput="this.previousElementSibling.value=this.value"></td>
      <td><input data-f="sort_order" type="number" value="${+r.sort_order||0}"></td>
      <td><span class="status ${r.is_active?'active':'inactive'}">${r.is_active?'Aktiv':'Inaktiv'}</span></td>
      <td>${registerRowActions('values',r.id,!!r.is_active)}</td>
    </tr>`).join('')}
    </tbody></table></div></div>`;
}

function renderTextRegister(kind,title){
  const rows=[...registries[kind]].sort(regSort);
  return `<div class="adminbox register-box">
    <div class="register-head"><div><h2>${title}</h2><div class="muted">Förslag i editorn. Instruktören kan fortfarande skriva egen fritext.</div></div><button class="primary smallbtn" onclick="addRegisterRow('${kind}')">+ NYTT FÖRSLAG</button></div>
    <div class="user-admin-scroll"><table class="admin-table register-table"><thead><tr><th>Text</th><th>Ordning</th><th>Status</th><th></th></tr></thead><tbody>
    ${rows.map(r=>`<tr data-reg-kind="${kind}" data-id="${r.id}">
      <td><input data-f="text" value="${escAttr(r.text||'')}"></td>
      <td><input data-f="sort_order" type="number" value="${+r.sort_order||0}"></td>
      <td><span class="status ${r.is_active?'active':'inactive'}">${r.is_active?'Aktiv':'Inaktiv'}</span></td>
      <td>${registerRowActions(kind,r.id,!!r.is_active)}</td>
    </tr>`).join('')}
    </tbody></table></div></div>`;
}

function registerTable(kind){
  return {activities:'activity_types',models:'intensity_models',values:'intensity_values',moments:'block_moment_suggestions',descriptions:'block_description_suggestions'}[kind];
}
function registerFields(kind){
  return {
    activities:['name','code','sort_order'],
    models:['name','code','value_mode','unit_label','sort_order'],
    values:['label','code','numeric_value','min_value','max_value','description','color_hex','text_color_hex','sort_order'],
    moments:['text','sort_order'],
    descriptions:['text','sort_order']
  }[kind]||[];
}
function readRegisterRow(kind,id){
  const tr=document.querySelector(`tr[data-reg-kind="${kind}"][data-id="${id}"]`);
  if(!tr)throw new Error('Raden hittades inte.');
  const obj={};
  registerFields(kind).forEach(f=>{
    const el=tr.querySelector(`[data-f="${f}"]`);
    if(!el)return;
    let v=el.value;
    if(['sort_order','numeric_value','min_value','max_value'].includes(f)) v=v===''?null:+v;
    obj[f]=v;
  });
  return obj;
}
async function saveRegisterRow(kind,id){
  if(!isAdmin())return;
  try{
    const payload=readRegisterRow(kind,id);
    if((kind==='activities'||kind==='models')&&!payload.code) payload.code=safeCode(payload.name);
    await api(registerTable(kind)+'?id=eq.'+encodeURIComponent(id),{method:'PATCH',headers:{'Prefer':'return=minimal'},body:JSON.stringify(payload)});
    await loadRegistries();renderRegisterPane();
  }catch(e){alert('Kunde inte spara: '+e.message)}
}
async function toggleRegisterRow(kind,id,value){
  if(!isAdmin())return;
  try{
    await api(registerTable(kind)+'?id=eq.'+encodeURIComponent(id),{method:'PATCH',headers:{'Prefer':'return=minimal'},body:JSON.stringify({is_active:value})});
    await loadRegistries();renderRegisterPane();
  }catch(e){alert('Kunde inte ändra status: '+e.message)}
}
async function addRegisterRow(kind){
  if(!isAdmin())return;
  try{
    const table=registerTable(kind);
    let payload;
    if(kind==='activities'){
      const name=prompt('Namn på aktivitet:'); if(!name)return;
      payload={name:name.trim(),code:safeCode(name),is_active:true,sort_order:(Math.max(0,...registries.activities.map(x=>+x.sort_order||0))+10)};
    }else if(kind==='models'){
      const name=prompt('Namn på intensitetsmodell:'); if(!name)return;
      payload={name:name.trim(),code:safeCode(name),value_mode:'exact',unit_label:'',is_active:false,sort_order:(Math.max(0,...registries.models.map(x=>+x.sort_order||0))+10)};
    }else{
      const text=prompt(kind==='moments'?'Nytt moment:':'Ny beskrivning:'); if(!text)return;
      payload={text:text.trim(),is_active:true,sort_order:(Math.max(0,...registries[kind].map(x=>+x.sort_order||0))+10)};
    }
    await api(table,{method:'POST',headers:{'Prefer':'return=minimal'},body:JSON.stringify(payload)});
    await loadRegistries();renderRegisterPane();
  }catch(e){alert('Kunde inte skapa: '+e.message)}
}
async function addIntensityValue(modelId){
  if(!isAdmin())return;
  try{
    const label=prompt('Etikett för värdet/zonen:'); if(!label)return;
    const siblings=registries.values.filter(v=>v.intensity_model_id===modelId);
    const payload={intensity_model_id:modelId,label:label.trim(),code:safeCode(label),color_hex:'#888888',text_color_hex:'#ffffff',is_active:true,sort_order:(Math.max(0,...siblings.map(x=>+x.sort_order||0))+10)};
    await api('intensity_values',{method:'POST',headers:{'Prefer':'return=minimal'},body:JSON.stringify(payload)});
    await loadRegistries();renderRegisterPane();
  }catch(e){alert('Kunde inte skapa värde: '+e.message)}
}

function setSync(state,msg){
  const el=document.querySelector('#syncState');
  if(!el)return;
  el.className='sync '+state;
  el.innerHTML=`<span class="sync-dot"></span>${msg}`;
}
async function loadPasses(){
  const cached=loadCache();
  // Beta 1.01: built-in demo passes are no longer shown. Keep only real cached passes.
  const cachedReal=cached.filter(p=>p.id!=='demo-short' && p.id!=='demo-local' && !p.builtIn);
  const legacyLocal=cachedReal.filter(p=>!p.remote).map(p=>({...p,legacyLocal:true,visibility:'private'}));
  passes=cachedReal;
  list();
  setSync('work','Synkar...');
  try{
    const rows=await api('passes?select=id,name,parts,updated_at,owner_id,visibility,activity_type_id,intensity_model_id&order=updated_at.desc');
    online=true;

    const remotePasses=(rows||[]).map(r=>({
      id:r.id,
      name:r.name,
      parts:r.parts||[],owner_id:r.owner_id,visibility:r.visibility||'public',activity_type_id:r.activity_type_id,intensity_model_id:r.intensity_model_id,
      remote:true
    }));

    // Centralt lagrade pass är normalläget. Gamla lokala pass behålls endast
    // tills användaren hunnit importera dem som privata.
    passes=[...remotePasses,...legacyLocal];

    cache();
    if(app.querySelector('.cards')){list();setSync('ok','Centralt sparat')}
  }catch(e){
    online=false;
    if(app.querySelector('.cards')){list();setSync('err','Offline · visar senast synkade pass')}
    console.error(e);
  }
}
async function upsertPass(p,isNew){
  if(!online)throw new Error('Ingen anslutning. Passet kan inte sparas förrän Training Player är online.')
  const body={name:p.name,parts:p.parts,updated_at:new Date().toISOString(),visibility:p.visibility||'public',activity_type_id:p.activity_type_id||null,intensity_model_id:p.intensity_model_id||null}; if(auth?.user?.id)body.owner_id=p.owner_id||auth.user.id;
  if(isNew || !p.remote){
    const rows=await api('passes?select=id,name,parts,updated_at,owner_id,visibility,activity_type_id,intensity_model_id',{
      method:'POST',
      headers:{'Prefer':'return=representation'},
      body:JSON.stringify(body)
    });
    const r=rows[0]; return {...p,...r,parts:r.parts||[],remote:true};
  }else{
    const rows=await api('passes?id=eq.'+encodeURIComponent(p.id)+'&select=id,name,parts,updated_at',{
      method:'PATCH',
      headers:{'Prefer':'return=representation'},
      body:JSON.stringify(body)
    });
    const r=rows[0]; return {...p,...r,parts:r.parts||[],remote:true};
  }
}
async function deleteRemote(p){
  if(!online || !p.remote)return;
  await api('passes?id=eq.'+encodeURIComponent(p.id),{method:'DELETE'});
}

function intensityModel(p){return registries.models.find(x=>x.id===p.intensity_model_id)}
function intensityValues(p){return registries.values.filter(v=>v.intensity_model_id===p.intensity_model_id&&v.is_active!==false).sort(regSort)}
// A Borg-compatible model is defined by its exact numeric scale, not by its code/name.
// This also supports copied models (e.g. Soft) with custom colours.
function isBorgScale(p){
 const m=intensityModel(p);
 if(!m)return true;
 if(m.value_mode!=='exact')return false;
 const vals=intensityValues(p);
 const numbers=new Set(vals.map(v=>Number(v.numeric_value)).filter(Number.isFinite));
 return numbers.size===15 && Array.from({length:15},(_,i)=>i+6).every(n=>numbers.has(n));
}
function intensityValue(p,part){
  const model=intensityModel(p);
  if(isBorgScale(p)) {
    const vals=intensityValues(p).filter(v=>v.numeric_value!=null&&+v.numeric_value===+part.borg);
    return vals.find(v=>v.id===part.intensity_value_id)||vals[0]||null;
  }
  const vals=intensityValues(p);
  return vals.find(v=>v.code===part.intensity||v.id===part.intensity||v.label===part.intensity)||vals[0]||null;
}
function borgOptions(p,part){
  const selected=intensityValue(p,part);
  return intensityValues(p).map(v=>`<option value="${escAttr(v.id)}" ${v.id===selected?.id?'selected':''}>${escAttr(v.label)}</option>`).join('')||Array.from({length:15},(_,k)=>`<option value="${k+6}" ${k+6===+part.borg?'selected':''}>${k+6}</option>`).join('');
}
function setBorgChoice(i,value){
  const p=active.p,part=p.parts[i],v=intensityValues(p).find(x=>x.id===value);
  if(v){part.borg=Number(v.numeric_value);part.intensity_value_id=v.id;}
  else if(!intensityValues(p).length&&Number.isFinite(Number(value))){part.borg=Math.max(6,Math.min(20,Number(value)));delete part.intensity_value_id;}
}
function intensityLabel(p,part){
  const model=intensityModel(p);
  if(isBorgScale(p))return String(part.borg??'');
  const v=intensityValue(p,part); if(!v)return part.intensity||'—';
  const unit=model.unit_label||'';
  let range='';
  if(v.min_value!=null&&v.max_value!=null)range=`${v.min_value}–${v.max_value} ${unit}`;
  else if(v.max_value!=null)range=`≤${v.max_value} ${unit}`;
  else if(v.min_value!=null)range=`>${v.min_value} ${unit}`;
  return `${v.label}${range?' · '+range:''}`;
}
function intensityShort(p,part){const m=intensityModel(p);return (isBorgScale(p))?String(part.borg??''):intensityValue(p,part)?.label||part.intensity||'—'}
function intensityRange(p,part){
  const m=intensityModel(p);if(isBorgScale(p))return '';
  const v=intensityValue(p,part);if(!v)return '';
  const unit=m.code==='ftp'?'%':(m.unit_label||'');
  if(v.min_value==null&&v.max_value!=null)return `≤ ${v.max_value} ${unit}`.trim();
  if(v.min_value!=null&&v.max_value==null)return `> ${Number(v.min_value)-1} ${unit}`.trim();
  if(v.min_value!=null&&v.max_value!=null)return `${v.min_value}–${v.max_value} ${unit}`.trim();
  return ''
}
function zoneTextClass(p,part){
  const t=intensityShort(p,part)||'';
  if(t.length>=13)return 'zone-xlong';
  if(t.length>=10)return 'zone-long';
  if(t.length>=7)return 'zone-medium';
  return ''
}
function intensityColor(p,part){const m=intensityModel(p),v=intensityValue(p,part);if(isBorgScale(p))return v?.color_hex||color(part.borg);return v?.color_hex||'#888888'}
function intensityHeight(p,part){const m=intensityModel(p);if(isBorgScale(p))return Math.max(15,(part.borg-6)/14*100);const vals=intensityValues(p),v=intensityValue(p,part),i=Math.max(0,vals.findIndex(x=>x.id===v?.id));return vals.length?Math.max(20,((i+1)/vals.length)*100):50}
function intensityHeading(p){const m=intensityModel(p);return (isBorgScale(p))?'BORG':(m.name||'INTENSITET').toUpperCase()}
// Beta 1.03: presentation metadata lives in the existing parts JSON, avoiding DB migrations.
function presentationMode(p){const m=p?.parts?.[0]?.presentation_mode;return m==='backprofile'?'backprofile':m==='terrain'&&isBorgScale(p)?'terrain':'bars'}
function backEnabled(p){return presentationMode(p)==='backprofile'}
function terrainEnabled(p){return presentationMode(p)!=='bars'}
function hillShape(part){return ['up','down'].includes(part?.profile_shape)?part.profile_shape:'flat'}
function hillStart(p,i){const a=intensityHeight(p,p.parts[i]),b=p.parts[i-1]?intensityHeight(p,p.parts[i-1]):a;return hillShape(p.parts[i])==='up'&&b<a?b:a}
function hillEnd(p,i){const a=intensityHeight(p,p.parts[i]),b=p.parts[i+1]?intensityHeight(p,p.parts[i+1]):a;return hillShape(p.parts[i])==='down'&&b<a?b:a}
function backSvg(p){
 const W=1400,H=260,base=245,T=total(p)||1;let start=0;
 const paths=p.parts.map((part,i)=>{const end=start+W*Math.max(0,sec(part.time))/T;const gap=Math.min(1.5,(end-start)/4);const y=v=>base-235*v/100;const d=`M${start+gap} ${base} V${y(hillStart(p,i))} L${end-gap} ${y(hillEnd(p,i))} V${base} Z`;start=end;return `<path d="${d}" fill="${escAttr(intensityColor(p,part))}"/>`}).join('');
 return `<svg class="terrain-svg backprofile-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Backprofil">${paths}<path d="M0 ${base}H${W}" stroke="#a6b1b8" stroke-width="1"/></svg>`;
}
function profileSvg(p){return backEnabled(p)?backSvg(p):terrainSvg(p)}
function setPresentationMode(value){
 const p=active?.p;if(!p?.parts?.length)return;
 if(value==='terrain' && !isBorgScale(p)){alert('Terrängprofil använder Borg som intensitetsmodell.');return}
 p.parts.forEach(x=>{if(value==='terrain'||value==='backprofile')x.presentation_mode=value;else delete x.presentation_mode});
 drawEdit();
}
function terrainName(part){
 const m=String(part?.moment||'').trim();if(m)return m;
 const v=+part?.borg||12;return v>=17?'Brant backe':v>=14?'Uppförsbacke':'Raksträcka';
}
// Time-proportional SVG with Gaussian smoothing from the approved Preview 2.
// All coordinates are derived from cumulative duration; smoothing never changes timing.
function terrainSvg(p){
 const parts=p?.parts||[],T=total(p)||1,W=1400,H=260,base=245;
 if(!parts.length)return '';
 const starts=[0];parts.forEach(x=>starts.push(starts.at(-1)+Math.max(0,sec(x.time))));
 const levels=parts.map(x=>Math.max(6,Math.min(20,+x.borg||12)));
 function levelAt(t){let i=starts.findIndex((v,j)=>j<parts.length&&t>=v&&t<starts[j+1]);return levels[Math.max(0,i<0?parts.length-1:i)]}
 // Continuous smoothstep transition: no stair-stepping from discrete time samples.
 function smooth(t){
  const width=Math.min(70,Math.max(15,T/16));
  let value=levels[0];
  for(let i=1;i<levels.length;i++){
   const z=Math.max(0,Math.min(1,(t-(starts[i]-width))/(2*width)));
   const eased=z*z*(3-2*z);
   value+=(levels[i]-levels[i-1])*eased;
  }
  return value;
 }
 const y=b=>Math.max(18,Math.min(base-8,211-(b-9)*17.5));
 const pts=Array.from({length:701},(_,i)=>({x:W*i/700,y:y(smooth(T*i/700))}));
 const line='M '+pts.map(v=>v.x.toFixed(2)+' '+v.y.toFixed(2)).join(' L ');
 const fill=line+` L ${W} ${base} L 0 ${base} Z`;
 // Explicit stops at segment midpoints preserve registered Borg colors.
 const colors=parts.map(x=>intensityColor(p,x));
 const stops=parts.map((part,i)=>`<stop offset="${(100*(starts[i]+sec(part.time)/2)/T).toFixed(3)}%" stop-color="${escAttr(colors[i])}"/>`).join('');
 const id='terrain-'+Math.random().toString(36).slice(2,10);
 return `<svg class="terrain-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Terrängprofil med Borg-färger"><defs><linearGradient id="${id}-line" x1="0" y1="0" x2="1" y2="0">${stops}</linearGradient></defs><path d="${fill}" fill="url(#${id}-line)" opacity=".18"/><path d="${line}" stroke="url(#${id}-line)" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" fill="none"/><path d="M0 ${base}H${W}" stroke="#a6b1b8" stroke-width="1"/><line class="terrain-marker" x1="0" x2="0" y1="10" y2="${base}" stroke="white" stroke-width="3"/></svg>`;
}
function profileMarkup(p,cls,position=null){
 if(!terrainEnabled(p))return bars(p,cls);
 const pct=Math.max(0,Math.min(100,100*(position||0)/(total(p)||1)));
 return `<div class="${cls} terrain-container">${profileSvg(p)}${position==null?'':`<div class="terrain-playhead" style="left:${pct}%"></div>`}</div>`;
}
function bars(p,cls='mini'){let T=total(p)||1;return `<div class="${cls}">${p.parts.map(x=>`<div class="bar" title="${escAttr(intensityLabel(p,x))}" style="width:${sec(x.time)/T*100}%;height:${intensityHeight(p,x)}%;background:${intensityColor(p,x)}"></div>`).join('')}</div>`}

function activityName(p){return registries.activities.find(x=>x.id===p.activity_type_id)?.name||'Spinning'}
function modelName(p){return registries.models.find(x=>x.id===p.intensity_model_id)?.name||'Borg'}
function list(){
  statsFinish(false);stop();if(liveSession?.status==='finished'){liveSession=null;anonymousProToken=null} setAppBrand(); setHomeButton(false);
  const legacyCount=passes.filter(p=>p.legacyLocal).length;
  app.innerHTML=`${userTools()}<div class="toprow"><div><h1>Mina pass</h1><div class="muted">${auth?'Inloggad som '+escAttr(currentProfile?.display_name||auth.user?.email||'användare')+' · '+roleLabel(currentProfile?.role):'Publika pass kan köras utan inloggning'} <span id="syncState" class="sync"><span class="sync-dot"></span></span></div></div><div class="toprow-actions">${isSuper()?`<button onclick="showMusicImport()">📄 SKAPA PASS FRÅN FIL</button>`:''}${auth?`<button class="primary" onclick="edit()">+ SKAPA NYTT PASS</button>`:''}</div></div>
  ${legacyCount?`<div class="legacy-banner"><b>${legacyCount} äldre lokalt ${legacyCount===1?'pass':'sparade pass'} hittades.</b> Flytta ${legacyCount===1?'det':'dem'} till Mina Pass så sparas ${legacyCount===1?'det':'de'} centralt som Privat.</div>`:''}
  <div class="cards">${passes.map((p,i)=>`<div class="card pass-card"><div class="pass-card-select" role="button" tabindex="0" aria-label="Välj ${escAttr(p.name)}" onclick="run(${i})" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();run(${i})}"><h2>${escAttr(p.name)}</h2><div><span class="badge">${activityName(p)}</span><span class="badge">${modelName(p)}</span>${p.builtIn?`<span class="badge">Demo</span>`:`<span class="badge">${p.visibility==='private'?'🔒 Privat':'🌐 Publikt'}</span>`}${auth&&p.remote?`<span class="badge ownerbadge">👤 ${escAttr(ownerName(p))}</span>`:''}</div><div class="muted" style="margin-top:8px">${fmt(total(p))} · ${p.parts.length} delar</div>${p.legacyLocal?`<div class="pass-storage legacy"><i></i>Äldre lokalt pass · flytta till Mina Pass</div>`:p.remote?`<div class="pass-storage remote"><i></i>Centralt sparat</div>`:''}${profileMarkup(p,'mini')}</div>
  <div class="actions"><button class="primary" onclick="run(${i})">VÄLJ PASS</button>${p.legacyLocal?`${auth?`<button onclick="importLocalPass(${i})">SPARA SOM PRIVAT</button>`:`<button onclick="login()">LOGGA IN FÖR ATT SPARA</button>`}`:auth&&canEditPass(p)?`<button onclick="edit(${i})">REDIGERA</button><button onclick="duplicate(${i})">DUPLICERA</button><button onclick="del(${i})">RADERA</button>`:auth&&(p.remote||p.builtIn)?`<button onclick="duplicate(${i})">DUPLICERA</button>`:''}</div></div>`).join('')}</div>`;
  setSync(online?'ok':'err',online?'Centralt sparat':'Offline · visar senast synkade pass');
}
async function edit(i){
  if(!auth){login();return}
  if(i!=null && passes[i]?.legacyLocal){alert('Flytta först det äldre lokala passet till Mina Pass som Privat.');return}
  if(i!=null && !canEditPass(passes[i])){alert('Du kan bara redigera pass som du äger. Super User kan redigera alla pass.');return}
  stop(); setAppBrand(); setHomeButton(true);
  if(!registries.activities.length || !registries.models.length){
    await loadRegistries();
  }
  if(!registries.activities.length || !registries.models.length){
    app.innerHTML=`<div class="registry-error"><h1>Register kunde inte laddas</h1><p>Aktivitet och intensitetsmodell måste hämtas från databasen innan passet kan redigeras.</p><p class="muted">${registryErrors.join('<br>')||'Kontrollera databasbehörigheter för registertabellerna.'}</p><div class="actions"><button class="primary" onclick="edit(${i==null?'null':i})">FÖRSÖK IGEN</button><button onclick="list()">MINA PASS</button></div></div>`;
    return;
  }
  let borg=registries.models.find(x=>x.code==='borg'), spin=registries.activities.find(x=>x.code==='spinning');
  let p=i==null?{id:null,name:'Nytt pass',visibility:'private',owner_id:auth.user.id,activity_type_id:spin?.id||registries.activities[0]?.id||null,intensity_model_id:borg?.id||registries.models[0]?.id||null,parts:[{id:1,time:'5:00',borg:10,moment:'Uppvärmning',instruction:''}],remote:false}:structuredClone(passes[i]);
  if(!p.activity_type_id) p.activity_type_id=spin?.id||registries.activities[0]?.id||null;
  if(!p.intensity_model_id) p.intensity_model_id=borg?.id||registries.models[0]?.id||null;
  active={p,i}; drawEdit();
}
function escAttr(v){return String(v??'').replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;')}
function drawEdit(focus=null){
  let p=active.p; const model=registries.models.find(x=>x.id===p.intensity_model_id); const isBorg=isBorgScale(p);
  const pageTitle=active.i==null?'Skapa nytt pass':'Redigera pass';
  app.innerHTML=`<div class="editor-head"><div><h1>${pageTitle}</h1><div class="muted">Direktredigera tabellen. Moment och beskrivning har förslag men tillåter egen text.</div></div></div><div class="editor${backEnabled(p)?' back-editor':''}">
  <input class="name" id="pname" value="${escAttr(p.name)}" oninput="active.p.name=this.value">
  ${p.music_import?`<div class="music-editor-summary"><span>🎵</span><div><b>${escAttr(p.music_import.title||'Importerad musiklista')}</b><small>${p.music_import.track_count||0} låtar${p.music_import.pause_count?` · ${p.music_import.pause_count} pauser`:''} · ${fmt(p.music_import.total_sec||0)}</small></div></div>`:''}
  <div class="meta-grid"><div class="field"><label>Aktivitet</label><select onchange="active.p.activity_type_id=this.value;drawEdit()">${registries.activities.filter(x=>x.is_active!==false).map(x=>`<option value="${x.id}" ${x.id===p.activity_type_id?'selected':''}>${x.name}</option>`).join('')}</select></div><div class="field"><label>Intensitetsmodell</label><select onchange="active.p.intensity_model_id=this.value;if(!isBorgScale(active.p))active.p.parts.forEach(x=>{if(x.presentation_mode==='terrain')delete x.presentation_mode});const v=intensityValues(active.p)[0];if(v)active.p.parts.forEach(x=>{x.intensity=v.code;delete x.intensity_value_id});drawEdit()">${registries.models.filter(x=>x.is_active!==false).map(x=>`<option value="${x.id}" ${x.id===p.intensity_model_id?'selected':''}>${x.name}</option>`).join('')}</select></div><div class="field"><label>Visning</label><select onchange="setPresentationMode(this.value)"><option value="bars" ${presentationMode(p)==='bars'?'selected':''}>Staplar (standard)</option>${isBorg?`<option value="terrain" ${presentationMode(p)==='terrain'?'selected':''}>Terrängprofil</option>`:''}<option value="backprofile" ${backEnabled(p)?'selected':''}>Backprofil</option></select></div>${isSuper()?`<div class="field owner-field"><label>Ägare</label><select onchange="active.p.owner_id=this.value">${profiles.filter(x=>x.is_active!==false).map(x=>`<option value="${x.user_id}" ${x.user_id===p.owner_id?'selected':''}>${escAttr(x.display_name||'Användare')} · ${roleLabel(x.role)}</option>`).join('')}</select></div>`:`<div class="field owner-field"><label>Ägare</label><div class="readonly-field">${escAttr(ownerName(p))}</div></div>`}</div>
  <div class="visibility"><b>Synlighet:</b><label><input type="radio" name="vis" ${p.visibility!=='private'?'checked':''} onchange="active.p.visibility='public'"> 🌐 Publikt</label><label><input type="radio" name="vis" ${p.visibility==='private'?'checked':''} onchange="active.p.visibility='private'"> 🔒 Privat</label></div>
  ${profileMarkup(p,'profile editor-profile')}
  ${backEnabled(p)?'<p class="muted">Uppför utgår från föregående blocks lägre intensitet, nedför från nästa blocks lägre intensitet. Saknas en lägre grannnivå visas blocket plant.</p>':''}
  <div class="row row-head"><span>#</span><span>Tid</span><span>Intensitet</span><span>Moment</span><span>Beskrivning</span>${backEnabled(p)?'<span>Profil</span>':''}<span></span></div>
  <div id="rows">${p.parts.map((x,j)=>`${j>0?`<div class="insert-block"><button type="button" onclick="insertPartAt(${j})">＋ Infoga block</button></div>`:''}${x.music_labels?.length?`<div class="music-block-label"><span>🎵</span><span>${x.music_labels.map(escAttr).join(' · ')}</span></div>`:''}<div class="row editor-block" data-row="${j}" ondragover="blockDragOver(event,${j})" ondragleave="blockDragLeave(event)" ondrop="blockDrop(event,${j})"><b>${j+1}</b>
  <input data-field="time" value="${escAttr(x.time)}" oninput="setPart(${j},'time',this.value)" onkeydown="editorKey(event,${j},'time')">
  ${isBorg?`<select data-field="borg" class="borginput" onchange="setBorgChoice(${j},this.value);this.style.setProperty('--intensity-color',intensityColor(active.p,active.p.parts[${j}]));refreshProfile()" onkeydown="editorKey(event,${j},'borg')" style="--intensity-color:${intensityColor(p,x)}">${borgOptions(p,x)}</select>`:`<select data-field="borg" class="borginput" onchange="setPart(${j},'intensity',this.value);this.style.setProperty('--intensity-color',intensityColor(active.p,active.p.parts[${j}]));refreshProfile()" onkeydown="editorKey(event,${j},'borg')" style="--intensity-color:${intensityColor(p,x)}">${intensityValues(p).map(v=>`<option value="${escAttr(v.code)}" ${v.code===(x.intensity||intensityValues(p)[0]?.code)?'selected':''}>${escAttr(v.label)}${v.min_value!=null||v.max_value!=null?' · '+(v.min_value==null?'≤'+v.max_value:v.max_value==null?'>'+v.min_value:v.min_value+'–'+v.max_value)+' '+escAttr(model?.unit_label||''):''}</option>`).join('')}</select>`}
  ${comboField('moment',j,x.moment,'Moment','moments')}
  ${comboField('instruction',j,x.instruction,'Beskrivning','descriptions','instruction')}
  ${backEnabled(p)?`<select class="hill-select" aria-label="Profil för block ${j+1}" onchange="setPart(${j},'profile_shape',this.value)">${[['flat','▬ Plan'],['up','↗ Uppför'],['down','↘ Nedför']].map(([v,label])=>`<option value="${v}" ${hillShape(x)===v?'selected':''}>${label}</option>`).join('')}</select>`:''}
  <div class="rowtools"><button type="button" class="iconbtn small drag-handle" title="Dra för att flytta block" aria-label="Dra för att flytta block" draggable="true" ondragstart="blockDragStart(event,${j})" ondragend="blockDragEnd(event)" onpointerdown="blockPointerStart(event,${j})" onpointermove="blockPointerMove(event)" onpointerup="blockPointerEnd(event)" onpointercancel="blockPointerCancel(event)">⋮⋮</button>${j<p.parts.length-1?`<button class="iconbtn small" title="Slå ihop med nästa block" onclick="mergePartWithNext(${j})">⇥</button>`:''}<button class="iconbtn small" title="Duplicera block" onclick="duplicatePart(${j})">⧉</button><button class="iconbtn small danger" title="Ta bort block" onclick="removePart(${j})">×</button></div></div>`).join('')}</div>
  <div class="editor-actions-sticky"><div class="editor-total"><b>Total tid: <span id="editorTotal">${fmt(total(p))}</span></b></div><div class="actions editor-actions"><button onclick="addPart(null,true)">+ LÄGG TILL BLOCK</button><button onclick="preview()">▶ PROVKÖR</button><button class="primary" onclick="saveEdit()">SPARA PASS</button></div></div></div>`;
  if(focus) requestAnimationFrame(()=>focusEditor(focus.row,focus.field));
}
function comboItems(kind){return (registries[kind]||[]).filter(x=>x.is_active!==false).map(x=>x.text).filter(Boolean)}
function comboField(key,row,value,placeholder,kind,extraClass=''){
  return `<div class="combo-wrap ${extraClass}"><input data-field="${key}" data-row="${row}" data-key="${key}" data-combo="${kind}" value="${escAttr(value||'')}" placeholder="${placeholder}" autocomplete="off" onfocus="openCombo(this)" onclick="openCombo(this)" oninput="setPart(${row},'${key}',this.value);openCombo(this)" onkeydown="editorKey(event,${row},'${key}')"><button type="button" class="combo-toggle" tabindex="-1" onclick="toggleCombo(this.previousElementSibling,event)">⌄</button><div class="combo-menu"></div></div>`;
}
function openCombo(input){
  closeCombos(input.closest('.combo-wrap'));
  const wrap=input.closest('.combo-wrap'), menu=wrap?.querySelector('.combo-menu'); if(!menu)return;
  const q=(input.value||'').trim().toLowerCase();
  const items=comboItems(input.dataset.combo).filter(t=>!q||t.toLowerCase().includes(q));
  menu.innerHTML=(items.length?items:['Inga förslag']).map(t=>items.length?`<button type="button" onmousedown="event.preventDefault()" onclick="chooseCombo(this,'${encodeURIComponent(t)}')">${escAttr(t)}</button>`:`<div class="combo-empty">${t}</div>`).join('');
  menu.classList.add('open');
}
function toggleCombo(input,e){if(e)e.stopPropagation();const menu=input.closest('.combo-wrap')?.querySelector('.combo-menu');if(menu?.classList.contains('open'))menu.classList.remove('open');else{input.focus();openCombo(input)}}
function chooseCombo(btn,encoded){const wrap=btn.closest('.combo-wrap'),input=wrap.querySelector('input');const value=decodeURIComponent(encoded);input.value=value;setPart(+input.dataset.row,input.dataset.key,value);wrap.querySelector('.combo-menu')?.classList.remove('open');input.focus()}
function closeCombos(except=null){document.querySelectorAll('.combo-wrap').forEach(w=>{if(w!==except)w.querySelector('.combo-menu')?.classList.remove('open')})}
document.addEventListener('mousedown',e=>{if(!e.target.closest('.combo-wrap'))closeCombos()});
function setPart(i,k,v){active.p.parts[i][k]=k==='borg'?Math.max(6,Math.min(20,+v)):v; const t=document.querySelector('#editorTotal');if(t)t.textContent=fmt(total(active.p));if(k==='time'||k==='profile_shape')refreshProfile()}
function refreshProfile(){const el=document.querySelector('.editor-profile');if(el)el.outerHTML=profileMarkup(active.p,'profile editor-profile')}
function focusEditor(row,field='time'){const el=document.querySelector(`.row[data-row="${row}"] [data-field="${field}"]`);if(el){el.focus();if(el.select)el.select()}}
function addPart(after=null,focus=false){const mode=presentationMode(active.p);const first=intensityValues(active.p)[0];const part={id:Date.now()+Math.random(),time:'2:00',borg:12,intensity:first?.code||'',moment:'',instruction:''};if(mode!=='bars')part.presentation_mode=mode;if(after==null)active.p.parts.push(part);else active.p.parts.splice(after+1,0,part);drawEdit(focus?{row:after==null?active.p.parts.length-1:after+1,field:'time'}:null)}
function duplicatePart(i){const c=structuredClone(active.p.parts[i]);c.id=Date.now()+Math.random();active.p.parts.splice(i+1,0,c);drawEdit({row:i+1,field:'time'})}
function mergePartWithNext(i){
  if(!active?.p?.parts?.[i]||!active.p.parts[i+1])return;
  const a=active.p.parts[i],b=active.p.parts[i+1];
  a.time=fmt(sec(a.time)+sec(b.time));
  a.music_refs=[...(a.music_refs||[]),...(b.music_refs||[])];
  a.music_labels=[...(a.music_labels||[]),...(b.music_labels||[])];
  if(!a.moment&&b.moment)a.moment=b.moment;
  if(!a.instruction&&b.instruction)a.instruction=b.instruction;
  active.p.parts.splice(i+1,1);
  drawEdit({row:i,field:'time'});
}
function removePart(i){if(active.p.parts.length>1){const mode=presentationMode(active.p);active.p.parts.splice(i,1);if(mode!=='bars')active.p.parts[0].presentation_mode=mode;drawEdit({row:Math.min(i,active.p.parts.length-1),field:'time'})}}
function insertPartAt(index){
  const mode=presentationMode(active.p);
  const first=intensityValues(active.p)[0];
  const part={id:Date.now()+Math.random(),time:'2:00',borg:12,intensity:first?.code||'',moment:'',instruction:''};
  if(mode!=='bars')part.presentation_mode=mode;active.p.parts.splice(index,0,part);
  drawEdit({row:index,field:'time'});
}
let blockDragIndex=null,blockDropSlot=null,blockPointerState=null;
function clearBlockDropMarks(){document.querySelectorAll('.editor-block').forEach(r=>r.classList.remove('drop-before','drop-after','dragging'))}
function dropSlotForEvent(e,rowIndex){
  const row=e.target.closest('.editor-block')||document.querySelector(`.editor-block[data-row="${rowIndex}"]`);
  if(!row)return rowIndex;
  const rect=row.getBoundingClientRect();
  return rowIndex+(e.clientY>rect.top+rect.height/2?1:0);
}
function markDropSlot(slot){
  document.querySelectorAll('.editor-block').forEach(r=>r.classList.remove('drop-before','drop-after'));
  const n=active.p.parts.length;
  if(slot<=0){document.querySelector('.editor-block[data-row="0"]')?.classList.add('drop-before');return}
  if(slot>=n){document.querySelector(`.editor-block[data-row="${n-1}"]`)?.classList.add('drop-after');return}
  document.querySelector(`.editor-block[data-row="${slot}"]`)?.classList.add('drop-before');
}
function movePartToSlot(from,slot){
  if(from==null||slot==null)return;
  let target=slot;
  if(from<target)target--;
  if(target===from||target<0||target>=active.p.parts.length)return;
  const [part]=active.p.parts.splice(from,1);
  active.p.parts.splice(target,0,part);
  drawEdit();
}
function blockDragStart(e,i){
  blockDragIndex=i;blockDropSlot=i;
  e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',String(i));
  requestAnimationFrame(()=>document.querySelector(`.editor-block[data-row="${i}"]`)?.classList.add('dragging'));
}
function blockDragOver(e,i){
  if(blockDragIndex==null)return;
  e.preventDefault();e.dataTransfer.dropEffect='move';
  blockDropSlot=dropSlotForEvent(e,i);markDropSlot(blockDropSlot);
}
function blockDragLeave(e){}
function blockDrop(e,i){
  e.preventDefault();
  const slot=blockDropSlot??dropSlotForEvent(e,i),from=blockDragIndex;
  blockDragIndex=null;blockDropSlot=null;clearBlockDropMarks();movePartToSlot(from,slot);
}
function blockDragEnd(e){blockDragIndex=null;blockDropSlot=null;clearBlockDropMarks()}
function blockPointerStart(e,i){
  if(e.pointerType==='mouse')return;
  e.preventDefault();blockPointerState={from:i,slot:i,pointerId:e.pointerId};
  try{e.currentTarget.setPointerCapture(e.pointerId)}catch{}
  document.querySelector(`.editor-block[data-row="${i}"]`)?.classList.add('dragging');
}
function blockPointerMove(e){
  if(!blockPointerState||e.pointerId!==blockPointerState.pointerId)return;
  e.preventDefault();
  const el=document.elementFromPoint(e.clientX,e.clientY),row=el?.closest?.('.editor-block');
  if(!row)return;
  const i=+row.dataset.row,rect=row.getBoundingClientRect();
  blockPointerState.slot=i+(e.clientY>rect.top+rect.height/2?1:0);
  markDropSlot(blockPointerState.slot);
}
function blockPointerEnd(e){
  if(!blockPointerState||e.pointerId!==blockPointerState.pointerId)return;
  const {from,slot}=blockPointerState;blockPointerState=null;clearBlockDropMarks();movePartToSlot(from,slot);
}
function blockPointerCancel(e){blockPointerState=null;clearBlockDropMarks()}

function editorKey(e,row,field){
  const order=['time','borg','moment','instruction']; const idx=order.indexOf(field);
  if(e.key==='Enter'){
    e.preventDefault();
    if(row===active.p.parts.length-1){addPart(row,true)} else focusEditor(row+1,'time');
    return;
  }
  if(e.key==='Tab'&&!e.shiftKey&&row===active.p.parts.length-1&&idx===order.length-1){e.preventDefault();addPart(row,true)}
}
async function saveEdit(){
  active.p.name=document.querySelector('#pname').value||'Namnlöst pass';
  try{
    const saved=await upsertPass(active.p,active.i==null);
    if(active.i==null)passes.unshift(saved);else passes[active.i]=saved;
    cache(); list(); setSync('ok','Centralt sparat');
  }catch(e){
    online=false;
    console.error(e);
    alert('Passet kunde inte sparas centralt. Dina ändringar finns kvar i editorn – försök igen när anslutningen är tillbaka.');
    drawEdit();
  }
}
function preview(){active.p.name=document.querySelector('#pname').value||active.p.name;startPlayer(active.p)}
async function duplicate(i){
  const p=structuredClone(passes[i]); p.id=null; p.remote=false; p.legacyLocal=false; p.builtIn=false; p.owner_id=auth?.user?.id||null; p.visibility='private'; p.name+=' – kopia';
  try{
    const saved=await upsertPass(p,true);
    passes.unshift(saved);cache();list();
  }catch(e){
    online=false;console.error(e);
    alert('Kopian kunde inte sparas centralt. Försök igen när anslutningen är tillbaka.');
  }
}
async function importLocalPass(i){
  if(!auth){login();return}
  if(!online){alert('Training Player måste vara online för att flytta passet till Mina Pass.');return}
  const old=passes[i];
  if(!old?.legacyLocal)return;
  let borg=registries.models.find(x=>x.code==='borg'),spin=registries.activities.find(x=>x.code==='spinning');
  const p=structuredClone(old);
  p.id=null;p.remote=false;p.legacyLocal=false;p.builtIn=false;
  p.owner_id=auth.user.id;p.visibility='private';
  p.activity_type_id=p.activity_type_id||spin?.id||registries.activities[0]?.id||null;
  p.intensity_model_id=p.intensity_model_id||borg?.id||registries.models[0]?.id||null;
  try{
    const saved=await upsertPass(p,true);
    passes.splice(i,1,saved);
    cache();list();
    alert('Passet är nu sparat som Privat i Mina Pass.');
  }catch(e){
    console.error(e);alert('Passet kunde inte flyttas till Mina Pass: '+e.message);
  }
}
async function del(i){
  if(!confirm('Radera passet?'))return;
  const p=passes[i];
  try{await deleteRemote(p)}catch(e){online=false;console.error(e)}
  passes.splice(i,1);cache();list();
}

// A selected workout is not a running workout: the clock and statistics start only on Start.
async function run(i){
  if(preparedPass)return;
  const p=passes[i];
  if(!p?.parts?.length || total(p)<=0)return;
  stop();statsFinish(false);
  liveSession=null;anonymousProToken=null;
  active={p};elapsed=0;clockBaseMs=0;clockAnchorLocalMs=null;running=false;
  const eligible=!!(p.remote && p.id && !p.legacyLocal && (p.visibility==='public'||auth?.user?.id));
  const preparation={p,pending:eligible,closing:false,error:''};
  preparedPass=preparation;
  setBrand('FRISKIS TRAINING PLAYER','');setHomeButton(false);
  drawPreparedPass();
  if(!eligible)return;
  try{
    // Preserve the central Auto-Pro setting and Super User pilot access.
    let automatic=false;
    try{automatic=await fetchAutoProSetting(typeof AbortSignal.timeout==='function'?{signal:AbortSignal.timeout(6000)}:{})}
    catch(e){console.warn('Kunde inte kontrollera automatisk Pro-start',e);if(!isSuper())preparation.error='Anslutning i appen är inte tillgänglig. Du kan ändå starta passet.';}
    if(automatic||isSuper()){
      const session=await createLiveSession(p,automatic);
      if(!session?.id)throw new Error('Inget sessions-ID returnerades');
      liveSession=session;
    }
  }catch(e){
    console.warn('Kunde inte öppna Pro-session; standardpass är fortfarande tillgängligt',e);
    preparation.error='Anslutning i appen är inte tillgänglig. Du kan ändå starta passet.';
  }finally{
    preparation.pending=false;
    if(preparedPass===preparation){
      drawPreparedPass();
    }
  }
}

function preparedProfile(p){
  const T=total(p)||1;
  return `<div class="prepared-profile${terrainEnabled(p)?' prepared-terrain':''}">${terrainEnabled(p)?profileSvg(p):p.parts.map(x=>`<div class="bar" style="width:${sec(x.time)/T*100}%;height:${intensityHeight(p,x)}%;--bar-color:${intensityColor(p,x)}"></div>`).join('')}</div>`;
}
function drawPreparedPass(){
  const preparation=preparedPass;
  if(!preparation)return;
  const {p,pending,closing,error}=preparation;
  const busy=pending||closing;
  const open=!!liveSession?.id && liveSession.status==='ready';
  app.innerHTML=`<section class="prepared-pass">
    <div class="prepared-heading"><div class="prepared-meta">${escAttr(activityName(p))} · ${escAttr(modelName(p))}</div><h1>${escAttr(p.name)}</h1><div class="prepared-duration">${fmt(total(p))}</div></div>
    ${preparedProfile(p)}
    <div class="prepared-actions"><button type="button" onclick="cancelLiveSession()" ${busy?'disabled':''}>‹ TILLBAKA</button><button type="button" class="primary" onclick="startPreparedPass()" ${busy?'disabled':''}>▶ STARTA PASS</button></div>
    <div class="prepared-feedback" role="status">${pending?'Öppnar passet…':closing?'Stänger passet…':escAttr(error)}</div>
    <div class="prepared-connection" ${open?'':'hidden'}>
      <div>Passet är öppet för anslutning</div>
    </div>
  </section>`;
}
function startPreparedPass(){
  if(!preparedPass||preparedPass.pending||preparedPass.closing)return;
  const p=preparedPass.p;
  preparedPass=null;
  // These calls stay in the click handler for fullscreen and audio permission.
  if(liveSession?.id)startProPass(p);
  else{liveSession=null;anonymousProToken=null;startPlayer(p)}
}

function currentPositionMs(){
  const max=Math.max(0,total(active?.p||{parts:[]})*1000);
  const value=running&&clockAnchorLocalMs!=null?clockBaseMs+(Date.now()-clockAnchorLocalMs):clockBaseMs;
  return Math.max(0,Math.min(max,value||0));
}
function applyClockPosition(positionMs,isRunning=running){
  clockBaseMs=Math.max(0,Math.min(total(active?.p||{parts:[]})*1000,Number(positionMs)||0));
  clockAnchorLocalMs=isRunning?Date.now():null;
  elapsed=Math.floor(clockBaseMs/1000);
}
function blockIndexAtMs(positionMs){
  if(!active?.p?.parts?.length)return 0;
  let pos=Math.max(0,Number(positionMs)||0),acc=0;
  for(let i=0;i<active.p.parts.length;i++){
    acc+=sec(active.p.parts[i].time)*1000;
    if(pos<acc)return i;
  }
  return active.p.parts.length-1;
}
function snapshotBlock(part,index,p){
  const m=intensityModel(p),v=intensityValue(p,part);
  const targets={
    intensityCode:(isBorgScale(p))?String(part.borg??''):String(part.intensity||v?.code||''),
    intensityLabel:intensityLabel(p,part)||'',
    intensityValue:(isBorgScale(p))?(Number(part.borg)||null):(v?.numeric_value??null),
    intensityMin:v?.min_value??null,
    intensityMax:v?.max_value??null,
    unit:m?.unit_label||''
  };
  if(m?.code==='ftp'){targets.ftpMin=v?.min_value??null;targets.ftpMax=v?.max_value??null}
  return {
    id:String(part.id??index+1),order:index,name:part.moment||'',durationSec:sec(part.time),
    ...(backEnabled(p)?{profileShape:hillShape(part),profileStartHeightPercent:hillStart(p,index),profileEndHeightPercent:hillEnd(p,index)}:{}),description:part.instruction||'',color:intensityColor(p,part),intensityHeightPercent:intensityHeight(p,part),targets
  };
}
function buildPassSnapshot(p){
  const a=registries.activities.find(x=>x.id===p.activity_type_id),m=intensityModel(p);
  return {
    schemaVersion:1,passId:p.id,name:p.name,
    ...(currentProfile?.display_name?{hostName:currentProfile.display_name}:{}),
    host:{userId:auth?.user?.id||null,displayName:currentProfile?.display_name||null},
    activity:{id:p.activity_type_id||null,code:a?.code||null,name:a?.name||activityName(p)},
    intensityModel:{id:p.intensity_model_id||null,code:m?.code||null,name:m?.name||modelName(p),unit:m?.unit_label||''},
    presentationMode:presentationMode(p),totalDurationSec:total(p),blocks:p.parts.map((x,i)=>snapshotBlock(x,i,p))
  };
}
async function createLiveSession(p,automatic=false){
  if(!automatic&&!isSuper())throw new Error('Kör med Pro är bara tillgängligt för Super Users under piloten.');
  if(!p?.remote||!p?.id)throw new Error('Passet måste vara centralt sparat innan det kan köras med Pro.');
  const snapshot=buildPassSnapshot(p);
  if(automatic && !auth?.user?.id){
    const result=await api('rpc/tp_start_anonymous_pro',{method:'POST',body:JSON.stringify({p_pass_id:p.id,p_snapshot:snapshot})});
    if(!result?.session?.id || !result?.control_token)throw new Error('Inget sessions-ID eller kontrollnyckel returnerades');
    anonymousProToken=result.control_token;
    return result.session;
  }
  anonymousProToken=null;
  const rows=await api('live_sessions',{method:'POST',headers:{'Prefer':'return=representation'},body:JSON.stringify({
    pass_id:p.id,host_user_id:auth.user.id,status:'ready',current_block_index:0,
    started_at:null,clock_anchor_at:null,position_ms:0,countdown_ends_at:null,pass_snapshot:snapshot,ended_at:null
  })});
  return Array.isArray(rows)?rows[0]:rows;
}
async function patchLiveSession(patch){
  if(!liveSession?.id)return null;
  const sessionId=liveSession.id;
  const rows=anonymousProToken
    ? await api('rpc/tp_update_anonymous_pro',{method:'POST',body:JSON.stringify({p_session_id:sessionId,p_control_token:anonymousProToken,p_patch:patch})})
    : await api('live_sessions?id=eq.'+encodeURIComponent(sessionId),{method:'PATCH',headers:{'Prefer':'return=representation'},body:JSON.stringify(patch)});
  const row=Array.isArray(rows)?rows[0]:rows;
  if(liveSession?.id!==sessionId)return row;
  if(row)liveSession={...liveSession,...row};else liveSession={...liveSession,...patch};
  return liveSession;
}
async function syncLiveSession(statusOverride=null){
  if(!liveSession?.id)return;
  const pos=Math.round(currentPositionMs());
  const status=statusOverride||liveSession.status||'ready';
  const anchorIso=new Date().toISOString();
  const patch={status,current_block_index:blockIndexAtMs(pos),position_ms:pos,updated_at:anchorIso};
  patch.clock_anchor_at=status==='running'?anchorIso:null;
  if(status!=='countdown')patch.countdown_ends_at=null;
  liveSession={...liveSession,...patch};
  if(status==='running'&&!liveSession.started_at)patch.started_at=patch.clock_anchor_at;
  if(status==='finished')patch.ended_at=new Date().toISOString();
  try{await patchLiveSession(patch)}catch(e){console.error('Kunde inte synka Pro-session',e);alert('Pro-sessionen kunde inte synkas. Kontrollera anslutningen innan passet fortsätter.');}
}
function startProPass(p=active?.p){
  requestAutomaticFullscreen();
  if(!p)return;
  active={p};elapsed=0;clockBaseMs=0;clockAnchorLocalMs=null;running=false;
  if(settings.soundPrestart||settings.soundBlock)unlockAudio();
  setBrand(p.name,'PRO SESSION');setHomeButton(false);
  statsFinish(false);statsNewRun(p);applyClockPosition(0,false);running=false;beginPass(settings.prestart||0);
}
async function cancelLiveSession(){
  const preparation=preparedPass;
  if(!preparation||preparation.pending||preparation.closing)return;
  preparation.closing=true;preparation.error='';drawPreparedPass();
  try{
    if(liveSession?.id){
      const endedAt=new Date().toISOString();
      await patchLiveSession({status:'finished',current_block_index:0,position_ms:0,clock_anchor_at:null,countdown_ends_at:null,ended_at:endedAt,updated_at:endedAt});
    }
  }catch(e){
    console.warn('Kunde inte stänga det öppna passet',e);
    preparation.closing=false;preparation.error='Passet kunde inte stängas. Försök igen.';
    drawPreparedPass();return;
  }
  preparedPass=null;liveSession=null;anonymousProToken=null;
  stop();list();
}

function proStatusBadge(){
  if(!liveSession)return '';
  const status=liveSession.status||'ready';
  const label=({ready:'REDO',countdown:'STARTAR',running:'KÖR',paused:'PAUS',finished:'AVSLUTAD'})[status]||status.toUpperCase();
  return `<span class="pro-live-status">PRO · ${label}</span>`;
}

function unlockAudio(){
 try{
  if(!beep.countdown){
   beep.countdown=new Audio('beep-countdown.wav');
   beep.block=new Audio('beep-block.wav');
   beep.countdown.preload='auto';
   beep.block.preload='auto';
   beep.countdown.load();
   beep.block.load();
  }
 }catch(e){console.warn('Audio setup failed',e)}
}

// Beta 1.01: qualified playback statistics. No writes before 120 seconds of active playback.
const STATS_MIN_MS=120000;
let statsRun=null;
function statsNewRun(p){
 statsRun={id:crypto.randomUUID(),secret:crypto.randomUUID(),pass:p,mode:liveSession?'pro':'standard',host:auth?.user?.id||null,
  startedAt:new Date().toISOString(),activeMs:0,anchor:null,registered:false,ended:false,writing:Promise.resolve()};
}
function statsActiveMs(){return statsRun?statsRun.activeMs+(statsRun.anchor?Math.max(0,Date.now()-statsRun.anchor):0):0}
function statsPause(){if(statsRun?.anchor){statsRun.activeMs=statsActiveMs();statsRun.anchor=null}}
function statsPlay(){if(!statsRun||statsRun.ended)return;if(!statsRun.anchor)statsRun.anchor=Date.now()}
function statsRpc(name,payload){return api('rpc/'+name,{method:'POST',headers:{'Prefer':'return=minimal'},body:JSON.stringify(payload)})}
function statsQueue(fn){
 const s=statsRun;if(!s)return;
 s.writing=s.writing.catch(()=>{}).then(fn).catch(e=>console.warn('Passstatistik kunde inte sparas',e));
}
function statsQualify(force=false){
 const s=statsRun;if(!s||s.ended||s.registered||(!force&&statsActiveMs()<STATS_MIN_MS))return;
 s.registered=true;const recordedSeconds=Math.floor(statsActiveMs()/1000);
 statsQueue(()=>statsRpc('record_pass_playback',{
  p_id:s.id,p_secret:s.secret,p_pass_id:s.pass.remote?s.pass.id:null,p_pass_name:s.pass.name,
  p_activity:activityName(s.pass),p_mode:s.mode,p_host:s.host,p_started_at:s.startedAt,
  p_planned_seconds:total(s.pass),p_active_seconds:recordedSeconds
 }));
}
function statsFinish(completed){
 const s=statsRun;if(!s||s.ended)return;
 statsPause();const seconds=Math.floor(s.activeMs/1000);
 statsQualify(completed&&total(s.pass)<120);
 if(s.registered){statsQueue(()=>statsRpc('finish_pass_playback',{
  p_id:s.id,p_secret:s.secret,p_active_seconds:seconds,p_completed:completed
 }));}
 s.ended=true;statsRun=null;
}
function statsHeartbeat(){
 const s=statsRun;if(!s||s.ended||!running)return;
 statsQualify();
 if(s.registered){const seconds=Math.floor(statsActiveMs()/1000);if(seconds-(s.lastSent||0)>=30){s.lastSent=seconds;statsQueue(()=>statsRpc('heartbeat_pass_playback',{p_id:s.id,p_secret:s.secret,p_active_seconds:seconds}));}}
}

function startPlayer(p){
 requestAutomaticFullscreen();
 // Lås upp Web Audio direkt i användarens klickhändelse (viktigt i Safari/iPad).
 if(settings.soundPrestart||settings.soundBlock)unlockAudio();
 stop();statsFinish(false);statsNewRun(p);setBrand(p.name,'');setHomeButton(false);active={p};elapsed=0;clockBaseMs=0;clockAnchorLocalMs=null;
 beginPass(settings.prestart||0);
}
function beginPass(n){if(n)runPrestart(n);else{running=true;statsPlay();clockAnchorLocalMs=Date.now();if(liveSession)void syncLiveSession('running');saveSession();startTicker();drawLive()}}
function beep(freq=880,duration=.11){
 try{
  if(!beep.countdown)unlockAudio();
  const a=(freq>=1000?beep.block:beep.countdown);
  if(!a)return;
  a.muted=false;
  a.currentTime=0;
  const p=a.play();
  if(p&&p.catch)p.catch(e=>console.warn('Audio play failed',e));
 }catch(e){console.warn('Audio beep failed',e)}
}
function runPrestart(n){
 let left=n;
 if(liveSession){
   const countdownEndsAt=new Date(Date.now()+n*1000).toISOString();
   liveSession={...liveSession,status:'countdown',countdown_ends_at:countdownEndsAt,position_ms:0,current_block_index:0,clock_anchor_at:null};
   void patchLiveSession({status:'countdown',countdown_ends_at:countdownEndsAt,position_ms:0,current_block_index:0,clock_anchor_at:null});
 }
 const render=()=>app.innerHTML=`<div class="overlay"><div><h2>PASS STARTAR OM</h2><div class="prestart-number ${left<=3?'pulse':''}">${left}</div>${liveSession?'<div class="pro-countdown-label">TRAINING PLAYER PRO · STARTAR</div>':''}</div></div>`;
 render();
 prestartTimer=setInterval(()=>{left--;if(left<=0){clearInterval(prestartTimer);prestartTimer=null;running=true;statsPlay();clockAnchorLocalMs=Date.now();if(liveSession)void syncLiveSession('running');saveSession();startTicker();drawLive()}else{if(settings.soundPrestart&&left<=3)beep(left===1?1100:880,left===1?.18:.10);render()}},1000);
}
function state(){let p=active.p,c=0;for(let i=0;i<p.parts.length;i++){let d=sec(p.parts[i].time);if(elapsed<c+d)return{i,part:p.parts[i],into:elapsed-c,left:d-(elapsed-c)};c+=d}return{i:p.parts.length-1,part:p.parts.at(-1),into:sec(p.parts.at(-1).time),left:0}}
function switchView(){liveView=liveView==='clean'?'dashboard':'clean';localStorage.setItem('friskis-live-view',liveView);drawLive()}
function finishScreen(){statsFinish(true);if(liveSession){applyClockPosition(total(active.p)*1000,false);void syncLiveSession('finished')}endPlaybackUI();setBrand(active.p.name,'');setHomeButton(true);app.innerHTML=`<div class="finish"><div><img class="finish-logo" src="friskis-logo.png" alt=""><h1>PASS KLART!</h1><p>Bra jobbat</p><div class="actions" style="justify-content:center;margin-top:30px"><button class="primary" onclick="restartPass()">▶ KÖR IGEN</button><button onclick="list()">MINA PASS</button></div></div></div>`}
function restartPass(){requestAutomaticFullscreen();liveSession=null;statsFinish(false);statsNewRun(active.p);elapsed=0;running=false;clockBaseMs=0;clockAnchorLocalMs=null;drawLive()}
function controls(){return `<div class="controls"><button onclick="prev()">◀ FÖREGÅENDE</button><button class="primary" onclick="toggle()">${running?'Ⅱ PAUS':'▶ START'}</button><button onclick="confirmFinish()">■ AVSLUTA</button><button onclick="next()">NÄSTA ▶</button></div>`}



function trainingActions(){return `<div class="training-actions"><div class="training-actions-buttons"><button onclick="switchView()">▣ BYT VY</button><button id="fullscreenToggle" onclick="toggleFullscreen()">${document.fullscreenElement?'⛶ AVSLUTA HELSKÄRM':'⛶ HELSKÄRM'}</button><button onclick="goHome()">MINA PASS</button></div>${proStatusBadge()}</div>`}
function updateFullscreenButton(){const b=document.querySelector('#fullscreenToggle');if(b)b.textContent=document.fullscreenElement?'⛶ AVSLUTA HELSKÄRM':'⛶ HELSKÄRM'}
document.addEventListener('fullscreenchange',updateFullscreenButton);
function leavePlayerFullscreen(){if(document.fullscreenElement&&document.exitFullscreen){void document.exitFullscreen().catch(e=>console.warn('Kunde inte lämna helskärm',e))}}
function requestAutomaticFullscreen(){
 try{if(!document.fullscreenElement&&document.documentElement.requestFullscreen){const p=document.documentElement.requestFullscreen();if(p?.then)p.then(updateFullscreenButton).catch(e=>console.info('Automatisk helskärm kunde inte aktiveras',e));}}catch(e){console.info('Automatisk helskärm stöds inte',e)}
}
async function toggleFullscreen(){try{if(!document.fullscreenElement)await document.documentElement.requestFullscreen();else await document.exitFullscreen();updateFullscreenButton()}catch(e){alert('Helskärm stöds inte fullt ut i den här webbläsaren. Prova Lägg till på hemskärmen på iPad/iPhone.')}}
function goHome(){if(liveSession&&liveSession.status!=='finished'&&!confirm('Det finns en aktiv Pro-session. Vill du avsluta den och gå till Mina Pass?'))return;statsFinish(false);if(liveSession&&liveSession.status!=='finished'){applyClockPosition(currentPositionMs(),false);void syncLiveSession('finished');liveSession=null}endPlaybackUI();setHomeButton(false);list()}
function saveSession(){if(running&&active&&active.p)localStorage.setItem(SESSION_KEY,JSON.stringify({pass:active.p,elapsed,view:liveView}))}
function clearSession(){localStorage.removeItem(SESSION_KEY)}
function endPlaybackUI(){stop();clearSession();leavePlayerFullscreen()}
function checkResume(){try{let x=JSON.parse(localStorage.getItem(SESSION_KEY)||'null');if(!x||!x.pass||x.elapsed<=0||x.elapsed>=total(x.pass))return;stop();active={p:x.pass};elapsed=x.elapsed;liveView=x.view||liveView;setBrand(x.pass.name,'');setHomeButton(false);app.innerHTML=`<div class="resume-box"><h2>Återuppta pass?</h2><p><b>${x.pass.name}</b></p><p class="muted">Sparad position: ${fmt(x.elapsed)}</p><div class="actions"><button class="primary" onclick="resumePass()">ÅTERUPPTA</button><button onclick="restartSaved()">BÖRJA OM</button><button onclick="discardSaved()">MINA PASS</button></div></div>`}catch(e){}}
function resumePass(){requestAutomaticFullscreen();running=false;clockBaseMs=elapsed*1000;clockAnchorLocalMs=null;drawLive()} function restartSaved(){clearSession();elapsed=0;clockBaseMs=0;clockAnchorLocalMs=null;drawLive()} function discardSaved(){clearSession();list()}
function closeFinishDialog(){document.querySelector('#finishConfirmOverlay')?.remove()}
function confirmFinish(){
  if(document.querySelector('#finishConfirmOverlay'))return;
  const overlay=document.createElement('div');
  overlay.id='finishConfirmOverlay';
  overlay.className='overlay';
  overlay.style.zIndex='10000';
  overlay.innerHTML=`<div class="finish-confirm-box" role="dialog" aria-modal="true" aria-labelledby="finishConfirmTitle"><h2 id="finishConfirmTitle">Vill du avsluta passet?</h2><p>Passet avslutas och du återgår till Mina pass.</p><div class="actions" style="justify-content:center"><button type="button" onclick="closeFinishDialog()">FORTSÄTT PASSET</button><button type="button" class="primary" onclick="completeConfirmedFinish()">AVSLUTA PASSET</button></div></div>`;
  document.body.appendChild(overlay);
}
function completeConfirmedFinish(){
  closeFinishDialog();
  if(!active?.p)return;
  const completed=currentPositionMs()>=total(active.p)*1000;
  statsFinish(completed);
  if(liveSession){void syncLiveSession('finished');liveSession=null}
  endPlaybackUI();
  if(completed)finishScreen();else list();
}
function showCue(s){
  let k=s.i+'-'+s.left;
  if(s.left>0 && s.left<=3 && cueKey!==k){
    cueKey=k;
    if(settings.soundBlock)beep(s.left===1?1050:820,s.left===1?.16:.09);
    requestAnimationFrame(()=>{
      const el=document.querySelector('.count, .ring-time');
      if(!el)return;
      el.classList.remove('block-time-blink');
      void el.offsetWidth;
      el.classList.add('block-time-blink');
      setTimeout(()=>el.classList.remove('block-time-blink'),950);
    });
  }
}
function startTicker(){if(timer)clearInterval(timer);timer=setInterval(()=>{if(!running)return;const pos=currentPositionMs();elapsed=Math.floor(pos/1000);if(pos<total(active.p)*1000){statsHeartbeat();saveSession();drawLive()}else finishScreen()},250)}

// Hotfix 3: behåll knapparna monterade medan tid och passinformation uppdateras.
// Det undviker förlorade klick när den tidigare 250 ms-uppdateringen byggde om hela vyn.
function renderPlayerFrame(markup,view){
  const existing=app.querySelector(view==='dashboard'?'.dashboard':'.live');
  if(!existing){app.innerHTML=markup;updateFullscreenButton();return}
  const temp=document.createElement('div');temp.innerHTML=markup;
  const incoming=temp.querySelector(view==='dashboard'?'.dashboard':'.live');
  if(!incoming){app.innerHTML=markup;return}
  // Behåll actions och controls som samma DOM-element hela passet.
  const oldActions=app.querySelector('.training-actions');
  const newActions=temp.querySelector('.training-actions');
  if(!oldActions||!newActions){app.innerHTML=markup;return}
  const selectors=view==='dashboard'
    ? ['.dash-grid','.dashboard-status']
    : ['.liveTop','.liveProfile'];
  for(const selector of selectors){
    const oldNode=existing.querySelector(selector);
    const newNode=incoming.querySelector(selector);
    if(oldNode&&newNode)oldNode.replaceWith(newNode);
  }
  const toggleButton=existing.querySelector('.controls button.primary');
  if(toggleButton)toggleButton.textContent=running?'Ⅱ PAUS':'▶ START';
  const badge=oldActions.querySelector('.pro-live-status');
  const freshBadge=newActions.querySelector('.pro-live-status');
  if(badge&&freshBadge){badge.textContent=freshBadge.textContent;badge.className=freshBadge.className}
  else if(badge&&!freshBadge)badge.remove();
  else if(!badge&&freshBadge)oldActions.appendChild(freshBadge);
  updateFullscreenButton();
}

// Calibrate the playhead against the actual rendered block on every frame.
function syncPlayerMarker(p,s){
  const profile=app.querySelector(liveView==='dashboard'?'.dash-profile':'.liveProfile');
  const marker=profile?.querySelector('.marker');
  if(!marker)return;
  const duration=sec(s.part.time)||1;
  const fraction=Math.max(0,Math.min(1,s.into/duration));
  const bar=profile.querySelectorAll('.bar')[s.i];
  const svg=profile.querySelector('.terrain-svg');
  const origin=profile.getBoundingClientRect().left+profile.clientLeft;
  let start,end;
  if(bar){
    const rect=bar.getBoundingClientRect();
    start=rect.left-origin;end=rect.right-origin;
  }else if(svg){
    const rect=svg.getBoundingClientRect();
    const totalSeconds=total(p)||1;
    const before=p.parts.slice(0,s.i).reduce((sum,part)=>sum+sec(part.time),0);
    start=rect.left-origin+rect.width*before/totalSeconds;
    end=rect.left-origin+rect.width*(before+duration)/totalSeconds;
  }else{return;}
  marker.style.left=`${Math.max(start,Math.min(end,start+(end-start)*fraction))}px`;
}
// Recalibrate when the viewport changes, including while paused.
let markerResizeObserver;
function calibratePlayerMarker(p,s){
  syncPlayerMarker(p,s);
  if(typeof ResizeObserver==='undefined')return;
  if(!markerResizeObserver)markerResizeObserver=new ResizeObserver(()=>{
    if(active?.p && app.querySelector('.liveProfile .marker,.dash-profile .marker'))syncPlayerMarker(active.p,state());
  });
  markerResizeObserver.disconnect();
  const profile=app.querySelector(liveView==='dashboard'?'.dash-profile':'.liveProfile');
  if(profile)markerResizeObserver.observe(profile);
}

function currentInstruction(part){
  return [part?.moment,part?.instruction].map(value=>String(value??'').trim()).filter(Boolean).join(' · ');
}
function fitCurrentInstruction(){
  const el=app.querySelector('.current-instruction');
  if(!el)return;
  el.style.fontSize='';
  const max=parseFloat(getComputedStyle(el).fontSize);
  if(!el.clientWidth||!el.scrollWidth||!max||el.scrollWidth<=el.clientWidth)return;
  const minimum=window.innerWidth<=800?13:18;
  el.style.fontSize=Math.max(minimum,Math.floor(max*el.clientWidth/el.scrollWidth))+'px';
}
window.addEventListener('resize',fitCurrentInstruction);

function drawLive(){
  let p=active.p,T=total(p);
  if(elapsed>=T){finishScreen();return}

  let s=state(),n=p.parts[s.i+1],remain=T-elapsed;
  const partDuration=sec(s.part.time)||1;
  const progressPct=Math.max(0,Math.min(100,(s.into/partDuration)*100));
  const storageRemote=!!p.remote;
  if(running)setTimeout(()=>showCue(s),0);
  const switchButton=trainingActions();

  const terrain=terrainEnabled(p);
  const terrainTotal=`<div class="terrain-total"><div class="label">TOTALT KVAR</div><div class="terrain-total-time">${fmt(remain)}</div></div>`;
  if(liveView==='dashboard'){
    renderPlayerFrame(`${switchButton}<div class="dashboard${terrain?' terrain-player':''}">
      <div class="dash-grid">
        ${terrain?`${terrainTotal}<div class="dash-profile">${profileSvg(p)}<div class="marker" style="left:${Math.min(100,elapsed/(T||1)*100)}%"></div></div>`:`
        <section class="dash-panel">
          <h3>PASSPROFIL</h3>
          <div class="dash-profile">
            ${terrainEnabled(p)?profileSvg(p):p.parts.map(x=>`<div class="bar" style="width:${sec(x.time)/(T||1)*100}%;height:${intensityHeight(p,x)}%;--bar-color:${intensityColor(p,x)}"></div>`).join('')}
            <div class="marker" style="left:${Math.min(100,elapsed/(T||1)*100)}%"></div>
          </div>
          <div class="dash-stats">
            <div><span>TOTAL TID</span><b>${fmt(T)}</b></div>
            <div><span>AKTUELL DEL</span><b>${s.i+1} / ${p.parts.length}</b></div>
            <div><span>TID KVAR</span><b>${fmt(remain)}</b></div>
          </div>
        </section>

        <section class="dash-panel dash-now">
          <h3>NU KÖR VI</h3>
          <div class="moment-now">${s.part.moment||''}</div>
          <div class="instruction-now">${s.part.instruction||''}</div>

          <div class="count-ring" style="--progress:${progressPct}%;--ring-color:${intensityColor(p,s.part)}">
            <div class="count-ring-content">
              <div class="ring-label">${terrainEnabled(p)?'TERRÄNG':intensityHeading(p)}</div>
              <div class="ring-borg ${zoneTextClass(p,s.part)}" style="color:${intensityColor(p,s.part)}">${terrainEnabled(p)?escAttr(terrainName(s.part)):intensityShort(p,s.part)}</div>
              ${!terrainEnabled(p)&&intensityRange(p,s.part)?`<div class="ring-range">${intensityRange(p,s.part)}</div>`:''}
              <div class="ring-time">${fmt(s.left)}</div>
              <div class="ring-kvar">KVAR</div>
            </div>
          </div>
        </section>

        <section class="dash-panel dash-next">
          <h3>NÄSTA</h3>
          ${n?`
            <div class="moment">${n.moment||''}</div>
            <div class="borg">${terrainEnabled(p)?'':intensityHeading(p)} <span class="${zoneTextClass(p,n)}" style="color:${intensityColor(p,n)}">${terrainEnabled(p)?escAttr(terrainName(n)):intensityShort(p,n)}</span></div>
            ${!terrainEnabled(p)&&intensityRange(p,n)?`<div class="intensity-range next-range">${intensityRange(p,n)}</div>`:''}
            <div class="time">${n.time}</div>
          `:'<div class="moment">MÅL 🎉</div>'}
        </section>`}
      </div>

      <div class="controls">
        <button onclick="prev()">◀ FÖREGÅENDE</button>
        <button class="primary" onclick="toggle()">${running?'Ⅱ PAUS':'▶ START'}</button>
        <button onclick="confirmFinish()">■ AVSLUTA</button>
        <button onclick="next()">NÄSTA ▶</button>
      </div>

      <div class="dashboard-status">
        <span class="storage"><span class="dot ${storageRemote?'remote':''}"></span>${storageRemote?'Centralt sparat':'Endast lokalt'}</span>
        <span>·</span>
        <span>${p.name}</span>
      </div>
    </div>`,liveView);
    calibratePlayerMarker(p,s);
    return;
  }

  renderPlayerFrame(`${switchButton}
  <div class="live${terrain?' terrain-player':''}">
    <div class="liveTop">
      ${terrain?terrainTotal:`<div class="liveTotal"><div class="label">TOTALT KVAR</div><div class="liveTotalTime">${fmt(remain)}</div></div>
      <div class="current">
        <div class="label">${terrainEnabled(p)?'TERRÄNG':intensityHeading(p)}</div>
        <div class="borgBig ${zoneTextClass(p,s.part)}" style="color:${intensityColor(p,s.part)}">${terrainEnabled(p)?escAttr(terrainName(s.part)):intensityShort(p,s.part)}</div>
        ${!terrainEnabled(p)&&intensityRange(p,s.part)?`<div class="intensity-range current-range">${intensityRange(p,s.part)}</div>`:''}
        <div class="count">${fmt(s.left)}</div>
        <div class="current-instruction" title="${escAttr(currentInstruction(s.part))}">${escAttr(currentInstruction(s.part))}</div>
      </div>
      <div class="next">
        <div class="label">NÄSTA</div>
        ${n?`
          <div class="borg">${terrainEnabled(p)?'':intensityHeading(p)} <span class="${zoneTextClass(p,n)}" style="color:${intensityColor(p,n)}">${terrainEnabled(p)?escAttr(terrainName(n)):intensityShort(p,n)}</span></div>
          ${!terrainEnabled(p)&&intensityRange(p,n)?`<div class="intensity-range next-range">${intensityRange(p,n)}</div>`:''}
          <div class="time">${n.time}</div>
          <div class="moment">${n.moment}</div>
        `:'<div class="moment">MÅL 🎉</div>'}
      </div>`}
    </div>

    <div class="liveProfile">
      ${terrainEnabled(p)?profileSvg(p):p.parts.map(x=>`<div class="bar" style="width:${sec(x.time)/(T||1)*100}%;height:${intensityHeight(p,x)}%;--bar-color:${intensityColor(p,x)}"></div>`).join('')}
      <div class="marker" style="left:${Math.min(100,elapsed/(T||1)*100)}%"></div>
    </div>

    <div class="controls">
      <button onclick="prev()">◀ FÖREGÅENDE</button>
      <button class="primary" onclick="toggle()">${running?'Ⅱ PAUS':'▶ START'}</button>
      <button onclick="confirmFinish()">■ AVSLUTA</button>
      <button onclick="next()">NÄSTA ▶</button>
    </div>
  </div>`,liveView);
  fitCurrentInstruction();
  calibratePlayerMarker(p,s);
}
function toggle(){
  if(running){
    const pos=currentPositionMs();statsPause();running=false;applyClockPosition(pos,false);if(timer){clearInterval(timer);timer=null}
    if(liveSession)void syncLiveSession('paused');saveSession();drawLive();return;
  }
  if(currentPositionMs()>=total(active.p)*1000)applyClockPosition(0,false);
  running=true;statsPlay();clockAnchorLocalMs=Date.now();if(liveSession)void syncLiveSession('running');saveSession();startTicker();drawLive();
}
function stop(){if(prestartTimer){clearInterval(prestartTimer);prestartTimer=null}statsPause();if(running)applyClockPosition(currentPositionMs(),false);running=false;if(timer){clearInterval(timer);timer=null}}
function syncLivePosition(positionMs,status){
  if(!liveSession?.id)return;
  const pos=Math.round(positionMs),anchorIso=new Date().toISOString();
  const patch={status,current_block_index:blockIndexAtMs(pos),position_ms:pos,updated_at:anchorIso,clock_anchor_at:status==='running'?anchorIso:null,countdown_ends_at:null};
  liveSession={...liveSession,...patch};
  void patchLiveSession(patch).catch(e=>console.error('Kunde inte synka blockbyte till Pro-session',e));
}
function next(){
  const s=state(),c=active.p.parts.slice(0,s.i+1).reduce((a,x)=>a+sec(x.time),0),target=Math.min(total(active.p),c)*1000;
  applyClockPosition(target,running);saveSession();drawLive();
  if(liveSession)syncLivePosition(target,running?'running':(liveSession.status==='ready'?'ready':'paused'));
}
function prev(){
  const s=state(),start=active.p.parts.slice(0,s.i).reduce((a,x)=>a+sec(x.time),0),targetSec=(s.into>3)?start:active.p.parts.slice(0,Math.max(0,s.i-1)).reduce((a,x)=>a+sec(x.time),0),target=targetSec*1000;
  applyClockPosition(target,running);saveSession();drawLive();
  if(liveSession)syncLivePosition(target,running?'running':(liveSession.status==='ready'?'ready':'paused'));
}

homeBtn.onclick=goHome;
(async()=>{const cb=parseAuthCallback();if(cb){showSetPassword(cb);return}if(auth){try{if(sessionNeedsRefresh())await refreshAuthSession()}catch(e){alert(e.message);login();return}await markOwnProfileActive();await loadProfiles();if(currentProfile&&!currentProfile.is_active){auth=null;currentProfile=null;profiles=[];localStorage.removeItem(AUTH_KEY);alert('Ditt konto är inaktiverat. Kontakta en administratör.');login();return}}await loadRegistries();await loadPasses();if(app.querySelector('.cards'))checkResume()})();