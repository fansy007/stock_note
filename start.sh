#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
NOTE_PYTHON="${STOCK_NOTE_PYTHON:-/Users/hg26502/anaconda3/bin/python}"
if ! "$NOTE_PYTHON" -c 'import flask, pymongo, PIL' >/dev/null 2>&1; then
  "$NOTE_PYTHON" -m pip install -r requirements.txt
fi
export PORT="${PORT:-8878}"
printf 'Stock Note → http://127.0.0.1:%s\n' "$PORT"
exec "$NOTE_PYTHON" app.py
