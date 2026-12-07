/* הספרייה של נחמי – Google Drive version.
   The library lives in the Drive folder ROOT. Structure: ROOT/<main>/<sub>/<advertiser>/files
   Files shared from the phone wait in the local IndexedDB "inbox" until they are sorted and uploaded. */
{
const CLIENT_ID='927937584842-r10vtf6s84u2lmfrt78j24dc3elvqn4l.apps.googleusercontent.com';
const ROOT='1wbNQCwKWjAFMYGvmqzTgHYWK2jDPR7cz';
const SCOPE='https://www.googleapis.com/auth/drive';
const API='https://www.googleapis.com/drive/v3';
const FOLDER='application/vnd.google-apps.folder';
const ORDER=['מתכונים','סרטונים','תמונות','פרסומים'];
const AD_SUBS=['סרטוני פרסום','תמונות פרסום'];
const AD_FOLDER='פרסומים';
const isAd=(folder,sub)=>folder===AD_FOLDER||AD_SUBS.includes(sub);

const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const norm=s=>String(s||'').trim().toLowerCase().replace(/\s+/g,' ');
const toast=t=>{const e=$('#toast');e.textContent=t;e.style.pointerEvents='';e.classList.add('show');clearTimeout(toast.t);toast.t=setTimeout(()=>e.classList.remove('show'),2600)};
const kindOf=ct=>!ct?'text':ct.startsWith('image/')?'image':ct.startsWith('video/')?'video':ct==='application/pdf'?'pdf':ct==='text/plain'?'text':'file';
const icon={image:'תמונה',video:'סרטון',pdf:'PDF',file:'קובץ',text:'טקסט'};
const mb=n=>(n/1048576).toFixed(1)+'MB';

/* ---------- state ---------- */
let token=null,tokenExp=0,tokenClient=null,waiters=[];
let folders=[];            // [{name,id,subs:[{name,id}]}]
let fmap=new Map();        // folderId -> {name,parent}
let items=[],advs=[],loaded=false;
let cur='הכל',curSub='',curAdv='',pending=null,open=null,pendingRow=null;
let inbox=[],sortMode=false,sortCur=null,idb=null,localItems=[];

/* ---------- local storage (inbox queue + items saved before Drive) ---------- */
function openDB(){return new Promise((res,rej)=>{const r=indexedDB.open('nechami-sifriya',2);r.onupgradeneeded=()=>{const d=r.result;for(const s of ['items','inbox'])if(!d.objectStoreNames.contains(s))d.createObjectStore(s,{keyPath:'id'});if(!d.objectStoreNames.contains('meta'))d.createObjectStore('meta')};r.onsuccess=()=>{const d=r.result;d.onversionchange=()=>d.close();res(d)};r.onerror=()=>rej(r.error)})}
const tx=(st,mode,fn)=>new Promise((res,rej)=>{const t=idb.transaction(st,mode);const out=fn(t.objectStore(st));t.oncomplete=()=>res(out&&out.result!==undefined?out.result:out);t.onerror=()=>rej(t.error);t.onabort=()=>rej(t.error)});
const getAll=st=>tx(st,'readonly',s=>s.getAll());
const delKey=(st,id)=>tx(st,'readwrite',s=>s.delete(id));
const putKey=(st,x)=>tx(st,'readwrite',s=>s.put(x));

/* ---------- Google sign-in ---------- */
try{const t=JSON.parse(localStorage.getItem('gtok')||'null');if(t&&t.exp>Date.now()+60000){token=t.token;tokenExp=t.exp}}catch{}
function initGis(){
  if(tokenClient||!window.google?.accounts?.oauth2)return!!tokenClient;
  tokenClient=google.accounts.oauth2.initTokenClient({client_id:CLIENT_ID,scope:SCOPE,
    callback:r=>{if(r&&r.access_token){token=r.access_token;tokenExp=Date.now()+(r.expires_in-60)*1000;try{localStorage.setItem('gtok',JSON.stringify({token,exp:tokenExp}))}catch{};$('#authCard').hidden=true;const w=waiters;waiters=[];w.forEach(f=>f.res(token))}else{const w=waiters;waiters=[];w.forEach(f=>f.rej(new Error('auth')))}},
    error_callback:e=>{$('#authNote').textContent='ההתחברות לא הושלמה. נסי שוב.';const w=waiters;waiters=[];w.forEach(f=>f.rej(new Error('auth')))}});
  return true;
}
function login(){if(!initGis()){toast('רגע, החיבור ל-Google עוד נטען…');return}tokenClient.requestAccessToken({prompt:token?'':'select_account'})}
$('#loginBtn').onclick=()=>{$('#authNote').textContent='';login()};
function needToken(){
  if(token&&Date.now()<tokenExp)return Promise.resolve(token);
  $('#authCard').hidden=false;$('#status').textContent='';
  return new Promise((res,rej)=>waiters.push({res,rej}));
}
async function api(path,opt={}){
  const t=await needToken();
  const r=await fetch(path.startsWith('http')?path:API+path,{...opt,headers:{...(opt.headers||{}),Authorization:'Bearer '+t}});
  if(r.status===401){token=null;try{localStorage.removeItem('gtok')}catch{};return api(path,opt)}
  if(!r.ok){const e=new Error('drive '+r.status);e.status=r.status;try{e.body=await r.text()}catch{};throw e}
  return r;
}
const q=s=>encodeURIComponent(s);
async function list(query,fields){
  let out=[],pt='';
  do{const r=await (await api(`/files?q=${q(query)}&fields=nextPageToken,files(${fields})&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true${pt?'&pageToken='+pt:''}`)).json();out=out.concat(r.files||[]);pt=r.nextPageToken||''}while(pt);
  return out;
}
const qs=s=>"'"+String(s).replace(/\\/g,'\\\\').replace(/'/g,"\\'")+"'";

/* ---------- load the library from Drive ---------- */
async function loadDrive(){
  $('#status').textContent='טוען את הספרייה מהדרייב…';
  fmap=new Map([[ROOT,{name:'',parent:null}]]);
  let frontier=[ROOT],all=[];
  while(frontier.length){
    const next=[];
    for(let i=0;i<frontier.length;i+=40){
      const chunk=frontier.slice(i,i+40);
      const fs=await list(`mimeType='${FOLDER}' and trashed=false and (${chunk.map(id=>qs(id)+' in parents').join(' or ')})`,'id,name,parents');
      fs.forEach(f=>{if(/^(🗑️ נמחק|📱 להעלאה לסטטוס|📨 בקשות ל-Claude)$/.test(f.name))return;const p=f.parents.find(x=>chunk.includes(x));if(!fmap.has(f.id)){fmap.set(f.id,{name:f.name,parent:p});next.push(f.id);all.push(f)}});
    }
    frontier=next;
  }
  const chain=id=>{const out=[];while(id&&id!==ROOT){const f=fmap.get(id);if(!f)return null;out.unshift(f.name);id=f.parent}return id===ROOT?out:null};
  // tree
  const mains=[...fmap].filter(([id,f])=>f.parent===ROOT).map(([id,f])=>({name:f.name,id,subs:[...fmap].filter(([sid,s])=>s.parent===id).map(([sid,s])=>({name:s.name,id:sid}))}));
  mains.sort((a,b)=>(ORDER.indexOf(a.name)+1||99)-(ORDER.indexOf(b.name)+1||99)||a.name.localeCompare(b.name,'he'));
  folders=mains;
  // advertisers: folders under an advertising location
  const advSet=new Set();
  for(const [id,f] of fmap){const c=chain(id);if(c&&c.length===3&&isAd(c[0],c[1]))advSet.add(f.name)}
  advs=[...advSet].sort((a,b)=>a.localeCompare(b,'he'));
  // files
  const ids=[...fmap.keys()];let files=[];
  for(let i=0;i<ids.length;i+=40){
    const chunk=ids.slice(i,i+40);
    files=files.concat(await list(`mimeType!='${FOLDER}' and trashed=false and (${chunk.map(id=>qs(id)+' in parents').join(' or ')})`,'id,name,mimeType,size,parents,createdTime,thumbnailLink,webViewLink,description'));
  }
  items=files.map(f=>{
    const p=f.parents.find(x=>fmap.has(x));const c=chain(p)||[];
    const main=c[0]||'',sub=c[1]||'',adv=c.length>=3&&isAd(c[0],c[1])?c[2]:'';
    const display=f.description&&f.description.startsWith('name:')?f.description.slice(5):f.name.replace(/\.[^.]{1,5}$/,'');
    return {id:f.id,name:display,fileName:f.name,contentType:f.mimeType,size:+f.size||0,folder:main||'כללי',sub:adv?c[1]:(c.length>=2?c[1]:''),adv,created:Date.parse(f.createdTime)||0,thumb:f.thumbnailLink||'',web:f.webViewLink||'',parent:p};
  });
  loaded=true;$('#status').textContent='';render();
}
/* ---------- undo: the last move / save / publish can be reversed (shared history with the studio & admin: same "nmUndo" list) ---------- */
const UNDO_REMOVED='1CKHmyoxxuIrrBU9o185s9WTbgCkS6Or8';
const undoL=()=>{try{return JSON.parse(localStorage.getItem('nmUndo')||'[]')}catch{return[]}};
const undoSave=l=>{try{localStorage.setItem('nmUndo',JSON.stringify(l.slice(0,20)))}catch{}};
const mvApi=(id,add,rem)=>api(`/files/${id}?supportsAllDrives=true&addParents=${add}&removeParents=${rem}&fields=id`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:'{}'});
async function undoRun(op){
  if(op.k==='mv')await mvApi(op.id,op.from,op.to);
  else if(op.k==='pub'){await mvApi(op.id,UNDO_REMOVED,op.f);nmItemAnnounce('del',op.s,op.id,op.n,'')}
  else if(op.k==='untrash')await api(`/files/${op.id}?supportsAllDrives=true`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({trashed:false})});
  else if(op.k==='up')await api(`/files/${op.id}?supportsAllDrives=true`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({trashed:true})});
  else if(op.k==='ren')await api(`/files/${op.id}?supportsAllDrives=true`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:op.name,description:'name:'+op.dn})});}
