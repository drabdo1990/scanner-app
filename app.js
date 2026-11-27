import {makeCanvas,loadBitmap,bmpSize,toBlob,fitCanvas,detectDocument,warp,rotateCanvas,applyFilter,FILTERS,isFullFrame} from './imaging.js';
import {makePDF} from './pdf.js';

const $=(s,r=document)=>r.querySelector(s);
const uid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,8);
function h(tag,props,...kids){const e=document.createElement(tag);for(const[k,v]of Object.entries(props||{})){if(k==='class')e.className=v;else if(k.startsWith('on'))e.addEventListener(k.slice(2),v);else if(v!==false&&v!=null)e.setAttribute(k,v===true?'':v)}for(const c of kids.flat())if(c!=null&&c!==false)e.append(c.nodeType?c:document.createTextNode(c));return e}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let toastT;function toast(m,ms=2200){const t=$('#toast');t.textContent=m;t.classList.add('on');clearTimeout(toastT);toastT=setTimeout(()=>t.classList.remove('on'),ms)}

// ---------------- storage (IndexedDB) ----------------
let db;
const rq=r=>new Promise((res,rej)=>{r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)});
async function openDB(){
  db=await new Promise((res,rej)=>{const o=indexedDB.open('scanner',1);o.onupgradeneeded=()=>{o.result.createObjectStore('docs',{keyPath:'id'});o.result.createObjectStore('pages',{keyPath:'id'})};o.onsuccess=()=>res(o.result);o.onerror=()=>rej(o.error)});
  try{navigator.storage&&navigator.storage.persist&&navigator.storage.persist()}catch(e){}
}
const store=(n,m='readonly')=>db.transaction(n,m).objectStore(n);
const getDocs=async()=>(await rq(store('docs').getAll())).sort((a,b)=>b.updated-a.updated);
const getDoc=id=>rq(store('docs').get(id));
const putDoc=d=>{d.updated=Date.now();return rq(store('docs','readwrite').put(d))};
const getPage=id=>rq(store('pages').get(id));
const putPage=p=>rq(store('pages','readwrite').put(p));
const delPage=id=>rq(store('pages','readwrite').delete(id));
async function delDoc(d){for(const id of d.pageIds)await delPage(id);await rq(store('docs','readwrite').delete(d.id))}

// ---------------- page pipeline ----------------
const origCache=new Map();let warpCache={};
async function origCanvas(page){
  let c=origCache.get(page.id);if(c)return c;
  const b=await loadBitmap(page.orig);const {w,h:hh}=bmpSize(b);c=makeCanvas(w,hh);c.getContext('2d',{willReadFrequently:true}).drawImage(b,0,0);
  if(origCache.size>4)origCache.delete(origCache.keys().next().value);origCache.set(page.id,c);return c;
}
async function renderPage(page,max=2400){
  const oc=await origCanvas(page);
  const key=page.id+page.corners.flat().map(v=>v.toFixed(4)).join()+max;
  if(warpCache.key!==key)warpCache={key,c:warp(oc,page.corners,max)};
  const w=warpCache.c;let c=makeCanvas(w.width,w.height);c.getContext('2d').drawImage(w,0,0);
  c=rotateCanvas(c,page.rot);
  applyFilter(c,page.filter,page.bright,page.contrast);
  if(page.ann){const a=await loadBitmap(page.ann);c.getContext('2d').drawImage(a,0,0,c.width,c.height)}
  return c;
}
async function commitPage(page){
  const c=await renderPage(page,2400);
  page.out=await toBlob(c,'image/jpeg',0.9);page.ow=c.width;page.oh=c.height;
  const t=fitCanvas(c,260);page.thumb=await toBlob(t,'image/jpeg',0.7);
  await putPage(page);return page;
}
async function newPageFromBlob(blob,{filter='magic',detect=true}={}){
  const b=await loadBitmap(blob);const full=fitCanvas(b,2600);
  const orig=await toBlob(full,'image/jpeg',0.92);
  const det=detect?detectDocument(full):null;
  const page={id:uid(),orig,corners:det||[[0,0],[1,0],[1,1],[0,1]],detected:detect?!!det:true,filter,rot:0,bright:0,contrast:0,ann:null,text:''};
  return commitPage(page);
}
async function attachPage(doc,page){
  doc.pageIds.push(page.id);
  const first=await getPage(doc.pageIds[0]);doc.thumb=first.thumb;await putDoc(doc);
}
async function refreshDocThumb(doc){
  if(doc.pageIds.length){const f=await getPage(doc.pageIds[0]);doc.thumb=f.thumb}else doc.thumb=null;
  doc.ocr=undefined;
}
const stamp=()=>{const d=new Date(),p=n=>String(n).padStart(2,'0');return `Scan ${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}`};
async function createDoc(name){const d={id:uid(),name:name||stamp(),created:Date.now(),updated:Date.now(),pageIds:[],thumb:null};await putDoc(d);return d}
const url=b=>URL.createObjectURL(b);

// ---------------- UI helpers ----------------
const app=$('#app');
function view(el){app.querySelectorAll('.view.cur').forEach(v=>v.remove());el.classList.add('view','cur');app.append(el);return el}
function modal(content,{onclose}={}){
  const m=$('#modal');m.hidden=false;m.innerHTML='';const sheet=h('div',{class:'sheet'},content);m.append(sheet);
  const close=()=>{m.hidden=true;m.innerHTML='';onclose&&onclose()};
  m.onclick=e=>{if(e.target===m)close()};return close;
}
function busy(el,msg){let s=$('.spin',el);if(!s){s=h('div',{class:'spin'});el.append(s)}s.textContent=msg||'';s.classList.toggle('on',!!msg)}
function download(blob,name){const a=h('a',{href:url(blob),download:name});document.body.append(a);a.click();setTimeout(()=>a.remove(),500)}
async function shareFiles(files,title){
  try{if(navigator.canShare&&navigator.canShare({files})){await navigator.share({files,title});return true}}catch(e){if(e.name==='AbortError')return true}
  return false;
}
let installEvt=null;window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();installEvt=e;const b=$('#installBtn');if(b)b.hidden=false});

