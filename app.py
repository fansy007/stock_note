"""Stock Note — local Flask application."""
import errno
import os
import re
from pathlib import Path
from urllib.parse import unquote, urlparse
from flask import Blueprint, Flask, Request, current_app, jsonify, request, send_from_directory
from pymongo.errors import PyMongoError, DuplicateKeyError
from werkzeug.exceptions import HTTPException
from store import NoteStore, Invalid, serialize
from assets import save_image, MAX_IMAGE_BYTES
from file_store import FileStore, MAX_FILE_BYTES, read_text

ROOT = Path(__file__).resolve().parent


class StockNoteRequest(Request):
    @property
    def max_content_length(self):
        if self.endpoint == 'file_folders.upload_file':
            return current_app.config['STOCK_NOTE_MAX_FILE_BYTES']
        return super().max_content_length


def create_app(database=None, uploads=None):
    app = Flask(__name__, static_folder=str(ROOT / 'static'))
    app.request_class = StockNoteRequest
    app.config['MAX_CONTENT_LENGTH'] = MAX_IMAGE_BYTES + 1024 * 1024
    app.config['STOCK_NOTE_MAX_FILE_BYTES'] = int(os.getenv('STOCK_NOTE_MAX_FILE_BYTES', MAX_FILE_BYTES))
    app.config['UPLOADS'] = Path(uploads or os.getenv('STOCK_NOTE_UPLOADS', ROOT / 'uploads'))
    allowed_hosts = {'localhost', '127.0.0.1', '::1'}
    allowed_hosts.update(host.strip().lower() for host in os.getenv('STOCK_NOTE_ALLOWED_HOSTS', '').split(',') if host.strip())
    store = NoteStore(database)
    app.config['NOTE_STORE'] = store
    files = FileStore(store.db, app.config['UPLOADS'] / 'files')
    file_api = Blueprint('file_folders', __name__, url_prefix='/api/file-folders')

    @app.before_request
    def guard_request():
        if urlparse(request.host_url).hostname not in allowed_hosts:
            raise Invalid('此主机名未配置为笔记服务入口。', 403)
        if request.method in ('POST', 'PUT', 'PATCH', 'DELETE'):
            origin = request.headers.get('Origin')
            if request.headers.get('X-Stock-Note') != '1' or (origin and urlparse(origin).netloc != request.host):
                raise Invalid('请从本机笔记应用提交。', 403)

    @app.after_request
    def headers(response):
        response.headers['X-Content-Type-Options'] = 'nosniff'
        response.headers['Referrer-Policy'] = 'same-origin'
        response.headers['Content-Security-Policy'] = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
        if not request.path.startswith('/static/'):
            response.headers['Cache-Control'] = 'no-store'
        return response

    @app.errorhandler(Invalid)
    def invalid(e):
        return jsonify(error=str(e)), e.status

    @app.errorhandler(DuplicateKeyError)
    def duplicate(e):
        return jsonify(error='记录已存在，请重新读取。'), 409

    @app.errorhandler(PyMongoError)
    def unavailable(e):
        app.logger.error('Mongo error: %s', type(e).__name__)
        return jsonify(error='数据库暂时无法连接，草稿仍保留在此浏览器。请启动 MongoDB 后重试。'), 503

    @app.errorhandler(HTTPException)
    def http_error(e):
        return jsonify(error='图片或请求过大（图片上限 12 MB）。' if e.code == 413 else '请求无效或资源不存在。'), e.code

    def body():
        result = request.get_json(silent=True)
        if not isinstance(result, dict):
            raise Invalid('请提交 JSON 对象。')
        return result

    @app.get('/')
    def index():
        return send_from_directory(ROOT / 'static', 'index.html')

    @app.get('/api/health')
    def health():
        store.db.command('ping')
        return jsonify(ok=True, app='stock-note')

    @app.get('/api/meta')
    def meta():
        return jsonify(serialize(store.meta(folder=request.args.get('folder', ''), view=request.args.get('view', 'all'))))

    @app.post('/api/folders')
    def create_folder():
        return jsonify(serialize(store.save_folder(body()))), 201

    @app.patch('/api/folders/<folder_id>')
    def rename_folder(folder_id):
        return jsonify(serialize(store.save_folder(body(), folder_id)))

    @app.delete('/api/folders/<folder_id>')
    def delete_folder(folder_id):
        return jsonify(store.delete_folder(folder_id, body().get('revision')))

    @app.post('/api/notes/move')
    def move_notes():
        return jsonify(serialize(store.move_notes(body())))

    @app.get('/api/notes')
    def listing():
        return jsonify(serialize(store.listing(**{k: request.args[k] for k in ('q', 'tag', 'view', 'date_from', 'date_to', 'page', 'limit', 'folder') if k in request.args})))

    @app.post('/api/notes')
    def create():
        return jsonify(serialize(store.create(body()))), 201

    @app.get('/api/notes/<note_id>')
    def get(note_id):
        doc = store.get(note_id)
        return jsonify(serialize({**doc, 'related': store.related(doc)}))

    @app.patch('/api/notes/<note_id>')
    def update(note_id):
        return jsonify(serialize(store.update(note_id, body())))

    @app.post('/api/notes/<note_id>/trash')
    def trash(note_id):
        return jsonify(serialize(store.trash(note_id, body().get('revision'))))

    @app.post('/api/notes/<note_id>/restore')
    def restore(note_id):
        return jsonify(serialize(store.trash(note_id, body().get('revision'), restore=True)))

    @app.delete('/api/notes/<note_id>')
    def purge(note_id):
        store.purge(note_id, body().get('revision'))
        return '', 204

    @app.post('/api/assets')
    def upload():
        file = request.files.get('image')
        if not file:
            raise Invalid('请选择图片。')
        return jsonify(save_image(store, app.config['UPLOADS'], file.read(MAX_IMAGE_BYTES + 1), file.filename)), 201

    @app.get('/api/assets/<asset_id>')
    def asset(asset_id):
        if not re.fullmatch('[a-f0-9]{32}', asset_id):
            raise Invalid('图片不存在。', 404)
        doc = store.assets.find_one({'asset_id': asset_id})
        if not doc:
            raise Invalid('图片不存在。', 404)
        return send_from_directory(app.config['UPLOADS'], doc['filename'], mimetype=doc['mime'])

    @file_api.errorhandler(OSError)
    def file_io_error(error):
        if isinstance(error, FileNotFoundError):
            return jsonify(error='文件不存在或已被删除。'), 404
        if error.errno in {errno.ENOSPC, errno.EDQUOT}:
            return jsonify(error='磁盘剩余空间不足。'), 507
        app.logger.error('File directory I/O error: %s', type(error).__name__)
        return jsonify(error='文件读写失败，请重试。'), 503

    @file_api.errorhandler(HTTPException)
    def file_http_error(error):
        messages = {400: '请求无效或上传已中断。', 404: '文件不存在或已被删除。',
                    413: '文件超过单文件上传上限。'}
        return jsonify(error=messages.get(error.code, '文件请求未完成。')), error.code

    @file_api.get('')
    def file_folders():
        return jsonify(items=serialize(files.listing()), max_file_bytes=app.config['STOCK_NOTE_MAX_FILE_BYTES'])

    @file_api.post('')
    def create_file_folder():
        return jsonify(serialize(files.save_folder(body()))), 201

    @file_api.get('/<folder_id>')
    def file_folder(folder_id):
        files.recover_if_needed()
        return jsonify(serialize(files.describe(files.get(folder_id))))

    @file_api.patch('/<folder_id>')
    def rename_file_folder(folder_id):
        return jsonify(serialize(files.save_folder(body(), folder_id)))

    @file_api.delete('/<folder_id>')
    def delete_file_folder(folder_id):
        files.delete_folder(folder_id, body().get('revision'))
        return '', 204

    @file_api.put('/<folder_id>/files/<file_id>')
    def upload_file(folder_id, file_id):
        if request.mimetype != 'application/octet-stream':
            raise Invalid('请直接上传原文件。', 415)
        try:
            name = unquote(request.headers.get('X-Stock-Note-Filename', ''), errors='strict')
        except UnicodeError:
            raise Invalid('文件名编码无效。') from None
        entry, created = files.upload(folder_id, file_id, name, request.content_length,
                                      request.stream, app.config['STOCK_NOTE_MAX_FILE_BYTES'])
        return jsonify(serialize(entry)), 201 if created else 200

    @file_api.get('/<folder_id>/files/<file_id>/download')
    def download_file(folder_id, file_id):
        entry, path = files.reading(folder_id, file_id)
        return send_from_directory(path.parent, path.name, as_attachment=True,
                                   download_name=entry['name'], mimetype='application/octet-stream')

    @file_api.get('/<folder_id>/files/<file_id>/preview')
    def preview_file(folder_id, file_id):
        entry, path = files.reading(folder_id, file_id)
        preview = read_text(path, entry['name']) if entry['previewable'] else None
        if preview is None:
            raise Invalid('这个文件可下载，暂不支持在线预览。', 415)
        return jsonify(preview)

    @file_api.delete('/<folder_id>/files/<file_id>')
    def delete_file(folder_id, file_id):
        files.delete_file(folder_id, file_id)
        return '', 204

    app.register_blueprint(file_api)
    return app


if __name__ == '__main__':
    create_app().run(host='127.0.0.1', port=int(os.getenv('PORT', '8878')), debug=False)
