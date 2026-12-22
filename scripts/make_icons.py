#!/usr/bin/env python3
"""Generate PriceTruth extension icons (16/48/128 px PNG) with Python Pillow only.

Design: dark-navy rounded-square badge, emerald/teal price tag, white checkmark on the tag
(verified price) and a small receipt notch. Rendered at 8x supersampling and downscaled with
LANCZOS so edges stay crisp at 16 px toolbar size. Deterministic output; no network access.
"""
from pathlib import Path
from PIL import Image, ImageDraw

SS = 8  # supersampling factor
NAVY_TOP = (15, 27, 51, 255)      # #0F1B33
NAVY_BOTTOM = (23, 42, 77, 255)   # #172A4D
TEAL = (20, 184, 166, 255)        # #14B8A6
TEAL_DARK = (13, 148, 136, 255)   # #0D9488
WHITE = (255, 255, 255, 255)
OUT = Path(__file__).resolve().parent.parent / "icons"


def render(size: int) -> Image.Image:
    n = size * SS
    img = Image.new("RGBA", (n, n), (0, 0, 0, 0))

    # Vertical navy gradient clipped to a rounded square.
    grad = Image.new("RGBA", (n, n))
    gd = ImageDraw.Draw(grad)
    for y in range(n):
        t = y / max(n - 1, 1)
        gd.line([(0, y), (n, y)], fill=tuple(int(a + (b - a) * t) for a, b in zip(NAVY_TOP, NAVY_BOTTOM)))
    mask = Image.new("L", (n, n), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, n - 1, n - 1], radius=int(n * 0.22), fill=255)
    img.paste(grad, (0, 0), mask)

    # Price tag: pentagon (pointed left tip) rotated slightly, drawn on its own layer.
    layer = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    tag = [
        (0.10, 0.50),  # tip
        (0.36, 0.18),
        (0.88, 0.18),
        (0.88, 0.82),
        (0.36, 0.82),
    ]
    pts = [(x * n, y * n) for x, y in tag]
    d.polygon(pts, fill=TEAL)
    # Slightly darker lower edge for depth at larger sizes.
    if size >= 48:
        d.polygon([(0.36 * n, 0.74 * n), (0.88 * n, 0.74 * n), (0.88 * n, 0.82 * n), (0.36 * n, 0.82 * n)], fill=TEAL_DARK)
    # Tag hole near the tip.
    hr = n * (0.055 if size >= 48 else 0.065)
    hx, hy = 0.345 * n, 0.50 * n
    d.ellipse([hx - hr, hy - hr, hx + hr, hy + hr], fill=NAVY_BOTTOM)

    # White checkmark on the tag body.
    w = max(int(n * (0.075 if size >= 48 else 0.095)), SS)
    check = [(0.47 * n, 0.52 * n), (0.585 * n, 0.635 * n), (0.78 * n, 0.38 * n)]
    d.line(check, fill=WHITE, width=w, joint="curve")
    r = w / 2
    for x, y in (check[0], check[-1]):
        d.ellipse([x - r, y - r, x + r, y + r], fill=WHITE)

    layer = layer.rotate(-12, resample=Image.BICUBIC, center=(n / 2, n / 2))
    img.alpha_composite(layer)
    return img.resize((size, size), Image.LANCZOS)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for s in (16, 48, 128):
        p = OUT / f"icon{s}.png"
        render(s).save(p, format="PNG", optimize=True)
        print(f"wrote {p.relative_to(OUT.parent)} ({p.stat().st_size} B)")


if __name__ == "__main__":
    main()