// ---------------- Home ----------------
async function home(){
  const docs=await getDocs();
  let q='';
  const list=h('div',{class:'docs'});
  const search=h('input',{class:'search',type:'search',placeholder:'Search documents and text'});
  const draw=()=>{
    list.innerHTML='';
    const f=docs.filter(d=>!q||(d.name+' '+(d.ocr||'')).toLowerCase().includes(q));
    if(!f.length){list.replaceWith(empty);return}
    for(const d of f){
      const img=d.thumb?h('img',{src:url(d.thumb),alt:''}):h('div',{class:'ph'},'Empty');
      list.append(h('div',{class:'doc',onclick:()=>docView(d.id)},img,h('div',{class:'meta'},h('div',{class:'nm'},d.name),h('div',{class:'sub'},`${d.pageIds.length} page${d.pageIds.length===1?'':'s'} · ${new Date(d.updated).toLocaleDateString()}`))));
    }
  };
  const empty=h('div',{class:'empty'},'No documents yet. Tap Scan to start.');
  search.oninput=()=>{q=search.value.toLowerCase();if(!list.isConnected&&scroll.contains(empty))empty.replaceWith(list);draw()};
  const scroll=h('div',{class:'scroll'},search,docs.length?list:empty);
  const input=h('input',{type:'file',accept:'image/*,application/pdf,.pdf',multiple:true,hidden:true,onchange:async e=>{const fs=[...e.target.files];e.target.value='';if(fs.length)await importFiles(fs,null)}});
  const v=h('div',{},
    h('div',{class:'bar'},h('h1',{},'Scanner'),h('button',{class:'btn',id:'installBtn',hidden:!installEvt,onclick:()=>installEvt&&installEvt.prompt()},'Install'),h('button',{class:'ib',title:'QR',onclick:qrView},'▦')),
    scroll,
    h('div',{class:'fabs'},
      h('button',{class:'fab sm',onclick:()=>input.click()},'📄 Import PDF / image'),
      h('button',{class:'fab sm',onclick:()=>camera(null,'id')},'🪪 ID card'),
      h('button',{class:'fab',onclick:()=>camera(null,'doc')},'📷 Scan')),input);
  view(v);if(docs.length)draw();
}
const isPdf=f=>f.type==='application/pdf'||/\.pdf$/i.test(f.name||'');
let pdfLoading=null;
function loadPdfJs(){
  if(window.pdfjsLib)return Promise.resolve();
  if(pdfLoading)return pdfLoading;
  const base='https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/';
  return pdfLoading=(async()=>{
    try{
      const get=async n=>{const r=await fetch(base+n);if(!r.ok)throw new Error('http '+r.status);return r.text()};
      const [lib,worker]=await Promise.all([get('pdf.min.js'),get('pdf.worker.min.js')]);
      await new Promise((res,rej)=>{const s=document.createElement('script');s.src=URL.createObjectURL(new Blob([lib],{type:'text/javascript'}));s.onload=res;s.onerror=()=>rej(new Error('load'));document.head.append(s)});
      window.pdfjsLib.GlobalWorkerOptions.workerSrc=URL.createObjectURL(new Blob([worker],{type:'text/javascript'}));
    }catch(e){pdfLoading=null;throw new Error('offline')}
  })();
}
async function openPdf(file){
  await loadPdfJs();
  const data=new Uint8Array(await file.arrayBuffer());
  let password;
  for(let tries=0;tries<4;tries++){
    try{return await pdfjsLib.getDocument({data:data.slice(),password}).promise}
    catch(e){
      if(e&&e.name==='PasswordException'){const p=window.prompt(e.code===2?'Wrong password. Try again:':'This PDF is password protected. Enter the password:');if(p==null)throw new Error('cancelled');password=p}
      else throw e;
    }
  }
  throw new Error('password');
}
async function pdfPages(file,onp){
  const pdf=await openPdf(file);const out=[];
  for(let i=1;i<=pdf.numPages;i++){
    onp&&onp(i,pdf.numPages);
    const pg=await pdf.getPage(i);const v1=pg.getViewport({scale:1});
    const sc=Math.min(4,2200/Math.max(v1.width,v1.height));const vp=pg.getViewport({scale:sc});
    const c=makeCanvas(Math.round(vp.width),Math.round(vp.height));const x=c.getContext('2d');x.fillStyle='#fff';x.fillRect(0,0,c.width,c.height);
    await pg.render({canvasContext:x,viewport:vp}).promise;
    out.push(await toBlob(c,'image/jpeg',0.92));pg.cleanup();
  }
  pdf.destroy&&pdf.destroy();return out;
}
async function importFiles(files,doc){
  const v=$('.view.cur');busy(v,'Importing…');
  let ok=true;
  try{
    if(!doc){const pf=files.find(isPdf);doc=await createDoc(pf?pf.name.replace(/\.pdf$/i,''):undefined)}
    let n=0;
    for(const f of files){
      n++;
      if(isPdf(f)){
        const blobs=await pdfPages(f,(i,t)=>busy(v,`File ${n}/${files.length}, PDF page ${i}/${t}…`));
        let i=0;for(const b of blobs){busy(v,`File ${n}/${files.length}, saving page ${++i}/${blobs.length}…`);await attachPage(doc,await newPageFromBlob(b,{filter:'original',detect:false}))}
      }else{busy(v,`Processing ${n}/${files.length}…`);await attachPage(doc,await newPageFromBlob(f))}
    }
  }catch(e){ok=false;console.error(e);toast(e.message==='offline'?'PDF engine needs internet the first time':e.message==='cancelled'||e.message==='password'?'PDF not opened':'Could not read that file',3500)}
  busy(v,'');if(doc&&doc.pageIds.length)docView(doc.id);else{if(doc)await delDoc(doc);home()}
}

