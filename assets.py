"""Local image storage; image files are shared and are never deleted with notes."""
from io import BytesIO
from pathlib import Path
from uuid import uuid4
import warnings
from PIL import Image, UnidentifiedImageError
from store import Invalid, now

MAX_IMAGE_BYTES = 12 * 1024 * 1024
FORMATS = {'PNG': ('png', 'image/png'), 'JPEG': ('jpg', 'image/jpeg'), 'WEBP': ('webp', 'image/webp'), 'GIF': ('gif', 'image/gif')}


def save_image(store, directory, content, filename):
    if not content or len(content) > MAX_IMAGE_BYTES:
        raise Invalid('图片不能为空，且不能超过 12 MB。')
    try:
        with warnings.catch_warnings():
            warnings.simplefilter('error', Image.DecompressionBombWarning)
            with Image.open(BytesIO(content)) as img:
                fmt, width, height = img.format, *img.size
                if fmt not in FORMATS or width * height > 40_000_000:
                    raise Invalid('支持 PNG、JPEG、WebP、GIF，图片最多 4000 万像素。')
                img.verify()
    except (UnidentifiedImageError, OSError, SyntaxError, Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise Invalid('无法读取图片，请使用有效的 PNG、JPEG、WebP 或 GIF。')
    ext, mime = FORMATS[fmt]
    asset_id = uuid4().hex
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / f'{asset_id}.{ext}'
    path.write_bytes(content)
    doc = dict(asset_id=asset_id, filename=path.name, original_name=Path(filename or '图片').name[:200], mime=mime,
               width=width, height=height, size=len(content), created_at=now())
    try:
        store.assets.insert_one(doc)
    except Exception:
        path.unlink(missing_ok=True)
        raise
    return {'id': asset_id, 'url': f'/api/assets/{asset_id}', 'name': doc['original_name'], 'width': width, 'height': height}
