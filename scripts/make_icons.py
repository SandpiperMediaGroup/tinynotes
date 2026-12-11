"""Generates the app icons (run: python scripts/make_icons.py).

TinyTasks and TinyNotes share one icon: a folded sticky note. Only the glyph differs
(a check mark for TinyTasks, lines of text for TinyNotes). The installed icon is
Parchment yellow; icons/themes/ holds one per theme, which the running app swaps in
when the theme changes (see src/appicon.rs), and ui/app-icons/ holds small copies for
the Windows and Linux header's menu button.
"""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
GLYPH = "lines"  # "check" (TinyTasks) or "lines" (TinyNotes)
S = 1024  # draw big, downsample for anti-aliasing
INK = (40, 36, 30, 255)
# Sticky color per theme. Keep in step with STICKY in src/appicon.rs.
THEMES = {
    "parchment": (255, 214, 92),
    "midnight": (183, 169, 244),
    "forest": (175, 208, 154),
    "solarized": (127, 203, 196),
    "paper": (241, 241, 239),
}
EDGE = {"paper"}  # near-white stickies get a faint outline so they don't vanish on white


def u(v):
    """Design units (0-100) to pixels."""
    return round(v * S / 100)


def sticky(color, edge=False):
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    fill = color + (255,)
    fold = tuple(round(c * 0.88) for c in color) + (255,)
    lo, hi, r, f = u(6), u(94), u(20), u(22)
    if edge:
        line = (40, 36, 30, 40)
        d.rounded_rectangle([lo, lo, hi, hi], radius=r, fill=line)
        d.polygon([(hi - f - 4, hi), (hi, hi - f - 4), (hi, hi)], fill=(0, 0, 0, 0))
        lo, hi, r = lo + 5, hi - 5, r - 5
        f -= 5
    d.rounded_rectangle([lo, lo, hi, hi], radius=r, fill=fill)
    # Fold the bottom-right corner over, like a sticky note.
    d.polygon([(hi - f, hi), (hi, hi - f), (hi, hi)], fill=(0, 0, 0, 0))
    d.polygon([(hi - f, hi), (hi - f, hi - f), (hi, hi - f)], fill=fold)
    if GLYPH == "check":
        pts = [(u(28), u(50)), (u(42), u(64)), (u(68), u(36))]
        w = u(10)
        d.line(pts, fill=INK, width=w, joint="curve")
        for x, y in (pts[0], pts[-1]):
            d.ellipse([x - w // 2, y - w // 2, x + w // 2, y + w // 2], fill=INK)
    else:
        w = u(8)
        for y, right in [(32, 74), (48, 68), (64, 52)]:
            d.line([(u(26), u(y)), (u(right), u(y))], fill=INK, width=w)
            for x in (u(26), u(right)):
                d.ellipse([x - w // 2, u(y) - w // 2, x + w // 2, u(y) + w // 2], fill=INK)
    return img


out = ROOT / "icons"
themed = out / "themes"
small = ROOT / "ui" / "app-icons"
for p in (out, themed, small):
    p.mkdir(parents=True, exist_ok=True)
for name, color in THEMES.items():
    img = sticky(color, name in EDGE)
    img.resize((256, 256), Image.LANCZOS).save(themed / f"{name}.png", optimize=True)
    img.resize((64, 64), Image.LANCZOS).save(small / f"{name}.png", optimize=True)
img = sticky(THEMES["parchment"])
for size, name in [(32, "32x32.png"), (128, "128x128.png"), (256, "128x128@2x.png"), (512, "icon.png")]:
    img.resize((size, size), Image.LANCZOS).save(out / name)
img.resize((64, 64), Image.LANCZOS).save(ROOT / "ui" / "app-icon.png")
img.resize((256, 256), Image.LANCZOS).save(out / "icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (256, 256)])
img.resize((1024, 1024), Image.LANCZOS).save(out / "icon.icns")
print("icons written to", out)
