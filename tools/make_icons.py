"""Generate the toolbar icons (no dependencies): a dark rounded tile with a
white plate and a fork/knife hint. Run: python3 tools/make_icons.py"""
import math, struct, zlib, os

def render(size):
    S = 4  # supersampling
    n = size * S
    px = []
    r_tile = n * 0.22
    cx = cy = n / 2
    for y in range(n):
        row = []
        for x in range(n):
            # rounded square
            dx = max(abs(x + .5 - cx) - (n / 2 - r_tile), 0)
            dy = max(abs(y + .5 - cy) - (n / 2 - r_tile), 0)
            if math.hypot(dx, dy) > r_tile:
                row.append((0, 0, 0, 0)); continue
            col = (31, 31, 31, 255)
            d = math.hypot(x + .5 - cx, y + .5 - cy)
            if n * 0.30 <= d <= n * 0.36: col = (255, 255, 255, 255)       # plate rim
            elif d <= n * 0.20: col = (255, 210, 122, 255)                 # food
            row.append(col)
        px.append(row)
    out = []
    for y in range(size):
        line = bytearray([0])
        for x in range(size):
            acc = [0, 0, 0, 0]
            for sy in range(S):
                for sx in range(S):
                    p = px[y * S + sy][x * S + sx]
                    a = p[3]
                    acc[0] += p[0] * a; acc[1] += p[1] * a; acc[2] += p[2] * a; acc[3] += a
            a = acc[3]
            line += bytes([round(acc[0] / a) if a else 0, round(acc[1] / a) if a else 0,
                           round(acc[2] / a) if a else 0, round(a / (S * S))])
        out.append(bytes(line))
    raw = b"".join(out)
    def chunk(t, d): return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))

here = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "icons")
for s in (16, 32, 48, 128):
    with open(os.path.join(here, f"icon{s}.png"), "wb") as f:
        f.write(render(s))
