// library app: newest page from the server, saved copy if offline or slow (6s)
const C='nechami-sifriya-v21';
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil((async()=>{for(const k of await caches.keys())if(k.startsWith('nechami-sifriya-')&&k!==C)await caches.delete(k);await self.clients.claim()})()));
// files shared from the gallery / WhatsApp land in the 'inbox' store, then the app opens the sorting flow
function openDB(){return new Promise((res,rej)=>{const q=indexedDB.open('nechami-sifriya',2);q.onupgradeneeded=()=>{const d=q.result;for(const s of ['items','inbox'])if(!d.objectStoreNames.contains(s))d.createObjectStore(s,{keyPath:'id'});if(!d.objectStoreNames.contains('meta'))d.createObjectStore('meta')};q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error)})}
self.addEventListener('fetch',e=>{
  const r=e.request;
  if(r.method==='POST'&&new URL(r.url).pathname.endsWith('/share')){
    e.respondWith((async()=>{
      try{
        const fd=await r.formData(),files=fd.getAll('files').filter(f=>f&&f.size),txt=[fd.get('title'),fd.get('text'),fd.get('url')].filter(Boolean).join('\n').trim();
        const db=await openDB(),now=Date.now();
        await new Promise((res,rej)=>{const t=db.transaction('inbox','readwrite'),st=t.objectStore('inbox');
          files.forEach((f,n)=>st.put({id:now.toString(36)+'-'+n+'-'+Math.random().toString(36).slice(2,6),blob:f,fileName:f.name,contentType:f.type||'application/octet-stream',size:f.size,created:now+n}));
          if(!files.length&&txt)st.put({id:now.toString(36)+'-t',text:txt,created:now});
          t.oncomplete=res;t.onerror=()=>rej(t.error)});
        db.close();
      }catch(err){}
      return Response.redirect(new URL('./?inbox=1',self.registration.scope).href,303);
    })());
    return;
  }
  if(r.method!=='GET')return;
  const url=new URL(r.url);if(url.origin!==location.origin||!url.pathname.includes('/nechami-sifriya/'))return;
  e.respondWith((async()=>{
    const cache=await caches.open(C),key=r.mode==='navigate'?new URL('./',location).href:r.url;
    const net=fetch(r.url,{cache:'no-cache'}).then(res=>{if(res&&res.ok)cache.put(key,res.clone()).catch(()=>{});return res});
    const old=await cache.match(key);
    if(!old)return net.catch(()=>fetch(r));
    const t=new Promise(res=>setTimeout(()=>res(old),6000));
    return Promise.race([net.catch(()=>old),t]);
  })());
});
