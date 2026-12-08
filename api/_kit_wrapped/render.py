#!/usr/bin/env python3
"""Hyperliquid Wrapped share-card renderer.

Usage:
    python3 render.py card.json out.jpg [story|feed]     (.png also works, much larger)

card.json is the `card` object from /api/wrapped/wrap (wrapped/derive.js
cardModel), plus an optional "seed" string (the wallet list) that varies the
background per wallet. Sizes: story 1080x1920, feed 1080x1350.

Layout follows the announcement cards: art slot, two five-row lists, two big
stats, footer. The look matches the story slides: glowing colour bands on a
dark field, halftone dissolve, grain. The art slot repeats the wallet pseudonym as a
pattern. Drop a PNG at art/<icon>.png (whale, shield, moon, ring, compass,
sprout, target, gear, camera, eye, bolt) and that archetype shows it instead.
"""
import hashlib, json, math, os, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
FONT = os.path.join(HERE, "fonts", "Inter.ttf")
W = 1080
PANEL = (28, 28, 28)

DISPLAY = os.path.join(HERE, "fonts", "PPNeueCorp-ExtraBoldCondensed.otf")

# Same look as the story slides in wrapped/index.html: a dark field, glowing
# colour bands, a halftone dissolve and grain. Keep the two in step.
# archetype icon -> (band shape, base, ramp fringe -> body -> core, text accent)
THEMES = {
    "whale":   ("waves",   "#0b1220", ["#8b45ff", "#2f6bff", "#e3ebff"], "#a9c1ff"),
    "shield":  ("topo",    "#170d10", ["#8b45ff", "#f4607a", "#ffe7dc"], "#ff8d9f"),
    "moon":    ("rings",   "#0e0d1c", ["#8b45ff", "#2f6bff", "#e3ebff"], "#a9c1ff"),
    "ring":    ("arcs",    "#170d14", ["#8b45ff", "#f4607a", "#ffe7dc"], "#ff9db0"),
    "compass": ("iris",    "#121214", ["#8b45ff", "#2f6bff", "#96f5dc", "#ddff3a", "#f4607a"], "#f4f4f0"),
    "sprout":  ("rise",    "#0a1510", ["#2f6bff", "#1aff8f", "#f1fff4"], "#1aff8f"),
    "target":  ("rings",   "#15130d", ["#8b45ff", "#ddff3a", "#fdffe6"], "#ddff3a"),
    "gear":    ("waves",   "#15130d", ["#8b45ff", "#ddff3a", "#fdffe6"], "#ddff3a"),
    "camera":  ("horizon", "#141416", ["#4a4a50", "#a2a2a8", "#f4f4f0"], "#f4f4f0"),
    "eye":     ("iris",    "#121214", ["#2f6bff", "#96f5dc", "#f4fffb", "#96f5dc", "#8b45ff"], "#96f5dc"),
    "bolt":    ("arcs",    "#0b1714", ["#0c4a3a", "#1aff8f", "#e9fff6"], "#96f5dc"),
}


def hex_rgb(h):
    h = h.lstrip("#")
    return np.array([int(h[i:i + 2], 16) for i in (0, 2, 4)], np.float32)


