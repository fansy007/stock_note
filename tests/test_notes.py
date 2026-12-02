import io
import json
import os
import subprocess
import sys
from pathlib import Path
from urllib.parse import quote
from uuid import uuid4
import pytest
from PIL import Image
from pymongo import MongoClient
from pymongo.errors import AutoReconnect
from app import create_app
from file_store import FileStore, MAX_FILE_BYTES, PREVIEW_BYTES
from store import serialize
from bson import ObjectId

ROOT = Path(__file__).resolve().parents[1]

@pytest.fixture
def env(tmp_path):
    client = MongoClient('mongodb://localhost:27017', serverSelectionTimeoutMS=2000)
    name = 'stock_note_test_' + uuid4().hex
    db = client[name]
    app = create_app(db, tmp_path / 'uploads')
    app.testing = True
    browser = app.test_client()
    def call(method, url, payload=None, **kwargs):
        return browser.open('/api' + url, method=method, json=payload, headers={'X-Stock-Note':'1'}, **kwargs)
    yield call, db, browser, name, app.config['NOTE_STORE']
    client.drop_database(name)
    client.close()


def add(call, **kwargs):
    r = call('POST', '/notes', {'title':'盘面观察', 'body_md':'黄金，等待新的证据。', 'note_date':'2026-09-27', **kwargs})
    assert r.status_code == 201, r.json
    return r.json


def test_note_crud_and_no_legacy_fields(env):
    call, db, _, _, _ = env
    note = add(call, tags=[' 黄金 ', '黄金'], pinned=True)
    assert note['tags'] == ['黄金'] and note['trades'] == []
    assert not {'type', 'result', 'reviews', 'history'} & note.keys()
    changed = call('PATCH', '/notes/'+note['_id'], {'body_md':'新的正文', 'revision':note['revision']})
    assert changed.status_code == 200
    assert changed.json['revision'] == 2
    assert db.predictions.count_documents({}) == 0
    assert call('GET', '/notes/'+note['_id']).json['body_md'] == '新的正文'


def test_stale_patch_cannot_overwrite_cli_change(env):
    call, _, _, _, store = env
    note = add(call)
    store.update(note['_id'], {'body_md':'CLI 新内容', 'revision':1})
    r = call('PATCH', '/notes/'+note['_id'], {'body_md':'过期网页', 'revision':1})
    assert r.status_code == 409
    assert call('GET', '/notes/'+note['_id']).json['body_md'] == 'CLI 新内容'


def test_backlinks_and_deleted_reference(env):
    call, _, _, _, _ = env
    old = add(call, title='最初判断')
    review = add(call, title='后来回看', references=[old['_id']])
    assert call('GET','/notes/'+old['_id']).json['related']['incoming'][0]['_id'] == review['_id']
    assert call('PATCH','/notes/'+old['_id'], {'revision':1,'references':[old['_id']]}).status_code == 400
    trashed = call('POST','/notes/'+old['_id']+'/trash', {'revision':1}).json
    assert call('GET','/notes/'+review['_id']).json['related']['outgoing'][0]['deleted_at']
    assert call('PATCH','/notes/'+review['_id'], {'revision':1,'body_md':'回看继续','references':[old['_id']]}).status_code == 200
    assert call('DELETE','/notes/'+old['_id'], {'revision':trashed['revision']}).status_code == 204
    assert call('GET','/notes/'+review['_id']).json['related']['outgoing'][0]['missing']


def test_trash_restore_and_purge_guards(env):
    call, _, _, _, _ = env
    note = add(call)
    assert call('DELETE','/notes/'+note['_id'], {'revision':1}).status_code == 409
    r = call('POST','/notes/'+note['_id']+'/trash', {'revision':1})
    assert call('GET','/notes').json['total'] == 0
    assert call('GET','/notes?view=trash').json['total'] == 1
    assert call('PATCH','/notes/'+note['_id'], {'revision':r.json['revision'],'title':'不可写'}).status_code == 409
    restored = call('POST','/notes/'+note['_id']+'/restore', {'revision':r.json['revision']})
    assert restored.status_code == 200 and restored.json['deleted_at'] is None
    assert call('GET','/notes').json['total'] == 1


@pytest.mark.parametrize('patch',[
    {'note_date':'2026-02-30'}, {'tags':'黄金'}, {'pinned':'true'}, {'type':'daily'},
    {'references':['no-id']}, {'trades':[{'name':'黄金','side':'sell','quantity':'NaN'}]},
    {'trades':[{'name':'黄金','side':'buy','quantity':'0'}]},
    {'trades':[{'name':'黄金','side':'sell','price':'-1'}]},
])
def test_invalid_input(env, patch):
    call, db, _, _, _ = env
    assert call('POST','/notes', patch).status_code == 400
    assert db.stock_notes.count_documents({}) == 0


