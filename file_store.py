"""Directory catalog in MongoDB and streamed file contents on local disk."""
import codecs
import fcntl
import os
import re
import shutil
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from store import Invalid, now, object_id, text

MAX_FILE_BYTES = 10 * 1024**3
PREVIEW_BYTES = 2 * 1024**2
CHUNK_BYTES = 1024**2
MAX_DIRECTORY_FILES = 1000
FILE_ID = re.compile(r'[a-f0-9]{32}')
TEXT_EXTENSIONS = {'.txt', '.md', '.markdown', '.csv', '.tsv', '.log', '.json', '.xml',
                   '.yaml', '.yml', '.html', '.htm', '.ini', '.conf', '.sql', '.srt'}


def read_text(path, name):
    with path.open('rb') as source:
        data = source.read(PREVIEW_BYTES + 1)
    if data.startswith(b'%PDF-'):
        return None
    truncated = len(data) > PREVIEW_BYTES
    data = data[:PREVIEW_BYTES]
    encodings = ['utf-8-sig']
    if Path(name).suffix.lower() in TEXT_EXTENSIONS:
        encodings.append('gb18030')
    for encoding in encodings:
        try:
            value = codecs.getincrementaldecoder(encoding)().decode(data, final=not truncated)
        except UnicodeDecodeError:
            continue
        if not re.search(r'[\x00-\x08\x0b\x0e-\x1f\x7f-\x9f]', value):
            return {'text': value, 'truncated': truncated}
    return None


def public_file(entry):
    return {**{key: entry[key] for key in ('id', 'name', 'size', 'created_at', 'previewable')},
            'deleting': entry['state'] == 'deleting'}


