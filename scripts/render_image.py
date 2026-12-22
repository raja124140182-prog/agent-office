"""Renderer gambar lokal, gratis, offline — dipakai tool generate_image.

Pemakaian: python render_image.py <base64-json> <output.png>
JSON: {"prompt": "...", "filename": "..."}
Mencetak: OK <path> <W>x<H> SUBJECT=<label>
"""
import base64
import hashlib
import json
import random
import re
import sys

from PIL import Image, ImageDraw

payload = json.loads(base64.b64decode(sys.argv[1]).decode("utf-8"))
out = sys.argv[2]
prompt = str(payload.get("prompt") or "")
low = prompt.lower()

W, H = 1024, 768
seed = int(hashlib.md5(prompt.encode("utf-8")).hexdigest()[:8], 16)
rng = random.Random(seed)


def choose_subject(text):
    if re.search(r"naga|dragon", text):
        return "naga"
    if re.search(r"grafik|chart|diagram|statistik|visualisasi data|batang", text):
        return "grafik"
    if re.search(r"logo|ikon|icon|brand|lambang", text):
        return "logo"
    if re.search(r"rumah|house|home|gedung|bangunan|arsitektur", text):
        return "rumah"
    return "abstrak"


subject = choose_subject(low)
lightning = bool(re.search(r"petir|lightning|kilat|badai|storm", low))
modern = bool(re.search(r"modern|bertingkat|naik|minimalis", low))

wall = "#f4f4f2" if ("putih" in low or "white" in low) else "#e8eaed"
accent = "#22c55e" if ("hijau" in low or "green" in low) else "#1f9d6b"

img = Image.new("RGB", (W, H), "#dbeafe")
d = ImageDraw.Draw(img)


def sky(top, bottom):
    for y in range(H):
        t = y / max(1, H - 1)
        c = tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3))
        d.line([(0, y), (W, y)], fill=c)


def bolt(points, color="#fff7ae", width=9):
    d.line(points, fill=color, width=width + 6, joint="curve")
    d.line(points, fill=color, width=width, joint="curve")