def test_trade_decimals_unknown_values_and_search(env):
    call, _, _, _, _ = env
    note = add(call, trades=[{'name':'黄金期权','symbol':'AU2611P800','side':'sell','position_effect':'open','quantity':'5','price':'0.680','fees':None}])
    trade = note['trades'][0]
    assert trade['price'] == '0.680' and trade['fees'] is None
    assert call('GET','/notes?q=AU2611').json['total'] == 1
    assert call('GET','/notes?view=trades').json['total'] == 1
    assert call('GET','/notes?q=%5B').json['total'] == 0


def test_idempotent_create_and_pagination(env):
    call, _, _, _, _ = env
    cid = '0123456789abcdef01234567'
    first = add(call, client_id=cid)
    second = add(call, client_id=cid)
    assert first['_id'] == second['_id']
    assert call('GET','/notes').json['total'] == 1
    add(call, title='置顶', pinned=True, note_date='2026-01-01')
    listing = call('GET','/notes?limit=1').json
    assert listing['items'][0]['title'] == '置顶'
    assert call('GET','/notes?limit=1&page=2').json['items'][0]['_id'] == cid


def test_images_content_validation_and_shared_lifetime(env):
    call, _, browser, _, _ = env
    png = io.BytesIO(); Image.new('RGB',(20,20),'green').save(png,format='PNG')
    uploaded = browser.post('/api/assets', data={'image':(io.BytesIO(png.getvalue()),'图.png')}, headers={'X-Stock-Note':'1'})
    assert uploaded.status_code == 201
    url = uploaded.json['url']
    assert browser.get(url).mimetype == 'image/png'
    a = add(call, body_md=f'![截图]({url})'); b = add(call, body_md=f'![同一图片]({url})')
    trash = call('POST','/notes/'+a['_id']+'/trash', {'revision':1}).json
    call('DELETE','/notes/'+a['_id'], {'revision':trash['revision']})
    assert browser.get(url).status_code == 200
    bad = browser.post('/api/assets', data={'image':(io.BytesIO(b'<svg onload="alert(1)"></svg>'),'fake.png')}, headers={'X-Stock-Note':'1'})
    assert bad.status_code == 400


def test_write_origin_protection(env):
    _, _, browser, _, _ = env
    assert browser.post('/api/notes',json={'title':'bad'}).status_code == 403
    assert browser.post('/api/notes',json={'title':'bad'},headers={'X-Stock-Note':'1','Origin':'https://evil.example'}).status_code == 403


def put_file(browser, path, name, data, **kwargs):
    return browser.put('/api' + path, data=data, content_type='application/octet-stream',
                       headers={'X-Stock-Note': '1', 'X-Stock-Note-Filename': quote(name, safe='')}, **kwargs)


def test_file_directory_upload_preview_download_and_delete(env):
    call, db, browser, _, _ = env
    assert call('POST', '/folders', {'name': '资料'}).status_code == 201
    created = call('POST', '/file-folders', {'name': '资料'})
    assert created.status_code == 201
    assert call('POST', '/file-folders', {'name': '资料'}).status_code == 409
    directory = '/file-folders/' + created.json['_id']
    renamed = call('PATCH', directory, {'name': '资料归档', 'revision': 1})
    assert renamed.json['name'] == '资料归档'
    assert call('PATCH', directory, {'name': '再次改名', 'revision': 1}).status_code == 409

    same_name = '研究报告.txt'
    content = '中文研报\r\n第二行'.encode('gb18030')
    files = directory + '/files/'
    file_path = files + uuid4().hex
    first = put_file(browser, file_path, same_name, content)
    assert first.status_code == 201 and first.json['previewable']
    assert put_file(browser, file_path, same_name, content).status_code == 200
    duplicate = files + uuid4().hex
    assert put_file(browser, duplicate, same_name, b'second').status_code == 201
    assert len(call('GET', directory).json['files']) == 2
    assert call('GET', '/file-folders').json['items'][0]['count'] == 2
    assert call('GET', file_path + '/preview').json == {'text': '中文研报\r\n第二行', 'truncated': False}
    download = call('GET', file_path + '/download')
    assert download.data == content and download.mimetype == 'application/octet-stream'
    assert 'attachment;' in download.headers['Content-Disposition']
    assert quote(same_name) in download.headers['Content-Disposition']
    ranged = browser.get('/api' + file_path + '/download', headers={'Range': 'bytes=0-3'})
    assert ranged.status_code == 206 and ranged.data == content[:4]
    assert call('DELETE', directory, {'revision': 2}).status_code == 409
    assert call('DELETE', file_path).status_code == 204
    assert call('DELETE', file_path).status_code == 204
    assert call('GET', file_path + '/download').status_code == 404
    assert call('DELETE', duplicate).status_code == 204
    assert call('DELETE', directory, {'revision': 2}).status_code == 204
    assert db.stock_note_folders.count_documents({}) == 1
    assert list((browser.application.config['UPLOADS'] / 'files').glob('[!.]*')) == []