function undoPush(label,ops,after){const rec={at:Date.now(),label,ops};const l=undoL();l.unshift(rec);undoSave(l);
  const e=$('#toast');e.innerHTML='';const sp=document.createElement('span');sp.textContent='✓ '+label+' ';const b=document.createElement('button');b.type='button';b.textContent='↩️ לבטל';
  b.style.cssText='margin-inline-start:10px;font:inherit;font-weight:800;border:0;border-radius:999px;padding:7px 14px;background:var(--gold);color:var(--p8);cursor:pointer';
  b.onclick=async()=>{b.disabled=true;b.textContent='מבטל…';try{for(let i=ops.length-1;i>=0;i--)await undoRun(ops[i]);undoSave(undoL().filter(r=>r.at!==rec.at));toast('↩️ בוטל – חזר למקום הקודם');if(after)await after()}catch(x){toast('לא הצלחתי לבטל')}};
  e.append(sp,b);e.style.pointerEvents='auto';e.classList.add('show');clearTimeout(toast.t);toast.t=setTimeout(()=>{e.classList.remove('show');e.style.pointerEvents=''},15000)}
/* after saving a video: "also to the status?" – opens the studio's status queue with this file */
function stAskLib(id,name){let d=document.getElementById('stAsk');if(!d){d=document.createElement('div');d.id='stAsk';d.setAttribute('role','dialog');d.style.cssText='position:fixed;inset:0;z-index:9999;background:rgba(20,8,35,.7);display:flex;align-items:center;justify-content:center;padding:18px';document.body.appendChild(d)}
  d.hidden=false;d.innerHTML='<div style="background:#2e1350;color:#f4efe6;border:1.5px solid #c9a24a;border-radius:20px;padding:20px 16px;max-width:420px;width:100%;display:grid;gap:10px;text-align:center"><b style="font-size:21px;color:#f3d58a">📱 להעלות את זה גם לסטטוס?</b><span>'+esc(name)+'</span><a class="btn gold" style="text-decoration:none" href="https://b4120133-hue.github.io/nechami-studio/#st='+encodeURIComponent(id)+'|'+encodeURIComponent(name)+'">כן – לבחור יום ושעה</a><button class="btn sec" type="button">לא, תודה</button></div>';
  d.querySelector('button').onclick=()=>d.hidden=true;d.querySelector('a').onclick=()=>setTimeout(()=>d.hidden=true,300)}
async function folderId(main,sub,adv,create=true){
  let parent=ROOT;
  for(const name of [main,sub,adv].filter(Boolean)){
    let id=[...fmap].find(([fid,f])=>f.parent===parent&&f.name===name)?.[0];
    if(!id){
      if(!create)return null;
      const r=await (await api('/files?fields=id,name&supportsAllDrives=true',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,mimeType:FOLDER,parents:[parent]})})).json();
      id=r.id;fmap.set(id,{name,parent});
    }
    parent=id;
  }
  return parent;
}
function refreshTree(){
  const mains=[...fmap].filter(([id,f])=>f.parent===ROOT).map(([id,f])=>({name:f.name,id,subs:[...fmap].filter(([sid,s])=>s.parent===id).map(([sid,s])=>({name:s.name,id:sid}))}));
  mains.sort((a,b)=>(ORDER.indexOf(a.name)+1||99)-(ORDER.indexOf(b.name)+1||99)||a.name.localeCompare(b.name,'he'));
  folders=mains;
}

/* ---------- upload (resumable, with progress) ---------- */
function extOf(n){const m=String(n||'').match(/\.[A-Za-z0-9]{1,5}$/);return m?m[0]:''}
async function uploadBlob(blob,name,type,parent,onProg){
  const t=await needToken();
  const meta={name,parents:[parent],description:'name:'+name.replace(/\.[^.]{1,5}$/,'')};
  const init=await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,mimeType,size,parents,createdTime,thumbnailLink,webViewLink',
    {method:'POST',headers:{Authorization:'Bearer '+t,'Content-Type':'application/json; charset=UTF-8','X-Upload-Content-Type':type||'application/octet-stream','X-Upload-Content-Length':String(blob.size)},body:JSON.stringify(meta)});
  if(init.status===401){token=null;return uploadBlob(blob,name,type,parent,onProg)}
  if(!init.ok)throw new Error('init '+init.status);
  const loc=init.headers.get('Location');
  return await new Promise((res,rej)=>{
    const x=new XMLHttpRequest();x.open('PUT',loc);x.setRequestHeader('Content-Type',type||'application/octet-stream');
    x.upload.onprogress=e=>{if(e.lengthComputable&&onProg)onProg(e.loaded/e.total)};
    x.onload=()=>x.status>=200&&x.status<300?res(JSON.parse(x.responseText)):rej(new Error('upload '+x.status));
    x.onerror=()=>rej(new Error('network'));x.send(blob);
  });
}

