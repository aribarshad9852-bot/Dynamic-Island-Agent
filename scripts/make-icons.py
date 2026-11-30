"""Generate the Agent Island icon set (original artwork: dark rounded pill
with a calm accent dot, matching the design tokens)."""
from PIL import Image, ImageDraw
import os

OUT = "/home/z/my-project/apps/island/src-tauri/icons"
os.makedirs(OUT, exist_ok=True)

SURFACE = (9, 9, 11, 255)
DOT = (130, 164, 255, 255)
DOT_SOFT = (130, 164, 255, 90)


def draw_icon(size: int) -> Image.Image:
    im = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    s = size
    # Rounded-square background (squircle-ish radius).
    r = int(s * 0.22)
    d.rounded_rectangle([0, 0, s - 1, s - 1], radius=r, fill=SURFACE)
    # Island pill in the middle: small rounded bar.
    pw, ph = int(s * 0.52), int(s * 0.18)
    x0 = (s - pw) // 2
    y0 = (s - ph) // 2
    d.rounded_rectangle([x0, y0, x0 + pw, y0 + ph], radius=ph // 2, fill=(24, 24, 27, 255))
    # Calm accent dot on the pill.
    dot_r = max(1, int(s * 0.045))
    cx = x0 + int(pw * 0.78)
    cy = y0 + ph // 2
    d.ellipse([cx - dot_r * 2, cy - dot_r * 2, cx + dot_r * 2, cy + dot_r * 2], fill=DOT_SOFT)
    d.ellipse([cx - dot_r, cy - dot_r, cx + dot_r, cy + dot_r], fill=DOT)
    return im


# PNG set
for name, size in [("icon.png", 512), ("32x32.png", 32), ("128x128.png", 128), ("128x128@2x.png", 256)]:
    draw_icon(size).save(f"{OUT}/{name}")

# Windows .ico (multi-resolution)
draw_icon(256).save(f"{OUT}/icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
print("icons written:", sorted(os.listdir(OUT)))
