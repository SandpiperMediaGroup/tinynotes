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
# Sticky color per theme: one color, or two for a top-left to bottom-right gradient, and
# the glyph's color when it isn't the usual dark ink. Keep in step with ui/themes.js (icon,
# iconInk) and ICONS in src/appicon.rs.
THEMES = {
    "parchment": (255, 214, 92),
    "midnight": (183, 169, 244),
    "forest": (175, 208, 154),
    "solarized": (127, 203, 196),
    "paper": (241, 241, 239),
    "newsprint": ((232, 38, 27), (255, 255, 255)),
    "harbor": ((20, 40, 74), (255, 160, 112)),
    "dusk": (((255, 201, 168), (226, 184, 240)), None),
    "graphite": ((43, 50, 60), (106, 173, 255)),
    "seaglass": (((159, 227, 214), (184, 205, 247)), None),
    "tomato": ((216, 64, 43), (255, 247, 234)),
    "snowfall": ((31, 90, 67), (255, 255, 255)),
}
EDGE = {"paper"}  # near-white stickies get a faint outline so they don't vanish on white


def parts(spec):
    """(fill, glyph ink) for a THEMES entry; fill is one color or a (from, to) pair."""
    if isinstance(spec[0], int):
        return spec, INK
    fill, ink = spec
    return fill, (ink + (255,)) if ink else INK


def u(v):
    """Design units (0-100) to pixels."""
    return round(v * S / 100)


def sticky(spec, edge=False):
    color, ink = parts(spec)
    gradient = not isinstance(color[0], int)
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    end = color[1] if gradient else color
    fill = (color[0] if gradient else color) + (255,)
    fold = tuple(round(c * 0.88) for c in end) + (255,)
    lo, hi, r, f = u(6), u(94), u(20), u(22)
    if edge:
        line = (40, 36, 30, 40)
        d.rounded_rectangle([lo, lo, hi, hi], radius=r, fill=line)
        d.polygon([(hi - f - 4, hi), (hi, hi - f - 4), (hi, hi)], fill=(0, 0, 0, 0))
        lo, hi, r = lo + 5, hi - 5, r - 5
        f -= 5
    d.rounded_rectangle([lo, lo, hi, hi], radius=r, fill=fill)
    if gradient:
        # Fill the note's shape with a diagonal blend from the first color to the second.
        ramp = Image.linear_gradient("L").rotate(45, expand=True).resize((S, S))
        blend = Image.composite(Image.new("RGBA", (S, S), end + (255,)), Image.new("RGBA", (S, S), fill), ramp)
        mask = img.split()[3]
        img = Image.composite(blend, img, mask)
        d = ImageDraw.Draw(img)
    # Fold the bottom-right corner over, like a sticky note.
    d.polygon([(hi - f, hi), (hi, hi - f), (hi, hi)], fill=(0, 0, 0, 0))
    d.polygon([(hi - f, hi), (hi - f, hi - f), (hi, hi - f)], fill=fold)
    if GLYPH == "check":
        pts = [(u(28), u(50)), (u(42), u(64)), (u(68), u(36))]
        w = u(10)
        d.line(pts, fill=ink, width=w, joint="curve")
        for x, y in (pts[0], pts[-1]):
            d.ellipse([x - w // 2, y - w // 2, x + w // 2, y + w // 2], fill=ink)
    else:
        w = u(8)
        for y, right in [(32, 74), (48, 68), (64, 52)]:
            d.line([(u(26), u(y)), (u(right), u(y))], fill=ink, width=w)
            for x in (u(26), u(right)):
                d.ellipse([x - w // 2, u(y) - w // 2, x + w // 2, u(y) + w // 2], fill=ink)
    return img


def dock_art(spec):
    """The macOS icon: the sticky filling the whole square, its corner folded. macOS 26
    rounds an opaque icon into its own shape at full size; one with see-through edges
    gets shrunk onto a gray tile, so this one has none."""
    color, ink = parts(spec)
    gradient = not isinstance(color[0], int)
    end = color[1] if gradient else color
    start = color[0] if gradient else color
    img = Image.new("RGBA", (S, S), start + (255,))
    if gradient:
        ramp = Image.linear_gradient("L").rotate(45, expand=True).resize((S, S))
        img = Image.composite(Image.new("RGBA", (S, S), end + (255,)), img, ramp)
    d = ImageDraw.Draw(img)
    # The fold is bigger than on the free-standing note so the rounded corner doesn't hide it.
    f = round(S * 0.3)
    d.polygon([(S - f, S), (S, S - f), (S, S)], fill=tuple(round(c * 0.72) for c in end) + (255,))
    d.polygon([(S - f, S), (S - f, S - f), (S, S - f)], fill=tuple(round(c * 0.88) for c in end) + (255,))

    def n(v):  # the glyph sits where it does on the note, which here fills the square
        return round((v - 6) * S / 88)
    if GLYPH == "check":
        pts = [(n(28), n(50)), (n(42), n(64)), (n(68), n(36))]
        w = n(16)
        d.line(pts, fill=ink, width=w, joint="curve")
        for x, y in (pts[0], pts[-1]):
            d.ellipse([x - w // 2, y - w // 2, x + w // 2, y + w // 2], fill=ink)
    else:
        w = n(14)
        for y, right in [(32, 74), (48, 68), (64, 52)]:
            d.line([(n(26), n(y)), (n(right), n(y))], fill=ink, width=w)
            for x in (n(26), n(right)):
                d.ellipse([x - w // 2, n(y) - w // 2, x + w // 2, n(y) + w // 2], fill=ink)
    return img


def dock_shape(art):
    """The macOS icon as the Dock draws it: rounded on Apple's icon grid (an 824 px body on
    a 1024 px canvas). The running app sets this image, so it matches the closed app."""
    body, off, k = 824, 100, 4
    mask = Image.new("L", (S * k, S * k), 0)
    ImageDraw.Draw(mask).rounded_rectangle([off * k, off * k, (off + body) * k - 1, (off + body) * k - 1], radius=round(185.4 * k), fill=255)
    out = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    out.paste(art.resize((body, body), Image.LANCZOS), (off, off))
    out.putalpha(mask.resize((S, S), Image.LANCZOS))
    return out


out = ROOT / "icons"
themed = out / "themes"
docked = out / "dock"  # the macOS Dock icon per theme (src/appicon.rs)
small = ROOT / "ui" / "app-icons"
for p in (out, themed, docked, small):
    p.mkdir(parents=True, exist_ok=True)
for name, spec in THEMES.items():
    img = sticky(spec, name in EDGE)
    img.resize((256, 256), Image.LANCZOS).save(themed / f"{name}.png", optimize=True)
    img.resize((64, 64), Image.LANCZOS).save(small / f"{name}.png", optimize=True)
    dock_shape(dock_art(spec)).resize((256, 256), Image.LANCZOS).save(docked / f"{name}.png", optimize=True)
img = sticky(THEMES["parchment"])
for size, name in [(32, "32x32.png"), (128, "128x128.png"), (256, "128x128@2x.png"), (512, "icon.png")]:
    img.resize((size, size), Image.LANCZOS).save(out / name)
img.resize((64, 64), Image.LANCZOS).save(ROOT / "ui" / "app-icon.png")
img.resize((256, 256), Image.LANCZOS).save(out / "icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (256, 256)])
# macOS gets the square, opaque art; see dock_art.
dock_art(THEMES["parchment"]).convert("RGB").save(out / "icon.icns")
print("icons written to", out)