/* ---------- UI helpers ---------- */
function show(id,on){$(id).classList.toggle('show',on)}
document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>b.closest('.sheet-bg').classList.remove('show'));
document.querySelectorAll('.sheet-bg').forEach(s=>s.addEventListener('click',e=>{if(e.target===s)s.classList.remove('show')}));
document.addEventListener('keydown',e=>{if(e.key==='Escape')document.querySelectorAll('.sheet-bg.show').forEach(s=>s.classList.remove('show'))});
document.querySelectorAll('nav [data-v]').forEach(b=>b.onclick=()=>{
  document.querySelectorAll('nav button').forEach(x=>x.classList.toggle('on',x===b));
  ['vLib','vFolders'].forEach(v=>$('#'+v).hidden=v!==b.dataset.v);window.scrollTo(0,0)});
const fOf=n=>folders.find(f=>f.name===n);
const subsOf=n=>(fOf(n)||{subs:[]}).subs.map(s=>s.name);
const findAdv=n=>advs.find(a=>norm(a)===norm(n));
const where=i=>i.folder+(i.sub?' › '+i.sub:'')+(i.adv?' › '+i.adv:'');
function fillSelect(sel,val){sel.innerHTML=folders.map(f=>`<option ${f.name===val?'selected':''}>${esc(f.name)}</option>`).join('')}
/* a file may never stay loose in a main folder that has sub-folders: she must pick one */
const needSub=(folder,sub)=>subsOf(folder).length>0&&!sub;
const needSubMsg=folder=>'צריך לבחור לאיזו תיקייה בתוך „'+folder+'” זה נכנס ('+subsOf(folder).slice(0,3).join(' / ')+'…).';
function fillSub(sel,main,val){const subs=subsOf(main);sel.innerHTML=(subs.length?`<option value="" disabled ${val?'':'selected'}>— לבחור תיקייה —</option>`:`<option value="">— אין תיקיות בפנים —</option>`)+subs.map(x=>`<option ${x===val?'selected':''}>${esc(x)}</option>`).join('')}
const count=(f,sub)=>f==='הכל'?items.length:items.filter(i=>i.folder===f&&(!sub||i.sub===sub)).length;

function renderChips(){
  $('#chips').innerHTML=['הכל',...folders.map(f=>f.name)].map(f=>`<button class="chip ${f===cur?'on':''}" data-f="${esc(f)}">${esc(f)} · ${count(f)}</button>`).join('');
  $('#chips').querySelectorAll('[data-f]').forEach(b=>b.onclick=()=>{cur=b.dataset.f;curSub='';curAdv='';render()});
  const subs=cur==='הכל'?[]:subsOf(cur);
  $('#subchips').innerHTML=subs.length?[['','הכל ב'+cur],...subs.map(x=>[x,x])].map(([v,l])=>`<button class="chip ${v===curSub?'on':''}" data-s="${esc(v)}">${esc(l)} · ${count(cur,v)}</button>`).join(''):'';
  $('#subchips').querySelectorAll('[data-s]').forEach(b=>b.onclick=()=>{curSub=b.dataset.s;curAdv='';render()});
  const inSub=a=>items.filter(i=>i.folder===cur&&(!curSub||i.sub===curSub)&&(!a||(a==='__none'?!i.adv:i.adv===a))).length;
  const noAdv=cur!=='הכל'&&isAd(cur,curSub)?inSub('__none'):0;
  const here=[...new Set(items.filter(i=>i.folder===cur&&(!curSub||i.sub===curSub)&&i.adv).map(i=>i.adv))].sort((a,b)=>a.localeCompare(b,'he'));
  $('#advchips').innerHTML=cur!=='הכל'&&isAd(cur,curSub)?(here.length||noAdv?[['','כל המפרסמים'],...here.map(x=>[x,'📁 '+x]),...(noAdv?[['__none','⚠ בלי מפרסם – צריך לסדר']]:[])].map(([v,l])=>`<button class="chip ${v===curAdv?'on':''}" data-a="${esc(v)}">${esc(l)} · ${inSub(v)}</button>`).join(''):'<span class="note">עוד אין כאן מפרסמים. כשמעלים לכאן, האפליקציה תשאל לאיזה מפרסם.</span>'):'';
  $('#advchips').querySelectorAll('[data-a]').forEach(b=>b.onclick=()=>{curAdv=b.dataset.a;render()});
  $('#flist').innerHTML=folders.map((f,fi)=>`<div class="fgroup"><button data-go="${fi}" data-sub="">${esc(f.name)} · ${count(f.name)}</button><div class="fsubs">${f.subs.map(x=>`<button class="chip" data-go="${fi}" data-sub="${esc(x.name)}">${esc(x.name)} · ${count(f.name,x.name)}</button>`).join('')}</div></div>`).join('');
  $('#flist').querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>{cur=folders[+b.dataset.go].name;curSub=b.dataset.sub;curAdv='';document.querySelector('nav [data-v=vLib]').click();render()});
  $('#advlist').innerHTML=advs.length?advs.map(x=>`<button class="chip" data-adv="${esc(x)}">📁 ${esc(x)} · ${items.filter(i=>i.adv===x).length}</button>`).join(''):'<span class="note">עוד אין מפרסמים.</span>';
  $('#advlist').querySelectorAll('[data-adv]').forEach(b=>b.onclick=()=>{cur='הכל';curSub='';curAdv='';$('#q').value=b.dataset.adv;document.querySelector('nav [data-v=vLib]').click();render()});
  $('#advNames').innerHTML=advs.map(x=>`<option value="${esc(x)}">`).join('');
  const pv=$('#fParent').value;$('#fParent').innerHTML=`<option value="">תיקייה ראשית חדשה</option>`+folders.map(f=>`<option ${f.name===pv?'selected':''} value="${esc(f.name)}">בתוך „${esc(f.name)}”</option>`).join('');
}
function thumb(i){
  const k=kindOf(i.contentType);
  if(i.thumb)return `<div class="thumb"><img loading="lazy" alt="" referrerpolicy="no-referrer" src="${esc(i.thumb)}" onerror="this.replaceWith(document.createTextNode('${icon[k]}'))"></div>`;
  return `<div class="thumb">${icon[k]}</div>`;
}
/* ---------- browse: folder by folder, everything small – for when she doesn't remember the name ---------- */
let BR=null;
const inFolder=(i,fid)=>{let p=i.parent;while(p){if(p===fid)return true;const f=fmap.get(p);p=f?f.parent:null}return false};
function renderBrowse(){const g=$('#grid');g.className='grid small';
  const crumbs=[];let p=BR;while(p&&p!==ROOT){const f=fmap.get(p);if(!f)break;crumbs.unshift([p,f.name]);p=f.parent}
  const kids=[...fmap].filter(([id,f])=>f.parent===BR).map(([id,f])=>({id,name:f.name,n:items.filter(i=>inFolder(i,id)).length})).filter(k=>k.n).sort((a,b)=>(ORDER.indexOf(a.name)+1||99)-(ORDER.indexOf(b.name)+1||99)||a.name.localeCompare(b.name,'he'));
  const here=items.filter(i=>i.parent===BR).sort((a,b)=>(b.created||0)-(a.created||0));
  g.innerHTML=`<div class="bcrumb" style="grid-column:1/-1"><button data-f="${ROOT}">🏠 הספרייה</button>${crumbs.map(([id,n])=>` › <button data-f="${esc(id)}">${esc(n)}</button>`).join('')} <button data-x="1" style="margin-inline-start:auto">✕ לסגור את הדפדוף</button></div>`+
    kids.map(k=>`<button class="ftile" data-f="${esc(k.id)}"><span>📁</span>${esc(k.name)}<small>${k.n}</small></button>`).join('')+
    here.map(i=>`<button class="item" data-id="${esc(i.id)}">${thumb(i)}<span class="meta"><b>${esc(i.name)}</b><small></small></span></button>`).join('')+
    (!kids.length&&!here.length?'<div class="empty" style="grid-column:1/-1">התיקייה ריקה</div>':'');
  g.querySelectorAll('[data-f]').forEach(b=>b.onclick=()=>{BR=b.dataset.f;renderBrowse();g.scrollIntoView({block:'start'})});
  g.querySelector('[data-x]').onclick=()=>{BR=null;render()};
  g.querySelectorAll('.item').forEach(b=>b.onclick=()=>openItem(b.dataset.id));}
