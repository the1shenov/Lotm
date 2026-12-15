"""Build native launcher assets from the approved Ledger PWA artwork (Pillow)."""
from pathlib import Path
from PIL import Image, ImageDraw

root = Path(__file__).resolve().parents[1]
src_rgb = Image.open(root / 'icons' / 'ledger-v2-icon-maskable-512.png').convert('RGB')
src_rgba = Image.open(root / 'icons' / 'ledger-v2-icon-512.png').convert('RGBA')
res = root / 'android' / 'app' / 'src' / 'main' / 'res'
bg = (11, 11, 13)

for density, size, fg in [('mdpi', 48, 108), ('hdpi', 72, 162), ('xhdpi', 96, 216), ('xxhdpi', 144, 324), ('xxxhdpi', 192, 432)]:
    d = res / f'mipmap-{density}'
    small = src_rgb.resize((size, size), Image.Resampling.LANCZOS)
    small.save(d / 'ic_launcher.png', optimize=True)
    result = small.convert('RGBA')
    mask = Image.new('L', (size * 4, size * 4))
    ImageDraw.Draw(mask).ellipse((0, 0, size * 4 - 1, size * 4 - 1), fill=255)
    result.putalpha(mask.resize((size, size), Image.Resampling.LANCZOS))
    result.save(d / 'ic_launcher_round.png', optimize=True)

    # Adaptive icon foreground MUST keep transparent margins so launcher masks & parallax work cleanly
    shield = Image.new('RGBA', (fg, fg), (0, 0, 0, 0))
    width = round(fg * 0.66)
    art = src_rgba.resize((width, width), Image.Resampling.LANCZOS)
    offset = (fg - width) // 2
    shield.paste(art, (offset, offset), art)
    shield.save(d / 'ic_launcher_foreground.png', optimize=True)

d = res / 'drawable-nodpi'
d.mkdir(exist_ok=True)
icon = Image.new('RGB', (288, 288), bg)
icon.paste(src_rgb.resize((236, 236), Image.Resampling.LANCZOS), (26, 26))
icon.save(d / 'ledger_splash_icon.png', optimize=True)
