"""Start an isolated server/database and run the complete real-Chrome workflow."""
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path
from uuid import uuid4
from PIL import Image, ImageDraw
from pymongo import MongoClient

ROOT = Path(__file__).resolve().parents[1]
with socket.socket() as sock:
    sock.bind(('127.0.0.1', 0))
    port = sock.getsockname()[1]
name = 'stock_note_browser_test_' + uuid4().hex
with tempfile.TemporaryDirectory(prefix='stock-note-browser-') as temp:
    temp = Path(temp)
    image = temp / 'image.png'
    canvas = Image.new('RGB', (640, 240), '#eaf0e8')
    draw = ImageDraw.Draw(canvas)
    draw.line([(30,185),(110,160),(190,170),(280,120),(360,130),(440,70),(530,90),(610,40)],fill='#285648',width=4)
    draw.text((30,25),'UI TEST IMAGE - NOT MARKET DATA',fill='#285648')
    canvas.save(image)
    env = {**os.environ, 'PORT': str(port), 'MONGO_DB':name, 'STOCK_NOTE_UPLOADS':str(temp/'uploads'),
           'NOTE_TEST_URL':f'http://127.0.0.1:{port}', 'NOTE_TEST_IMAGE':str(image)}
    with (temp/'server.log').open('w') as log:
        server = subprocess.Popen([sys.executable, 'app.py'], cwd=ROOT, env=env, stdout=log, stderr=log)
        try:
            for _ in range(100):
                if server.poll() is not None:
                    raise RuntimeError('Test server did not start')
                try:
                    urllib.request.urlopen(env['NOTE_TEST_URL']+'/api/health',timeout=1)
                    break
                except Exception:
                    time.sleep(.1)
            else:
                raise RuntimeError('Test server did not become ready')
            subprocess.run(['node','tests/browser.cjs'],cwd=ROOT,env=env,check=True)
        finally:
            server.terminate()
            try:
                server.wait(timeout=5)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait()
            MongoClient(os.getenv('MONGO_URI','mongodb://localhost:27017')).drop_database(name)