$('#browseBtn').onclick=()=>{if(!loaded){toast('הספרייה עוד נטענת…');return}$('#q').value='';BR=ROOT;renderBrowse();$('#grid').scrollIntoView({block:'start',behavior:'smooth'})};
function render(){
  if(BR&&loaded&&!$('#q').value.trim()){renderChips();renderBrowse();return}
  BR=null;$('#grid').className='grid';
  renderChips();
  const ib=$('#inboxBar');ib.hidden=!inbox.length;ib.textContent='יש '+inbox.length+' קבצים שמחכים למיון – להתחיל לסדר';
  const mg=$('#migrateBar');mg.hidden=!localItems.length||!loaded;mg.textContent='יש '+localItems.length+' פריטים ששמורים רק בטלפון – להעביר לדרייב';
  const qq=norm($('#q').value);
  let list=qq?items.slice():items.filter(i=>cur==='הכל'||(i.folder===cur&&(!curSub||i.sub===curSub)&&(!curAdv||(curAdv==='__none'?!i.adv:i.adv===curAdv))));
  if(qq){const ws=qq.split(/\s+/).filter(Boolean);list=list.filter(i=>{const hay=norm(i.name+' '+where(i)+' '+(i.fileName||''));return ws.every(w=>hay.includes(w))})}
  if(qq)list=list.sort((a,b)=>(norm(b.name)===qq)-(norm(a.name)===qq)||(norm(b.name).startsWith(qq))-(norm(a.name).startsWith(qq)));
  else list.sort((a,b)=>(b.created||0)-(a.created||0));
  if(!loaded){$('#grid').innerHTML='';return}
  if(!list.length){$('#grid').innerHTML=`<div class="empty">${qq?(items.length?'לא מצאתי משהו בשם הזה. יש בספרייה '+items.length+' פריטים, נסי מילה אחרת':'הספרייה עדיין ריקה'):'עוד אין כאן כלום. לוחצים על „העלאה” למטה'}</div>`;return}
  $('#grid').innerHTML=list.map(i=>`<button class="item" data-id="${esc(i.id)}">${thumb(i)}<span class="meta"><b>${esc(i.name)}</b><small>${esc(where(i))} · ${icon[kindOf(i.contentType)]}</small></span></button>`).join('');
  $('#grid').querySelectorAll('.item').forEach(b=>b.onclick=()=>openItem(b.dataset.id));
}
$('#q').addEventListener('input',render);
$('#q').addEventListener('keydown',e=>{if(e.key==='Enter'){const f=$('#grid .item');if(f)openItem(f.dataset.id)}});
$('#refresh').onclick=()=>loadDrive().catch(onErr);

/* ---------- open an item ---------- */
const blobCache=new Map();
async function getBlob(i,onProg){
  if(blobCache.has(i.id))return blobCache.get(i.id);
  const t=await needToken();
  const b=await new Promise((res,rej)=>{const x=new XMLHttpRequest();x.open('GET',`${API}/files/${i.id}?alt=media&supportsAllDrives=true`);x.setRequestHeader('Authorization','Bearer '+t);x.responseType='blob';
    x.onprogress=e=>{if(e.lengthComputable&&onProg)onProg(e.loaded/e.total)};x.onload=()=>x.status===200?res(x.response):rej(new Error('get '+x.status));x.onerror=()=>rej(new Error('network'));x.send()});
  blobCache.set(i.id,b);return b;
}
/* ---------- publish ONE chosen file to the community app – into the right section ---------- */
/* ===== community sections: each one is a public Drive folder the community app shows (shared by studio, library, admin) ===== */
var NMSEC=[
 ["1.1.1","🍲 מתכונים","1R98BMp4Rz2LX_Ukc6X_YmXB-sjLdM1Zw",/מתכונ|מתכון|עוג|מאפ|תבשיל|סלט|קינוח|בישול|אפיי|recipe/i],
 ["1.1.2","🏠 טיפים לבית","1AlB-GVJi-6AAMqS6EXJ_Xf-9HH_INX1i",/טיפ|ניקיון|סדר|חיסכון|לבית/i],
 ["1.1.3","💍 שידוכים","1CKLImOXnRidncl9oX5KEX_BRtCgQkbYU",/שידוכ/i],
 ["1.1.4","🔎 השבת אבידה","1qan4DjgIfmmk6DouwaOTgs-1K-wOicjr",/אבידה|אבדה|נמצא/i],
 ["1.1.5","💼 מחפשים עובדים ועבודה","1mKTwwB0GfChOOUZ13AkvbTKrWWV9DrUM",/עבודה|עובד|דרוש/i],
 ["1.1.6","🎁 מסירות יד 2","1ssZ0iWjMgjejIXKbHcCoFfNrsmFr9eXG",/מסיר|למסירה|בחינם|יד שנ/i],
 ["1.1.7","🏷️ מכירות יד 2","1qNvs_WAfC8W476exRZaOwr6cP8EkmIjj",/מכיר|למכירה/i],
 ["1.1.8","🎟️ קופונים","1PTIW4PM66L6TS_AEpVF_ysqB6Ka8RTUp",/קופון|הנחה/i],
 ["1.1.10","💪 סרטוני חיזוק","1vDSPe87nJEnimUlRII4RPPws6dCQAxJy",/חיזוק|אמונה|בוקר טוב|לילה טוב|משפט חכם|שבת שלום|תהילים/i],
 ["1.1.11","👩 נחמית","1qnCXjFYIQvPVEcZEgAC8ESFpVch-Lo8l",/נחמית|nm_|nechamit/i],
 ["1.1.12","🧩 חידות","18oi11zowFpcj6AXOomC-zQ3bY-wZu2vn",/חיד/i],
 ["1.1.13","🎉 הגרלות","1Gt_0vMeI0NIueEX-WFA4ZxMJdUddZbnP",/הגרל/i],
 ["1.1.14","📣 פרסומים והמלצות","1c24X_hRsd17hqB_TdpSqKQTv2ITZblH0",/פרסו|פירסו|פרסומ|המלצ|מודע|מפרסם|עסק/i]];