// ---------------- Document view ----------------
async function docView(id){
  const doc=await getDoc(id);if(!doc)return home();
  const pages=(await Promise.all(doc.pageIds.map(getPage))).filter(Boolean);
  const grid=h('div',{class:'grid'});
  pages.forEach((p,i)=>grid.append(h('div',{class:'pg',onclick:()=>editor(doc.id,i)},h('img',{src:url(p.thumb),alt:''}),h('div',{class:'n'},i+1))));
  const input=h('input',{type:'file',accept:'image/*,application/pdf,.pdf',multiple:true,hidden:true,onchange:async e=>{const fs=[...e.target.files];e.target.value='';if(fs.length)await importFiles(fs,doc)}});
  const v=h('div',{},
    h('div',{class:'bar'},h('button',{class:'ib',onclick:home},'‹'),
      h('button',{class:'title-btn',onclick:()=>rename(doc)},doc.name),
      h('button',{class:'ib',onclick:()=>docMenu(doc,pages)},'⋮')),
    h('div',{class:'scroll'},pages.length?grid:h('div',{class:'empty'},'No pages. Scan or import to add some.')),
    h('div',{class:'tools'},
      h('button',{class:'tool',onclick:()=>camera(doc.id,'doc')},h('b',{},'📷'),'Add scan'),
      h('button',{class:'tool',onclick:()=>input.click()},h('b',{},'📄'),'Import PDF'),
      h('button',{class:'tool',onclick:()=>pages.length?organize(doc,pages):toast('No pages')},h('b',{},'☰'),'Organize'),
      h('button',{class:'tool',onclick:()=>pages.length?ocrDoc(doc,pages):toast('No pages')},h('b',{},'🔎'),'Text (OCR)'),
      h('button',{class:'tool',onclick:()=>pages.length?exportSheet(doc,pages):toast('No pages')},h('b',{},'⬆'),'Export PDF')),input);
  view(v);
}
function rename(doc){
  const inp=h('input',{type:'text',value:doc.name});
  const close=modal([h('h2',{},'Rename'),inp,h('div',{class:'row'},h('button',{class:'btn pri',onclick:async()=>{doc.name=inp.value.trim()||doc.name;await putDoc(doc);close();docView(doc.id)}},'Save'))]);
  setTimeout(()=>{inp.focus();inp.select()},50);
}
function docMenu(doc,pages){
  const close=modal(h('div',{class:'menu'},h('h2',{},doc.name),
    h('button',{class:'btn',onclick:()=>{close();rename(doc)}},'Rename'),
    h('button',{class:'btn',onclick:()=>{close();pages.length?exportSheet(doc,pages):toast('No pages')}},'Export / share'),
    h('button',{class:'btn',onclick:()=>{close();pages.length?organize(doc,pages):toast('No pages')}},'Organize pages'),
    h('button',{class:'btn',onclick:()=>{close();mergeSheet(doc)}},'Merge other documents into this one'),
    h('button',{class:'btn dan',onclick:()=>{close();confirmSheet(`Delete “${doc.name}” and all its pages?`,async()=>{await delDoc(doc);home()})}},'Delete document')));
}
function confirmSheet(msg,fn){
  const close=modal([h('h2',{},msg),h('div',{class:'row'},h('button',{class:'btn',onclick:()=>close()},'Cancel'),h('button',{class:'btn pri',onclick:async()=>{close();await fn()}},'Yes'))]);
}


// ---------------- Organize pages / merge ----------------
async function organize(doc,pages){
  let order=pages.map(p=>p);let sel=new Set();let changed=false;
  const grid=h('div',{class:'grid'});
  const info=h('h1',{},'Organize');
  function draw(){
    grid.innerHTML='';
    order.forEach((p,i)=>grid.append(h('div',{class:'pg'+(sel.has(p.id)?' sel':''),style:sel.has(p.id)?'outline:3px solid #fbbf24':'',onclick:()=>{sel.has(p.id)?sel.delete(p.id):sel.add(p.id);draw()}},h('img',{src:url(p.thumb),alt:''}),h('div',{class:'n'},i+1))));
    info.textContent=sel.size?`${sel.size} selected`:'Tap pages to select';
    for(const b of btns)b.disabled=!sel.size;
  }
  const move=d=>{
    const idxs=order.map((p,i)=>sel.has(p.id)?i:-1).filter(i=>i>=0);
    if(d<0){if(idxs[0]===0)return;for(const i of idxs){[order[i-1],order[i]]=[order[i],order[i-1]]}}
    else{if(idxs[idxs.length-1]===order.length-1)return;for(const i of idxs.slice().reverse()){[order[i+1],order[i]]=[order[i],order[i+1]]}}
    changed=true;draw();
  };
  const rotate=async()=>{
    busy(v,'Rotating…');
    for(const p of order)if(sel.has(p.id)){p.rot=(p.rot+90)%360;p.ann=null;await commitPage(p)}
    changed=true;busy(v,'');draw();
  };
  const del=()=>confirmSheet(`Delete ${sel.size} page${sel.size===1?'':'s'}?`,async()=>{
    for(const p of order)if(sel.has(p.id))await delPage(p.id);
    order=order.filter(p=>!sel.has(p.id));sel.clear();changed=true;draw();
  });
  const dup=async()=>{
    busy(v,'Duplicating…');const out=[];
    for(const p of order){out.push(p);if(sel.has(p.id)){const c={...p,id:uid()};await putPage(c);out.push(c)}}
    order=out;sel.clear();changed=true;busy(v,'');draw();
  };
  const save=async()=>{
    doc.pageIds=order.map(p=>p.id);
    if(order.length)doc.thumb=order[0].thumb;else doc.thumb=null;
    doc.ocr=undefined;await putDoc(doc);
  };
  const tb=(ic,l,fn)=>{const b=h('button',{class:'tool',onclick:fn},h('b',{},ic),l);btns.push(b);return b};
  const btns=[];
  const v=h('div',{},
    h('div',{class:'bar'},h('button',{class:'ib',onclick:async()=>{if(changed)await save();docView(doc.id)}},'‹'),info,
      h('button',{class:'btn',onclick:()=>{sel=sel.size===order.length?new Set():new Set(order.map(p=>p.id));draw()}},'All')),
    h('div',{class:'scroll'},grid),
    h('div',{class:'tools'},tb('◀','Earlier',()=>move(-1)),tb('▶','Later',()=>move(1)),tb('⟳','Rotate',rotate),tb('⧉','Duplicate',dup),tb('🗑','Delete',del)));
  view(v);draw();
}
async function mergeSheet(doc){
  const all=(await getDocs()).filter(d=>d.id!==doc.id&&d.pageIds.length);
  if(!all.length){toast('No other documents to merge');return}
  const chosen=[];const rows=all.map(d=>{
    const cb=h('input',{type:'checkbox',onchange:()=>{const i=chosen.indexOf(d.id);if(cb.checked&&i<0)chosen.push(d.id);if(!cb.checked&&i>=0)chosen.splice(i,1);note.textContent=chosen.length?`Order: ${chosen.map(id=>all.find(x=>x.id===id).name).join(' → ')}`:''}});
    return h('label',{style:'display:flex;gap:10px;align-items:center;padding:6px 0'},cb,`${d.name} (${d.pageIds.length}p)`);
  });
  const note=h('div',{style:'color:var(--mut);font-size:13px'});
  const close=modal([h('h2',{},'Merge into “'+doc.name+'”'),h('div',{style:'font-size:13px;color:var(--mut)'},'Pick documents in the order you want. Their pages are copied to the end of this one. The originals stay.'),h('div',{style:'max-height:40vh;overflow:auto'},rows),note,
    h('div',{class:'row'},h('button',{class:'btn',onclick:()=>close()},'Cancel'),h('button',{class:'btn pri',onclick:async()=>{
      if(!chosen.length)return;close();const v=$('.view.cur');busy(v,'Merging…');
      for(const id of chosen){const d=all.find(x=>x.id===id);for(const pid of d.pageIds){const p=await getPage(pid);if(!p)continue;const c={...p,id:uid()};await putPage(c);doc.pageIds.push(c.id)}}
      await refreshDocThumb(doc);await putDoc(doc);busy(v,'');docView(doc.id);toast('Merged');
    }},'Merge'))]);
}

