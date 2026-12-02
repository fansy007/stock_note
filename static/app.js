'use strict';
const $ = (s, root=document) => root.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const paths = {
 note:'<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6M9 12h6M9 16h3"/>',
 pin:'<path d="m15 3 6 6-4 1-3 5v3l-8-8h3l5-3 1-4ZM9 15l-6 6"/>',
 trade:'<path d="M4 8h15m-4-4 4 4-4 4M20 16H5m4-4-4 4 4 4"/>',
 trash:'<path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/>',
 search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
 back:'<path d="m10 5-7 7 7 7M3 12h18"/>',
 link:'<path d="m10 13 4-4m-6 6-2 2a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0m4 2 2-2a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0" transform="translate(1 -1)"/>',
 image:'<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="9" cy="9" r="1.5"/><path d="m3 17 5-5 4 4 4-6 5 7"/>',
 refresh:'<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 6a8 8 0 0 1 14 6M18 18A8 8 0 0 1 4 12"/>',
 close:'<path d="m6 6 12 12M6 18 18 6"/>',
 arrow:'<path d="M4 12h16m-5-5 5 5-5 5"/>',
 edit:'<path d="m15 4 5 5M4 20l5-1L21 7l-5-5L4 14v6Z"/>',
 check:'<path d="m5 12 4 4L19 6"/>',
 restore:'<path d="M4 9V4m0 5h5M4 9a8 8 0 1 1 0 7"/>',
 chevron:'<path d="m6 9 6 6 6-6"/>',
 folder:'<path d="M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/>',
};
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[name]||paths.note}</svg>`;
const td = new TurndownService({headingStyle:'atx',bulletListMarker:'-',codeBlockStyle:'fenced'});
td.use(turndownPluginGfm.gfm);
td.addRule('blankLine', {filter: node=>node.nodeName==='DIV' && node.innerHTML==='<br>', replacement:()=> '\n\n'});
const state = {view:'all',folder:'',tag:'',q:'',dateFrom:'',dateTo:'',page:1,meta:null,note:null,editing:false,source:false,dirty:false,conflict:false,seq:0,saving:null,timer:null,uploads:[],listRequest:0,metaRequest:0,routeRequest:0,screen:'library',creating:false,expanded:new Set(),selecting:false,selected:new Map(),listItems:[],listBusy:false,moving:false};
const fields = ['title','body_md','note_date','tags','pinned','trades','references','folder_id'];
const payload = note => Object.fromEntries(fields.map(k=>[k,structuredClone(k==='folder_id'?(note[k]??null):note[k])]));
const same = (a,b) => JSON.stringify(payload(a))===JSON.stringify(payload(b));
const localKey = id => `stock-note:${location.origin}:draft:${id}`;
const day = () => new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const dateLabel = d => String(d||'').replaceAll('-','.');
const stamp = d => d ? new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(d)) : '';
let toastTimer, searchTimer, referenceTimer, savedRange=null;
function toast(message, error=false){clearTimeout(toastTimer);const e=$('#toast');e.textContent=message;e.className=error?'error':'';e.hidden=false;toastTimer=setTimeout(()=>e.hidden=true,error?7000:3200);}
async function api(path, options={}){
 const headers={'X-Stock-Note':'1',...options.headers};
 if(!(options.body instanceof FormData))headers['Content-Type']='application/json';
 const res=await fetch('/api'+path,{...options,headers,signal:AbortSignal.timeout(options.body instanceof FormData?60000:15000)});
 if(res.status===204)return null;
 const data=await res.json();
 if(!res.ok){const e=new Error(data.error||'操作失败');e.status=res.status;throw e;}return data;
}
const mutate=(path,method,data)=>api(path,{method,body:JSON.stringify(data)});
function errorText(e){return e.name==='TimeoutError'?'保存超时，草稿已留在此浏览器。':e.message==='Failed to fetch'?'暂时无法连接应用，请重试。':e.message;}
function cleanHTML(html){
 const clean=DOMPurify.sanitize(html,{FORBID_TAGS:['style','script','iframe','form','input','video','audio'],FORBID_ATTR:['style','class','id','contenteditable']});
 const template=document.createElement('template');template.innerHTML=clean;
 template.content.querySelectorAll('img').forEach(img=>{if(!/^\/api\/assets\/[a-f0-9]{32}$/.test(img.getAttribute('src')||''))img.remove();else{img.loading='lazy';img.alt=img.alt||'笔记图片';}});
 template.content.querySelectorAll('a').forEach(a=>{const href=a.getAttribute('href')||'';if(!/^(https?:\/\/|#note\/)/i.test(href))a.removeAttribute('href');else{a.target='_blank';a.rel='noopener noreferrer';}});
 return template.innerHTML;
}
const markdown=body=>cleanHTML(marked.parse(body||'',{breaks:true}));
function rememberDraft(){
 if(!state.note)return;
 try{localStorage.setItem(localKey(state.note._id),JSON.stringify({...payload(state.note),revision:state.note.revision,updated_at:new Date().toISOString()}));}
 catch{setStatus('草稿无法存入浏览器，请保持页面打开','error');}
}
function readDraft(id){try{return JSON.parse(localStorage.getItem(localKey(id))||'null');}catch{return null;}}
function removeDraft(id){try{localStorage.removeItem(localKey(id));}catch{}}
function getDrafts(){const r=[];try{for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith(`stock-note:${location.origin}:draft:`)){const d=JSON.parse(localStorage.getItem(k));r.push({id:k.split(':').pop(),title:d.title||'无标题草稿'});}}}catch{}return r;}
function setStatus(text,kind=''){const node=$('#save-status');if(node){node.textContent=text;node.className='save-status '+kind;}}
function changed(){if(!state.editing||state.note?.deleted_at)return;state.dirty=true;state.seq++;rememberDraft();setStatus(state.conflict?'草稿已保留 · 需要处理冲突':'等待保存',state.conflict?'error':'pending');clearTimeout(state.timer);state.timer=setTimeout(()=>saveNow(),1000);}
async function saveNow(){
 clearTimeout(state.timer);
 if(state.saving){await state.saving;return state.dirty&&!state.conflict?saveNow():!state.dirty;}
 if(!state.note||!state.dirty)return true;
 if(state.conflict)return false;
 const note=state.note,id=note._id,seq=state.seq,data=payload(note),revision=note.revision;
 setStatus('正在保存…','pending');
 state.saving=(async()=>{try{
  const saved=await mutate('/notes/'+id,'PATCH',{...data,revision});
  if(state.note?._id!==id)return false;
  state.note.revision=saved.revision;state.note.updated_at=saved.updated_at;
  if(seq===state.seq){state.note.folder_id=saved.folder_id;state.dirty=false;removeDraft(id);setStatus('已保存');renderNoteFolder();}
  else{rememberDraft();setStatus('正在保存…','pending');}
  return true;
 }catch(e){if(state.note?._id===id){state.dirty=true;rememberDraft();state.conflict=e.status===409;setStatus(state.conflict?'有更新 · 草稿已保留':'保存失败 · 草稿已保留','error');showSaveError(errorText(e));}return false;
 }finally{state.saving=null;}})();
 const success=await state.saving;
 if(success&&state.dirty&&!state.conflict)return saveNow();
 return success;
}
function showSaveError(message){const box=$('#save-error');if(!box)return;box.hidden=false;box.innerHTML=`<span>${esc(message)}</span>${state.conflict?'<button data-action="reload-note">读取最新内容</button><button data-action="copy-draft">草稿另存为新笔记</button>':'<button data-action="retry-save">重试保存</button>'}`;}
async function flush(){if(state.uploads.length)await Promise.allSettled([...state.uploads]);return await saveNow();}
async function go(hash){const ok=await flush();if(!ok&&!confirm('当前草稿尚未保存到数据库，已保留在此浏览器。仍要离开吗？'))return;if(location.hash===hash)await route();else location.hash=hash;}
const viewNames={all:'全部笔记',pinned:'置顶笔记',trades:'含成交',trash:'回收站'};
const folderName=id=>id==='unfiled'?'未归档':(state.meta?.folders||[]).find(f=>f._id===id)?.name||'未归档';
const activeFolder=()=> (state.meta?.folders||[]).find(f=>f._id===state.folder);
function navHTML(){const m=state.meta||{all:'—',pinned:'—',trades:'—',trash:'—',tags:[]};const navs=[['all','全部笔记','note'],['pinned','置顶笔记','pin'],['trades','含成交','trade'],['trash','回收站','trash']];return navs.map(([v,t,i])=>`<button class="nav-button ${state.screen!=='files'&&state.view===v?'active':''}" data-view="${v}">${icon(i)}${t}<span class="count">${m[v]}</span></button>`).join('');}
function renderSidebar(){
 $('#nav').innerHTML=navHTML();const tags=[...(state.meta?.tags||[])];if(state.tag&&!tags.some(t=>t._id===state.tag))tags.push({_id:state.tag,count:0});$('#tag-count').textContent=tags.length||'';
 $('#tag-nav').innerHTML=tags.length?tags.map(t=>`<button class="tag-button ${state.screen!=='files'&&state.tag===t._id?'active':''} ${t.count?'':'zero-count'}" data-tag="${esc(t._id)}"># ${esc(t._id)} <span>${t.count}</span></button>`).join(''):'<span class="tag-suggestion">写下第一篇，慢慢归类。</span>';
 const folderOptions=[{_id:'',name:'所有文件夹',count:state.meta?.[state.view]??'—'},{_id:'unfiled',name:'未归档',count:state.meta?.unfiled??'—'},...(state.meta?.folders||[])];
 $('#folder-nav').innerHTML=folderOptions.map(f=>`<button class="nav-button folder-button ${state.screen!=='files'&&state.folder===f._id?'active':''}" data-folder="${esc(f._id)}">${icon('folder')}<span class="folder-name">${esc(f.name)}</span><span class="count">${f.count}</span></button>`).join('');
 const tagSelect=$('#mobile-tag');if(tagSelect)tagSelect.innerHTML='<option value="">全部标签</option>'+tags.map(t=>`<option value="${esc(t._id)}" ${state.tag===t._id?'selected':''}>${esc(t._id)} (${t.count})</option>`).join('');
 const folderSelect=$('#mobile-folder');if(folderSelect)folderSelect.innerHTML=folderOptions.map(f=>`<option value="${esc(f._id)}" ${state.folder===f._id?'selected':''}>${esc(f.name)} (${f.count})</option>`).join('');
 renderFilters();renderNoteFolder();
}
async function meta(){
 const req=++state.metaRequest,folder=state.folder,view=state.view;
 try{const data=await api('/meta?'+new URLSearchParams({folder,view}));if(req!==state.metaRequest)return;state.meta=data;renderSidebar();}
 catch(e){if(req!==state.metaRequest)return;if(e.status===404&&state.folder){state.folder='';state.page=1;clearSelection();toast('文件夹已删除，已返回所有文件夹。');if(state.screen==='library')library();else await meta();return;}throw e;}
}
function renderFilters(){
 if(state.screen!=='library'||!$('#active-filters'))return;
 $('#library-heading').textContent=state.folder?folderName(state.folder):viewNames[state.view];
 $('#folder-actions').innerHTML=activeFolder()?'<button class="subtle" data-action="rename-folder">重命名</button><button class="subtle" data-action="delete-folder">删除文件夹</button>':'';
 const filters=[];if(state.view!=='all')filters.push(['view',viewNames[state.view]]);if(state.folder)filters.push(['folder',folderName(state.folder)]);if(state.tag)filters.push(['tag','# '+state.tag]);if(state.q)filters.push(['q','搜索：'+state.q]);if(state.dateFrom||state.dateTo)filters.push(['dates',`${state.dateFrom||'不限'} — ${state.dateTo||'不限'}`]);
 $('#active-filters').innerHTML=filters.map(([key,label])=>`<button class="filter-chip" data-clear-filter="${key}" aria-label="清除${esc(label)}筛选">${esc(label)} ${icon('close')}</button>`).join('');
 if(!state.listBusy&&Number.isInteger(state.listTotal))$('#result-count').textContent=`${state.listTotal} 篇笔记${state.folder?' · '+folderName(state.folder):''}${state.tag?' × # '+state.tag:''}`;
}
function clearSelection(){state.selected.clear();renderSelection();}
function renderSelection(){
 const node=$('#selection-bar');if(!node)return;
 node.hidden=!state.selecting;
 node.innerHTML=`<label class="select-all"><input id="select-page" type="checkbox" ${state.listItems.length&&state.selected.size===state.listItems.length?'checked':''} ${state.listBusy||!state.listItems.length?'disabled':''}>全选当前页</label><span role="status">已选 ${state.selected.size} 篇</span><button class="primary" data-action="move-selected" ${!state.selected.size||state.listBusy?'disabled':''}>移动到…</button>`;
 const all=$('#select-page');all.indeterminate=state.selected.size>0&&state.selected.size<state.listItems.length;
 $('#select-toggle').textContent=state.selecting?'完成选择':'选择';
 document.querySelectorAll('[data-select-note]').forEach(e=>{e.checked=state.selected.has(e.dataset.selectNote);e.disabled=state.listBusy;e.closest('.note-card').classList.toggle('is-selected',e.checked);});
}
function library(){
 fileLibrary.refreshCatalog().catch(e=>toast(errorText(e),true));
 document.body.classList.remove('detail');state.screen='library';state.editing=false;state.note=null;state.dirty=false;state.conflict=false;state.selected.clear();state.listItems=[];state.listTotal=null;
 if(state.view==='trash')state.selecting=false;
 document.title='笺 · Stock Note';
 $('#main').innerHTML=`<div class="library-top"><div class="library-title"><div class="eyebrow">YOUR THINKING, OVER TIME</div><h1 id="library-heading"></h1><p>${state.view==='trash'?'删除的笔记暂存于此，可以随时恢复。':'记录当下的观察，也留一处给后来的答案。'}</p><div id="folder-actions"></div></div><label class="search-box">${icon('search')}<input id="search" type="search" placeholder="搜索笔记、标签、成交标的…" aria-label="搜索笔记" value="${esc(state.q)}"><kbd>/</kbd></label></div>
 <div class="mobile-filters"><select id="mobile-view" aria-label="笔记视图">${Object.entries(viewNames).map(([k,v])=>`<option value="${k}" ${k===state.view?'selected':''}>${v}</option>`).join('')}</select><select id="mobile-folder" aria-label="文件夹筛选"></select><select id="mobile-tag" aria-label="标签筛选"></select><button class="primary" data-action="new">＋ 写笔记</button></div>
 <div id="drafts"></div><div id="active-filters" class="active-filters" aria-label="当前筛选条件"></div><div class="library-toolbar"><span class="total" id="result-count">正在读取…</span><div class="date-filter"><input type="date" id="date-from" aria-label="起始日期" value="${esc(state.dateFrom)}"><span>—</span><input type="date" id="date-to" aria-label="结束日期" value="${esc(state.dateTo)}"></div><button class="secondary" id="select-toggle" data-action="select-mode" ${state.view==='trash'?'hidden':''}>选择</button><button class="icon-button library-new-folder" data-action="new-folder" aria-label="新建文件夹" title="新建文件夹">${icon('folder')}＋</button><button class="icon-button" data-action="clear-filters" title="清除筛选" aria-label="清除筛选">${icon('close')}</button><button class="icon-button" data-action="refresh" title="刷新" aria-label="刷新">${icon('refresh')}</button></div>
 <div id="selection-bar" class="selection-bar" hidden></div><div class="note-grid" id="note-grid"><div class="empty loading-pulse">正在读取笔记…</div></div><div class="library-foot"><span>笺 · 把思考留在这里</span><div id="pager" class="pager"></div></div>`;
 renderSidebar();renderSelection();const drafts=getDrafts();if(drafts.length)$('#drafts').innerHTML=`<div class="draft-banner">有 ${drafts.length} 份未保存草稿 ${drafts.map(d=>`<button data-open-draft="${d.id}">${esc(d.title)}</button>`).join('')}</div>`;
 loadList();meta().catch(e=>toast(errorText(e),true));
}
function renderItems(){
 if(!$('#note-grid'))return;
 $('#note-grid').innerHTML=state.listItems.length?state.listItems.map(d=>{
  const expanded=state.expanded.has(d._id),title=d.title||'无标题笔记';
  const bodyHit=state.q.trim()&&d.body_match&&!title.toLocaleLowerCase().includes(state.q.trim().toLocaleLowerCase());
  return `<div class="note-card ${expanded?'expanded':''} ${state.selecting?'selectable':''}">${state.selecting?`<label class="note-checkbox"><input type="checkbox" data-select-note="${d._id}" aria-label="选择 ${esc(title)}"></label>`:''}<button class="note-row-main" data-note="${d._id}" aria-label="打开 ${esc(title)}"><span class="row-date">${dateLabel(d.note_date)}</span><span class="row-title">${d.pinned?icon('pin'):''}<strong>${esc(title)}</strong>${bodyHit?'<small class="body-hit">正文匹配</small>':''}</span><span class="row-tags">${d.tags.slice(0,2).map(t=>`<span class="chip">${esc(t)}</span>`).join('')}${d.tags.length>2?`<small>+${d.tags.length-2}</small>`:''}</span><span class="row-icons">${d.trades.length?icon('trade'):''}${d.references.length?icon('link'):''}${d.has_images?icon('image'):''}</span></button><button class="note-row-toggle" data-expand="${d._id}" aria-expanded="${expanded}" aria-controls="summary-${d._id}" aria-label="${expanded?'收起':'展开'} ${esc(title)} 正文概述">${icon('chevron')}</button><div class="note-summary" id="summary-${d._id}" ${expanded?'':'hidden'}><p>${esc(d.excerpt||'这篇笔记还没有正文。')}</p><button data-note="${d._id}">查看全文 ${icon('arrow')}</button></div></div>`;
 }).join(''):`<div class="empty"><div class="empty-art">${icon(state.view==='trash'?'trash':'note')}</div><h2>${state.q||state.tag||state.dateFrom||state.dateTo||state.folder?'没有找到相关笔记':state.view==='trash'?'回收站是空的':'从一个念头开始'}</h2><p>${state.q||state.tag||state.dateFrom||state.dateTo||state.folder?'当前条件下没有笔记，可以清除筛选或在此新建。':state.view==='trash'?'移到回收站的笔记会出现在这里。':'一段观察，一次交易，一个提醒自己的决定。'}</p>${state.view!=='trash'?'<button class="primary" data-action="new">＋ 在此新建笔记</button>':''}</div>`;
 renderSelection();
}
async function loadList(){
 clearTimeout(searchTimer);const req=++state.listRequest;state.listBusy=true;clearSelection();renderFilters();
 try{const params=new URLSearchParams({folder:state.folder,q:state.q,tag:state.tag,view:state.view,date_from:state.dateFrom,date_to:state.dateTo,page:state.page});const data=await api('/notes?'+params);if(req!==state.listRequest||state.screen!=='library')return;
 const pages=Math.max(1,Math.ceil(data.total/data.limit));if(state.page>pages){state.page=pages;return loadList();}
 state.listItems=data.items;state.listTotal=data.total;state.listBusy=false;
 $('#result-count').textContent=`${data.total} 篇笔记${state.folder?' · '+folderName(state.folder):''}${state.tag?' × # '+state.tag:''}`;
 renderItems();$('#pager').innerHTML=pages>1?`<button class="icon-button" data-page="${state.page-1}" ${state.page===1?'disabled':''} aria-label="上一页">${icon('back')}</button><span>${state.page} / ${pages}</span><button class="icon-button" data-page="${state.page+1}" ${state.page>=pages?'disabled':''} aria-label="下一页">${icon('arrow')}</button>`:'';
 }catch(e){if(req!==state.listRequest||state.screen!=='library')return;state.listItems=[];state.listBusy=false;clearSelection();$('#note-grid').innerHTML=`<div class="empty"><h2>暂时无法读取笔记</h2><p>${esc(errorText(e))}</p><button class="secondary" data-action="refresh">重试</button></div>`;$('#result-count').textContent='读取失败';}
}
async function route(){
 const request=++state.routeRequest;const target=location.hash;
 if(state.screen==='note'&&state.editing)await flush();
 if(request!==state.routeRequest)return;
 if(/^#files(?:\/[a-f0-9]{24}(?:\/[a-f0-9]{32})?)?$/.test(target)){await fileLibrary.enter(target);return;}
 fileLibrary.leave();
 const match=target.match(/^#note\/([a-f0-9]{24})(\/edit)?$/);
 if(!match){library();return;}
 try{const doc=await api('/notes/'+match[1]);if(request!==state.routeRequest)return;
  state.screen='note';state.note=doc;state.editing=!!match[2]&&!doc.deleted_at;state.source=false;state.dirty=false;state.conflict=false;state.seq=0;
  let recovered=false;const draft=readDraft(doc._id);
  if(draft&&!Object.hasOwn(draft,'folder_id'))draft.folder_id=doc.folder_id;
  if(state.editing&&draft&&!same(draft,doc)){state.note={...doc,...payload(draft)};state.dirty=true;state.conflict=draft.revision!==doc.revision;recovered=true;}
  else if(draft&&same(draft,doc))removeDraft(doc._id);
  renderNote();meta().catch(e=>toast(errorText(e),true));
  if(recovered){if(state.conflict)showSaveError('有未保存草稿，服务器上的笔记也已更新。草稿内容已展示，请选择如何处理。');else{toast('已恢复上次未保存的草稿');changed();}}
 }catch(e){if(request!==state.routeRequest)return;document.body.classList.add('detail');state.screen='error';$('#main').innerHTML=`<div class="empty"><h2>无法打开这篇笔记</h2><p>${esc(errorText(e))}</p><button class="secondary" data-action="home">返回笔记</button></div>`;}
}
function topActions(d){return d.deleted_at?`<button class="secondary" data-action="restore">${icon('restore')}恢复</button><button class="danger" data-action="purge">永久删除</button>`:`<button class="icon-button ${d.pinned?'selected-pin':''}" data-action="pin" aria-label="${d.pinned?'取消置顶':'置顶'}" title="${d.pinned?'取消置顶':'置顶'}">${icon('pin')}</button><button class="icon-button" data-action="trash" aria-label="移到回收站" title="移到回收站">${icon('trash')}</button>${state.editing?'<button class="primary" data-action="done">完成</button>':`<button class="primary" data-action="edit">${icon('edit')}编辑</button>`}`;}
function renderNote(){
 const d=state.note;document.body.classList.add('detail');document.title=(d.title||'无标题笔记')+' · 笺';
 $('#main').innerHTML=`<header class="note-topbar"><div class="top-left"><button class="back" data-action="home">${icon('back')}笔记</button><span class="top-separator"></span><span id="save-status" class="save-status">${state.editing?(state.dirty?'草稿已恢复':'已保存'):'只此一刻，记在这里'}</span></div><div class="top-actions">${topActions(d)}</div></header>
 <article class="note-document"><div id="save-error" class="alert" hidden></div>${d.deleted_at?'<div class="alert">这篇笔记在回收站中，恢复后即可编辑。</div>':''}
 <div class="note-heading"><div id="note-folder" class="note-folder"></div><div class="note-kicker"><span>${state.editing?'MAKE ROOM FOR A THOUGHT':'A NOTE TO YOUR FUTURE SELF'}</span><span>${d.trades.length?'成交随记':'投资笔记'}</span></div>
 ${state.editing?`<textarea id="note-title" class="title-input" rows="1" maxlength="300" aria-label="笔记标题" placeholder="给这个念头一个标题">${esc(d.title)}</textarea>`:`<h1 class="note-title">${esc(d.title||'无标题笔记')}</h1>`}
 <div class="note-meta">${state.editing?`<input id="note-date" type="date" aria-label="记录日期" value="${esc(d.note_date)}"><span>·</span><input id="tags" class="tag-input" aria-label="标签，逗号分隔" placeholder="＋ 标签，逗号分隔" value="${esc(d.tags.join(', '))}" list="tag-options"><datalist id="tag-options">${(state.meta?.tags||[]).map(t=>`<option value="${esc(t._id)}">`).join('')}</datalist>`:`<span>${dateLabel(d.note_date)}</span>${d.tags.map(t=>`<span class="chip">${esc(t)}</span>`).join('')}`}</div></div>
 ${state.editing?`<div class="toolbar" aria-label="正文格式"><button data-format="bold" title="加粗" aria-label="加粗"><b>B</b></button><button data-format="italic" title="斜体" aria-label="斜体"><i>I</i></button><button data-block="h2" title="小标题">H₂</button><button data-format="insertUnorderedList" title="无序列表" aria-label="无序列表">☷</button><button data-format="insertOrderedList" title="有序列表" aria-label="有序列表">1.</button><button data-block="blockquote" title="引用段落" aria-label="引用段落">❞</button><button data-action="insert-link" title="插入链接" aria-label="插入链接">${icon('link')}</button><button data-action="image" title="插入图片" aria-label="插入图片">${icon('image')}</button><span class="toolbar-spacer"></span><button class="source-toggle" id="source-toggle" data-action="source">Markdown</button></div><div id="editor" class="editor" contenteditable="true" role="textbox" aria-label="笔记正文" aria-multiline="true" data-placeholder="写下此刻的观察、理由，或想提醒自己的话…">${markdown(d.body_md)}</div><textarea id="source-editor" class="source-editor" aria-label="Markdown 正文" hidden></textarea>`:`<div class="markdown-body" id="reader">${d.body_md?markdown(d.body_md):'<p class="small-empty">这篇笔记还没有正文。</p>'}</div>`}
 <div id="attachments"></div><div id="references-section"></div><div id="backlinks-section"></div>
 ${!state.editing&&!d.deleted_at?`<div class="review-callout"><div><strong>现在回看，有什么新的想法？</strong><p>写一篇新笔记，自动关联到这里。</p></div><button class="secondary" data-action="review">写一篇回看 ${icon('arrow')}</button></div>`:''}
 <footer class="note-foot"><span>创建于 ${stamp(d.created_at)}</span><span>最后修改 ${stamp(d.updated_at)}</span></footer></article>`;
 renderTrades();renderReferences();renderNoteFolder();if(state.editing)resizeTitle();
}
function renderTrades(){
 const d=state.note,editing=state.editing;const node=$('#attachments');if(!node)return;
 if(!d.trades.length){node.innerHTML=editing?'<div class="edit-extra"><button data-action="add-trade">＋ 添加成交附录</button></div>':'';return;}
 node.innerHTML=`<section class="note-section"><div class="section-head"><h2>${icon('trade')}成交附录 <span>${d.trades.length} 笔</span></h2>${editing?'<button data-action="add-trade">＋ 添加成交</button>':''}</div><div class="trade-list">${d.trades.map((t,i)=>`<div class="trade-item"><span class="trade-side ${t.side}">${t.side==='buy'?'买入':'卖出'}${t.position_effect==='open'?'开仓':t.position_effect==='close'?'平仓':''}</span><div class="trade-info"><strong>${esc(t.name||t.symbol)}</strong><small>${esc(t.name?t.symbol:'')}</small><div class="trade-numbers">${t.quantity!==null?`${esc(t.quantity)} ${esc(t.unit||'份')}`:'数量未记'} · ${t.price!==null?`${esc(t.price)} ${esc(t.currency||'CNY')}`:'价格未记'}${t.fees!==null?` · 费用 ${esc(t.fees)}`:''}${t.executed_at?`<br>${esc(stamp(t.executed_at))}`:''}</div>${t.memo?`<p class="trade-memo">${esc(t.memo)}</p>`:''}</div>${editing?`<div class="trade-actions"><button class="icon-button" data-edit-trade="${i}" aria-label="编辑成交">${icon('edit')}</button><button class="icon-button" data-remove-trade="${i}" aria-label="删除成交">${icon('close')}</button></div>`:''}</div>`).join('')}</div></section>`;
}
function referenceCard(r,remove=false){return `<div class="reference-item ${r.missing?'missing':''}"><button class="reference-text" ${r.missing?'disabled':`data-note="${r._id}"`}>${icon('note')}${esc(r.title||'无标题笔记')}${r.deleted_at?'（回收站）':''}</button><small>${dateLabel(r.note_date||'')}</small>${remove?`<button class="icon-button" data-remove-reference="${r._id}" aria-label="取消关联">${icon('close')}</button>`:''}</div>`;}
function renderReferences(){
 const d=state.note,all=d.related?.outgoing||[];const refs=d.references.map(id=>all.find(r=>r._id===id)||{_id:id,title:'关联笔记'});
 $('#references-section').innerHTML=refs.length||state.editing?`<section class="note-section"><div class="section-head"><h2>${icon('link')}参考笔记 <span>${refs.length||''}</span></h2>${state.editing?'<button data-action="reference">＋ 关联笔记</button>':''}</div><div class="reference-list">${refs.length?refs.map(r=>referenceCard(r,state.editing)).join(''):'<span class="section-placeholder">把这次的思考，接在以前的笔记后面。</span>'}</div></section>`:'';
 const incoming=d.related?.incoming||[];$('#backlinks-section').innerHTML=incoming.length?`<section class="note-section"><div class="section-head"><h2>${icon('back')}后续引用 <span>${incoming.length} 篇</span></h2></div><div class="reference-list">${incoming.map(r=>referenceCard(r)).join('')}</div></section>`:'';
}
function resizeTitle(){const e=$('#note-title');if(e){e.style.height='auto';e.style.height=e.scrollHeight+'px';}}
function captureBody(){if(!state.editing)return;state.note.body_md=state.source?$('#source-editor').value:td.turndown($('#editor').innerHTML);}
function rememberSelection(){const sel=window.getSelection();if(sel.rangeCount&&$('#editor')?.contains(sel.anchorNode))savedRange=sel.getRangeAt(0).cloneRange();}
function restoreSelection(){const editor=$('#editor');editor.focus();if(savedRange&&editor.contains(savedRange.startContainer)){const sel=window.getSelection();sel.removeAllRanges();sel.addRange(savedRange);}else{const range=document.createRange();range.selectNodeContents(editor);range.collapse(false);const sel=window.getSelection();sel.removeAllRanges();sel.addRange(range);}}
async function newNote(data={}){
 if(state.creating)return;state.creating=true;
 try{if(!await flush()){toast('请先处理当前笔记的保存问题。',true);return;}
  const id=Array.from(crypto.getRandomValues(new Uint8Array(12)),b=>b.toString(16).padStart(2,'0')).join('');
  const d=await mutate('/notes','POST',{client_id:id,title:'',body_md:'',note_date:day(),tags:[],pinned:false,trades:[],references:[],folder_id:state.folder&&state.folder!=='unfiled'?state.folder:null,...data});
  await go('#note/'+d._id+'/edit');
 }catch(e){toast(errorText(e),true);}finally{state.creating=false;}
}
function showDialog(content){$('#dialog-content').innerHTML=content;if(!$('#dialog').open)$('#dialog').showModal();}
function dialogHeader(title){return `<div class="dialog-head"><h2>${title}</h2><button class="icon-button" data-action="close-dialog" aria-label="关闭">${icon('close')}</button></div>`;}
function closeDialog(){$('#dialog').close();}
function input(label,name,value='',type='text',full=false,extra=''){return `<label class="field ${full?'full':''}">${label}<input name="${name}" type="${type}" value="${esc(value??'')}" ${extra}></label>`;}
function localDatetime(value){if(!value)return '';const parts=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value));return parts.replace(' ','T');}
function tradeForm(index=null){
 const d=index===null?{side:'buy',currency:'CNY'}:state.note.trades[index];
 showDialog(dialogHeader(index===null?'添加成交':'编辑成交')+`<form id="trade-form" data-index="${index??''}"><div class="dialog-body"><div class="form-grid">${input('标的名称','name',d.name,'text',false,'placeholder="如：黄金 Put" maxlength="100"')}${input('代码 / 合约','symbol',d.symbol,'text',false,'placeholder="如：AU2611P800" maxlength="100"')}<label class="field">方向<select name="side"><option value="buy" ${d.side==='buy'?'selected':''}>买入</option><option value="sell" ${d.side==='sell'?'selected':''}>卖出</option></select></label><label class="field">开平仓（可选）<select name="position_effect"><option value="">不适用 / 未记录</option><option value="open" ${d.position_effect==='open'?'selected':''}>开仓</option><option value="close" ${d.position_effect==='close'?'selected':''}>平仓</option></select></label>${input('成交时间（上海时间）','executed_at',localDatetime(d.executed_at),'datetime-local',true)}${input('数量','quantity',d.quantity,'number',false,'min="0.000000001" step="any" placeholder="未知留空"')}${input('单位','unit',d.unit,'text',false,'placeholder="股 / 手 / 份" maxlength="100"')}${input('成交价格','price',d.price,'number',false,'min="0" step="any" placeholder="未知留空"')}${input('费用','fees',d.fees,'number',false,'min="0" step="any" placeholder="未知留空"')}${input('币种','currency',d.currency||'CNY','text',false,'maxlength="100"')}<label class="field full">备注<textarea name="memo" rows="2" maxlength="2000" placeholder="这笔成交需要补充的细节">${esc(d.memo||'')}</textarea></label></div><p class="form-help">名称或代码至少填一项。只记录已知成交，未知数量和价格可以留空。</p><div id="dialog-error" class="form-error" role="alert"></div></div><div class="dialog-footer"><button type="button" class="secondary" data-action="close-dialog">取消</button><button class="primary" type="submit">保存成交</button></div></form>`);
}
async function submitTrade(form){
 const data=Object.fromEntries(new FormData(form)),index=form.dataset.index===''?null:Number(form.dataset.index);
 if(!data.name.trim()&&!data.symbol.trim()){$('#dialog-error').textContent='名称或代码至少填一项。';return;}
 data.id=index===null?crypto.randomUUID():state.note.trades[index].id;
 for(const k of ['quantity','price','fees'])data[k]=data[k]===''?null:data[k];
 if(data.executed_at)data.executed_at+=':00+08:00';
 if(index===null){state.note.trades.push(data);form.dataset.index=String(state.note.trades.length-1);}else state.note.trades[index]=data;
 const button=form.querySelector('[type=submit]');button.disabled=true;changed();const ok=await saveNow();button.disabled=false;
 if(ok){closeDialog();renderTrades();toast('成交已记录');}
 else{$('#dialog-error').textContent='成交尚未保存，草稿已保留。请检查填写内容及页面提示。';renderTrades();}
}
function referencePicker(){showDialog(dialogHeader('关联已有笔记')+'<div class="dialog-body"><input class="ref-search" id="ref-search" type="search" placeholder="搜索标题、内容或标的…" aria-label="搜索可关联笔记"><p class="form-help">可以选择多篇，原笔记会自动显示这次引用。</p><div id="ref-results" class="ref-results"></div></div><div class="dialog-footer"><button class="primary" data-action="close-dialog">完成</button></div>');loadReferences('');$('#ref-search').focus();}
let refRequest=0;
async function loadReferences(q){const req=++refRequest;try{const d=await api('/notes?'+new URLSearchParams({q,limit:50}));if(req!==refRequest||!$('#ref-results'))return;$('#ref-results').innerHTML=d.items.filter(n=>n._id!==state.note._id).map(n=>`<button data-add-reference="${n._id}" data-title="${esc(n.title)}" data-date="${n.note_date}" ${state.note.references.includes(n._id)?'disabled class="selected"':''}><span>${esc(n.title||'无标题笔记')}</span><small>${state.note.references.includes(n._id)?'已关联':dateLabel(n.note_date)}</small></button>`).join('')||'<p class="small-empty">没有找到可关联的笔记。</p>';}catch(e){if($('#ref-results'))$('#ref-results').textContent=errorText(e);}}
async function uploadImages(files){
 const id=state.note._id;rememberSelection();
 const task=(async()=>{for(const file of files){if(file.size>12*1024*1024){toast('图片不能超过 12 MB。',true);continue;}setStatus('正在上传图片…','pending');try{
  const form=new FormData();form.append('image',file);const img=await api('/assets',{method:'POST',body:form});
  if(state.note?._id!==id||!state.editing){toast('图片已上传，请回到原笔记插入。',true);continue;}
  if(state.source){const area=$('#source-editor');area.setRangeText(`\n![图片](${img.url})\n`,area.selectionStart,area.selectionEnd,'end');}
  else{restoreSelection();document.execCommand('insertHTML',false,`<img src="${img.url}" alt="图片"><p><br></p>`);rememberSelection();}
  captureBody();changed();
 }catch(e){toast(errorText(e),true);setStatus('图片上传失败','error');}}})();
 state.uploads.push(task);try{await task;}finally{state.uploads=state.uploads.filter(p=>p!==task);}
}
function confirmAction(action){const d=state.note;const purge=action==='purge';showDialog(dialogHeader(purge?'永久删除这篇笔记？':'移到回收站？')+`<div class="dialog-body"><p class="confirm-copy">“${esc(d.title||'无标题笔记')}”${purge?'将永久删除，无法恢复。引用它的笔记会显示“已删除的笔记”。':'可以在回收站中恢复。'}</p></div><div class="dialog-footer"><button class="secondary" data-action="close-dialog">取消</button><button class="danger" data-action="execute-${action}">${purge?'永久删除':'移到回收站'}</button></div>`);}
async function removeOrRestore(action){if(!await flush()){toast('请先处理保存问题。',true);return;}const d=state.note;try{if(action==='purge')await mutate('/notes/'+d._id,'DELETE',{revision:d.revision});else await mutate('/notes/'+d._id+'/'+action,'POST',{revision:d.revision});removeDraft(d._id);closeDialog();state.dirty=false;if(action==='restore'){toast('笔记已恢复');await route();}else{toast(action==='purge'?'笔记已永久删除':'已移到回收站');await go('#');}}catch(e){toast(errorText(e),true);}}
async function togglePin(){const d=state.note;if(state.editing){d.pinned=!d.pinned;changed();$('.top-actions').innerHTML=topActions(d);return;}try{const saved=await mutate('/notes/'+d._id,'PATCH',{pinned:!d.pinned,revision:d.revision});state.note={...d,...saved};$('.top-actions').innerHTML=topActions(state.note);}catch(e){toast(errorText(e),true);}}
function renderNoteFolder(){
 const node=$('#note-folder');if(!node||!state.note)return;
 const d=state.note;node.innerHTML=`${icon('folder')}<span>文件夹：${esc(folderName(d.folder_id))}</span>${d.deleted_at?'':'<button data-action="move-note">移动…</button>'}`;
}
let moveContext=null;
function folderForm(id=null,fromMove=false){
 const f=(state.meta?.folders||[]).find(f=>f._id===id);
 showDialog(dialogHeader(f?'重命名文件夹':'新建文件夹')+`<form id="folder-form" data-id="${f?f._id:''}" data-revision="${f?f.revision:''}" data-from-move="${fromMove}"><div class="dialog-body">${input('文件夹名称','name',f?.name||'','text',true,'required maxlength="80" placeholder="例如：2026 Q4 复盘"')}<p class="form-help">按专题或阶段归档，标签仍用于主题筛选。</p><div id="dialog-error" class="form-error" role="alert"></div></div><div class="dialog-footer"><button type="button" class="secondary" data-action="${fromMove?'back-to-move':'close-dialog'}">取消</button><button class="primary" type="submit">${f?'保存名称':'创建文件夹'}</button></div></form>`);
 $('#folder-form input').focus();
}
async function submitFolder(form){
 const button=form.querySelector('[type=submit]');button.disabled=true;
 try{const id=form.dataset.id,name=form.elements.name.value;
 const f=await mutate('/folders'+(id?'/'+id:''),id?'PATCH':'POST',{name,...(id?{revision:Number(form.dataset.revision)}:{})});
 await meta();
 if(form.dataset.fromMove==='true'){showMovePicker(f._id);return;}
 closeDialog();if(id){renderSidebar();toast('文件夹名称已更新');}else{await setFolder(f._id);toast('文件夹已创建');}
 }catch(e){$('#dialog-error').textContent=errorText(e);button.disabled=false;}
}
async function confirmDeleteFolder(){
 try{await meta();const f=activeFolder();if(!f)return;
 showDialog(dialogHeader('删除文件夹？')+`<div class="dialog-body"><p class="confirm-copy">“${esc(f.name)}”包含 ${f.total} 篇笔记（含回收站）。删除文件夹后，这些笔记全部回到“未归档”，正文、标签和引用关系保留。</p><div id="dialog-error" class="form-error" role="alert"></div></div><div class="dialog-footer"><button class="secondary" data-action="close-dialog">取消</button><button class="danger" data-action="execute-delete-folder" data-id="${f._id}" data-revision="${f.revision}">删除文件夹</button></div>`);
 }catch(e){toast(errorText(e),true);}
}
async function deleteFolder(button){
 button.disabled=true;
 try{await mutate('/folders/'+button.dataset.id,'DELETE',{revision:Number(button.dataset.revision)});closeDialog();state.folder='unfiled';state.page=1;clearSelection();library();toast('文件夹已删除，笔记已回到未归档');}
 catch(e){$('#dialog-error').textContent=errorText(e);button.disabled=false;}
}
async function openMovePicker(single=false){
 if(state.moving)return;
 if(single&&!await flush()){toast('请先处理当前笔记的保存问题。',true);return;}
 moveContext={single,items:single?[{id:state.note._id,revision:state.note.revision}]:[...state.selected].map(([id,revision])=>({id,revision}))};
 if(!moveContext.items.length)return;
 try{await meta();showMovePicker(single?state.note.folder_id:state.folder==='unfiled'?'':state.folder);}
 catch(e){toast(errorText(e),true);}
}
function showMovePicker(target=''){
 if(!moveContext)return;
 showDialog(dialogHeader(`移动 ${moveContext.items.length} 篇笔记`)+`<form id="move-form"><div class="dialog-body"><label class="field">目标文件夹<select name="folder_id" aria-label="目标文件夹"><option value="">未归档</option>${(state.meta?.folders||[]).map(f=>`<option value="${f._id}" ${target===f._id?'selected':''}>${esc(f.name)}</option>`).join('')}</select></label><button type="button" class="new-folder-link" data-action="new-folder-in-move">＋ 新建文件夹</button><p class="form-help">移动只改变所属文件夹。操作期间有新修改的笔记会跳过，并提示刷新。</p><div id="dialog-error" class="form-error" role="alert"></div></div><div class="dialog-footer"><button type="button" class="secondary" data-action="close-dialog">取消</button><button class="primary" type="submit">确认移动</button></div></form>`);
}
async function submitMove(form){
 if(state.moving||!moveContext)return;state.moving=true;
 const button=form.querySelector('[type=submit]');button.disabled=true;
 const context=moveContext;
 try{const result=await mutate('/notes/move','POST',{items:context.items,folder_id:form.elements.folder_id.value||null});
 closeDialog();moveContext=null;clearSelection();
 if(context.single&&state.note?._id===context.items[0].id){const moved=result.moved.find(n=>n._id===state.note._id);if(moved){Object.assign(state.note,{folder_id:moved.folder_id,revision:moved.revision,updated_at:moved.updated_at});renderNoteFolder();}}
 await meta();if(state.screen==='library')await loadList();
 const count=result.moved.length,skipped=result.conflicts.length;
 toast(result.destination_deleted?'操作期间目标文件夹已被删除，已处理的笔记回到未归档，请刷新后重选。':`已移动 ${count} 篇${result.unchanged.length?'，'+result.unchanged.length+' 篇已在目标文件夹':''}${skipped?'；'+skipped+' 篇有新修改或已删除，已跳过，请刷新后重选':''}`,!!skipped||result.destination_deleted);
 }catch(e){if($('#dialog-error'))$('#dialog-error').textContent=errorText(e);button.disabled=false;}
 finally{state.moving=false;}
}
async function setFolder(folder){state.folder=folder;state.page=1;clearSelection();if(state.screen==='library')library();else await go('#');}
function clearFilter(key){
 if(key==='view')state.view='all';else if(key==='folder')state.folder='';else if(key==='tag')state.tag='';else if(key==='q')state.q='';else if(key==='dates'){state.dateFrom='';state.dateTo='';}
 state.page=1;clearSelection();library();
}
async function setView(view){state.view=view;state.page=1;clearSelection();if(state.screen==='library')library();else await go('#');}
document.addEventListener('click',async event=>{
 const image=event.target.closest('.markdown-body img');if(image){$('#lightbox img').src=image.src;$('#lightbox').showModal();return;}
 const b=event.target.closest('button');if(!b||b.disabled)return;
 if(b.dataset.fileAction){fileLibrary.handle(b);return;}
 if(b.dataset.folder!==undefined){await setFolder(b.dataset.folder);return;}
 if(b.dataset.clearFilter){clearFilter(b.dataset.clearFilter);return;}
 if(b.dataset.expand){const open=b.getAttribute('aria-expanded')!=='true',id=b.dataset.expand,card=b.closest('.note-card');card.querySelector('.note-summary').hidden=!open;card.classList.toggle('expanded',open);b.setAttribute('aria-expanded',String(open));b.setAttribute('aria-label',`${open?'收起':'展开'} ${card.querySelector('.row-title strong').textContent} 正文概述`);if(open)state.expanded.add(id);else state.expanded.delete(id);return;}
 if(b.dataset.note){await go('#note/'+b.dataset.note);return;}
 if(b.dataset.openDraft){await go('#note/'+b.dataset.openDraft+'/edit');return;}
 if(b.dataset.view){await setView(b.dataset.view);return;}
 if(b.dataset.tag!==undefined){state.tag=state.tag===b.dataset.tag?'':b.dataset.tag;state.page=1;clearSelection();if(state.screen==='library')library();else await go('#');return;}
 if(b.dataset.page){state.page=Number(b.dataset.page);loadList();return;}
 if(b.dataset.format||b.dataset.block){if(state.source){toast('切回编辑视图使用格式工具');return;}restoreSelection();document.execCommand(b.dataset.format||'formatBlock',false,b.dataset.block||null);captureBody();changed();return;}
 if(b.dataset.editTrade!==undefined){tradeForm(Number(b.dataset.editTrade));return;}
 if(b.dataset.removeTrade!==undefined){if(!confirm('删除这笔成交附录？'))return;state.note.trades.splice(Number(b.dataset.removeTrade),1);renderTrades();changed();return;}
 if(b.dataset.removeReference){state.note.references=state.note.references.filter(id=>id!==b.dataset.removeReference);renderReferences();changed();return;}
 if(b.dataset.addReference){const id=b.dataset.addReference;state.note.references.push(id);state.note.related.outgoing.push({_id:id,title:b.dataset.title,note_date:b.dataset.date});renderReferences();changed();b.disabled=true;b.className='selected';b.querySelector('small').textContent='已关联';return;}
 switch(b.dataset.action){
 case 'new-folder':folderForm();break;
 case 'rename-folder':try{await meta();if(activeFolder())folderForm(state.folder);}catch(e){toast(errorText(e),true);}break;
 case 'delete-folder':await confirmDeleteFolder();break;
 case 'execute-delete-folder':await deleteFolder(b);break;
 case 'select-mode':state.selecting=!state.selecting;clearSelection();renderItems();break;
 case 'move-selected':await openMovePicker();break;
 case 'move-note':await openMovePicker(true);break;
 case 'new-folder-in-move':folderForm(null,true);break;
 case 'back-to-move':showMovePicker();break;
 case 'new':await newNote();break;
 case 'home':await go('#');break;
 case 'edit':await go('#note/'+state.note._id+'/edit');break;
 case 'done':if(await flush())await go('#note/'+state.note._id);else toast('尚未保存，请处理页面提示。',true);break;
 case 'refresh':await Promise.allSettled([loadList(),meta()]);break;
 case 'clear-filters':state.q='';state.tag='';state.folder='';state.dateFrom='';state.dateTo='';state.page=1;clearSelection();library();break;
 case 'pin':await togglePin();break;
 case 'review':await newNote({title:'回看 · '+(state.note.title||'无标题笔记'),references:[state.note._id],tags:[...state.note.tags],folder_id:state.note.folder_id});break;
 case 'reference':referencePicker();break;
 case 'add-trade':tradeForm();break;
 case 'trash':case 'purge':confirmAction(b.dataset.action);break;
 case 'execute-trash':await removeOrRestore('trash');break;
 case 'execute-purge':await removeOrRestore('purge');break;
 case 'restore':await removeOrRestore('restore');break;
 case 'close-dialog':closeDialog();break;
 case 'retry-save':if(await saveNow())$('#save-error').hidden=true;break;
 case 'reload-note':if(confirm('读取服务器最新内容会丢弃当前本地草稿，继续吗？')){removeDraft(state.note._id);state.dirty=false;state.conflict=false;await route();}break;
 case 'copy-draft':{const data=payload(state.note);data.title=(data.title||'无标题笔记')+'（草稿）';const old=state.note._id;try{const fresh=await mutate('/notes','POST',data);removeDraft(old);state.dirty=false;state.conflict=false;await go('#note/'+fresh._id+'/edit');toast('草稿已另存为新笔记');}catch(e){toast(errorText(e),true);}break;}
 case 'image':rememberSelection();$('#image-file').click();break;
 case 'source':captureBody();state.source=!state.source;$('#editor').hidden=state.source;$('#source-editor').hidden=!state.source;if(state.source)$('#source-editor').value=state.note.body_md;else $('#editor').innerHTML=markdown(state.note.body_md);$('#source-toggle').classList.toggle('active',state.source);$('#source-toggle').textContent=state.source?'返回编辑':'Markdown';break;
 case 'insert-link':{if(state.source){toast('可在 Markdown 中使用 [文字](网址)');break;}rememberSelection();showDialog(dialogHeader('插入链接')+'<form id="link-form"><div class="dialog-body"><label class="field">链接地址<input name="url" type="url" required placeholder="https://…"></label><label class="field">显示文字<input name="label" placeholder="留空使用选中文字"></label></div><div class="dialog-footer"><button class="primary" type="submit">插入</button></div></form>');break;}
 }
});
document.addEventListener('input',event=>{
 const e=event.target;
 if(e.id==='search'){state.q=e.value;state.page=1;state.listRequest++;state.listBusy=true;clearSelection();renderFilters();clearTimeout(searchTimer);searchTimer=setTimeout(loadList,220);return;}
 if(e.id==='ref-search'){clearTimeout(referenceTimer);referenceTimer=setTimeout(()=>loadReferences(e.value),220);return;}
 if(e.id==='note-title'){state.note.title=e.value;resizeTitle();changed();}
 if(e.id==='editor'||e.id==='source-editor'){captureBody();changed();}
 if(e.id==='tags'){state.note.tags=[...new Set(e.value.split(/[,，]/).map(t=>t.trim().replace(/^#/, '')).filter(Boolean))];changed();}
});
document.addEventListener('change',event=>{
 const e=event.target;
 if(e.dataset.selectNote){if(state.listBusy)return;const d=state.listItems.find(n=>n._id===e.dataset.selectNote);if(!d)return;if(e.checked)state.selected.set(d._id,d.revision);else state.selected.delete(d._id);renderSelection();return;}
 if(e.id==='select-page'){if(state.listBusy)return;state.selected.clear();if(e.checked)state.listItems.forEach(d=>state.selected.set(d._id,d.revision));renderSelection();return;}
 if(e.id==='date-from'||e.id==='date-to'){state[e.id==='date-from'?'dateFrom':'dateTo']=e.value;state.page=1;loadList();}
 if(e.id==='file-switcher'){go(e.value?'#files/'+e.value:'#');return;}
 if(e.id==='mobile-view')setView(e.value);
 if(e.id==='mobile-folder')setFolder(e.value);
 if(e.id==='mobile-tag'){state.tag=e.value;state.page=1;library();}
 if(e.id==='note-date'){if(!e.value){toast('记录日期不能为空',true);e.value=state.note.note_date;return;}state.note.note_date=e.value;changed();}
 if(e.id==='directory-file-input'){fileLibrary.choose([...e.files]);e.value='';return;}
 if(e.id==='image-file'){uploadImages([...e.files]);e.value='';}
});
document.addEventListener('submit',async event=>{
 if(['file-folder-form','file-remove-form'].includes(event.target.id)){event.preventDefault();await fileLibrary.submit(event.target);return;}
 if(event.target.id==='folder-form'){event.preventDefault();await submitFolder(event.target);}
 if(event.target.id==='move-form'){event.preventDefault();await submitMove(event.target);}
 if(event.target.id==='trade-form'){event.preventDefault();await submitTrade(event.target);}
 if(event.target.id==='link-form'){event.preventDefault();const f=event.target,url=f.elements.url.value;if(!/^https?:\/\//i.test(url)){toast('请输入 http 或 https 链接',true);return;}closeDialog();restoreSelection();const label=f.elements.label.value||window.getSelection().toString()||url;document.execCommand('insertHTML',false,`<a href="${esc(url)}">${esc(label)}</a>`);captureBody();changed();}
});
document.addEventListener('selectionchange',rememberSelection);
document.addEventListener('paste',event=>{
 if(!event.target.closest('#editor,#source-editor'))return;
 const files=[...(event.clipboardData?.items||[])].filter(i=>i.type.startsWith('image/')).map(i=>i.getAsFile()).filter(Boolean);
 if(files.length){event.preventDefault();uploadImages(files);return;}
 if(event.target.id==='editor'){event.preventDefault();const html=event.clipboardData.getData('text/html');if(html)document.execCommand('insertHTML',false,cleanHTML(html));else document.execCommand('insertText',false,event.clipboardData.getData('text/plain'));captureBody();changed();}
});
document.addEventListener('dragover',e=>{if(e.target.closest('#editor,#source-editor'))e.preventDefault();});
document.addEventListener('drop',e=>{if(!e.target.closest('#editor,#source-editor'))return;e.preventDefault();const files=[...e.dataTransfer.files];if(files.length)uploadImages(files);});
document.addEventListener('keydown',async e=>{
 const typing=e.target.closest('input,textarea,[contenteditable]');
 if((e.metaKey||e.ctrlKey)&&e.key==='s'&&state.editing){e.preventDefault();await flush();}
 if(e.key==='/'&&!typing&&state.screen==='library'){e.preventDefault();$('#search').focus();}
 if(e.key==='n'&&!typing&&!$('#dialog').open&&state.screen!=='files'){e.preventDefault();await newNote();}
});
window.addEventListener('beforeunload',e=>{if(state.dirty||state.uploads.length||fileLibrary.uploading()){rememberDraft();e.preventDefault();e.returnValue='';}});
window.addEventListener('pagehide',()=>{if(state.dirty)rememberDraft();});
window.addEventListener('hashchange',route);
$('#lightbox .lightbox-close').addEventListener('click',()=>$('#lightbox').close());
$('#lightbox').addEventListener('click',e=>{if(e.target===$('#lightbox'))$('#lightbox').close();});
route();