/* best section for a thing, from its name and its library folder path ("" if not sure) */
function nmSecGuess(text){ text=String(text||""); if (/נחמית|nm_|nechamit/i.test(text)&&!/מתכון|מתכונ/.test(text)) return "1.1.11"; for (var i=0;i<NMSEC.length;i++) if (NMSEC[i][3].test(text)) return NMSEC[i][0]; return ""; }
var NMSEC_PARENT="1-imKSaZ9KYB99k6KsOuk7AtzOhWoAlWC", nmSecLoaded=false;
/* the public list of sections opened later (a Google Form → a sheet anyone can read): the community app builds a numbered button + map entry for each */
var NMSEC_FORM="https://docs.google.com/forms/d/e/1FAIpQLSegMk_c5YlR9GZnfHVQekZ3nusjmAJ54kYCW-N2F8ATBaDSPg/formResponse", NMSEC_FIELD="entry.1941321960", NMSEC_SHEET="1V_YXyOgeQTRYwS1fxlMZPbtiCYh5Wn5mET7hrclTfeI";
/* keys are numbers in the app's tree: 1.1.N = a section, 1.1.N.M = a section inside it (and so on) */
function nmSecParent(k){ var p=String(k).split("."); return p.length>3?p.slice(0,-1).join("."):""; }
function nmSecAdd(k,n,f){ if (!k||!f) return; if (NMSEC.some(function(x){ return x[0]===k||x[2]===f; })) return; NMSEC.push([k,"🆕 "+n,f,/$^/]); }
function nmSecNum(k){ var m=String(k).match(/^1\.1\.(\d+)$/); return m?+m[1]:0; }
function nmSecKids(k){ return NMSEC.filter(function(x){ return nmSecParent(x[0])===k; }).sort(function(a,b){ return +a[0].split(".").pop()- +b[0].split(".").pop(); }); }
function nmSecNext(parent){ if (!parent){ var n=14; NMSEC.forEach(function(x){ n=Math.max(n,nmSecNum(x[0])); }); return "1.1."+(n+1); }
  var m=0; NMSEC.forEach(function(x){ if (nmSecParent(x[0])===parent) m=Math.max(m,+x[0].split(".").pop()); }); return parent+"."+(m+1); }
/* all sections in tree order (parents first, then what is inside them) */
function nmSecTree(){ var out=[]; function walk(list,depth){ list.forEach(function(x){ out.push([x,depth]); walk(nmSecKids(x[0]),depth+1); }); } walk(NMSEC.filter(function(x){ return !nmSecParent(x[0]); }),0); return out; }
function nmSecPublic(){ return new Promise(function(res){ try{ var c=JSON.parse(localStorage.getItem("nmSecX")||"[]"); c.forEach(function(r){ nmSecAdd(r.k,r.n,r.f); }); }catch(e){}
  var cb="nmSecCb"+Date.now(), done=false, s=document.createElement("script");
  window[cb]=function(d){ done=true; var out=[]; try{ (d.table.rows||[]).forEach(function(r){ try{ var j=JSON.parse(r.c[1].v); if (j&&j.t==="sec"){ nmSecAdd(j.k,j.n,j.f); out.push(j); } }catch(e){} }); localStorage.setItem("nmSecX",JSON.stringify(out)); }catch(e){} delete window[cb]; s.remove(); res(); };
  s.src="https://docs.google.com/spreadsheets/d/"+NMSEC_SHEET+"/gviz/tq?tqx=out:json;responseHandler:"+cb+"&headers=1&t="+Date.now(); s.onerror=function(){ res(); }; document.head.appendChild(s); setTimeout(function(){ if (!done) res(); },6000); }); }
function nmSecAnnounce(k,n,f){ try{ var b=new URLSearchParams(); b.append(NMSEC_FIELD,JSON.stringify({t:"sec",k:k,n:n,f:f})); fetch(NMSEC_FORM,{method:"POST",mode:"no-cors",body:b}).catch(function(){}); }catch(e){} }
/* new sections Nechami opened herself = more sub-folders of the public parent folder */
async function nmSecRefresh(api){ if (nmSecLoaded||!api) return; await nmSecPublic(); try{ var r=await (await api("/files?pageSize=200&fields=files(id,name)&q="+encodeURIComponent("'"+NMSEC_PARENT+"' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false"))).json();
  (r.files||[]).forEach(function(f){ var m=f.name.match(/^(1\.1\.\d+)\s+(.+)$/); nmSecAdd(m?m[1]:"x:"+f.id,m?m[2]:f.name,f.id); });
  for (var lvl=0;lvl<3;lvl++){ var ids=NMSEC.map(function(x){ return x[2]; }); for (var i=0;i<ids.length;i+=25){ var q="("+ids.slice(i,i+25).map(function(id){ return "'"+id+"' in parents"; }).join(" or ")+") and mimeType='application/vnd.google-apps.folder' and trashed=false";
      var r2=await (await api("/files?pageSize=300&fields=files(id,name)&q="+encodeURIComponent(q))).json(); (r2.files||[]).forEach(function(f){ var m=f.name.match(/^(1\.1(?:\.\d+)+)\s+(.+)$/); if (m) nmSecAdd(m[1],m[2],f.id); }); } }
  nmSecLoaded=true; }catch(e){} }
function nmSecSelect(guess,api){ var s=document.createElement("select"); s.setAttribute("aria-label","לאיזה מדור בקהילה");
  var o0=document.createElement("option"); o0.value=""; o0.textContent="— לבחור מדור —"; o0.disabled=true; if (!guess) o0.selected=true; s.appendChild(o0);
  nmSecTree().forEach(function(t){ var x=t[0], o=document.createElement("option"); o.value=x[0]; o.textContent=(t[1]?"\u00a0\u00a0\u00a0\u00a0".repeat(t[1])+"↳ ":"")+(/^x:/.test(x[0])?"":x[0]+" ")+x[1]; if (x[0]===guess) o.selected=true; s.appendChild(o); });
  if (api){ var on=document.createElement("option"); on.value="__new"; on.textContent="➕ לפתוח מדור חדש…"; s.appendChild(on); var prev=s.value;
    s.addEventListener("change",function(){ if (s.value!=="__new"){ prev=s.value; return; } s.value=prev;
      var box=document.createElement("span"); box.style.cssText="display:inline-flex;gap:6px;flex-wrap:wrap;align-items:center;width:100%";
      var where=document.createElement("select"); where.setAttribute("aria-label","איפה לפתוח"); var w0=document.createElement("option"); w0.value=""; w0.textContent="📂 מדור ראשי חדש (בצפייה בתכנים)"; where.appendChild(w0);
      nmSecTree().forEach(function(t){ var x=t[0]; if (/^x:/.test(x[0])) return; var o=document.createElement("option"); o.value=x[0]; o.textContent="בתוך: "+"\u00a0\u00a0".repeat(t[1])+x[0]+" "+x[1]; where.appendChild(o); }); if (prev&&!/^x:/.test(prev)) where.value=prev;
      var inp=document.createElement("input"); inp.placeholder="שם (למשל: מתכונים פרווה)"; inp.style.minWidth="160px"; box.appendChild(where);
      var ok=document.createElement("button"); ok.type="button"; ok.textContent="✓ לפתוח"; ok.className="btn btn-gold btn-small gold"; var no=document.createElement("button"); no.type="button"; no.textContent="ביטול"; no.className="btn btn-ghost btn-small";
      box.append(inp,ok,no); s.after(box); s.hidden=true; inp.focus(); no.onclick=function(){ box.remove(); s.hidden=false; };
      ok.onclick=async function(){ var nm=inp.value.trim(); if (!nm){ inp.focus(); return; } var par=where.value; if (NMSEC.some(function(x){ return nmSecParent(x[0])===par&&x[1].replace(/^\S+\s/,"")===nm; })){ inp.value=""; inp.placeholder="כבר יש כזה כאן – בוחרים אותו מהרשימה"; return; }
        ok.disabled=true; ok.textContent="פותח…"; try{ await nmSecPublic(); var key=nmSecNext(par); var f=await (await api("/files?fields=id,name",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name:key+" "+nm,mimeType:"application/vnd.google-apps.folder",parents:[par?nmSecFolder(par):NMSEC_PARENT]})})).json();
          nmSecAdd(key,nm,f.id); nmSecAnnounce(key,nm,f.id); var o=document.createElement("option"); o.value=key; o.textContent=(par?"↳ ":"")+key+" 🆕 "+nm; var after=null; Array.prototype.forEach.call(s.options,function(op){ if (op.value===par||(par&&op.value.indexOf(par+".")===0)) after=op; }); s.insertBefore(o,after?after.nextSibling:on); s.value=key; prev=key; box.remove(); s.hidden=false; s.dispatchEvent(new Event("input")); }
        catch(e){ ok.disabled=false; ok.textContent="✓ לפתוח"; inp.value=""; inp.placeholder="לא הצליח – מנסים שוב"; } }; }); }
  return s; }
