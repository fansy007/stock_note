"""JSON CLI used by stock-note; shares all domain rules with the web app."""
import argparse
import json
import os
import sys
from pathlib import Path
from pymongo.errors import PyMongoError
from store import NoteStore, Invalid, serialize
from assets import save_image

ROOT = Path(__file__).resolve().parent


def read_json(path):
    raw = sys.stdin.read() if path == '-' else Path(path).read_text()
    return json.loads(raw)


def main():
    parser = argparse.ArgumentParser(description='投资笔记 CLI，所有输出为 JSON。')
    sub = parser.add_subparsers(dest='command', required=True)
    p = sub.add_parser('add'); p.add_argument('--file', required=True, help='JSON 文件，- 为 stdin')
    p = sub.add_parser('get'); p.add_argument('id')
    p = sub.add_parser('list')
    for key in ('q', 'tag', 'view', 'date-from', 'date-to', 'folder'):
        p.add_argument('--' + key, default='all' if key == 'view' else '')
    p.add_argument('--page', type=int, default=1); p.add_argument('--limit', type=int, default=30)
    p = sub.add_parser('update'); p.add_argument('id'); p.add_argument('--file', required=True); p.add_argument('--revision', type=int, required=True)
    p = sub.add_parser('review'); p.add_argument('id'); p.add_argument('--file', required=True, help='新笔记 JSON；自动引用原笔记')
    p = sub.add_parser('trade'); p.add_argument('id'); p.add_argument('--file', required=True); p.add_argument('--revision', type=int, required=True)
    p = sub.add_parser('link'); p.add_argument('id'); p.add_argument('reference_ids', nargs='+'); p.add_argument('--revision', type=int, required=True)
    for cmd in ('trash', 'restore', 'purge'):
        p = sub.add_parser(cmd); p.add_argument('id'); p.add_argument('--revision', type=int, required=True)
    p = sub.add_parser('upload'); p.add_argument('path')
    sub.add_parser('folders')
    p = sub.add_parser('folder-add'); p.add_argument('name')
    p = sub.add_parser('folder-rename'); p.add_argument('id'); p.add_argument('name'); p.add_argument('--revision', type=int, required=True)
    p = sub.add_parser('folder-delete'); p.add_argument('id'); p.add_argument('--revision', type=int, required=True)
    p = sub.add_parser('move'); p.add_argument('--file', required=True, help='JSON: items=[{id,revision}], folder_id=ID 或 null')
    args = parser.parse_args()
    store = NoteStore()
    try:
        if args.command == 'add':
            result = store.create(read_json(args.file))
        elif args.command == 'get':
            doc = store.get(args.id); result = {**doc, 'related': store.related(doc)}
        elif args.command == 'list':
            result = store.listing(q=args.q, tag=args.tag, view=args.view, date_from=args.date_from, date_to=args.date_to, page=args.page, limit=args.limit, folder=args.folder)
        elif args.command == 'folders':
            result = store.meta()['folders']
        elif args.command in ('folder-add', 'folder-rename'):
            data = {'name': args.name}
            if args.command == 'folder-rename':
                data['revision'] = args.revision
            result = store.save_folder(data, args.id if args.command == 'folder-rename' else None)
        elif args.command == 'folder-delete':
            result = store.delete_folder(args.id, args.revision)
        elif args.command == 'move':
            result = store.move_notes(read_json(args.file))
        elif args.command == 'update':
            result = store.update(args.id, {**read_json(args.file), 'revision': args.revision})
        elif args.command == 'review':
            store.get(args.id)
            data = read_json(args.file)
            data['references'] = list(dict.fromkeys([args.id, *data.get('references', [])]))
            result = store.create(data)
        elif args.command in ('trade', 'link'):
            doc = store.get(args.id)
            data = {'revision': args.revision}
            if args.command == 'trade':
                data['trades'] = [*doc['trades'], read_json(args.file)]
            else:
                data['references'] = list(dict.fromkeys([str(x) for x in doc['references']] + args.reference_ids))
            result = store.update(args.id, data)
        elif args.command in ('trash', 'restore'):
            result = store.trash(args.id, args.revision, restore=args.command == 'restore')
        elif args.command == 'purge':
            store.purge(args.id, args.revision); result = {'deleted': args.id}
        else:
            path = Path(args.path)
            result = save_image(store, os.getenv('STOCK_NOTE_UPLOADS', ROOT / 'uploads'), path.read_bytes(), path.name)
        print(json.dumps(serialize(result), ensure_ascii=False, indent=2))
    except (Invalid, PyMongoError, OSError, ValueError) as e:
        print(json.dumps({'error': str(e)}, ensure_ascii=False), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