// ---------------- Camera ----------------
async function camera(docId,mode){
  let doc=docId?await getDoc(docId):null;
  let stream=null,facing='environment',torch=false,added=0,pending=[],lastThumb=null,busyCap=false;
  const video=h('video',{playsinline:true,autoplay:true,muted:true});
  const guide=h('div',{class:'guide'+(mode==='id'?' id':'')});
  const hint=h('div',{style:'position:absolute;top:calc(70px + env(safe-area-inset-top,0px));left:0;right:0;text-align:center;font-size:14px;text-shadow:0 1px 3px #000'},mode==='id'?'ID card: capture the FRONT':'Fill the frame with the document');
  const count=h('i',{},'0');const stack=h('div',{class:'thumbstack',onclick:finish},count);stack.style.visibility='hidden';
  const fileCam=h('input',{type:'file',accept:'image/*',capture:'environment',hidden:true,onchange:async e=>{const f=e.target.files[0];if(f)await handle(f)}});
  const fileGal=h('input',{type:'file',accept:'image/*',multiple:true,hidden:true,onchange:async e=>{for(const f of e.target.files)await handle(f)}});
  const segEl=h('div',{class:'seg'},...[['doc','Document'],['id','ID card']].map(([m,l])=>h('button',{class:m===mode?'on':'',onclick:()=>{stop();camera(docId,m)}},l)));
  const v=h('div',{class:'cam'},video,guide,hint,
    h('div',{class:'top'},h('button',{class:'ib',onclick:()=>{stop();doc&&added?docView(doc.id):(doc?docView(doc.id):home())}},'✕'),segEl,h('button',{class:'ib',id:'torchBtn',onclick:toggleTorch},'🔦')),
    h('div',{class:'bot'},stack,h('button',{class:'shutter',onclick:shoot}),h('div',{style:'display:flex;gap:6px;align-items:center'},h('button',{class:'ib',onclick:()=>fileGal.click()},'🖼'),h('button',{class:'btn pri',onclick:finish},'Done'))),fileCam,fileGal);
  view(v);
  function stop(){if(stream){stream.getTracks().forEach(t=>t.stop());stream=null}}
  async function start(){
    try{
      stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:facing},width:{ideal:3840},height:{ideal:2160}}});
      video.srcObject=stream;await video.play().catch(()=>{});
      const caps=stream.getVideoTracks()[0].getCapabilities?.()||{};
      $('#torchBtn').style.display=caps.torch?'':'none';
      try{if(caps.focusMode&&caps.focusMode.includes('continuous'))await stream.getVideoTracks()[0].applyConstraints({advanced:[{focusMode:'continuous'}]})}catch(e){}
    }catch(e){
      console.warn(e);hint.textContent='Camera unavailable. Use the system camera button below.';
      $('.shutter',v).onclick=()=>fileCam.click();
    }
  }
  async function toggleTorch(){try{torch=!torch;await stream.getVideoTracks()[0].applyConstraints({advanced:[{torch}]})}catch(e){toast('Flash not supported')}}
  async function shoot(){
    if(busyCap)return;
    if(!stream||!video.videoWidth){fileCam.click();return}
    const c=makeCanvas(video.videoWidth,video.videoHeight);c.getContext('2d').drawImage(video,0,0);
    const b=await toBlob(c,'image/jpeg',0.95);v.style.opacity=.4;setTimeout(()=>v.style.opacity=1,90);
    await handle(b);
  }
  async function handle(blob){
    busyCap=true;busy(v,'Processing…');
    try{
      const page=await newPageFromBlob(blob,{filter:mode==='id'?'auto':'magic'});
      if(mode==='id'){
        pending.push(page);
        if(pending.length===1)hint.textContent='Now capture the BACK';
        else{
          const merged=await mergeID(pending);pending=[];hint.textContent='ID card: capture the FRONT';
          await addToDoc(merged);
        }
      }else await addToDoc(page);
      if(page.detected===false)toast('Edges not found. Adjust the crop on the page.');
    }catch(e){console.error(e);toast('Capture failed')}
    busy(v,'');busyCap=false;
  }
  async function addToDoc(page){
    if(!doc)doc=await createDoc(mode==='id'?stamp().replace('Scan','ID'):undefined);
    await attachPage(doc,page);added++;count.textContent=added;stack.style.visibility='visible';
    stack.style.backgroundImage=`url(${url(page.thumb)})`;
  }
  async function finish(){
    stop();
    if(mode==='id'&&pending.length===1){const p=pending[0];pending=[];await addToDoc(p)}
    doc?docView(doc.id):home();
  }
  start();
}
async function mergeID(pages){
  const W=1240,H=1754;const c=makeCanvas(W,H);const x=c.getContext('2d');x.fillStyle='#fff';x.fillRect(0,0,W,H);
  for(let i=0;i<2;i++){
    const o=await loadBitmap(pages[i].out);const s=Math.min(1000/o.width,720/o.height);const w=o.width*s,hh=o.height*s;
    x.drawImage(o,(W-w)/2,(i?980:150)+(740-hh)/2,w,hh);
    x.strokeStyle='#ddd';x.strokeRect((W-w)/2,(i?980:150)+(740-hh)/2,w,hh);
  }
  const blob=await toBlob(c,'image/jpeg',0.92);
  const page={id:uid(),orig:blob,corners:[[0,0],[1,0],[1,1],[0,1]],filter:'original',rot:0,bright:0,contrast:0,ann:null,text:''};
  return commitPage(page);
}