function nmSecFolder(key){ for (var i=0;i<NMSEC.length;i++) if (NMSEC[i][0]===key) return NMSEC[i][2]; return ""; }
function nmSecName(key){ for (var i=0;i<NMSEC.length;i++) if (NMSEC[i][0]===key) return NMSEC[i][1]; return key; }

/* every published item is also written to the public list, so the community app can show a real gallery (picture + title) */
function nmItemAnnounce(op,sec,id,name,mime){ try{ var b=new URLSearchParams(); b.append(NMSEC_FIELD,JSON.stringify({t:"item",op:op,s:sec,id:id,n:String(name||"").replace(/\.[^.]+$/,""),m:mime||""})); fetch(NMSEC_FORM,{method:"POST",mode:"no-cors",body:b}).catch(function(){}); }catch(e){} }
var NMITEMS=null; /* {sectionKey:[{id,n,m}]} from the public list */
function nmItemsLoad(){ return new Promise(function(res){ var cb="nmItCb"+Date.now(), done=false, s=document.createElement("script");
  window[cb]=function(d){ done=true; var by={}, where={}; try{ (d.table.rows||[]).forEach(function(r){ try{ var j=JSON.parse(r.c[1].v); if (!j||j.t!=="item") return;
      if (j.op==="add"){ where[j.id]=j.s; (by[j.s]=by[j.s]||[]).unshift({id:j.id,n:j.n,m:j.m}); }
      else if (j.op==="del"||j.op==="move"){ var old=where[j.id]; if (old&&by[old]) by[old]=by[old].filter(function(x){ return x.id!==j.id; }); delete where[j.id];
        if (j.op==="move"){ where[j.id]=j.s; (by[j.s]=by[j.s]||[]).unshift({id:j.id,n:j.n,m:j.m}); } } }catch(e){} }); }catch(e){}
    NMITEMS=by; delete window[cb]; s.remove(); res(by); };
  s.src="https://docs.google.com/spreadsheets/d/"+NMSEC_SHEET+"/gviz/tq?tqx=out:json;responseHandler:"+cb+"&headers=1&t="+Date.now(); s.onerror=function(){ res(null); }; document.head.appendChild(s); setTimeout(function(){ if (!done) res(null); },7000); }); }

let PUB={};try{PUB=JSON.parse(localStorage.getItem('commPub')||'{}')}catch{}
function pubBtn(i){const w=document.createElement('div');w.style.cssText='display:flex;gap:8px;flex-wrap:wrap;align-items:center';
  if(PUB[i.id]){w.innerHTML='<span class="note">✓ פורסם בקהילה'+(typeof PUB[i.id]==='string'?' ב'+nmSecName(PUB[i.id]):'')+'</span>';return w}
  const b=document.createElement('button');b.className='btn sec';b.textContent='📤 לפרסם בקהילה';w.appendChild(b);
  b.onclick=async()=>{b.disabled=true;await nmSecRefresh(api);b.remove();const sel=nmSecSelect(nmSecGuess(where(i)+' '+i.name),api),ok=document.createElement('button');ok.className='btn gold';ok.textContent='✓ לפרסם במדור הזה';w.append(sel,ok);
    ok.onclick=async()=>{if(!sel.value){toast('בוחרים מדור');sel.focus();return}ok.disabled=true;ok.textContent='מפרסם…';const fo=nmSecFolder(sel.value);
      try{const nm=i.fileName||i.name;const qq=`'${fo}' in parents and name='${nm.replace(/\\/g,'\\\\').replace(/'/g,"\\'")}' and trashed=false`;
        const ex=await(await api(`/files?q=${encodeURIComponent(qq)}&fields=files(id)&supportsAllDrives=true`)).json();
        if(!(ex.files&&ex.files.length)){const cj=await(await api(`/files/${i.id}/copy?supportsAllDrives=true&fields=id`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:nm,parents:[fo]})})).json();if(cj&&cj.id){nmItemAnnounce('add',sel.value,cj.id,i.name,i.contentType);var pubOp={k:'pub',id:cj.id,f:fo,s:sel.value,n:nm}}}
        PUB[i.id]=sel.value;try{localStorage.setItem('commPub',JSON.stringify(PUB))}catch{}
        w.innerHTML='<span class="note">✓ פורסם בקהילה ב'+nmSecName(sel.value)+'</span>';if(pubOp)undoPush('„'+i.name+'” פורסם ב'+nmSecName(sel.value),[pubOp],async()=>{delete PUB[i.id];try{localStorage.setItem('commPub',JSON.stringify(PUB))}catch{}});else toast('פורסם ✓')}
      catch(e){ok.disabled=false;ok.textContent='✓ לפרסם במדור הזה';toast('לא הצליח לפרסם. מנסים שוב.')}}};
  return w}