def sm(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def field(name, x, y, a):
    """Band driver s (one band per unit) and glow mask m, as in the page's FIELDS."""
    if name == "waves":
        return y * 7 + 0.42 * np.sin(x * 6.2 + 0.8) + 0.16 * np.sin(x * 13.5), sm(0.03, 0.14, y) * (1 - sm(0.62, 0.9, y))
    if name == "arcs":
        dx, dy = x - 1.08, (y + 0.04) * a
        d = np.hypot(dx, dy)
        return d * 6.5 + 0.95493 * np.arctan2(dy, -dx), sm(0.12, 0.3, d) * (1 - sm(0.8, 1.1, d))
    if name == "rise":
        d = np.hypot(x + 0.42, (y - 0.4) * a)
        return d * 8.5, sm(0.5, 0.66, d) * (1 - sm(1.12, 1.4, d))
    if name == "topo":
        return 1.7 * (np.sin(x * 5.2 + 1.4 * np.sin(y * 4.1 + 1)) + np.sin(y * 6.3 + 1.7 * np.sin(x * 3.4))) + y * 1.5, np.ones_like(x)
    if name == "rings":
        d = np.hypot(x - 0.5, (y - 0.5) * a)
        return d * 10.5, 1 - sm(0.42, 0.62, d)
    if name == "iris":
        dx, dy = x - 0.5, (y - 0.5) * a
        d = np.hypot(dx, dy)
        return d * 3.2 + 0.31831 * np.arctan2(dy, dx) + 0.35 * np.sin(x * 7 + y * 5), 1 - sm(0.46, 0.7, d)
    return y * 5.2 + 0.07 * np.sin(x * 4.6), np.ones_like(x)  # horizon


def ramp_at(stops, v):
    n = len(stops) - 1
    f = np.clip(v, 0, 0.9999) * n
    i = np.floor(f).astype(int)
    t = (f - i)[..., None]
    st = np.stack(stops)
    return st[i] * (1 - t) + st[i + 1] * t


def glow_zone(w, h, theme):
    """The glowing band field for the top of the card, fading out at the bottom edge."""
    name, base, ramp, _ = theme
    sw, sh = w // 4, h // 4
    yy, xx = np.mgrid[0:sh, 0:sw].astype(np.float32)
    x, y = xx / sw, yy / sh
    a = h / w
    s, m = field(name, x, y, a)
    m = m * (1 - sm(0.8, 0.98, y))
    b = hex_rgb(base)
    if name == "iris":
        stops = [hex_rgb(c) for c in ramp] + [hex_rgb(ramp[0])]
        hue = ramp_at(stops, s - np.floor(s))
        k = (m * (0.72 + 0.28 * np.cos(s * 12.566)))[..., None]
        img = b * (1 - k) + hue * k
    else:
        img = ramp_at([b] + [hex_rgb(c) for c in ramp], np.power(0.5 + 0.5 * np.cos(s * 6.2832), 1.5) * m)
    im = Image.fromarray(np.clip(img, 0, 255).astype(np.uint8)).resize((w, h), Image.BICUBIC)
    return im, m


def halftone(im, mask, base, step=20):
    """Base-coloured dots on a 45 degree grid that grow where the glow fades."""
    w, h = im.size
    S = 2
    layer = Image.new("L", (w * S, h * S), 0)
    d = ImageDraw.Draw(layer)
    mh, mw = mask.shape
    c = math.sqrt(0.5)
    span = int((w + h) / step) + 2
    for i in range(-span, span):
        for j in range(-span, span):
            x = (i - j) * step * c + w / 2
            y = (i + j) * step * c + h / 2
            if x < -step or y < -step or x > w + step or y > h + step:
                continue
            m = mask[min(mh - 1, max(0, int(y / h * mh))), min(mw - 1, max(0, int(x / w * mw)))]
            if m > 0.985:
                continue
            r = min(1.0, (1 - m) * 1.25) * step * 0.74
            d.ellipse([(x - r) * S, (y - r) * S, (x + r) * S, (y + r) * S], fill=255)
    layer = layer.resize((w, h), Image.LANCZOS)
    im.paste(Image.new("RGB", (w, h), tuple(int(v) for v in hex_rgb(base))), (0, 0), layer)
    return im


def add_grain(im, seed, amount=9):
    rs = np.random.RandomState(int(hashlib.sha256(seed.encode()).hexdigest()[:8], 16))
    arr = np.asarray(im).astype(np.float32)
    arr += rs.normal(0, amount, arr.shape[:2])[..., None]
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))


def display(size):
    return ImageFont.truetype(DISPLAY, size)


def fit_display(draw, text, size, max_w, min_size=40):
    while size > min_size:
        f = display(size)
        if draw.textlength(text, font=f) <= max_w:
            return f
        size -= 4
    return display(min_size)