// ---------------- Page editor ----------------
async function editor(docId,idx){
  const doc=await getDoc(docId);let pages=(await Promise.all(doc.pageIds.map(getPage))).filter(Boolean);
  if(!pages.length)return docView(docId);
  idx=Math.max(0,Math.min(idx,pages.length-1));
  let page=pages[idx],dirty=false,tm=0,rendering=false,again=false;
  const cv=h('canvas',{class:'pv'});
  const stage=h('div',{class:'stage'},cv);
  const chipEls=FILTERS.map(([k,l])=>h('button',{class:'chip'+(page.filter===k?' on':''),onclick:()=>{page.filter=k;dirty=true;syncChips();refresh()}},l));
  const syncChips=()=>chipEls.forEach((c,i)=>c.classList.toggle('on',FILTERS[i][0]===page.filter));
  async function refresh(){
    if(rendering){again=true;return}rendering=true;
    do{again=false;const c=await renderPage(page,1100);cv.width=c.width;cv.height=c.height;cv.getContext('2d').drawImage(c,0,0);}while(again);
    rendering=false;
  }
  async function save(){if(!dirty)return;busy(v,'Saving…');await commitPage(page);if(idx===0){doc.thumb=page.thumb}doc.ocr=undefined;await putDoc(doc);dirty=false;busy(v,'')}
  async function go(d){await save();editor(docId,idx+d)}
  async function leave(){await save();docView(docId)}
  const title=h('h1',{},`Page ${idx+1} / ${pages.length}`);
  const bar=h('div',{class:'bar'},h('button',{class:'ib',onclick:leave},'‹'),title,
    h('button',{class:'ib',disabled:idx===0,onclick:()=>go(-1)},'◀'),h('button',{class:'ib',disabled:idx===pages.length-1,onclick:()=>go(1)},'▶'));
  const tool=(ic,l,fn)=>h('button',{class:'tool',onclick:fn},h('b',{},ic),l);
  const tools=h('div',{class:'tools'},
    tool('⛶','Crop',async()=>{await save();crop(doc,page,()=>editor(docId,idx))}),
    tool('⟳','Rotate',()=>{if(page.ann&&!confirmedAnn()){return}page.rot=(page.rot+90)%360;page.ann=null;dirty=true;refresh()}),
    tool('☀','Adjust',adjust),
    tool('✎','Draw / Sign',async()=>{await save();annotate(doc,page,()=>editor(docId,idx))}),
    tool('🔎','Text',()=>ocrSheet(page,doc)),
    tool('⇄','Move',moveSheet),
    tool('🗑','Delete',()=>confirmSheet('Delete this page?',async()=>{doc.pageIds.splice(idx,1);await delPage(page.id);await refreshDocThumb(doc);await putDoc(doc);doc.pageIds.length?editor(docId,Math.min(idx,doc.pageIds.length-1)):docView(docId)})));
  function confirmedAnn(){return true}
  function adjust(){
    const b=h('input',{type:'range',min:-100,max:100,value:page.bright}),c=h('input',{type:'range',min:-100,max:100,value:page.contrast});
    const upd=()=>{page.bright=+b.value;page.contrast=+c.value;dirty=true;refresh()};b.oninput=upd;c.oninput=upd;
    const close=modal([h('h2',{},'Adjust'),h('label',{},'Brightness'),b,h('label',{},'Contrast'),c,h('div',{class:'row'},h('button',{class:'btn',onclick:()=>{b.value=c.value=0;upd()}},'Reset'),h('button',{class:'btn pri',onclick:()=>close()},'Done'))]);
  }
  function moveSheet(){
    const mv=async d=>{const j=idx+d;if(j<0||j>=pages.length)return;await save();[doc.pageIds[idx],doc.pageIds[j]]=[doc.pageIds[j],doc.pageIds[idx]];await refreshDocThumb(doc);await putDoc(doc);close();editor(docId,j)};
    const close=modal([h('h2',{},'Move page'),h('div',{class:'row'},h('button',{class:'btn',onclick:()=>mv(-1)},'◀ Earlier'),h('button',{class:'btn',onclick:()=>mv(1)},'Later ▶'))]);
  }
  const v=h('div',{},bar,stage,h('div',{class:'chips'},chipEls),tools);
  view(v);refresh();
}