class FileStore:
    def __init__(self, database, directory):
        self.folders = database.stock_note_file_folders
        self.directory = Path(directory)

    def describe(self, folder):
        visible = [public_file(entry) for entry in reversed(folder['files']) if entry['state'] != 'uploading']
        return {**{key: folder[key] for key in ('_id', 'name', 'revision')}, 'files': visible}

    def listing(self):
        self.recover_if_needed()
        return [{'_id': folder['_id'], 'name': folder['name'],
                 'count': sum(entry['state'] != 'uploading' for entry in folder['files'])}
                for folder in self.folders.find({}, {'name': 1, 'files.state': 1}).sort('name_key')]

    def recover_if_needed(self):
        if self.folders.find_one({'files.state': 'uploading'}, {'_id': 1}):
            with self.upload_lock(required=False) as acquired:
                if acquired:
                    self.recover_uploads()

    def get(self, folder_id):
        folder = self.folders.find_one({'_id': object_id(folder_id)})
        if not folder:
            raise Invalid('文件目录不存在。', 404)
        return folder

    def save_folder(self, data, folder_id=None):
        name = text(data.get('name'), '目录名称', 80)
        if not name:
            raise Invalid('请填写目录名称。')
        values = {'name': name, 'name_key': name.casefold()}
        try:
            if folder_id is None:
                self.folders.create_index('name_key', unique=True)
                folder = {**values, 'files': [], 'revision': 1}
                self.folders.insert_one(folder)
                return self.describe(folder)
            query = self.folder_revision(folder_id, data.get('revision'))
            updated = self.folders.find_one_and_update(query, {'$set': values, '$inc': {'revision': 1}},
                                                       return_document=ReturnDocument.AFTER)
            if updated:
                return self.describe(updated)
        except DuplicateKeyError:
            raise Invalid('已有同名文件目录。', 409)
        raise Invalid('目录已有新修改，请刷新后重试。', 409)

    def folder_revision(self, folder_id, revision):
        folder = self.get(folder_id)
        if type(revision) is not int or folder['revision'] != revision:
            raise Invalid('目录已有新修改，请刷新后重试。', 409)
        return {'_id': folder['_id'], 'revision': revision}

    def delete_folder(self, folder_id, revision):
        query = self.folder_revision(folder_id, revision)
        if not self.folders.delete_one({**query, 'files': []}).deleted_count:
            raise Invalid('请先清空目录，或等待正在进行的上传完成后刷新。', 409)

    @contextmanager
    def upload_lock(self, required=True):
        self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        # The web queue uploads one file at a time. This also protects the disk-space
        # check and interrupted-upload recovery across tabs and server processes.
        with (self.directory / '.upload.lock').open('ab') as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                if required:
                    raise Invalid('有另一个文件正在上传，请稍后重试。', 409)
                yield False
            else:
                yield True

    def file_path(self, entry):
        return self.directory / entry['storage_name']

    def partial_path(self, entry):
        return self.directory / ('.' + entry['storage_name'] + '.part')

    def entry_query(self, folder_id, entry):
        return {'_id': folder_id, 'files': {'$elemMatch': {
            'id': entry['id'], 'storage_name': entry['storage_name'], 'state': entry['state'],
        }}}

    def discard_entry(self, folder_id, entry):
        self.folders.update_one(self.entry_query(folder_id, entry),
                                {'$pull': {'files': {'storage_name': entry['storage_name']}}})

    def finish_upload(self, folder_id, entry):
        previewable = read_text(self.file_path(entry), entry['name']) is not None
        stamp = now()
        self.folders.update_one(self.entry_query(folder_id, entry), {'$set': {
            'files.$.state': 'ready', 'files.$.previewable': previewable, 'files.$.created_at': stamp,
        }})
        return public_file({**entry, 'state': 'ready', 'previewable': previewable, 'created_at': stamp})

    def recover_uploads(self):
        # The upload lock proves that every still-pending transfer belongs to a dead
        # or failed request. A published disk file can be registered without a resend.
        for folder in self.folders.find({'files.state': 'uploading'}):
            for entry in folder['files']:
                if entry['state'] != 'uploading':
                    continue
                path = self.file_path(entry)
                self.partial_path(entry).unlink(missing_ok=True)
                if path.is_file() and path.stat().st_size == entry['size']:
                    self.finish_upload(folder['_id'], entry)
                else:
                    path.unlink(missing_ok=True)
                    self.discard_entry(folder['_id'], entry)

    def upload(self, folder_id, file_id, name, size, source, limit):
        if not FILE_ID.fullmatch(file_id):
            raise Invalid('上传编号无效。')
        if not name or len(name) > 255 or name in {'.', '..'} or re.search(r'[/\x00-\x1f\x7f]', name):
            raise Invalid('文件名无效或超过 255 字。')
        if size is None:
            raise Invalid('上传必须提供文件大小。', 411)
        if size > limit:
            raise Invalid('文件超过单文件上传上限。', 413)

        with self.upload_lock():
            self.recover_uploads()
            folder = self.get(folder_id)
            existing = next((entry for entry in folder['files'] if entry['id'] == file_id), None)
            if existing:
                if existing['state'] != 'ready' or (existing['name'], existing['size']) != (name, size):
                    raise Invalid('这个上传编号已被使用。', 409)
                return public_file(existing), False
            if len(folder['files']) >= MAX_DIRECTORY_FILES:
                raise Invalid('此目录已达到 1,000 个文件的上限。', 409)
            if size > shutil.disk_usage(self.directory).free:
                raise Invalid('磁盘剩余空间不足。', 507)

            entry = {'id': file_id, 'storage_name': uuid4().hex, 'name': name,
                     'size': size, 'state': 'uploading', 'created_at': now(), 'previewable': False}
            committed = self.folders.update_one({'_id': folder['_id']}, {'$push': {'files': entry}})
            if not committed.modified_count:
                raise Invalid('文件目录已被删除，请刷新后重试。', 409)

            partial = self.partial_path(entry)
            try:
                with partial.open('xb') as target:
                    received = 0
                    while received < size:
                        chunk = source.read(min(CHUNK_BYTES, size - received))
                        if not chunk:
                            break
                        received += len(chunk)
                        if received > limit:
                            raise Invalid('文件超过单文件上传上限。', 413)
                        if received > size:
                            raise Invalid('上传内容超出声明的文件大小。')
                        target.write(chunk)
                    if received != size:
                        raise Invalid('文件上传中断，请重试。')
                    target.flush()
                    os.fsync(target.fileno())
                partial.replace(self.file_path(entry))
            except Exception:
                partial.unlink(missing_ok=True)
                self.discard_entry(folder['_id'], entry)
                raise
            # A database error after rename leaves the entry staged for recovery.
            return self.finish_upload(folder['_id'], entry), True

    def get_file(self, folder_id, file_id, missing_ok=False):
        if not FILE_ID.fullmatch(file_id):
            raise Invalid('文件不存在。', 404)
        folder = self.get(folder_id)
        entry = next((entry for entry in folder['files'] if entry['id'] == file_id), None)
        if entry is None and not missing_ok:
            raise Invalid('文件不存在。', 404)
        return folder['_id'], entry

    def reading(self, folder_id, file_id):
        _, entry = self.get_file(folder_id, file_id)
        if entry['state'] != 'ready':
            raise Invalid('文件不存在或暂不可用。', 404)
        return entry, self.file_path(entry)

    def delete_file(self, folder_id, file_id):
        folder, entry = self.get_file(folder_id, file_id, missing_ok=True)
        if entry is None:
            return
        if entry['state'] == 'uploading':
            raise Invalid('文件仍在上传中。', 409)
        if entry['state'] == 'ready':
            self.folders.update_one(self.entry_query(folder, entry), {'$set': {'files.$.state': 'deleting'}})
            entry['state'] = 'deleting'
        self.file_path(entry).unlink(missing_ok=True)
        self.discard_entry(folder, entry)