if subject == "naga":
    sky((24, 20, 60), (76, 29, 149))
    # Awan badai.
    for _ in range(16):
        x, y = rng.randint(0, W), rng.randint(40, 380)
        r = rng.randint(60, 150)
        d.ellipse((x - r, y - r // 3, x + r, y + r // 3), fill=(55, 48, 110))
    # Petir.
    if lightning or True:
        bolt([(760, 40), (700, 190), (780, 210), (690, 400), (760, 430), (640, 700)])
        bolt([(230, 60), (300, 170), (240, 200), (330, 360)], color="#c4b5fd", width=6)
    # Sayap.
    d.polygon([(430, 360), (180, 170), (300, 330), (140, 330), (420, 470)], fill=(30, 64, 60), outline=(16, 118, 92))
    d.polygon([(600, 350), (860, 160), (740, 330), (900, 320), (610, 470)], fill=(34, 72, 68), outline=(16, 118, 92))
    # Tubuh naga (segmen melengkap).
    body = [(300, 600), (390, 520), (500, 470), (620, 450), (720, 400), (790, 330)]
    for i in range(len(body) - 1):
        x1, y1 = body[i]
        x2, y2 = body[i + 1]
        r = 52 - i * 5
        d.line([(x1, y1), (x2, y2)], fill=(20, 83, 65), width=max(14, r))
    d.ellipse((740, 270, 870, 390), fill=(22, 101, 78), outline=(134, 239, 172), width=4)
    # Mata & tanduk.
    d.ellipse((790, 305, 812, 327), fill="#fde047")
    d.ellipse((830, 300, 852, 322), fill="#fde047")
    d.polygon([(760, 275), (745, 225), (785, 268)], fill="#a7f3d0")
    d.polygon([(840, 270), (860, 220), (865, 275)], fill="#a7f3d0")
    # Ekor.
    d.line([(300, 600), (180, 660), (90, 620)], fill=(20, 83, 65), width=18)
    label = "naga petir realistis" if lightning else "naga"

elif subject == "grafik":
    sky((238, 245, 255), (255, 255, 255))
    d.rectangle((90, 90, 940, 680), fill="#ffffff", outline="#94a3b8", width=3)
    for gy in range(160, 660, 100):
        d.line([(130, gy), (900, gy)], fill="#e2e8f0", width=2)
    d.line([(130, 120), (130, 660)], fill="#475569", width=3)
    d.line([(130, 660), (910, 660)], fill="#475569", width=3)
    colors = ["#3b82f6", "#22c55e", "#f59e0b", "#ef4444", "#8b5cf6", "#06b6d4"]
    for i in range(6):
        h = rng.randint(140, 470)
        x = 175 + i * 120
        d.rectangle((x, 660 - h, x + 70, 660), fill=colors[i])
        d.rectangle((x, 660 - h, x + 70, 660 - h + 8), fill="#ffffff", outline=colors[i])
    label = "grafik batang"

elif subject == "logo":
    sky((15, 23, 42), (30, 41, 59))
    cx, cy = W // 2, H // 2
    d.ellipse((cx - 210, cy - 210, cx + 210, cy + 210), outline="#f5c451", width=14)
    d.polygon([(cx, cy - 170), (cx + 150, cy + 90), (cx - 150, cy + 90)], fill="#38bdf8")
    d.polygon([(cx, cy - 90), (cx + 85, cy + 60), (cx - 85, cy + 60)], fill="#0f172a")
    label = "logo geometris"

elif subject == "rumah":
    sky((126, 187, 255), (235, 245, 255))
    d.ellipse((820, 70, 920, 170), fill="#ffe9a8")
    d.rectangle((0, 570, W, H), fill="#84bd6b")
    d.ellipse((210, 585, 820, 640), fill="#6f9f5c")
    d.rectangle((250, 340, 780, 600), fill=wall, outline="#b7c0cb", width=3)
    d.rectangle((250, 560, 780, 600), fill="#b7c0cb")
    d.polygon([(205, 350), (515, 155), (825, 350)], fill="#4b5563")
    d.polygon([(235, 340), (515, 175), (795, 340)], fill="#5c6675")
    if modern:
        d.polygon([(300, 345), (620, 215), (780, 345)], fill="#6b7280")
        d.line([(515, 160), (515, 350)], fill="#374151", width=3)
    d.rectangle((465, 465, 575, 600), fill=accent, outline="#166534", width=3)
    for x1, y1, x2, y2 in [(300, 405, 420, 510), (610, 405, 730, 510)]:
        d.rectangle((x1, y1, x2, y2), fill=accent, outline="#14532d", width=3)
        d.rectangle((x1 + 12, y1 + 12, x2 - 12, y2 - 12), fill="#bfe6ff")
    d.polygon([(470, 600), (570, 600), (640, 768), (400, 768)], fill="#d6c3a5")
    for cx in (170, 220, 850, 900):
        d.ellipse((cx - 34, 560, cx + 34, 624), fill="#3f9c53")
    label = "desain rumah sederhana"

else:
    palette = ["#0f172a", "#1e3a8a", "#0ea5e9", "#22c55e", "#f5c451", "#f472b6"]
    sky(palette[0], palette[1])
    for i in range(22):
        x, y = rng.randint(0, W), rng.randint(0, H)
        r = rng.randint(30, 160)
        d.ellipse((x - r, y - r, x + r, y + r), outline=palette[i % len(palette)], width=rng.randint(3, 14))
    d.line([(100, 620), (924, 620)], fill="#f8fafc", width=6)
    label = "ilustrasi abstrak"

img.save(out, "PNG")
print(f"OK {out} {W}x{H} SUBJECT={label}")