// ---------------- Crop ----------------
async function crop(doc,page,back){
  const oc=await origCanvas(page);const disp=fitCanvas(oc,1400);
  const cv=h('canvas',{class:'pv'});cv.width=disp.width;cv.height=disp.height;
  let pts=page.corners.map(p=>[p[0]*cv.width,p[1]*cv.height]);let drag=-1;
  const ctx=cv.getContext('2d');
  function draw(){
    ctx.drawImage(disp,0,0);ctx.fillStyle='#0007';
    ctx.save();ctx.beginPath();ctx.rect(0,0,cv.width,cv.height);ctx.moveTo(...pts[0]);for(const i of [3,2,1])ctx.lineTo(...pts[i]);ctx.closePath();ctx.fill('evenodd');ctx.restore();
    const sc=cv.width/cv.getBoundingClientRect().width||1;
    ctx.lineWidth=3*sc;ctx.strokeStyle='#14b8a6';ctx.beginPath();pts.forEach((p,i)=>i?ctx.lineTo(...p):ctx.moveTo(...p));ctx.closePath();ctx.stroke();
    for(const p of pts){ctx.beginPath();ctx.arc(p[0],p[1],16*sc,0,7);ctx.fillStyle='#fbbf24';ctx.fill();ctx.lineWidth=3*sc;ctx.strokeStyle='#000';ctx.stroke()}
  }
  const pos=e=>{const r=cv.getBoundingClientRect();return[(e.clientX-r.left)*cv.width/r.width,(e.clientY-r.top)*cv.height/r.height]};
  cv.addEventListener('pointerdown',e=>{const [x,y]=pos(e);const sc=cv.width/cv.getBoundingClientRect().width;let bd=1e9;pts.forEach((p,i)=>{const d=Math.hypot(p[0]-x,p[1]-y);if(d<bd){bd=d;drag=i}});if(bd>60*sc)drag=-1;if(drag>=0)cv.setPointerCapture(e.pointerId);e.preventDefault()});
  cv.addEventListener('pointermove',e=>{if(drag<0)return;const [x,y]=pos(e);pts[drag]=[Math.max(0,Math.min(cv.width,x)),Math.max(0,Math.min(cv.height,y))];draw();e.preventDefault()});
  cv.addEventListener('pointerup',()=>{drag=-1});
  const setFull=()=>{pts=[[0,0],[1,0],[1,1],[0,1]].map(p=>[p[0]*cv.width,p[1]*cv.height]);draw()};
  const auto=()=>{const d=detectDocument(oc);if(d){pts=d.map(p=>[p[0]*cv.width,p[1]*cv.height]);draw()}else toast('No document edges found')};
  const v=h('div',{},
    h('div',{class:'bar'},h('button',{class:'ib',onclick:back},'✕'),h('h1',{},'Crop'),h('button',{class:'btn pri',onclick:async()=>{
      const nc=pts.map(p=>[p[0]/cv.width,p[1]/cv.height]);
      if(nc.flat().some((n,i)=>Math.abs(n-page.corners.flat()[i])>0.002)){page.corners=nc;page.ann=null}
      busy(v,'Saving…');await commitPage(page);const d=await getDoc(doc.id);if(d.pageIds[0]===page.id){d.thumb=page.thumb}d.ocr=undefined;await putDoc(d);back();
    }},'Done')),
    h('div',{class:'stage'},cv),
    h('div',{class:'tools'},tool2('✨','Auto detect',auto),tool2('▢','Full image',setFull)));
  function tool2(ic,l,fn){return h('button',{class:'tool',onclick:fn},h('b',{},ic),l)}
  view(v);requestAnimationFrame(draw);window.addEventListener('resize',draw,{once:true});
}