def font(size, weight=800):
    f = ImageFont.truetype(FONT, size)
    try:
        axes = f.get_variation_axes()
        vals = []
        for ax in axes:
            nm = ax.get("name")
            nm = nm.decode() if isinstance(nm, bytes) else str(nm)
            vals.append(weight if "eight" in nm else (min(max(size, ax["minimum"]), ax["maximum"]) if "ptical" in nm else ax["default"]))
        f.set_variation_by_axes(vals)
    except Exception:
        pass
    return f


def fit(draw, text, size, max_w, weight=800, min_size=20):
    while size > min_size:
        f = font(size, weight)
        if draw.textlength(text, font=f) <= max_w:
            return f
        size -= 2
    return font(min_size, weight)


def icon(name, size, ink):
    """Simple drawn glyphs, supersampled. Placeholder for illustrated characters."""
    custom = os.path.join(HERE, "art", name + ".png")
    if os.path.exists(custom):
        return Image.open(custom).convert("RGBA").resize((size, size), Image.LANCZOS)
    s = size * 3
    im = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    c = s / 2
    lw = int(s * 0.07)
    clear = (0, 0, 0, 0)

    def ring(r, width=lw):
        d.ellipse([c - r, c - r, c + r, c + r], outline=ink, width=width)

    def disc(cx, cy, r, fill=ink):
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=fill)

    if name == "target":
        ring(s * 0.42); ring(s * 0.26); disc(c, c, s * 0.09)
    elif name == "moon":
        disc(c, c, s * 0.40); disc(c + s * 0.16, c - s * 0.10, s * 0.34, clear)
    elif name == "shield":
        d.polygon([(c, s * 0.08), (s * 0.86, s * 0.22), (s * 0.80, s * 0.62), (c, s * 0.92), (s * 0.20, s * 0.62), (s * 0.14, s * 0.22)], fill=ink)
    elif name == "ring":
        ring(s * 0.30, int(s * 0.09)); d.polygon([(c, s * 0.04), (c + s * 0.12, s * 0.16), (c, s * 0.28), (c - s * 0.12, s * 0.16)], fill=ink)
    elif name == "compass":
        ring(s * 0.42); d.polygon([(c, s * 0.16), (c + s * 0.10, c), (c, s * 0.84), (c - s * 0.10, c)], fill=ink)
    elif name == "sprout":
        d.rectangle([c - lw / 2, s * 0.42, c + lw / 2, s * 0.90], fill=ink)
        d.pieslice([c - s * 0.40, s * 0.10, c, s * 0.50], 0, 90, fill=ink); d.pieslice([c, s * 0.10, c + s * 0.40, s * 0.50], 90, 180, fill=ink)
    elif name == "gear":
        for k in range(8):
            a = k * math.pi / 4
            disc(c + math.cos(a) * s * 0.36, c + math.sin(a) * s * 0.36, s * 0.085)
        disc(c, c, s * 0.32); disc(c, c, s * 0.13, clear)
    elif name == "camera":
        d.rounded_rectangle([s * 0.10, s * 0.28, s * 0.90, s * 0.82], radius=s * 0.08, fill=ink)
        d.rectangle([s * 0.34, s * 0.18, s * 0.60, s * 0.30], fill=ink); disc(c, s * 0.55, s * 0.17, clear); disc(c, s * 0.55, s * 0.09)
    elif name == "eye":
        d.polygon([(s * 0.06, c), (c, s * 0.22), (s * 0.94, c), (c, s * 0.78)], fill=ink); disc(c, c, s * 0.17, clear); disc(c, c, s * 0.09)
    elif name == "whale":
        d.pieslice([s * 0.10, s * 0.24, s * 0.80, s * 0.94], 180, 360, fill=ink)
        d.polygon([(s * 0.76, s * 0.58), (s * 0.95, s * 0.36), (s * 0.95, s * 0.66)], fill=ink); disc(s * 0.30, s * 0.47, s * 0.03, clear)
    else:  # bolt
        d.polygon([(s * 0.58, s * 0.06), (s * 0.22, s * 0.56), (s * 0.46, s * 0.56), (s * 0.38, s * 0.94), (s * 0.78, s * 0.42), (s * 0.54, s * 0.42)], fill=ink)
    return im.resize((size, size), Image.LANCZOS)


