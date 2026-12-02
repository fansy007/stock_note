const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
if(!process.env.NOTE_TEST_URL || !process.env.NOTE_TEST_IMAGE) throw new Error('Run Python tests/run_browser.py to use an isolated test database.');
const BASE=process.env.NOTE_TEST_URL;
const TEST_IMAGE=process.env.NOTE_TEST_IMAGE;
const OUT=process.cwd()+'/test-results';
const HEADERS={'X-Stock-Note':'1'};
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 const context=await browser.newContext({viewport:{width:1440,height:1000}});
 const page=await context.newPage();page.setDefaultTimeout(15000);const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
 async function saved(){await page.waitForFunction(()=>document.querySelector('#save-status')?.textContent==='已保存');}
 async function get(id){return await (await page.request.get(BASE+'/api/notes/'+id)).json();}
 async function create(data){return await (await page.request.post(BASE+'/api/notes',{headers:HEADERS,data})).json();}
 try{
  await page.goto(BASE);await page.getByRole('button',{name:'写一篇笔记'}).click();
  await page.getByLabel('笔记标题').fill('黄金 Put 开仓：把理由留在成交之前');
  await page.getByLabel('笔记正文',{exact:true}).fill('今天的重点是确认仓位，记下成交前的判断。\n\n为什么开仓、能承受多少波动，以及什么变化会让我重新评估。\n\n下次回来，先看当时的理由是否仍然成立。');
  await page.getByLabel('标签，逗号分隔').fill('黄金, 交易纪律');await saved();
  const id=page.url().match(/note\/([a-f0-9]+)/)[1];assert.deepEqual((await get(id)).tags,['黄金','交易纪律']);
  await page.getByRole('button',{name:'添加成交附录'}).click();
  await page.locator('[name=name]').fill('黄金 Put');await page.locator('[name=symbol]').fill('AU2611P800');
  await page.locator('[name=side]').selectOption('sell');await page.locator('[name=position_effect]').selectOption('open');
  await page.locator('[name=quantity]').fill('5');await page.locator('[name=price]').fill('0.680');await page.locator('[name=unit]').fill('手');
  await page.getByRole('button',{name:'保存成交',exact:true}).click();await page.locator('#dialog').waitFor({state:'hidden'});await saved();
  assert.equal((await get(id)).trades[0].price,'0.680');
  await page.locator('#editor').click();await page.locator('#image-file').setInputFiles(TEST_IMAGE);await page.waitForFunction(()=>document.querySelectorAll('#editor img').length===1);await saved();
  const imageBytes=fs.readFileSync(TEST_IMAGE).toString('base64');
  await page.evaluate(b64=>{const arr=Uint8Array.from(atob(b64),c=>c.charCodeAt(0));const dt=new DataTransfer();dt.items.add(new File([arr],'paste.png',{type:'image/png'}));document.querySelector('#editor').dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));},imageBytes);
  await page.waitForFunction(()=>document.querySelectorAll('#editor img').length===2);await saved();
  await page.evaluate(b64=>{const arr=Uint8Array.from(atob(b64),c=>c.charCodeAt(0));const dt=new DataTransfer();dt.items.add(new File([arr],'drop.png',{type:'image/png'}));document.querySelector('#editor').dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}));},imageBytes);
  await page.waitForFunction(()=>document.querySelectorAll('#editor img').length===3);await saved();
  // Keep a single image in the note after exercising all three input paths.
  await page.evaluate(()=>{const editor=document.querySelector('#editor');[...editor.querySelectorAll('img')].slice(1).forEach(n=>n.remove());editor.dispatchEvent(new InputEvent('input',{bubbles:true}));});await saved();
  const prior=await create({title:'给自己的仓位纪律',body_md:'## 留下缓冲\n\n每次行动前，都先写下能够承受的波动。',tags:['交易纪律'],pinned:true,note_date:'2026-09-25'});
  await page.getByRole('button',{name:'关联笔记',exact:false}).click();await page.getByLabel('搜索可关联笔记').fill('仓位纪律');
  await page.getByRole('button',{name:/给自己的仓位纪律/}).click();await page.locator('#dialog').getByRole('button',{name:'完成',exact:true}).click();await saved();
  assert.equal((await get(prior._id)).related.incoming[0]._id,id);
  // Source switch preserves Markdown and image references.
  await page.getByRole('button',{name:'Markdown',exact:true}).click();const md=await page.getByLabel('Markdown 正文').inputValue();assert(md.includes('/api/assets/'));
  await page.getByRole('button',{name:'返回编辑',exact:true}).click();
  await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:OUT+'/editor-desktop.png',fullPage:true});
  await page.getByRole('button',{name:'完成',exact:true}).click();await page.locator('#reader').waitFor();
  await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:OUT+'/reader-desktop.png',fullPage:true});
  await page.locator('#reader img').click();await page.locator('#lightbox').waitFor({state:'visible'});await page.getByRole('button',{name:'关闭图片'}).click();
  await page.getByRole('button',{name:'写一篇回看'}).click();await page.getByLabel('笔记正文',{exact:true}).fill('回看：行动符合当时的纪律，接下来继续观察新的证据。');await saved();
  const reviewId=page.url().match(/note\/([a-f0-9]+)/)[1];assert((await get(id)).related.incoming.some(d=>d._id===reviewId));
  // Failed autosave survives reload, then retries successfully.
  await page.route('**/api/notes/'+reviewId,route=>route.request().method()==='PATCH'?route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'测试断网'})}):route.continue());
  await page.getByLabel('笔记正文',{exact:true}).fill('这是一段断网后仍须保留的草稿。');await page.locator('#save-error').waitFor({state:'visible'});
  await page.reload();await page.waitForFunction(()=>document.querySelector('#editor')?.innerText.includes('断网后仍须保留'));await page.locator('#save-error').waitFor({state:'visible'});
  await page.unroute('**/api/notes/'+reviewId);await page.getByRole('button',{name:'重试保存'}).click();await saved();assert((await get(reviewId)).body_md.includes('断网后仍须保留'));
  // Another writer wins; stale browser cannot overwrite it.
  const remote=await get(reviewId);await page.request.patch(BASE+'/api/notes/'+reviewId,{headers:HEADERS,data:{revision:remote.revision,body_md:'另一个入口修改的正文'}});
  await page.getByLabel('笔记正文',{exact:true}).fill('网页同时修改的草稿');await page.getByRole('button',{name:'草稿另存为新笔记'}).waitFor();assert.equal((await get(reviewId)).body_md,'另一个入口修改的正文');
  await page.getByRole('button',{name:'草稿另存为新笔记'}).click();await page.waitForFunction(old=>!location.hash.includes(old),reviewId);await saved();
  const copyId=page.url().match(/note\/([a-f0-9]+)/)[1];assert.equal((await get(copyId)).body_md,'网页同时修改的草稿');
  // Full trash/restore/purge browser flow.
  await page.getByRole('button',{name:'完成',exact:true}).click();await page.getByRole('button',{name:'移到回收站',exact:true}).click();await page.locator('#dialog').getByRole('button',{name:'移到回收站',exact:true}).click();await page.locator('#search').waitFor();
  await page.goto(BASE+'/#note/'+copyId);await page.getByRole('button',{name:'恢复',exact:true}).click();await page.getByRole('button',{name:'编辑',exact:true}).waitFor();
  await page.getByRole('button',{name:'移到回收站',exact:true}).click();await page.locator('#dialog').getByRole('button',{name:'移到回收站',exact:true}).click();await page.locator('#search').waitFor();
  await page.goto(BASE+'/#note/'+copyId);await page.getByRole('button',{name:'永久删除',exact:true}).click();await page.locator('#dialog').getByRole('button',{name:'永久删除',exact:true}).click();await page.locator('#search').waitFor();
  // No script execution from stored Markdown.
  await create({title:'九月末的盘面观察',body_md:'## 先观察，再行动\n\n行情变化时，哪些信号值得继续跟踪？\n\n<script>window.__injected=true</script>',tags:['盘面'],note_date:'2026-09-26'});
  await page.getByRole('button',{name:'刷新',exact:true}).click();await page.getByLabel('搜索笔记',{exact:true}).fill('AU2611');await page.waitForFunction(()=>document.querySelector('#result-count')?.textContent.startsWith('1 篇'));assert.equal(await page.locator('.note-card').count(),1);
  await page.getByRole('button',{name:'清除筛选'}).click();await page.waitForFunction(()=>document.querySelectorAll('.note-card').length>=4);await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:OUT+'/library-desktop.png',fullPage:true});
  await page.getByRole('button',{name:'打开 九月末的盘面观察',exact:true}).click();await page.locator('#reader').waitFor();assert.equal(await page.evaluate(()=>window.__injected),undefined);
  console.log('Original browser workflow passed; checking folders.');
  // Folder UI: inherit on create, intersect tags, reset selection, move to a newly created folder.
  await page.getByRole('button',{name:'笔记',exact:true}).click();
  await page.locator('#sidebar').getByRole('button',{name:'新建文件夹',exact:true}).click();
  await page.locator('#folder-form [name=name]').fill('2026 Q4 复盘');await page.getByRole('button',{name:'创建文件夹',exact:true}).click();
  await page.getByRole('heading',{name:'2026 Q4 复盘',exact:true}).waitFor();
  let folders=(await (await page.request.get(BASE+'/api/meta')).json()).folders;
  const q4=folders.find(f=>f.name==='2026 Q4 复盘');
  await page.locator('#sidebar').getByRole('button',{name:'写一篇笔记'}).click();
  await page.getByLabel('笔记标题').fill('黄金十月复盘');await page.getByLabel('笔记正文',{exact:true}).fill('文件夹内的黄金观察。');await page.getByLabel('标签，逗号分隔').fill('黄金');await saved();
  const folderNoteId=page.url().match(/note\/([a-f0-9]+)/)[1];assert.equal((await get(folderNoteId)).folder_id,q4._id);
  await page.getByRole('button',{name:'完成',exact:true}).click();await page.getByRole('button',{name:'笔记',exact:true}).click();
  const stockNote=await create({title:'股票十月复盘',body_md:'文件夹内的股票观察。',tags:['股票'],folder_id:q4._id});
  await page.getByRole('button',{name:'刷新',exact:true}).click();await page.waitForFunction(()=>document.querySelectorAll('.note-card').length===2);
  await page.locator('#tag-nav [data-tag="黄金"]').click();await page.waitForFunction(()=>document.querySelectorAll('.note-card').length===1&&document.querySelector('#result-count').textContent.includes('# 黄金'));
  await page.getByRole('button',{name:'选择',exact:true}).click();await page.getByLabel('选择 黄金十月复盘',{exact:true}).check();
  await page.locator('#tag-nav [data-tag="股票"]').click();await page.waitForFunction(()=>document.querySelector('#selection-bar')?.textContent.includes('已选 0 篇'));
  await page.locator('[data-clear-filter="tag"]').click();await page.waitForFunction(()=>document.querySelectorAll('.note-card').length===2);
  await page.getByLabel('全选当前页',{exact:true}).check();await page.getByRole('button',{name:'移动到…',exact:true}).click();
  await page.getByRole('button',{name:'新建文件夹',exact:false}).filter({hasText:'新建文件夹'}).last().click();
  await page.locator('#folder-form [name=name]').fill('专题归档');await page.getByRole('button',{name:'创建文件夹',exact:true}).click();
  await page.getByRole('button',{name:'确认移动',exact:true}).click();await page.locator('#dialog').waitFor({state:'hidden'});
  await page.waitForFunction(()=>document.querySelector('#result-count')?.textContent.startsWith('0 篇'));
  folders=(await (await page.request.get(BASE+'/api/meta')).json()).folders;const topic=folders.find(f=>f.name==='专题归档');
  assert.equal((await get(folderNoteId)).folder_id,topic._id);assert.equal((await get(stockNote._id)).folder_id,topic._id);
  await page.locator(`#folder-nav [data-folder="${topic._id}"]`).click();await page.waitForFunction(()=>document.querySelectorAll('.note-card').length===2);
  await page.locator('#tag-nav [data-tag="黄金"]').click();await page.waitForFunction(()=>document.querySelectorAll('.note-card').length===1);
  assert.equal(await page.locator('#tag-nav [data-tag="黄金"] span').textContent(),'1');
  await page.getByLabel('全选当前页',{exact:true}).check();await page.screenshot({path:OUT+'/folders-desktop.png',fullPage:true});
  await page.getByRole('button',{name:'重命名',exact:true}).click();await page.locator('#folder-form [name=name]').fill('专题复盘');await page.getByRole('button',{name:'保存名称',exact:true}).click();await page.getByRole('heading',{name:'专题复盘',exact:true}).waitFor();
  console.log('Folder creation, batch moves, tag counts and rename passed.');
  // Changing folders keeps the tag, and an empty intersection remains explicit.
  await page.locator(`#folder-nav [data-folder="${q4._id}"]`).click();await page.waitForFunction(()=>document.querySelector('#result-count')?.textContent.startsWith('0 篇')&&document.querySelector('#result-count').textContent.includes('# 黄金'));
  await page.locator(`#folder-nav [data-folder="${topic._id}"]`).click();await page.getByRole('button',{name:'打开 黄金十月复盘',exact:true}).click();
  await page.getByRole('button',{name:'移动…',exact:true}).click();await page.getByLabel('目标文件夹',{exact:true}).selectOption(q4._id);await page.getByRole('button',{name:'确认移动',exact:true}).click();await page.locator('#dialog').waitFor({state:'hidden'});
  assert.equal((await get(folderNoteId)).folder_id,q4._id);
  await page.getByRole('button',{name:'编辑',exact:true}).click();await page.getByLabel('笔记正文',{exact:true}).fill('移动后继续编辑并自动保存。');await saved();assert.equal((await get(folderNoteId)).folder_id,q4._id);
  const legacyDraft=await get(folderNoteId);delete legacyDraft.folder_id;legacyDraft.body_md='旧草稿恢复后保留当前文件夹。';
  await page.evaluate(({id,draft})=>localStorage.setItem(`stock-note:${location.origin}:draft:${id}`,JSON.stringify(draft)),{id:folderNoteId,draft:legacyDraft});
  await page.reload();await saved();assert.equal((await get(folderNoteId)).folder_id,q4._id);assert((await get(folderNoteId)).body_md.includes('旧草稿恢复'));
  await page.getByRole('button',{name:'完成',exact:true}).click();await page.getByRole('button',{name:'笔记',exact:true}).click();
  await page.locator(`#folder-nav [data-folder="${topic._id}"]`).click();
  await page.locator('#tag-nav [data-tag="股票"]').click();await page.waitForFunction(()=>document.querySelectorAll('.note-card').length===1);
  await page.getByRole('button',{name:'删除文件夹',exact:true}).click();await page.locator('#dialog').getByRole('button',{name:'删除文件夹',exact:true}).click();await page.locator('#dialog').waitFor({state:'hidden'});
  assert.equal((await get(stockNote._id)).folder_id,null);assert.deepEqual((await get(stockNote._id)).tags,['股票']);
  console.log('Single-note movement, autosave and deletion passed; checking mobile.');
  await page.setViewportSize({width:390,height:844});await page.locator('#mobile-folder').selectOption(q4._id);await page.locator('#mobile-tag').selectOption('黄金');
  await page.waitForFunction(()=>document.querySelectorAll('.note-card').length===1);assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:OUT+'/folders-mobile.png',fullPage:true});
  if(await page.locator('#select-toggle').textContent()==='选择')await page.locator('#select-toggle').click();await page.getByLabel('全选当前页',{exact:true}).check();assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:OUT+'/folder-selection-mobile.png',fullPage:true});
  await page.getByRole('button',{name:'移动到…',exact:true}).click();await page.getByLabel('目标文件夹',{exact:true}).selectOption('');await page.getByRole('button',{name:'确认移动',exact:true}).click();await page.locator('#dialog').waitFor({state:'hidden'});assert.equal((await get(folderNoteId)).folder_id,null);
  await page.setViewportSize({width:390,height:844});await page.goto(BASE+'/#note/'+id);await page.locator('#reader').waitFor();
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:OUT+'/reader-mobile.png',fullPage:true});
  await page.getByRole('button',{name:'编辑',exact:true}).click();await page.getByLabel('笔记标题').waitFor();assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:OUT+'/editor-mobile.png',fullPage:true});
  await page.getByRole('button',{name:'笔记',exact:true}).click();await page.locator('#search').waitFor();await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:OUT+'/library-mobile.png',fullPage:true});
  console.log('Checking file directories and mobile preview.');
  await page.getByRole('button',{name:'新建文件目录'}).click();
  await page.getByLabel('目录名称').fill('研报资料');
  await page.getByRole('button',{name:'创建目录',exact:true}).click();
  await page.getByRole('heading',{name:'研报资料',exact:true}).waitFor();
  assert(await page.getByText('单文件上限 10 GiB',{exact:false}).isVisible());
  let retryUrl;
  await page.route('**/api/file-folders/*/files/*', async route=>{
   if(route.request().method()==='PUT' && !retryUrl){
    retryUrl=route.request().url();
    await route.fulfill({status:503,json:{error:'测试连接中断'}});
   }else await route.continue();
  });
  const html=Buffer.from('<script>window.previewExecuted = true</script>\n中文研报','utf8');
  const zip=Buffer.from([0x50,0x4b,0x00,0xff]);
  await page.locator('#directory-file-input').setInputFiles([
   {name:'研报.html',mimeType:'text/html',buffer:html},
   {name:'原件.zip',mimeType:'application/zip',buffer:zip},
  ]);
  await page.getByText('测试连接中断',{exact:true}).waitFor();
  await page.getByRole('link',{name:'下载 原件.zip',exact:true}).waitFor();
  const retryRequest=page.waitForRequest(request=>request.method()==='PUT' && request.url()===retryUrl);
  await page.getByRole('button',{name:'重试',exact:true}).click();
  await retryRequest;
  await page.getByRole('link',{name:'研报.html',exact:true}).click();
  await page.locator('#file-preview').waitFor();
  assert.equal(await page.locator('#file-preview').textContent(),html.toString('utf8'));
  assert.equal(await page.evaluate(()=>window.previewExecuted),undefined);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.equal(await page.locator('dialog[open]').count(),0);
  assert(await page.locator('#main #file-preview').isVisible());
  await page.screenshot({path:OUT+'/file-preview-mobile.png',fullPage:true});
  const readerUrl=page.url();
  await page.reload();
  await page.locator('#main #file-preview').waitFor();
  assert.equal(page.url(),readerUrl);
  await page.getByRole('link',{name:'返回目录',exact:true}).click();
  await page.setViewportSize({width:1440,height:1000});
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.locator('#file-folder-nav a[aria-current="page"]').waitFor();
  const fileNav=page.getByRole('navigation',{name:'文件目录',exact:true});
  assert.equal(await fileNav.getByText('研报.html',{exact:true}).count(),0);
  assert(await page.locator('#folder-nav').isVisible());
  await page.getByRole('link',{name:'查看 研报.html',exact:true}).click();
  await page.locator('#main #file-preview').waitFor();
  await page.locator('#folder-nav [data-folder="'+q4._id+'"]').click();
  await page.getByRole('heading',{name:'2026 Q4 复盘',exact:true}).waitFor();
  await fileNav.getByRole('link',{name:'研报资料',exact:true}).click();
  await page.getByRole('heading',{name:'研报资料',exact:true}).waitFor();
  await page.screenshot({path:OUT+'/file-directory-desktop.png'});
  const binary=await page.request.get(await page.getByRole('link',{name:'下载 原件.zip'}).getAttribute('href').then(path=>BASE+path));
  assert.deepEqual(await binary.body(),zip);
  await page.locator('#directory-file-input').setInputFiles({name:'空白.txt',mimeType:'text/plain',buffer:Buffer.alloc(0)});
  await page.getByRole('link',{name:'查看 空白.txt',exact:true}).click();
  await page.getByText('这是一个空文件。',{exact:true}).waitFor();
  await page.getByRole('link',{name:'返回目录',exact:true}).click();
  assert(await page.getByRole('button',{name:'删除目录',exact:true}).isDisabled());
  await page.getByRole('button',{name:'重命名',exact:true}).click();
  await page.getByLabel('目录名称').fill('研报归档');
  await page.getByRole('button',{name:'保存名称',exact:true}).click();
  await page.getByRole('heading',{name:'研报归档',exact:true}).waitFor();
  for(const name of ['研报.html','原件.zip','空白.txt']){
   const remove=page.getByRole('button',{name:'删除 '+name,exact:true});
   await remove.click();
   await page.getByRole('button',{name:'删除文件',exact:true}).click();
   await remove.waitFor({state:'detached'});
  }
  await page.getByRole('button',{name:'删除目录',exact:true}).click();
  await page.locator('#dialog').getByRole('button',{name:'删除目录',exact:true}).click();
  await page.locator('#search').waitFor();
  await page.waitForFunction(()=>!document.querySelector('#file-folder-nav a'));
  assert.deepEqual(errors,[]);
  fs.writeFileSync(OUT+'/browser-results.json',JSON.stringify({passed:true,checks:['rich text autosave','trade appendix','image upload/paste/drop','source mode','reference and backlinks','review note','offline draft recovery','concurrent write conflict','trash restore purge','Chinese and symbol search','HTML sanitization','desktop/mobile overflow','folder CRUD','folder/tag intersection and counts','batch move and create target folder','selection reset on filters','single note move and autosave','folder delete preserves notes','mobile folder filtering and move','file-directory CRUD and mobile navigation','batch file upload and retry','safe text preview and original download'],pageErrors:errors},null,2));
  console.log('Browser workflow passed; screenshots saved to test-results.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1)});
