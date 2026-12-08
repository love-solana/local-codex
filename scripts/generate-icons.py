"""Generate app icons from the root PNG. Requires: python -m pip install Pillow."""
from pathlib import Path
from PIL import Image

root = Path(__file__).resolve().parent.parent
source = Image.open(root / 'image_2e2d05b4.png').convert('RGBA')
if source.width != source.height:
    raise ValueError('The source logo must be square')
output = root / 'build'
(output / 'icons').mkdir(parents=True, exist_ok=True)
for size in (16, 24, 32, 48, 64, 128, 256, 512, 1024):
    source.resize((size, size), Image.Resampling.LANCZOS).save(output / 'icons' / f'{size}x{size}.png')
source.save(output / 'icon.ico', sizes=[(n, n) for n in (16, 24, 32, 48, 64, 128, 256)])
source.save(output / 'icon.icns')
source.resize((512, 512), Image.Resampling.LANCZOS).save(output / 'icon.png')
public = root / 'src/renderer/public'
public.mkdir(parents=True, exist_ok=True)
source.resize((512, 512), Image.Resampling.LANCZOS).save(public / 'app-logo.png')
print('Generated Windows ICO, macOS ICNS, Linux PNGs and renderer logo')
