"""Shared note service for the browser and skill CLI. No content history is kept."""
import os
import re
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from uuid import uuid4
from zoneinfo import ZoneInfo
from bson import ObjectId
from pymongo import MongoClient, ReturnDocument
from pymongo.errors import DuplicateKeyError

SHANGHAI = ZoneInfo('Asia/Shanghai')

class Invalid(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def now():
    return datetime.now(timezone.utc)


def today():
    return datetime.now(SHANGHAI).date().isoformat()


def serialize(value):
    if isinstance(value, ObjectId):
        return str(value)
    if isinstance(value, datetime):
        return value.replace(tzinfo=value.tzinfo or timezone.utc).isoformat()
    if isinstance(value, list):
        return [serialize(x) for x in value]
    if isinstance(value, dict):
        return {k: serialize(v) for k, v in value.items()}
    return value


def object_id(value):
    if not isinstance(value, str) or not ObjectId.is_valid(value):
        raise Invalid('笔记编号无效。')
    return ObjectId(value)


def text(value, label, limit=500):
    if not isinstance(value, str) or len(value) > limit:
        raise Invalid(f'{label}格式不正确或超过 {limit} 字。')
    return value.strip()


def date_value(value):
    try:
        if not isinstance(value, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
            raise ValueError()
        datetime.strptime(value, '%Y-%m-%d')
        return value
    except ValueError:
        raise Invalid('日期应为有效的 YYYY-MM-DD。')


class NoteStore:
    def __init__(self, database=None):
        self.db = database if database is not None else MongoClient(
            os.getenv('MONGO_URI', 'mongodb://localhost:27017'),
            serverSelectionTimeoutMS=3000, connectTimeoutMS=3000
        )[os.getenv('MONGO_DB', 'vocab')]
        self.notes = self.db.stock_notes
        self.assets = self.db.stock_note_assets
        self.folders = self.db.stock_note_folders

    def ensure_indexes(self):
        self.notes.create_index([('deleted_at', 1), ('pinned', -1), ('note_date', -1), ('created_at', -1)])
        self.notes.create_index('tags')
        self.notes.create_index('references')
        self.notes.create_index([('folder_id', 1), ('deleted_at', 1), ('note_date', -1)])
        self.assets.create_index('asset_id', unique=True)
        self.folders.create_index('name_key', unique=True, partialFilterExpression={'deleted_at': None})

    def get(self, note_id):
        doc = self.notes.find_one({'_id': object_id(note_id)})
        if not doc:
            raise Invalid('笔记已被永久删除或不存在。', 404)
        doc.setdefault('folder_id', None)
        return doc

    def get_folder(self, folder_id):
        doc = self.folders.find_one({'_id': object_id(folder_id), 'deleted_at': None})
        if not doc:
            raise Invalid('文件夹不存在或已删除，请刷新后选择。', 404)
        return doc

    def folder_value(self, value):
        if value is None:
            return None
        return self.get_folder(value)['_id']

    def save_folder(self, data, folder_id=None):
        if not isinstance(data, dict) or set(data) - {'name', 'revision'}:
            raise Invalid('文件夹只支持名称和 revision。')
        name = text(data.get('name'), '文件夹名称', 80)
        if not name or name in ('全部笔记', '未归档'):
            raise Invalid('请填写文件夹名称，不能使用“全部笔记”或“未归档”。')
        self.ensure_indexes()
        values = {'name': name, 'name_key': name.casefold(), 'updated_at': now()}
        try:
            if folder_id is None:
                doc = {**values, 'created_at': now(), 'deleted_at': None, 'revision': 1}
                self.folders.insert_one(doc)
                return doc
            doc = self.get_folder(folder_id)
            query = {**self.check_revision(doc, data.get('revision')), 'deleted_at': None}
            updated = self.folders.find_one_and_update(query, {'$set': values, '$inc': {'revision': 1}}, return_document=ReturnDocument.AFTER)
            if not updated:
                raise Invalid('文件夹已有新修改，请刷新后操作。', 409)
            return updated
        except DuplicateKeyError:
            raise Invalid('已有同名文件夹，请换一个名称。', 409)

    def delete_folder(self, folder_id, revision):
        doc = self.get_folder(folder_id)
        query = {**self.check_revision(doc, revision), 'deleted_at': None}
        # Keep a tombstone so concurrent writers can detect deletion and unfile.
        if not self.folders.update_one(query, {'$set': {'deleted_at': now()}, '$inc': {'revision': 1}}).modified_count:
            raise Invalid('文件夹已有新修改，请刷新后操作。', 409)
        result = self.notes.update_many({'folder_id': doc['_id']}, {'$set': {'folder_id': None, 'updated_at': now()}, '$inc': {'revision': 1}})
        return {'unfiled': result.modified_count}

    def reconcile_folder(self, folder_id):
        # Handles a move/create racing with deletion, including separate CLI processes.
        if folder_id is not None and not self.folders.find_one({'_id': folder_id, 'deleted_at': None}):
            self.notes.update_many({'folder_id': folder_id}, {'$set': {'folder_id': None, 'updated_at': now()}, '$inc': {'revision': 1}})

    def move_notes(self, data):
        if not isinstance(data, dict) or set(data) != {'items', 'folder_id'}:
            raise Invalid('请提供 items 和 folder_id。')
        items = data['items']
        if not isinstance(items, list) or not 1 <= len(items) <= 100:
            raise Invalid('每次请选择 1—100 篇笔记。')
        folder_id = self.folder_value(data['folder_id'])
        ids = set()
        for item in items:
            if not isinstance(item, dict) or set(item) != {'id', 'revision'} or type(item['revision']) is not int:
                raise Invalid('每篇笔记须包含 id 和读取时的 revision。')
            oid = object_id(item['id'])
            if oid in ids:
                raise Invalid('不能重复选择同一篇笔记。')
            ids.add(oid)
        moved, unchanged, conflicts = [], [], []
        for item in items:
            try:
                doc = self.get(item['id'])
                self.check_revision(doc, item['revision'])
                if doc['deleted_at']:
                    raise Invalid('笔记已在回收站，请先恢复。', 409)
                if doc['folder_id'] == folder_id:
                    unchanged.append(item['id'])
                    continue
                updated = self.update(item['id'], {'revision': item['revision'], 'folder_id': data['folder_id']})
                moved.append({k: updated[k] for k in ('_id', 'revision', 'folder_id', 'updated_at')})
            except Invalid as e:
                conflicts.append({'id': item['id'], 'error': str(e)})
        self.reconcile_folder(folder_id)
        destination_deleted = folder_id is not None and not self.folders.find_one({'_id': folder_id, 'deleted_at': None})
        if destination_deleted:
            # Earlier moves may have succeeded before another writer deleted the target.
            for item in moved:
                item['folder_id'] = None
        return {'moved': moved, 'unchanged': unchanged, 'conflicts': conflicts, 'destination_deleted': destination_deleted}

    def check_revision(self, doc, revision):
        if type(revision) is not int or revision != doc['revision']:
            raise Invalid('笔记已有新修改。你的草稿已保留，请选择重新读取或保存本地草稿。', 409)
        return {'_id': doc['_id'], 'revision': revision}

    def clean_trades(self, trades):
        if not isinstance(trades, list) or len(trades) > 200:
            raise Invalid('成交必须为数组，每篇最多 200 笔。')
        result, ids = [], set()
        fields = {'id', 'executed_at', 'name', 'symbol', 'side', 'position_effect', 'quantity', 'price', 'fees', 'currency', 'unit', 'memo'}
        for trade in trades:
            if not isinstance(trade, dict) or set(trade) - fields:
                raise Invalid('成交包含未知字段。')
            item = {k: text(trade.get(k, ''), '成交字段', 2000 if k == 'memo' else 100)
                    for k in fields - {'quantity', 'price', 'fees'}}
            item['id'] = item['id'] or uuid4().hex
            if item['id'] in ids:
                raise Invalid('成交编号重复。')
            ids.add(item['id'])
            if not item['name'] and not item['symbol']:
                raise Invalid('成交至少需要标的名称或代码。')
            if item['side'] not in ('buy', 'sell'):
                raise Invalid('请选择成交方向。')
            if item['position_effect'] not in ('', 'open', 'close'):
                raise Invalid('开平仓选项无效。')
            if item['executed_at']:
                try:
                    dt = datetime.fromisoformat(item['executed_at'])
                    if dt.tzinfo is None:
                        dt = dt.replace(tzinfo=SHANGHAI)
                    item['executed_at'] = dt.isoformat()
                except ValueError:
                    raise Invalid('成交时间格式无效。')
            for key in ('quantity', 'price', 'fees'):
                value = trade.get(key)
                if value is None or value == '':
                    item[key] = None
                    continue
                try:
                    if isinstance(value, bool):
                        raise InvalidOperation()
                    number = Decimal(str(value))
                    if not number.is_finite() or number < 0 or (key == 'quantity' and number == 0):
                        raise InvalidOperation()
                    if len(str(value)) > 40 or abs(number.adjusted()) > 20:
                        raise InvalidOperation()
                    item[key] = format(number, 'f')
                except (InvalidOperation, ValueError):
                    raise Invalid('数量须为正数；价格和费用须为非负数，未知时留空。')
            item['currency'] = item['currency'] or 'CNY'
            result.append(item)
        return result

    def clean(self, data, old=None):
        if not isinstance(data, dict):
            raise Invalid('请提交 JSON 对象。')
        fields = {'title', 'body_md', 'note_date', 'tags', 'pinned', 'trades', 'references', 'folder_id'}
        if set(data) - fields - {'revision', 'client_id'}:
            raise Invalid('包含不支持的字段。')
        cleaned = {}
        for key, value in data.items():
            if key in ('revision', 'client_id'):
                continue
            if key in ('title', 'body_md'):
                cleaned[key] = text(value, '标题' if key == 'title' else '正文', 300 if key == 'title' else 500000)
            elif key == 'note_date':
                cleaned[key] = date_value(value)
            elif key == 'folder_id':
                # Saving an otherwise unchanged note need not revalidate its folder.
                if old and value == serialize(old.get('folder_id')):
                    cleaned[key] = old.get('folder_id')
                else:
                    cleaned[key] = self.folder_value(value)
            elif key == 'pinned':
                if type(value) is not bool:
                    raise Invalid('置顶须为布尔值。')
                cleaned[key] = value
            elif key == 'tags':
                if not isinstance(value, list) or len(value) > 40:
                    raise Invalid('每篇最多 40 个标签。')
                cleaned[key] = list(dict.fromkeys(t for t in (text(t, '标签', 40).lstrip('#') for t in value) if t))
            elif key == 'trades':
                cleaned[key] = self.clean_trades(value)
            elif key == 'references':
                if not isinstance(value, list) or len(value) > 100:
                    raise Invalid('每篇最多关联 100 篇笔记。')
                refs = list(dict.fromkeys(object_id(x) for x in value))
                if old and old['_id'] in refs:
                    raise Invalid('笔记不能引用自己。')
                existing = set((old or {}).get('references', []))
                added = set(refs) - existing
                if added and self.notes.count_documents({'_id': {'$in': list(added)}, 'deleted_at': None}) != len(added):
                    raise Invalid('新关联的笔记不存在或已进入回收站。')
                cleaned[key] = refs
        return cleaned

    def create(self, data):
        if not isinstance(data, dict):
            raise Invalid('请提交 JSON 对象。')
        note_id = object_id(data['client_id']) if data.get('client_id') else ObjectId()
        existing = self.notes.find_one({'_id': note_id})
        cleaned = self.clean(data)
        if note_id in cleaned.get('references', []):
            raise Invalid('笔记不能引用自己。')
        if existing:
            # Client generated IDs make uncertain create retries idempotent; never overwrite.
            return self.get(str(note_id))
        self.ensure_indexes()
        stamp = now()
        doc = dict(_id=note_id, title='', body_md='', note_date=today(), tags=[], pinned=False,
                   trades=[], references=[], folder_id=None, deleted_at=None, created_at=stamp, updated_at=stamp, revision=1)
        doc.update(cleaned)
        self.notes.insert_one(doc)
        self.reconcile_folder(doc['folder_id'])
        return self.get(str(note_id))

    def update(self, note_id, data):
        doc = self.get(note_id)
        if doc['deleted_at']:
            raise Invalid('请先恢复笔记再编辑。', 409)
        query = self.check_revision(doc, data.get('revision'))
        cleaned = self.clean(data, doc)
        cleaned['updated_at'] = now()
        updated = self.notes.find_one_and_update(query, {'$set': cleaned, '$inc': {'revision': 1}}, return_document=ReturnDocument.AFTER)
        if not updated:
            raise Invalid('笔记已有新修改，你的草稿已保留。', 409)
        self.reconcile_folder(updated.get('folder_id'))
        updated.setdefault('folder_id', None)
        if updated['folder_id'] is not None and not self.folders.find_one({'_id': updated['folder_id'], 'deleted_at': None}):
            updated['folder_id'] = None
        # Return this write's revision, never a later writer's revision. A concurrent
        # folder deletion can bump it again; the next stale write must then conflict.
        return updated

    def trash(self, note_id, revision, restore=False):
        doc = self.get(note_id)
        query = self.check_revision(doc, revision)
        updated = self.notes.find_one_and_update(query, {'$set': {'deleted_at': None if restore else now(), 'updated_at': now()}, '$inc': {'revision': 1}}, return_document=ReturnDocument.AFTER)
        if not updated:
            raise Invalid('笔记已有新修改，请刷新后操作。', 409)
        return updated

    def purge(self, note_id, revision):
        doc = self.get(note_id)
        if not doc['deleted_at']:
            raise Invalid('只能永久删除回收站中的笔记。', 409)
        if not self.notes.delete_one(self.check_revision(doc, revision)).deleted_count:
            raise Invalid('笔记已改变，请刷新后操作。', 409)

    def related(self, doc):
        lookup = {d['_id']: d for d in self.notes.find({'_id': {'$in': doc.get('references', [])}}, {'title': 1, 'note_date': 1, 'deleted_at': 1})}
        outgoing = [lookup.get(i, {'_id': i, 'title': '已删除的笔记', 'missing': True}) for i in doc.get('references', [])]
        incoming = list(self.notes.find({'references': doc['_id'], 'deleted_at': None}, {'title': 1, 'note_date': 1, 'deleted_at': 1}).sort('note_date', -1))
        return {'outgoing': outgoing, 'incoming': incoming}

    def scope(self, folder='', view='all'):
        if view not in ('all', 'pinned', 'trades', 'trash'):
            raise Invalid('筛选无效。')
        query = {'deleted_at': {'$ne': None} if view == 'trash' else None}
        if view == 'pinned':
            query['pinned'] = True
        if view == 'trades':
            query['trades.0'] = {'$exists': True}
        if folder:
            query['folder_id'] = None if folder == 'unfiled' else self.get_folder(folder)['_id']
        return query

    def listing(self, q='', tag='', view='all', date_from='', date_to='', page=1, limit=30, folder=''):
        query = self.scope(folder, view)
        if tag:
            query['tags'] = text(tag, '标签', 40)
        if date_from or date_to:
            query['note_date'] = {}
            if date_from:
                query['note_date']['$gte'] = date_value(date_from)
            if date_to:
                query['note_date']['$lte'] = date_value(date_to)
        if q:
            regex = {'$regex': re.escape(text(q, '搜索词', 200)), '$options': 'i'}
            query['$or'] = [{k: regex} for k in ('title', 'body_md', 'tags', 'trades.name', 'trades.symbol')]
        try:
            page, limit = max(1, int(page)), max(1, min(100, int(limit)))
        except (TypeError, ValueError):
            raise Invalid('分页参数无效。')
        docs = list(self.notes.find(query).sort([('pinned', -1), ('note_date', -1), ('created_at', -1), ('_id', -1)]).skip((page - 1) * limit).limit(limit))
        for d in docs:
            d.setdefault('folder_id', None)
            plain = re.sub(r'!\[[^\]]*\]\([^)]*\)', ' [图片] ', d['body_md'])
            plain = re.sub(r'\[([^\]]+)\]\([^)]*\)', r'\1', plain)
            plain = re.sub(r'[`#*>_]', '', plain)
            plain = ' '.join(plain.split())
            match_at = plain.casefold().find(q.strip().casefold()) if q and q.strip() else -1
            start = max(0, match_at - 70) if match_at >= 0 else 0
            d['excerpt'] = ('…' if start else '') + plain[start:start + 260]
            if start + 260 < len(plain):
                d['excerpt'] += '…'
            d['body_match'] = match_at >= 0
            d['has_images'] = bool(re.search(r'!\[', d['body_md']))
            d.pop('body_md')
        return {'items': docs, 'total': self.notes.count_documents(query), 'page': page, 'limit': limit}

    def meta(self, folder='', view='all'):
        live = {'deleted_at': None}
        scoped = self.scope(folder, view)
        counts = {d['_id']: d['count'] for d in self.notes.aggregate([{'$match': scoped}, {'$unwind': '$tags'}, {'$group': {'_id': '$tags', 'count': {'$sum': 1}}}])}
        tags = sorted([{'_id': tag, 'count': counts.get(tag, 0)} for tag in self.notes.distinct('tags', self.scope(view=view))], key=lambda t: (-t['count'], t['_id']))
        folders = list(self.folders.find({'deleted_at': None}).sort([('created_at', 1), ('_id', 1)]))
        by_folder = {d['_id']: d['count'] for d in self.notes.aggregate([{'$match': self.scope(view=view)}, {'$group': {'_id': '$folder_id', 'count': {'$sum': 1}}}])}
        for f in folders:
            f['count'] = by_folder.get(f['_id'], 0)
            f['total'] = self.notes.count_documents({'folder_id': f['_id']})
        return {'all': self.notes.count_documents(live), 'pinned': self.notes.count_documents({**live, 'pinned': True}),
                'trades': self.notes.count_documents({**live, 'trades.0': {'$exists': True}}),
                'trash': self.notes.count_documents({'deleted_at': {'$ne': None}}), 'tags': tags,
                'folders': folders, 'unfiled': by_folder.get(None, 0)}