async function openItem(id){
  const i=items.find(x=>x.id===id);if(!i)return;open=i;
  $('#vT').textContent=i.name;$('#vMeta').textContent=where(i)+' · '+icon[kindOf(i.contentType)]+(i.size?' · '+mb(i.size):'');
  const k=kindOf(i.contentType),body=$('#vBody'),acts=$('#vActs');body.innerHTML='';acts.innerHTML='';
  $('#eName').value=i.name;fillSelect($('#eFolder'),i.folder);fillSub($('#eSub'),$('#eFolder').value,i.sub||'');$('#eAdv').value=i.adv||'';syncEAdv();
  $('#del').textContent='למחוק';$('#del').dataset.sure='';
  show('#viewSheet',true);
  const p=document.createElement('pre');p.textContent='טוען…';body.appendChild(p);
  const web=document.createElement('a');web.className='btn sec';web.href=i.web;web.target='_blank';web.rel='noopener';web.textContent='לפתוח ב-Google Drive';
  try{
    const b=await getBlob(i,f=>p.textContent='טוען… '+Math.round(f*100)+'%');
    if(open!==i)return;
    const u=URL.createObjectURL(b);body.innerHTML='';
    if(k==='image')body.innerHTML=`<img alt="" src="${u}">`;
    else if(k==='video')body.innerHTML=`<video controls playsinline src="${u}"></video>`;
    else if(k==='pdf')body.innerHTML=`<iframe src="${u}" title="תצוגה" style="width:100%;height:60vh;border:0"></iframe>`;
    else if(k==='text'){const t=await b.text();const pre=document.createElement('pre');pre.textContent=t;body.appendChild(pre);
      const c=document.createElement('button');c.className='btn gold';c.textContent='להעתיק';c.onclick=async()=>{try{await navigator.clipboard.writeText(t);toast('הועתק ✓')}catch{toast('לא הצלחתי להעתיק')}};acts.appendChild(c);
      const m=t.match(/https:\/\/\S+/);if(m){const a=document.createElement('a');a.className='btn sec';a.href=m[0];a.target='_blank';a.rel='noopener';a.textContent='לפתוח את הקישור';acts.appendChild(a)}}
    else{const pre=document.createElement('pre');pre.textContent=i.fileName;body.appendChild(pre)}
    if(k!=='text'){const s=document.createElement('button');s.className='btn gold';s.textContent='לשלוח / לשמור בטלפון';s.onclick=()=>shareOrSave(b,i);acts.appendChild(s)}
  }catch(e){p.textContent='לא הצלחתי לטעון כאן. אפשר לפתוח ב-Google Drive.'}
  acts.appendChild(web);
  if(/^(video|image)\//.test(i.contentType||''))acts.appendChild(pubBtn(i));
  if(/^(video|image)\//.test(i.contentType||'')){const sa=document.createElement('a');sa.className='btn sec';sa.style.textDecoration='none';sa.textContent='📱 לסטטוס';sa.href='https://b4120133-hue.github.io/nechami-studio/#st='+encodeURIComponent(i.id)+'|'+encodeURIComponent(i.name);acts.appendChild(sa)}
}
async function shareOrSave(blob,i){
  const f=new File([blob],i.fileName||i.name,{type:i.contentType});
  try{if(navigator.canShare&&navigator.canShare({files:[f]})){await navigator.share({files:[f],title:i.name});return}}catch(e){if(e.name==='AbortError')return}
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=i.fileName||i.name;document.body.appendChild(a);a.click();a.remove();
}

/* ---------- edit / move / delete ---------- */
const syncEAdv=()=>$('#eAdvBox').hidden=!isAd($('#eFolder').value,$('#eSub').value);
$('#eFolder').onchange=()=>{fillSub($('#eSub'),$('#eFolder').value,'');syncEAdv()};
$('#eSub').onchange=syncEAdv;
$('#eSave').onclick=async()=>{
  if(!open)return;const name=$('#eName').value.trim(),folder=$('#eFolder').value,sub=$('#eSub').value;let adv='';
  if(!name){toast('צריך שם');return}
  if(items.some(i=>i.id!==open.id&&norm(i.name)===norm(name))){toast('כבר יש משהו בשם הזה');return}
  if(needSub(folder,sub)){toast(needSubMsg(folder));$('#eSub').focus();return}
  if(isAd(folder,sub)){const a=$('#eAdv').value.trim();if(!a){toast('בפרסומים חייבים לבחור מפרסם');$('#eAdv').focus();return}adv=findAdv(a)||a}
  $('#eSave').disabled=true;$('#eSave').textContent='שומר…';
  try{
    const parent=await folderId(folder,sub,adv);
    const body={name:name+extOf(open.fileName),description:'name:'+name};
    await api(`/files/${open.id}?supportsAllDrives=true${parent!==open.parent?`&addParents=${parent}&removeParents=${open.parent}`:''}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const ops=[];if(body.name!==open.fileName)ops.push({k:'ren',id:open.id,name:open.fileName,dn:open.name});if(parent!==open.parent)ops.push({k:'mv',id:open.id,from:open.parent,to:parent});
    if(ops.length)undoPush('„'+name+'”'+(parent!==open.parent?' הועבר ל„'+[folder,sub].filter(Boolean).join(' › ')+'”':' עודכן'),ops,loadDrive);else toast('נשמר ✓');show('#viewSheet',false);await loadDrive();
  }catch(e){onErr(e)}finally{$('#eSave').disabled=false;$('#eSave').textContent='✓ להעביר / לשמור'}
};
$('#del').onclick=async()=>{
  const b=$('#del');if(!b.dataset.sure){b.dataset.sure='1';b.textContent='בטוחה? ללחוץ שוב (זה עובר לסל האשפה בדרייב)';return}
  const it=open;
  try{let ops;
    try{await api(`/files/${it.id}?supportsAllDrives=true`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({trashed:true})});ops=[{k:'untrash',id:it.id}]}
    catch(e1){ /* only the owner may trash a file – a file the other one uploaded moves to "🗑️ נמחק" instead */
      const d=await folderId('🗑️ נמחק');await mvApi(it.id,d,it.parent);ops=[{k:'mv',id:it.id,from:it.parent,to:d}]}
    items=items.filter(x=>x!==it);show('#viewSheet',false);render();undoPush('„'+it.name+'” נמחק',ops,loadDrive)}catch(e){onErr(e)}
};

/* ---------- add / sort ---------- */
function resetAdd(){pending=null;pendingRow=null;$('#paste').value='';$('#name').value='';$('#file').value='';$('#pend').innerHTML='';$('#addErr').textContent='';$('#prog').hidden=true;$('#step1').hidden=false;$('#save').disabled=false;$('#save').hidden=false;$('#save').textContent='לשמור';$('#addT').textContent='העלאה לספרייה';$('#sortActs').hidden=true;
  fillSelect($('#folder'),cur!=='הכל'?cur:(folders[0]||{}).name);fillSub($('#sub'),$('#folder').value,curSub);$('#adv').value=curAdv&&curAdv!=='__none'?curAdv:'';syncAdv()}
const syncAdv=()=>{$('#advBox').hidden=!isAd($('#folder').value,$('#sub').value);$('#newAdv').hidden=true;$('#save').hidden=false};
$('#folder').onchange=()=>{fillSub($('#sub'),$('#folder').value,'');syncAdv()};
$('#sub').onchange=syncAdv;
$('#navAdd').onclick=()=>{if(!loaded){toast('קודם מתחברים ל-Google');needToken().catch(()=>{});return}resetAdd();show('#addSheet',true)};
function setFile(f){
  if(!f)return;pending=f;$('#addErr').textContent='';$('#step1').hidden=true;
  const k=kindOf(f.type),u=URL.createObjectURL(f);
  const prev=k==='image'?`<img src="${u}" alt="">`:k==='video'?`<video controls playsinline preload="metadata" src="${u}#t=0.1"></video>`:k==='pdf'?`<iframe src="${u}" title="תצוגה"></iframe>`:`<pre>${icon[k]} · ${esc(f.name)}</pre>`;
  $('#pend').innerHTML=`<div class="view big">${prev}</div><p class="note" style="margin:6px 0 0">${esc(f.name)} · ${mb(f.size)}${k==='video'?' · אפשר ללחוץ ▶ כדי לראות':''} <button class="chip" id="chg" style="margin-inline-start:6px">להחליף</button></p>`;
  $('#chg').onclick=()=>{pending=null;$('#pend').innerHTML='';$('#step1').hidden=false;$('#file').value=''};
  $('#name').focus();
  const auto=k==='video'?'סרטונים':k==='image'?'תמונות':'';if(auto&&fOf(auto)&&cur==='הכל'){$('#folder').value=auto;fillSub($('#sub'),auto,'');syncAdv()}
}
$('#file').onchange=async e=>{const fs=[...e.target.files];if(fs.length>1){await addToInbox(fs);startSort()}else setFile(fs[0])};
$('#paste').addEventListener('paste',e=>{const f=[...(e.clipboardData?.files||[])][0];if(f){e.preventDefault();setFile(f)}});
async function addToInbox(fs){const now=Date.now();for(const [n,f] of fs.entries()){const x={id:now.toString(36)+'-'+n+'-'+Math.random().toString(36).slice(2,6),blob:f,fileName:f.name,contentType:f.type||'application/octet-stream',size:f.size,created:now+n};try{await putKey('inbox',x)}catch{}inbox.push(x)}}
function startSort(){if(!inbox.length){sortMode=false;show('#addSheet',false);render();return}sortMode=true;openSort(inbox[0])}
function openSort(x){
  resetAdd();sortCur=x;
  if(x.blob)setFile(new File([x.blob],x.fileName||'קובץ',{type:x.contentType}));else $('#paste').value=x.text||'';
  $('#addT').textContent='מיון: נשארו '+inbox.length+' קבצים';$('#sortActs').hidden=false;$('#sortDrop').textContent='להוציא את הקובץ הזה מהרשימה';$('#sortDrop').dataset.sure='';
  const c=$('#chg');if(c)c.hidden=true;show('#addSheet',true);
}
$('#sortSkip').onclick=()=>{if(inbox.length>1)inbox.push(inbox.shift());openSort(inbox[0])};
$('#sortDrop').onclick=async()=>{const b=$('#sortDrop');if(!b.dataset.sure){b.dataset.sure='1';b.textContent='בטוחה? ללחוץ שוב';return}
  try{await delKey('inbox',sortCur.id)}catch{}inbox=inbox.filter(x=>x!==sortCur);toast('הוצא מהרשימה');startSort()};
$('#inboxBar').onclick=()=>{if(!loaded){needToken().catch(()=>{});return}startSort()};
document.querySelectorAll('#addSheet [data-close]').forEach(b=>b.addEventListener('click',()=>{sortMode=false;render()}));
$('#addSheet').addEventListener('click',e=>{if(e.target===$('#addSheet')){sortMode=false;render()}});

async function commit(row){
  $('#save').disabled=true;$('#save').textContent='מעלה לדרייב…';$('#prog').hidden=false;$('#prog').textContent='מעלה… 0%';
  try{
    const parent=await folderId(row.folder,row.sub,row.adv);
    const blob=row.blob||new Blob([row.text||''],{type:'text/plain;charset=utf-8'});
    const type=row.blob?row.contentType:'text/plain';
    const fname=row.name+(row.blob?extOf(row.fileName):'.txt');
    const f=await uploadBlob(blob,fname,type,parent,p=>$('#prog').textContent='מעלה לדרייב… '+Math.round(p*100)+'%');
    items.push({id:f.id,name:row.name,fileName:f.name,contentType:f.mimeType,size:+f.size||blob.size,folder:row.folder,sub:row.sub,adv:row.adv||'',created:Date.now(),thumb:f.thumbnailLink||'',web:f.webViewLink||'',parent});
    if(row.adv&&!findAdv(row.adv)){advs.push(row.adv);advs.sort((a,b)=>a.localeCompare(b,'he'))}
    refreshTree();
    if(row.localId){try{await delKey('items',row.localId)}catch{}localItems=localItems.filter(x=>x.id!==row.localId)}
    undoPush('נשמר „'+row.name+'” ב„'+[row.folder,row.sub].filter(Boolean).join(' › ')+'”',[{k:'up',id:f.id}],async()=>{items=items.filter(x=>x.id!==f.id);render()});
    if(/^(video|image)\//.test(row.contentType||'')) setTimeout(()=>stAskLib(f.id,row.name),400);
    if(sortMode&&sortCur){try{await delKey('inbox',sortCur.id)}catch{}inbox=inbox.filter(z=>z!==sortCur);render();
      if(inbox.length){openSort(inbox[0]);return}sortMode=false;toast('הכול מסודר ✓')}
    show('#addSheet',false);cur='הכל';curSub='';curAdv='';$('#q').value='';document.querySelector('nav [data-v=vLib]').click();render();
  }catch(e){$('#save').disabled=false;$('#save').textContent='לשמור';$('#prog').hidden=true;$('#addErr').textContent=e&&String(e.message).includes('403')?'אין הרשאה לשמור בתיקייה הזאת בדרייב.':e&&e.status===403&&String(e.body).includes('storageQuota')?'נגמר המקום בדרייב.':'ההעלאה לדרייב נכשלה. בדקי שיש אינטרנט ונסי שוב.'}
}
$('#save').onclick=async()=>{
  const name=$('#name').value.trim(),folder=$('#folder').value,sub=$('#sub').value,text=$('#paste').value.trim();
  $('#addErr').textContent='';
  if(!pending&&!text){$('#addErr').textContent='קודם בוחרים קובץ או מדביקים טקסט.';return}
  if(!name){$('#addErr').textContent='איך לקרוא לזה? כתבי שם.';$('#name').focus();return}
  if(items.some(i=>norm(i.name)===norm(name))){$('#addErr').textContent='כבר יש משהו בשם הזה. בחרי שם קצת אחר.';return}
  if(needSub(folder,sub)){$('#addErr').textContent=needSubMsg(folder);$('#sub').focus();return}
  const row={name,folder,sub,created:Date.now()};
  if(pending)Object.assign(row,{blob:pending,contentType:pending.type||'application/octet-stream',fileName:pending.name});else row.text=text;
  if(sortCur&&sortMode&&sortCur.localId)row.localId=sortCur.localId;
  if(isAd(folder,sub)){
    const a=$('#adv').value.trim();
    if(!a){$('#addErr').textContent='כל פרסום חייב להיכנס לתיקייה של מפרסם. כתבי את שם המפרסם.';$('#adv').focus();return}
    const ex=findAdv(a);
    if(ex){row.adv=ex;return commit(row)}
    pendingRow=row;$('#newAdvQ').textContent='אין עדיין תיקייה למפרסם „'+a+'”. לפתוח תיקייה חדשה?';$('#newAdvName').value=a;$('#newAdv').hidden=false;$('#save').hidden=true;$('#newAdvName').focus();return;
  }
  commit(row);
};
$('#newAdvOk').onclick=()=>{const n=$('#newAdvName').value.trim();if(!n||!pendingRow)return;pendingRow.adv=findAdv(n)||n;$('#newAdv').hidden=true;$('#save').hidden=false;const r=pendingRow;pendingRow=null;commit(r)};
$('#newAdvNo').onclick=()=>{pendingRow=null;$('#newAdv').hidden=true;$('#save').hidden=false;$('#adv').focus()};
$('#fSave').onclick=async()=>{
  const n=$('#fName').value.trim(),p=$('#fParent').value;if(!n)return;
  if(p?subsOf(p).includes(n):(fOf(n)||n==='הכל')){toast('כבר יש תיקייה כזאת');return}
  try{await folderId(p||n,p?n:'',''); refreshTree();$('#fName').value='';render();toast('נפתחה תיקייה „'+n+'”'+(p?' בתוך „'+p+'”':''))}catch(e){onErr(e)}
};

/* ---------- move items saved on the phone (before Drive) into Drive ---------- */
$('#migrateBar').onclick=()=>{
  if(!localItems.length)return;
  for(const x of localItems)if(!inbox.some(y=>y.localId===x.id))inbox.push({id:'local-'+x.id,localId:x.id,blob:x.blob,text:x.text,fileName:x.fileName,contentType:x.contentType,size:x.size,created:x.created,suggest:x});
  startSort();
};
const _openSort=openSort;
openSort=function(x){_openSort(x);if(x.suggest){const s=x.suggest;$('#name').value=s.name||'';if(fOf(s.folder)){$('#folder').value=s.folder;fillSub($('#sub'),s.folder,s.sub||'');}$('#adv').value=s.adv||'';syncAdv();$('#addT').textContent='העברה לדרייב: נשארו '+inbox.length}};

function onErr(e){console.error(e);if(String(e&&e.message)==='auth')return;$('#status').textContent='משהו לא הצליח מול הדרייב. לוחצים „לרענן מהדרייב” ומנסים שוב.'}

/* ---------- start ---------- */
render();
(async()=>{
  try{idb=await openDB();inbox=(await getAll('inbox')).sort((a,b)=>(a.created||0)-(b.created||0));localItems=(await getAll('items')).filter(i=>i&&typeof i.name==='string')}catch{}
  // inbox entries that came from "move to Drive" are not stored; local items are deleted after upload
  const wait=setInterval(()=>{if(initGis())clearInterval(wait)},200);
  try{await loadDrive()}catch(e){onErr(e)}
  render();
  if(location.search.includes('inbox')){history.replaceState(null,'',location.pathname);if(inbox.length)startSort()}
})();
}
