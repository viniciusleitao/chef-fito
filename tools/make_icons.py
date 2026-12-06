"""Render the toolbar PNGs from icons/icon.svg (no dependencies).

icon.svg is a 16x16 pixel sprite made only of axis-aligned rectangles
(`M{x} {y}h{w}v{h}h-{w}z`), so each size is drawn by scaling every sprite
pixel to an exact block of output pixels. Run: python3 tools/make_icons.py

The overlay draws the same sprite inline (CHEF_SPRITE in contentScript.js);
keep the two in step when the sprite changes.
"""
import os, re, struct, zlib

HERE = os.path.dirname(os.path.abspath(__file__))
ICONS = os.path.join(HERE, "..", "icons")
GRID = 16


def load_sprite(path):
    svg = open(path, encoding="utf-8").read()
    grid = [[None] * GRID for _ in range(GRID)]
    for fill, d in re.findall(r'<path[^>]*fill="#([0-9a-fA-F]{6})"[^>]*d="([^"]+)"', svg):
        rgba = tuple(int(fill[i:i + 2], 16) for i in (0, 2, 4)) + (255,)
        for x, y, w, h in re.findall(r"M(\d+) (\d+)h(\d+)v(\d+)h-\d+z", d):
            x, y, w, h = int(x), int(y), int(w), int(h)
            for yy in range(y, y + h):
                for xx in range(x, x + w):
                    grid[yy][xx] = rgba
    return grid


def png(grid, size):
    scale = size // GRID
    rows = []
    for y in range(size):
        line = bytearray([0])
        for x in range(size):
            line += bytes(grid[y // scale][x // scale] or (0, 0, 0, 0))
        rows.append(bytes(line))

    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(b"".join(rows), 9))
            + chunk(b"IEND", b""))


sprite = load_sprite(os.path.join(ICONS, "icon.svg"))
for s in (16, 32, 48, 128):
    with open(os.path.join(ICONS, f"icon{s}.png"), "wb") as f:
        f.write(png(sprite, s))
