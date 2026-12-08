"""Generates the app icons (run once: python scripts/make_icons.py)."""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "icons"
S = 1024  # draw big, downsample for anti-aliasing

img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
pad = 64
d.rounded_rectangle([pad, pad, S - pad, S - pad], radius=200, fill=(255, 214, 92, 255))
# folded corner, like a sticky note
d.polygon([(S - pad - 230, S - pad), (S - pad, S - pad - 230), (S - pad, S - pad)], fill=(0, 0, 0, 0))
d.polygon([(S - pad - 230, S - pad), (S - pad - 230, S - pad - 230), (S - pad, S - pad - 230)], fill=(230, 180, 60, 255))
ink = (40, 36, 30, 255)
for y, right in [(330, 760), (480, 700), (630, 560)]:
    d.line([(270, y), (right, y)], fill=ink, width=84)
    for x in (270, right):
        d.ellipse([x - 42, y - 42, x + 42, y + 42], fill=ink)

OUT.mkdir(exist_ok=True)
for size, name in [(32, "32x32.png"), (128, "128x128.png"), (256, "128x128@2x.png"), (512, "icon.png")]:
    img.resize((size, size), Image.LANCZOS).save(OUT / name)
img.resize((256, 256), Image.LANCZOS).save(OUT / "icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (256, 256)])
img.resize((1024, 1024), Image.LANCZOS).save(OUT / "icon.icns")
print("icons written to", OUT)