def name_pattern(size, text, ink, base):
    """The wallet pseudonym repeated across the whole art slot, tilted, with
    alternate rows solid and outlined."""
    big = int(size * 1.5)
    im = Image.new("RGB", (big, big), base)
    d = ImageDraw.Draw(im)
    f = display(int(size / 6.2))
    word = text.upper() + "  "
    tw = max(1, int(d.textlength(word, font=f)))
    row_h = int(f.size * 0.98)
    for r in range(big // row_h + 2):
        y = r * row_h - row_h // 2
        x = -((r * tw) // 3) % tw - tw
        solid = r % 2 == 0
        while x < big:
            if solid:
                d.text((x, y), word, font=f, fill=ink)
            else:
                d.text((x, y), word, font=f, fill=base, stroke_width=max(2, size // 190), stroke_fill=ink)
            x += tw
    im = im.rotate(9, resample=Image.BICUBIC)
    o = (big - size) // 2
    return im.crop((o, o, o + size, o + size))


# The Outcome mark, from the official SVG (favicon.svg). 351 x 432.318 units.
MARK_PATHS = [
    "M328.373 0L232.985 181.528H130.652L128.14 186.798L106.792 231.575H0L78.0242 83.4806H88.5718C144.657 83.4806 196.284 51.3822 225.378 0H328.373Z",
    "M351 200.059L273.128 348.609H262.594C206.313 348.609 154.729 380.585 125.575 432.318H22.5811L118.118 250.24H220.414L222.94 245.014L244.663 200.059H351Z",
]
MARK_W, MARK_H = 351.0, 432.318


def svg_polygon(path):
    """Flatten an SVG path that uses absolute M, L, H, V, C and Z into points."""
    import re
    pts, x, y = [], 0.0, 0.0
    for cmd, args in re.findall(r"([MLHVCZ])([^MLHVCZ]*)", path):
        n = [float(v) for v in re.findall(r"-?\d*\.?\d+", args)]
        if cmd in "ML":
            x, y = n[0], n[1]
            pts.append((x, y))
        elif cmd == "H":
            x = n[0]
            pts.append((x, y))
        elif cmd == "V":
            y = n[0]
            pts.append((x, y))
        elif cmd == "C":
            x0, y0 = x, y
            x1, y1, x2, y2, x, y = n
            for i in range(1, 25):
                t = i / 24
                u = 1 - t
                pts.append((u ** 3 * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t ** 3 * x,
                            u ** 3 * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t ** 3 * y))
    return pts


def outcome_mark(size, fg, bg):
    """Round footer badge carrying the real Outcome mark."""
    s = size * 4
    im = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.ellipse([0, 0, s - 1, s - 1], fill=fg)
    k = s * 0.56 / MARK_H
    ox, oy = (s - MARK_W * k) / 2, (s - MARK_H * k) / 2
    for path in MARK_PATHS:
        d.polygon([(ox + px * k, oy + py * k) for px, py in svg_polygon(path)], fill=bg)
    return im.resize((size, size), Image.LANCZOS)


def render(card, out_path, fmt="story"):
    story = fmt != "feed"
    H = 1920 if story else 1350
    art_h = 900 if story else 480
    sq = 470 if story else 270
    seed = str(card.get("seed") or card.get("label") or "wrapped")
    name = card.get("icon") or "bolt"
    theme = THEMES.get(name, THEMES["bolt"])
    base = tuple(int(v) for v in hex_rgb(theme[1]))
    accent = tuple(int(v) for v in hex_rgb(theme[3]))
    bone = (244, 244, 240)

    im = Image.new("RGB", (W, H), base)
    zone, mask = glow_zone(W, art_h, theme)
    im.paste(halftone(zone, mask, theme[1]), (0, 0))

    # Art slot: the wallet pseudonym repeated across the square. A PNG at
    # art/<icon>.png (the illustrated character) replaces it when present.
    sx, sy = (W - sq) // 2, (art_h - sq) // 2 - (20 if story else 10)
    custom = os.path.join(HERE, "art", name + ".png")
    if os.path.exists(custom):
        art = Image.open(custom).convert("RGBA").resize((sq, sq), Image.LANCZOS)
        im.paste(Image.new("RGB", (sq, sq), base), (sx, sy))
        im.paste(art, (sx, sy), art)
    else:
        im.paste(name_pattern(sq, str(card.get("label") or "wrapped"), accent, base), (sx, sy))
    d = ImageDraw.Draw(im)

    k = 1.0 if story else 0.76          # vertical rhythm for the shorter format
    lx, rx, colw = 48, 606, 440
    head = font(int(34 * k) + 4, 800)
    row = int(44 * k) + 6          # sized so the longest standard row fits: same size on every card
    gap = int(68 * k)
    y = art_h + int(8 * k)
    d.text((lx, y), "Stats", font=head, fill=accent)
    d.text((rx, y), "Top Markets", font=head, fill=accent)
    y += int(58 * k)
    stats = list(card.get("stats") or [])[:5]
    markets = list(card.get("markets") or [])[:5]
    # One size for every list row. If the longest row will not fit its column,
    # every row steps down together; nothing is shrunk on its own.
    row_font = font(row, 800)
    left_room, right_room = rx - lx - 58 - 20, W - 48 - rx - 58
    while row > 30 and (max([d.textlength(t, font=row_font) for t in stats] or [0]) > left_room
                        or max([d.textlength(t, font=row_font) for t in markets] or [0]) > right_room):
        row -= 2
        row_font = font(row, 800)
    for i in range(5):
        yy = y + i * gap
        for x, items in ((lx, stats), (rx, markets)):
            if i >= len(items):
                continue
            d.text((x, yy), str(i + 1), font=row_font, fill=accent)
            d.text((x + 58, yy), items[i], font=row_font, fill=bone)

    # Two big figures in the display face, both at the same size.
    y += 5 * gap + int(34 * k)
    big = [(x, item["label"], str(item["value"]).upper()) for x, item in zip((lx, rx), card.get("big") or [])]
    size = min([fit_display(d, v, int(230 * k), colw + (70 if x == lx else -10)).size for x, _, v in big] or [int(230 * k)])
    for x, label_text, value in big:
        d.text((x, y), label_text, font=head, fill=accent)
        d.text((x - 4, y + int(46 * k) + int(196 * k)), value, font=display(size), fill=accent, anchor="ls")

    # Footer: mark + wallet label, year and source on the right.
    ms = int(104 * k)
    fy = H - ms - int(46 * k)
    mark = outcome_mark(ms, accent, base)
    im.paste(mark, (lx, fy), mark)
    tag = "HYPERLIQUID WRAPPED " + str(card.get("year") or "")
    tf = font(int(24 * k) + 4, 700)
    note = "partial history" if card.get("partial") else "wrapped.outcome.xyz"
    right_w = max(d.textlength(tag, font=tf), d.textlength(note, font=tf))
    d.text((W - 48, fy + ms // 2 - 18), tag, font=tf, fill=(170, 170, 170), anchor="rm")
    d.text((W - 48, fy + ms // 2 + 18), note, font=tf, fill=(120, 120, 120), anchor="rm")
    label = str(card.get("label") or "")
    room = W - 48 - right_w - 40 - (lx + ms + 32)
    d.text((lx + ms + 32, fy + ms // 2), label, font=fit(d, label, int(60 * k), room, 900), fill=bone, anchor="lm")

    out = add_grain(im, seed)
    if out_path.lower().endswith((".jpg", ".jpeg")):
        # Grain makes PNGs huge (3 MB+). JPEG at this quality is about a fifth of
        # that with no visible loss; full chroma keeps the coloured type crisp.
        out.save(out_path, "JPEG", quality=88, subsampling=0, progressive=True)
    else:
        out.save(out_path, "PNG")
    return out_path


if __name__ == "__main__":
    src = sys.argv[1]
    data = json.loads(src) if src.lstrip().startswith("{") else json.load(open(src))
    print(render(data, sys.argv[2] if len(sys.argv) > 2 else "card.png", sys.argv[3] if len(sys.argv) > 3 else "story"))