def test_file_preview_limits_and_empty_files(env):
    call, _, browser, _, _ = env
    folder = call('POST', '/file-folders', {'name': '预览'}).json['_id']
    files = f'/file-folders/{folder}/files/'
    for name, content in [('选股.pdf', b'%PDF-1.7 demo'), ('附件.zip', b'PK\x00\x11')]:
        path = files + uuid4().hex
        response = put_file(browser, path, name, content)
        assert response.status_code == 201 and not response.json['previewable']
        assert call('GET', path + '/preview').status_code == 415
        assert call('GET', path + '/download').data == content
    empty = files + uuid4().hex
    # Werkzeug's test client omits Content-Length for empty bytes.
    assert put_file(browser, empty, '空文件', b'', environ_overrides={'CONTENT_LENGTH': '0'}).status_code == 201
    assert call('GET', empty + '/preview').json == {'text': '', 'truncated': False}
    large = files + uuid4().hex
    text = b'a' * (PREVIEW_BYTES - 1) + '中'.encode()
    assert put_file(browser, large, 'long.txt', text).status_code == 201
    preview = call('GET', large + '/preview').json
    assert preview['truncated'] and len(preview['text']) == PREVIEW_BYTES - 1


def test_file_upload_size_disk_guard_interruption_and_retry(env, monkeypatch):
    call, _, browser, _, _ = env
    assert call('GET', '/file-folders').json['max_file_bytes'] == MAX_FILE_BYTES
    folder = call('POST', '/file-folders', {'name': '上传错误'}).json['_id']
    directory = '/file-folders/' + folder
    path = directory + '/files/' + uuid4().hex
    app = browser.application
    monkeypatch.setitem(app.config, 'STOCK_NOTE_MAX_FILE_BYTES', 5)
    assert put_file(browser, path, '测试.txt', b'123456').status_code == 413
    assert browser.put('/api' + path, data=b'12345').status_code == 403
    assert put_file(browser, path, '../outside.txt', b'1').status_code == 400
    response = put_file(browser, path, '测试.txt', b'12', environ_overrides={'CONTENT_LENGTH': '5'})
    assert response.status_code == 400
    assert call('GET', directory).json['files'] == []
    assert not list((app.config['UPLOADS'] / 'files').glob('*.part'))
    with monkeypatch.context() as disk:
        disk.setattr('file_store.shutil.disk_usage', lambda _: type('Disk', (), {'free': 4})())
        assert put_file(browser, path, '测试.txt', b'12345').status_code == 507
    assert put_file(browser, path, '测试.txt', b'12345').status_code == 201


def test_file_upload_commit_recovery_and_directory_delete_race(env, monkeypatch):
    call, db, browser, _, _ = env
    uploads = browser.application.config['UPLOADS']
    folder = call('POST', '/file-folders', {'name': '复原'}).json['_id']
    directory = '/file-folders/' + folder
    file_id = uuid4().hex
    path = directory + '/files/' + file_id
    store = FileStore(db, uploads / 'files')

    class UploadStream(io.BytesIO):
        def read(self, size):
            assert call('DELETE', directory, {'revision': 1}).status_code == 409
            parallel = store.folders.find_one({'files.state': 'uploading'})
            assert parallel is not None
            return super().read(size)

    with monkeypatch.context() as failure:
        def unavailable(*args):
            raise AutoReconnect('Registration failed after rename')
        failure.setattr(FileStore, 'finish_upload', unavailable)
        with pytest.raises(AutoReconnect):
            store.upload(folder, file_id, '恢复.txt', 4, UploadStream(b'data'), MAX_FILE_BYTES)
    restarted = create_app(db, uploads).test_client()
    assert restarted.get('/api' + directory).json['files'][0]['id'] == file_id
    assert restarted.get('/api' + path + '/download').data == b'data'
    assert put_file(restarted, path, '恢复.txt', b'data').status_code == 200