// ---------------- Annotate (draw, highlight, text, signature) ----------------
async function annotate(doc,page,back){
  const base=await renderPage({...page,ann:null},1600);
  const cv=h('canvas',{class:'pv'});cv.width=base.width;cv.height=base.height;const ctx=cv.getContext('2d');
  let ops=[];let tool='pen',color='#1d4ed8',cur=null;
  if(page.ann){const a=await loadBitmap(page.ann);ops.push({t:'img',img:a,x:0,y:0,w:cv.width,h:cv.height})}
  const S=cv.width/1000; // logical unit
  function paint(c,withBase){
    if(withBase)c.drawImage(base,0,0);
    for(const o of ops.concat(cur?[cur]:[])){
      if(o.t==='img'){c.drawImage(o.img,o.x,o.y,o.w,o.h);continue}
      if(o.t==='text'){c.fillStyle=o.color;c.font=`600 ${o.size}px system-ui,sans-serif`;c.textBaseline='top';c.fillText(o.text,o.x,o.y);continue}
      c.save();c.lineCap=c.lineJoin='round';c.strokeStyle=o.color;c.lineWidth=o.width;if(o.t==='hl'){c.globalAlpha=0.35;c.globalCompositeOperation='multiply'}
      c.beginPath();o.pts.forEach((p,i)=>i?c.lineTo(p[0],p[1]):c.moveTo(p[0],p[1]));if(o.pts.length===1)c.lineTo(o.pts[0][0]+0.1,o.pts[0][1]);c.stroke();c.restore();
    }
  }
  const draw=()=>{ctx.clearRect(0,0,cv.width,cv.height);paint(ctx,true)};
  const pos=e=>{const r=cv.getBoundingClientRect();return[(e.clientX-r.left)*cv.width/r.width,(e.clientY-r.top)*cv.height/r.height]};
  cv.addEventListener('pointerdown',async e=>{
    const p=pos(e);e.preventDefault();
    if(tool==='text'){const t=window.prompt('Text');if(t){ops.push({t:'text',text:t,x:p[0],y:p[1],size:34*S,color});draw()}return}
    if(tool==='sig'){const s=localStorage.getItem('sig');if(!s){signaturePad(()=>{});return}const im=await loadBitmap(await (await fetch(s)).blob());const w=280*S,hh=w*im.height/im.width;ops.push({t:'img',img:im,x:p[0]-w/2,y:p[1]-hh/2,w,h:hh});draw();return}
    cur={t:tool,color:tool==='hl'?'#facc15':color,width:(tool==='hl'?26:5)*S,pts:[p]};cv.setPointerCapture(e.pointerId);draw();
  });
  cv.addEventListener('pointermove',e=>{if(!cur)return;cur.pts.push(pos(e));draw();e.preventDefault()});
  const up=()=>{if(cur){ops.push(cur);cur=null;draw()}};cv.addEventListener('pointerup',up);cv.addEventListener('pointercancel',up);
  const toolBtns={};const mk=(k,ic,l)=>toolBtns[k]=h('button',{class:'tool',onclick:()=>{if(k==='sig'&&!localStorage.getItem('sig'))signaturePad(()=>{});tool=k;sync()}},h('b',{},ic),l);
  const sync=()=>Object.entries(toolBtns).forEach(([k,b])=>b.style.background=k===tool?'var(--panel2)':'none');
  const cols=['#1d4ed8','#dc2626','#111827','#16a34a'].map(c=>h('button',{class:'sw'+(c===color?' on':''),style:`background:${c}`,onclick:e=>{color=c;cols.forEach(x=>x.classList.remove('on'));e.target.classList.add('on')}}));
  const v=h('div',{},
    h('div',{class:'bar'},h('button',{class:'ib',onclick:back},'✕'),h('div',{class:'colors',style:'flex:1;justify-content:center'},cols),h('button',{class:'ib',onclick:()=>{ops.pop();draw()}},'↶'),
      h('button',{class:'btn pri',onclick:async()=>{
        busy(v,'Saving…');
        if(!ops.length)page.ann=null;else{const a=makeCanvas(cv.width,cv.height);paint(a.getContext('2d'),false);page.ann=await toBlob(a,'image/png');}
        await commitPage(page);const d=await getDoc(doc.id);if(d.pageIds[0]===page.id)d.thumb=page.thumb;d.ocr=undefined;await putDoc(d);back();
      }},'Done')),
    h('div',{class:'stage'},cv),
    h('div',{class:'tools'},mk('pen','✎','Pen'),mk('hl','🖍','Highlight'),mk('text','T','Text'),mk('sig','✍','Signature'),
      h('button',{class:'tool',onclick:()=>signaturePad(()=>{})},h('b',{},'⚙'),'New sig')));
  view(v);sync();draw();
}
function signaturePad(done){
  const c=h('canvas',{width:600,height:240,style:'width:100%;background:#fff;border-radius:10px;touch-action:none'});const x=c.getContext('2d');let d=false;let any=false;
  x.lineWidth=5;x.lineCap='round';x.lineJoin='round';x.strokeStyle='#111';
  const p=e=>{const r=c.getBoundingClientRect();return[(e.clientX-r.left)*600/r.width,(e.clientY-r.top)*240/r.height]};
  c.onpointerdown=e=>{d=true;any=true;const [a,b]=p(e);x.beginPath();x.moveTo(a,b);x.lineTo(a+.1,b);x.stroke();c.setPointerCapture(e.pointerId);e.preventDefault()};
  c.onpointermove=e=>{if(!d)return;const [a,b]=p(e);x.lineTo(a,b);x.stroke()};c.onpointerup=()=>d=false;
  const close=modal([h('h2',{},'Draw your signature'),c,h('div',{class:'row'},h('button',{class:'btn',onclick:()=>{x.clearRect(0,0,600,240);any=false}},'Clear'),h('button',{class:'btn pri',onclick:()=>{if(!any)return;const t=makeCanvas(600,240);const tx=t.getContext('2d');tx.drawImage(c,0,0);
    // make white transparent
    const im=tx.getImageData(0,0,600,240);for(let i=0;i<im.data.length;i+=4){const l=im.data[i];im.data[i+3]=255-l;im.data[i]=im.data[i+1]=im.data[i+2]=17}tx.putImageData(im,0,0);
    localStorage.setItem('sig',t.toDataURL('image/png'));close();toast('Signature saved. Tap on the page to place it.');done()}},'Save'))]);
}

// ---------------- OCR ----------------
let tessLoading=null;
function loadTesseract(){
  if(window.Tesseract)return Promise.resolve();
  return tessLoading||(tessLoading=new Promise((res,rej)=>{const s=document.createElement('script');s.src='https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';s.onload=res;s.onerror=()=>{tessLoading=null;rej(new Error('offline'))};document.head.append(s)}));
}
async function runOCR(blob,lang,onp){
  await loadTesseract();
  const r=await Tesseract.recognize(blob,lang,{logger:m=>{if(m.progress!=null)onp&&onp(m.status,m.progress)}});
  return r.data.text.trim();
}
function langSelect(){const s=h('select',{},h('option',{value:'eng'},'English'),h('option',{value:'ara'},'Arabic'),h('option',{value:'eng+ara'},'English + Arabic'));s.value=localStorage.getItem('ocrlang')||'eng';s.onchange=()=>localStorage.setItem('ocrlang',s.value);return s}
function ocrSheet(page,doc){
  const sel=langSelect();const ta=h('textarea',{placeholder:'Recognized text appears here'},page.text||'');const bar=h('i');const st=h('div',{style:'color:var(--mut);font-size:13px'});
  const go=h('button',{class:'btn pri',onclick:async()=>{
    go.disabled=true;st.textContent='Loading OCR engine (first run downloads language data)…';
    try{ta.value=await runOCR(page.out,sel.value,(s,p)=>{st.textContent=`${s}…`;bar.style.width=Math.round(p*100)+'%'});page.text=ta.value;await putPage(page);const d=await getDoc(doc.id);d.ocr=undefined;await putDoc(d);st.textContent='Done'}
    catch(e){console.error(e);st.textContent='OCR needs an internet connection the first time.'}
    go.disabled=false;
  }},'Recognize');
  const close=modal([h('h2',{},'Extract text'),h('label',{},'Language'),sel,h('div',{class:'row'},go),h('div',{class:'prog'},bar),st,ta,
    h('div',{class:'row'},h('button',{class:'btn',onclick:async()=>{try{await navigator.clipboard.writeText(ta.value);toast('Copied')}catch(e){ta.select();document.execCommand('copy');toast('Copied')}}},'Copy'),
      h('button',{class:'btn',onclick:async()=>{const f=new File([ta.value],'text.txt',{type:'text/plain'});if(!await shareFiles([f]))download(f,'text.txt')}},'Share .txt'),
      h('button',{class:'btn',onclick:async()=>{page.text=ta.value;await putPage(page);close();toast('Saved to page')}},'Save'))]);
}
async function ocrDoc(doc,pages){
  const sel=langSelect();const bar=h('i');const st=h('div',{style:'color:var(--mut);font-size:13px'},'Reads every page and builds one text file.');
  const ta=h('textarea',{},pages.map(p=>p.text||'').filter(Boolean).join('\n\n'));
  const go=h('button',{class:'btn pri',onclick:async()=>{
    go.disabled=true;
    try{
      for(let i=0;i<pages.length;i++){st.textContent=`Page ${i+1}/${pages.length}…`;pages[i].text=await runOCR(pages[i].out,sel.value,(s,p)=>{bar.style.width=Math.round((i+p)/pages.length*100)+'%'});await putPage(pages[i])}
      ta.value=pages.map((p,i)=>`--- Page ${i+1} ---\n${p.text}`).join('\n\n');doc.ocr=pages.map(p=>p.text).join(' ');await putDoc(doc);st.textContent='Done'
    }catch(e){console.error(e);st.textContent='OCR needs an internet connection the first time.'}
    go.disabled=false;
  }},'Recognize all pages');
  modal([h('h2',{},'Extract text'),h('label',{},'Language'),sel,h('div',{class:'row'},go),h('div',{class:'prog'},bar),st,ta,
    h('div',{class:'row'},h('button',{class:'btn',onclick:async()=>{try{await navigator.clipboard.writeText(ta.value);toast('Copied')}catch(e){toast('Copy failed')}}},'Copy'),
      h('button',{class:'btn',onclick:async()=>{const f=new File([ta.value],doc.name+'.txt',{type:'text/plain'});if(!await shareFiles([f]))download(f,doc.name+'.txt')}},'Share .txt'))]);
}

