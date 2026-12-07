"""Build native launcher assets from the approved Ledger PWA artwork (Pillow)."""
from pathlib import Path
from PIL import Image, ImageDraw
root=Path(__file__).resolve().parents[1]
src=Image.open(root/'icons'/'ledger-v2-icon-maskable-512.png').convert('RGB')
res=root/'android'/'app'/'src'/'main'/'res'
bg=(11,11,13)
for density,size,fg in [('mdpi',48,108),('hdpi',72,162),('xhdpi',96,216),('xxhdpi',144,324),('xxxhdpi',192,432)]:
    d=res/f'mipmap-{density}'
    small=src.resize((size,size),Image.Resampling.LANCZOS)
    small.save(d/'ic_launcher.png',optimize=True)
    result=small.convert('RGBA')
    mask=Image.new('L',(size*4,size*4));ImageDraw.Draw(mask).ellipse((0,0,size*4-1,size*4-1),fill=255)
    result.putalpha(mask.resize((size,size),Image.Resampling.LANCZOS))
    result.save(d/'ic_launcher_round.png',optimize=True)
    shield=Image.new('RGB',(fg,fg),bg)
    width=round(fg*.81)
    shield.paste(src.resize((width,width),Image.Resampling.LANCZOS),((fg-width)//2,)*2)
    shield.save(d/'ic_launcher_foreground.png',optimize=True)
d=res/'drawable-nodpi';d.mkdir(exist_ok=True)
icon=Image.new('RGB',(288,288),bg)
icon.paste(src.resize((236,236),Image.Resampling.LANCZOS),(26,26))
icon.save(d/'ledger_splash_icon.png',optimize=True)