def test_cli_and_web_share_data(env, tmp_path):
    call, _, _, name, _ = env
    file = tmp_path/'note.json'; file.write_text(json.dumps({'title':'CLI 记录','body_md':'多行\n\n第二段','tags':['纪律']},ensure_ascii=False))
    result = subprocess.run([sys.executable,str(ROOT/'cli.py'),'add','--file',str(file)], env={**os.environ,'MONGO_DB':name}, capture_output=True,text=True,check=True)
    note = json.loads(result.stdout)
    assert call('GET','/notes/'+note['_id']).json['body_md'] == '多行\n\n第二段'


def make_folder(call, name='2026 Q4 复盘'):
    r = call('POST', '/folders', {'name': name})
    assert r.status_code == 201, r.json
    return r.json


def test_folder_names_and_revision_guards(env):
    call, _, _, _, _ = env
    folder = make_folder(call, ' Q4 复盘 ')
    assert folder['name'] == 'Q4 复盘'
    assert call('POST', '/folders', {'name': 'Q4 复盘'}).status_code == 409
    for name in ('', '  ', '未归档', '全部笔记', 'a' * 81):
        assert call('POST', '/folders', {'name': name}).status_code == 400
    renamed = call('PATCH', '/folders/' + folder['_id'], {'name': '四季度复盘', 'revision': 1})
    assert renamed.status_code == 200 and renamed.json['revision'] == 2
    assert call('PATCH', '/folders/' + folder['_id'], {'name': '过期名称', 'revision': 1}).status_code == 409
    assert call('DELETE', '/folders/' + folder['_id'], {'revision': 1}).status_code == 409
    assert call('GET', '/meta').json['folders'][0]['name'] == '四季度复盘'


def test_legacy_unfiled_and_intersecting_filters(env):
    call, db, _, _, _ = env
    folder = make_folder(call)
    legacy = add(call, title='历史笔记', tags=['黄金'])
    db.stock_notes.update_one({'_id': ObjectId(legacy['_id'])}, {'$unset': {'folder_id': ''}})
    gold = add(call, title='仓位复盘', tags=['黄金'], folder_id=folder['_id'], pinned=True)
    add(call, title='股票复盘', tags=['股票'], folder_id=folder['_id'])
    add(call, title='外部黄金', tags=['黄金'])
    assert call('GET', '/notes/' + legacy['_id']).json['folder_id'] is None
    assert call('GET', '/notes?folder=unfiled').json['total'] == 2
    assert call('GET', '/notes?folder=' + folder['_id']).json['total'] == 2
    data = call('GET', '/notes?folder=' + folder['_id'] + '&tag=黄金&q=仓位&date_from=2026-09-01&view=pinned').json
    assert [n['_id'] for n in data['items']] == [gold['_id']]
    assert call('GET', '/notes?folder=' + folder['_id'] + '&tag=黄金&date_to=2026-09-01').json['total'] == 0
    meta = call('GET', '/meta?folder=' + folder['_id']).json
    assert {t['_id']: t['count'] for t in meta['tags']} == {'黄金': 1, '股票': 1}
    assert meta['unfiled'] == 2 and meta['folders'][0]['count'] == 2
    assert call('POST', '/notes', {'folder_id': '0123456789abcdef01234567'}).status_code == 404
    assert call('GET', '/notes?folder=no-such-id').status_code == 400


def test_batch_move_preserves_content_and_skips_conflicts(env):
    call, _, _, _, store = env
    folder = make_folder(call)
    other = add(call, title='原始判断')
    note = add(call, tags=['黄金'], references=[other['_id']], trades=[{'name': '沪金', 'side': 'sell', 'quantity': '2'}])
    stale = add(call, title='过期笔记')
    store.update(stale['_id'], {'body_md': '其他入口的新正文', 'revision': 1})
    result = call('POST', '/notes/move', {'items': [{'id': note['_id'], 'revision': 1}, {'id': stale['_id'], 'revision': 1}], 'folder_id': folder['_id']})
    assert result.status_code == 200
    assert result.json['moved'][0]['_id'] == note['_id']
    assert result.json['conflicts'][0]['id'] == stale['_id']
    current = call('GET', '/notes/' + note['_id']).json
    for key in ('title', 'body_md', 'tags', 'references', 'trades'):
        assert current[key] == note[key]
    assert current['folder_id'] == folder['_id'] and current['revision'] == 2
    assert call('GET', '/notes/' + other['_id']).json['related']['incoming'][0]['_id'] == note['_id']
    assert store.get(stale['_id'])['body_md'] == '其他入口的新正文'
    again = call('POST', '/notes/move', {'items': [{'id': note['_id'], 'revision': 2}], 'folder_id': folder['_id']}).json
    assert again['unchanged'] == [note['_id']] and not again['moved']
    invalid = call('POST', '/notes/move', {'items': [{'id': note['_id'], 'revision': 2}, {'id': 'invalid', 'revision': 1}], 'folder_id': None})
    assert invalid.status_code == 400 and store.get(note['_id'])['folder_id'] is not None


