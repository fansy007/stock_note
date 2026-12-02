'use strict';

const fileLibrary = (() => {
  const root = '/file-folders';
  const queue = [];
  let folder = null;
  let catalog = [];
  let maxBytes = 0;
  let loadNumber = 0;
  let catalogNumber = 0;
  let uploading = false;

  function fileSize(bytes) {
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    let unit = 0;
    while (bytes >= 1024 && unit < units.length - 1) {
      bytes /= 1024;
      unit++;
    }
    return `${new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 1}).format(bytes)} ${units[unit]}`;
  }

  function filePath(folderId, fileId) {
    return `${root}/${folderId}/files/${fileId}`;
  }

  function backToNotes() {
    return '<a class="back file-back" href="#">' + icon('back') + '笔记</a>';
  }

  function renderNavigation() {
    const inFiles = location.hash.startsWith('#files');
    const selected = inFiles ? location.hash.split('/')[1] : '';
    $('#file-folder-nav').innerHTML = catalog.map(item => `
      <a class="nav-button folder-button ${item._id === selected ? 'active' : ''}" href="#files/${item._id}" ${item._id === selected ? 'aria-current="page"' : ''}>
        ${icon('folder')}<span class="folder-name">${esc(item.name)}</span></a>`).join('');
    const switcher = $('#file-switcher');
    switcher.innerHTML = '<option value="">' + (inFiles ? '返回笔记' : '文件目录') + '</option>' + catalog.map(item => `<option value="${item._id}">${esc(item.name)}</option>`).join('');
    switcher.value = selected || '';
  }

  async function refreshCatalog() {
    const sequence = ++catalogNumber;
    const data = await api(root);
    if (sequence !== catalogNumber) return;
    catalog = data.items;
    maxBytes = data.max_file_bytes;
    renderNavigation();
  }

  function fileRows() {
    if (!folder.files.length) return '<p class="file-empty">这个目录还没有文件。</p>';
    return `<ul class="file-list">${folder.files.map(file => `
      <li class="file-row">
        <div class="file-summary">${icon('note')}<div>
          <strong>${file.previewable && !file.deleting ? `<a class="file-title" href="#files/${folder._id}/${file.id}">${esc(file.name)}</a>` : esc(file.name)}</strong>
          <span>${file.deleting ? '删除未完成' : `${fileSize(file.size)} · ${stamp(file.created_at)}`}</span>
        </div></div>
        <div class="file-row-actions">
          ${!file.deleting && file.previewable ? `<a href="#files/${folder._id}/${file.id}" aria-label="查看 ${esc(file.name)}">查看</a>` : ''}
          ${!file.deleting ? `<a href="/api${filePath(folder._id, file.id)}/download" aria-label="下载 ${esc(file.name)}">下载</a>` : ''}
          <button data-file-action="remove" data-file-id="${file.id}" aria-label="${file.deleting ? '重试删除' : '删除'} ${esc(file.name)}">${file.deleting ? '重试删除' : '删除'}</button>
        </div>
      </li>`).join('')}</ul>`;
  }

  function renderQueue() {
    const node = $('#file-upload-queue');
    if (!node || !folder) return;
    node.innerHTML = queue.filter(item => item.folder === folder._id).map(item => `
      <div class="file-queue-row" id="upload-${item.id}">
        <div><strong>${esc(item.file.name)}</strong>
          <span class="queue-status" ${item.error ? 'role="alert"' : ''}>${esc(item.error || (item.status === 'sending' ? `${item.progress}%` : '等待上传'))}</span>
          ${item.status === 'sending' ? `<progress max="100" value="${item.progress}" aria-label="${esc(item.file.name)} 上传进度"></progress>` : ''}
        </div>
        ${item.error ? `<div class="file-row-actions">${item.file.size <= maxBytes ? `<button data-file-action="retry" data-file-id="${item.id}">重试</button>` : ''}<button data-file-action="dismiss" data-file-id="${item.id}">移除</button></div>` : ''}
      </div>`).join('');
  }

  function render() {
    if (state.screen !== 'files') return;
    document.title = `${folder.name} · 文件目录 · 笺`;
    $('#main').innerHTML = `
      <div class="file-heading"><div><h1>${esc(folder.name)}</h1><p>${folder.files.length} 个文件 · 单文件上限 ${fileSize(maxBytes)}</p></div>
        <div class="file-tools"><button class="secondary" data-file-action="rename">重命名</button>
        <button class="secondary" data-file-action="remove-folder" ${folder.files.length ? 'disabled title="请先清空目录"' : ''}>删除目录</button>
        <button class="primary" data-file-action="choose">＋ 上传文件</button></div>
      </div><div id="file-upload-queue" aria-label="上传队列"></div>${fileRows()}`;
    renderQueue();
  }

  async function load(hash = location.hash) {
    const number = ++loadNumber;
    const requestedId = hash.split('/')[1];
    const stillHere = () => number === loadNumber && state.screen === 'files' && location.hash === hash;
    try {
      await refreshCatalog();
      if (!stillHere()) return;
      if (!requestedId) {
        location.replace(catalog.length ? `#files/${catalog[0]._id}` : '#');
        return;
      }
      const selected = await api(`${root}/${requestedId}`);
      if (!stillHere()) return;
      folder = selected;
      const fileId = hash.split('/')[2];
      if (fileId) {
        const file = folder.files.find(item => item.id === fileId && item.previewable && !item.deleting);
        if (file) await preview(file);
        else {
          toast('文件不存在或无法在线阅读。', true);
          location.replace(`#files/${requestedId}`);
        }
        return;
      }
      render();
    } catch (e) {
      if (!stillHere()) return;
      if (requestedId && e.status === 404) {
        toast('文件目录已删除或不存在。', true);
        await go('#files');
        return;
      }
      $('#main').innerHTML = `${backToNotes()}<div class="file-heading"><h1>文件目录</h1></div>
        <div class="file-empty" role="alert">${esc(errorText(e))} <button class="secondary" data-file-action="refresh">重试</button></div>`;
    }
  }

  function enter(hash) {
    document.body.classList.remove('detail');
    document.body.classList.add('file-library');
    state.screen = 'files';
    state.note = null;
    state.editing = false;
    state.dirty = false;
    state.conflict = false;
    folder = null;
    renderSidebar();
    renderNavigation();
    if (!state.meta) meta().catch(e => toast(errorText(e), true));
    $('#main').innerHTML = `${backToNotes()}<div class="file-empty" role="status">正在读取文件目录…</div>`;
    return load(hash);
  }

  function leave() {
    document.body.classList.remove('file-library');
    renderNavigation();
    loadNumber++;
  }

  function folderForm(selected) {
    showDialog(dialogHeader(selected ? '重命名文件目录' : '新建文件目录') + `
      <form id="file-folder-form" data-folder="${selected?._id || ''}" data-revision="${selected?.revision || ''}">
        <div class="dialog-body">${input('目录名称', 'name', selected?.name, 'text', true, 'required maxlength="80"')}
        <div id="dialog-error" class="form-error" role="alert"></div></div>
        <div class="dialog-footer"><button type="button" class="secondary" data-action="close-dialog">取消</button>
        <button class="primary" type="submit">${selected ? '保存名称' : '创建目录'}</button></div>
      </form>`);
    $('#file-folder-form input').focus();
  }

  function confirmRemove(file) {
    const label = file ? file.name : folder.name;
    showDialog(dialogHeader(file ? '删除文件？' : '删除文件目录？') + `
      <form id="file-remove-form" data-folder="${folder._id}" data-file="${file?.id || ''}" data-revision="${folder.revision}">
        <div class="dialog-body"><p class="confirm-copy">将永久删除「${esc(label)}」。</p>
        <div id="dialog-error" class="form-error" role="alert"></div></div>
        <div class="dialog-footer"><button type="button" class="secondary" data-action="close-dialog">取消</button>
        <button class="danger" type="submit">${file ? '删除文件' : '删除目录'}</button></div>
      </form>`);
  }

  async function submit(form) {
    const button = form.querySelector('[type=submit]');
    button.disabled = true;
    const {folder: folderId, file: fileId, revision} = form.dataset;
    try {
      if (form.id === 'file-folder-form') {
        const data = {name: form.elements.name.value};
        if (folderId) data.revision = Number(revision);
        const result = await mutate(folderId ? `${root}/${folderId}` : root, folderId ? 'PATCH' : 'POST', data);
        if (form.isConnected) closeDialog();
        await go(`#files/${result._id}`);
      } else {
        if (fileId) await api(filePath(folderId, fileId), {method: 'DELETE'});
        else await mutate(`${root}/${folderId}`, 'DELETE', {revision: Number(revision)});
        if (form.isConnected) closeDialog();
        toast(fileId ? '文件已删除' : '文件目录已删除');
        if (fileId) await load();
        else await go('#files');
      }
    } catch (e) {
      if (form.isConnected) form.querySelector('#dialog-error').textContent = errorText(e);
      button.disabled = false;
      if (form.id === 'file-remove-form' && fileId) await load();
    }
  }

  async function preview(file) {
    const path = filePath(folder._id, file.id);
    document.title = `${file.name} · ${folder.name} · 笺`;
    $('#main').innerHTML = `<a class="back file-back" href="#files/${folder._id}">${icon('back')}返回目录</a>
      <div class="file-heading"><h1>${esc(file.name)}</h1><a class="secondary file-download" href="/api${path}/download">下载原文件</a></div>
      <article class="file-preview-body"><p id="file-preview-status" role="status">正在读取…</p>
      <pre id="file-preview" tabindex="0" hidden></pre></article>`;
    const body = $('#file-preview');
    const status = $('#file-preview-status');
    try {
      const result = await api(`${path}/preview`);
      if (!body.isConnected) return;
      body.textContent = result.text;
      body.hidden = false;
      status.textContent = result.truncated ? '仅显示文件开头的 2 MiB，可下载全文。' : result.text ? '' : '这是一个空文件。';
      status.hidden = !status.textContent;
    } catch (e) {
      if (status.isConnected) status.textContent = errorText(e);
    }
  }

  function sendFile(item) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', '/api' + filePath(item.folder, item.id));
      xhr.setRequestHeader('X-Stock-Note', '1');
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.setRequestHeader('X-Stock-Note-Filename', encodeURIComponent(item.file.name));
      xhr.responseType = 'json';
      xhr.upload.onprogress = event => {
        if (!event.lengthComputable) return;
        item.progress = Math.floor(event.loaded * 100 / event.total);
        const row = $(`#upload-${item.id}`);
        const progress = row?.querySelector('progress');
        if (progress) {
          progress.value = item.progress;
          row.querySelector('.queue-status').textContent = item.progress === 100 ? '正在写入…' : `${item.progress}%`;
        }
      };
      xhr.onload = () => {
        if (xhr.status === 200 || xhr.status === 201) resolve();
        else reject(new Error(xhr.response?.error || `上传失败（${xhr.status}），请重试。`));
      };
      xhr.onerror = xhr.onabort = () => reject(new Error('上传连接中断，可以重试。'));
      xhr.send(item.file);
    });
  }

  async function processQueue() {
    if (uploading) return;
    uploading = true;
    try {
      let item;
      while ((item = queue.find(candidate => candidate.status === 'queued'))) {
        item.status = 'sending';
        item.progress = 0;
        renderQueue();
        try {
          await sendFile(item);
          queue.splice(queue.indexOf(item), 1);
          if (state.screen === 'files' && location.hash === `#files/${item.folder}`) await load();
          toast(`已上传 ${item.file.name}`);
        } catch (e) {
          item.status = 'failed';
          item.error = errorText(e);
        }
        renderQueue();
      }
    } finally {
      uploading = false;
    }
  }

  function choose(files) {
    if (!folder || state.screen !== 'files') return;
    for (const file of files) {
      const id = crypto.randomUUID().replaceAll('-', '');
      const error = file.size > maxBytes ? `超过单文件 ${fileSize(maxBytes)} 上限。` : '';
      queue.push({file, id, folder: folder._id, status: error ? 'failed' : 'queued', error});
    }
    renderQueue();
    processQueue();
  }

  function handle(button) {
    const fileId = button.dataset.fileId;
    const file = folder?.files.find(entry => entry.id === fileId);
    switch (button.dataset.fileAction) {
      case 'create': folderForm(); break;
      case 'rename': if (folder) folderForm(folder); break;
      case 'remove-folder': if (folder) confirmRemove(); break;
      case 'remove': if (file) confirmRemove(file); break;
      case 'choose': $('#directory-file-input').click(); break;
      case 'refresh': load(); break;
      case 'retry': {
        const item = queue.find(entry => entry.id === fileId);
        if (!item || item.file.size > maxBytes) return;
        Object.assign(item, {status: 'queued', error: ''});
        renderQueue();
        processQueue();
        break;
      }
      case 'dismiss': {
        const index = queue.findIndex(entry => entry.id === fileId && entry.status === 'failed');
        if (index >= 0) queue.splice(index, 1);
        renderQueue();
        break;
      }
    }
  }

  return {enter, leave, refreshCatalog, submit, choose, handle, uploading: () => uploading};
})();