// ---------------- Export ----------------
function exportSheet(doc,pages){
  const fit=h('select',{},h('option',{value:'a4'},'A4 pages'),h('option',{value:'orig'},'Original size'));
  const wm=h('input',{type:'text',placeholder:'Optional watermark text'});const st=h('div',{style:'color:var(--mut);font-size:13px;margin-top:8px'});
  async function files(kind){
    st.textContent='Building…';
    const items=[];
    for(const p of pages){
      let blob=p.out,w=p.ow,hh=p.oh;
      if(wm.value.trim()){
        const b=await loadBitmap(p.out);const c=makeCanvas(b.width,b.height);const x=c.getContext('2d');x.drawImage(b,0,0);
        x.save();x.translate(c.width/2,c.height/2);x.rotate(-Math.PI/6);x.fillStyle='rgba(120,120,120,0.28)';x.font=`700 ${Math.round(c.width/9)}px system-ui,sans-serif`;x.textAlign='center';x.textBaseline='middle';x.fillText(wm.value.trim(),0,0);x.restore();
        blob=await toBlob(c,'image/jpeg',0.9);
      }
      items.push({blob,w,h:hh});
    }
    const safe=doc.name.replace(/[\\/:*?"<>|]+/g,'_');
    if(kind==='pdf'){const pdf=await makePDF(items,{fit:fit.value});return[new File([pdf],safe+'.pdf',{type:'application/pdf'})]}
    return items.map((it,i)=>new File([it.blob],`${safe}-${i+1}.jpg`,{type:'image/jpeg'}));
  }
  async function act(kind,mode){
    try{
      const fs=await files(kind);
      if(mode==='share'&&await shareFiles(fs,doc.name)){st.textContent='Shared';return}
      for(const f of fs){download(f,f.name);await sleep(300)}
      st.textContent='Saved to Downloads';
    }catch(e){console.error(e);st.textContent='Export failed: '+e.message}
  }
  modal([h('h2',{},'Export'),h('label',{},'PDF page size'),fit,h('label',{},'Watermark'),wm,
    h('div',{class:'row'},h('button',{class:'btn pri',onclick:()=>act('pdf','share')},'Share PDF'),h('button',{class:'btn',onclick:()=>act('pdf','save')},'Save PDF')),
    h('div',{class:'row'},h('button',{class:'btn',onclick:()=>act('jpg','share')},'Share images'),h('button',{class:'btn',onclick:()=>act('jpg','save')},'Save images')),st]);
}

// ---------------- QR scanner ----------------
async function qrView(){
  const video=h('video',{playsinline:true,autoplay:true,muted:true,style:'flex:1;width:100%;object-fit:cover;min-height:0'});
  const out=h('div',{class:'empty'},'Point the camera at a QR code');let stream,run=true;
  const stop=()=>{run=false;stream&&stream.getTracks().forEach(t=>t.stop())};
  view(h('div',{class:'cam'},h('div',{class:'bar'},h('button',{class:'ib',onclick:()=>{stop();home()}},'‹'),h('h1',{},'QR scanner')),video,out));
  if(!('BarcodeDetector' in window)){out.textContent='QR scanning is not supported by this browser.';return}
  try{stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}}});video.srcObject=stream;await video.play()}catch(e){out.textContent='Camera unavailable';return}
  const det=new BarcodeDetector();
  while(run){
    try{const r=await det.detect(video);if(r.length){const t=r[0].rawValue;out.innerHTML='';out.append(h('div',{style:'word-break:break-all;margin-bottom:10px'},t),h('div',{class:'row',style:'justify-content:center'},/^https?:/i.test(t)?h('a',{class:'btn pri',href:t,target:'_blank',rel:'noopener',style:'text-decoration:none'},'Open'):null,h('button',{class:'btn',onclick:()=>navigator.clipboard.writeText(t).then(()=>toast('Copied'))},'Copy')))}}catch(e){}
    await sleep(300);
  }
}

// ---------------- boot ----------------
(async()=>{
  await openDB();
  if('serviceWorker' in navigator)navigator.serviceWorker.register('sw.js').catch(()=>{});
  home();
})();