def test_folder_delete_unfiles_live_and_trashed_notes(env):
    call, _, _, _, _ = env
    folder = make_folder(call)
    live = add(call, folder_id=folder['_id'], tags=['黄金'])
    trashed = add(call, folder_id=folder['_id'], tags=['股票'])
    call('POST', '/notes/' + trashed['_id'] + '/trash', {'revision': 1})
    meta = call('GET', '/meta').json
    assert meta['folders'][0]['count'] == 1 and meta['folders'][0]['total'] == 2
    assert call('DELETE', '/folders/' + folder['_id'], {'revision': 1}).json['unfiled'] == 2
    for note in (live, trashed):
        doc = call('GET', '/notes/' + note['_id']).json
        assert doc['folder_id'] is None and doc['tags'] == note['tags'] and doc['body_md'] == note['body_md']
    assert call('GET', '/notes?folder=unfiled').json['total'] == 1
    assert call('GET', '/notes?view=trash&folder=unfiled').json['total'] == 1
    assert not call('GET', '/meta').json['folders']
    assert call('PATCH', '/notes/' + live['_id'], {'revision': 1, 'body_md': '过期覆盖'}).status_code == 409
    assert call('GET', '/notes?folder=' + folder['_id']).status_code == 404
    make_folder(call)  # A deleted folder's name can be reused.


def test_move_racing_with_folder_delete_leaves_no_dangling_assignment(env, monkeypatch):
    call, _, _, _, store = env
    folder = make_folder(call)
    note = add(call)
    reconcile = store.reconcile_folder
    deleted = []
    def deleting_reconcile(folder_id):
        if folder_id is not None and not deleted:
            deleted.append(True)
            store.delete_folder(folder['_id'], 1)
        reconcile(folder_id)
    monkeypatch.setattr(store, 'reconcile_folder', deleting_reconcile)
    result = call('POST', '/notes/move', {'items': [{'id': note['_id'], 'revision': 1}], 'folder_id': folder['_id']})
    assert result.status_code == 200
    doc = call('GET', '/notes/' + note['_id']).json
    assert doc['folder_id'] is None and doc['body_md'] == note['body_md']


def test_folder_cli_and_web_share_assignments(env, tmp_path):
    call, _, _, name, _ = env
    def cli(*args):
        result = subprocess.run([sys.executable, str(ROOT / 'cli.py'), *args], env={**os.environ, 'MONGO_DB': name}, capture_output=True, text=True, check=True)
        return json.loads(result.stdout)
    folder = cli('folder-add', 'CLI 复盘')
    note = add(call, tags=['黄金'])
    file = tmp_path / 'move.json'
    file.write_text(json.dumps({'items': [{'id': note['_id'], 'revision': 1}], 'folder_id': folder['_id']}))
    assert cli('move', '--file', str(file))['moved'][0]['_id'] == note['_id']
    assert cli('list', '--folder', folder['_id'], '--tag', '黄金')['total'] == 1
    assert call('GET', '/notes/' + note['_id']).json['folder_id'] == folder['_id']
    assert cli('folders')[0]['count'] == 1


def test_save_response_does_not_adopt_a_later_writers_revision(env, monkeypatch):
    call, _, _, _, store = env
    folder = make_folder(call)
    note = add(call, folder_id=folder['_id'])
    reconcile = store.reconcile_folder
    def later_writer(folder_id):
        store.notes.update_one({'_id': ObjectId(note['_id'])}, {'$set': {'body_md': '后来的并发正文'}, '$inc': {'revision': 1}})
        reconcile(folder_id)
    monkeypatch.setattr(store, 'reconcile_folder', later_writer)
    response = call('PATCH', '/notes/' + note['_id'], {'revision': 1, 'body_md': '本次保存正文'})
    assert response.status_code == 200 and response.json['revision'] == 2
    assert response.json['body_md'] == '本次保存正文'
    monkeypatch.setattr(store, 'reconcile_folder', reconcile)
    assert call('PATCH', '/notes/' + note['_id'], {'revision': 2, 'body_md': '不能盲目覆盖'}).status_code == 409
    assert store.get(note['_id'])['body_md'] == '后来的并发正文'
