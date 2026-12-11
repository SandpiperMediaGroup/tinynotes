"""Reads artifacts/alignment from alignment-check.cjs and prints each part's ink center
relative to its row's center, in CSS px. Text with descenders reads lower; compare caps."""
import os
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "artifacts", "alignment")
import json, sys
from PIL import Image
im = Image.open(os.path.join(OUT, 'full.png')).convert('RGB'); S = 4
jobs = json.load(open(os.path.join(OUT, 'jobs.json')))
def ink(x, y, w, h):
    x0, y0, x1, y1 = int(x*S), int(y*S), int((x+w)*S), int((y+h)*S)
    reg = im.crop((x0, y0, x1, y1)); W, H = reg.size
    if W == 0 or H == 0: return None
    px = reg.load()
    # background = most common color on the region's border
    from collections import Counter
    border = Counter([px[i, 0] for i in range(W)] + [px[i, H-1] for i in range(W)] + [px[0, j] for j in range(H)] + [px[W-1, j] for j in range(H)])
    bg = border.most_common(1)[0][0]
    rows = [j for j in range(H) if any(sum(abs(a-b) for a, b in zip(px[i, j], bg)) > 90 for i in range(W))]
    if not rows: return None
    return (rows[0] + rows[-1] + 1) / 2 / S + y
bad = []
for j in jobs:
    c = j['c']; mid = c['y'] + c['h'] / 2
    out = []
    for name, b in j['parts']:
        # sample ink in the part's own x-range but across the container's full height (+2px)
        cy = ink(b['x'], c['y'] - 2, b['w'], c['h'] + 4)
        out.append(f"{name}:{'-' if cy is None else round(cy - mid, 2)}")
    print(j['label'].ljust(10), ' '.join(out))
