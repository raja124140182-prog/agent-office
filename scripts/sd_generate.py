"""Renderer gambar FOTOREALISTIK lokal memakai Stable Diffusion (gratis/offline).

Dipanggil oleh tool generate_image di lib/tools.js.
Pemakaian: python sd_generate.py <base64-json> <output.png>

JSON: {
  "prompt": "deskripsi subjek",
  "negative_prompt": "opsional",
  "steps": 28,
  "width": 1024,
  "height": 768,
  "seed": 123456
}

Mencetak: OK <path> <W>x<H> SUBJECT=<label> DEVICE=<cuda|cpu> MODEL=<id>
"""

import base64
import gc
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.environ.get("AGENT_OFFICE_MODEL_CACHE") or os.path.join(ROOT, ".model-cache")
os.environ.setdefault("HF_HOME", CACHE)
os.environ.setdefault("HUGGINGFACE_HUB_CACHE", os.path.join(CACHE, "hub"))
os.makedirs(CACHE, exist_ok=True)

MODEL_ID = os.environ.get("AGENT_OFFICE_SD_MODEL") or "SG161222/Realistic_Vision_V5.1_noVAE"
VAE_ID = "stabilityai/sd-vae-ft-mse"

payload = json.loads(base64.b64decode(sys.argv[1]).decode("utf-8"))
out = sys.argv[2]
prompt = str(payload.get("prompt") or "").strip()
if not prompt:
    raise SystemExit("prompt wajib diisi")

negative = str(payload.get("negative_prompt") or "").strip()
if not negative:
    negative = (
        "cartoon, anime, illustration, drawing, painting, 3d render, low quality, "
        "low resolution, blurry, pixelated, bad anatomy, deformed, extra limbs, "
        "extra heads, missing limbs, watermark, text, logo, signature, jpeg artifacts"
    )

try:
    steps = max(10, min(60, int(payload.get("steps") or 28)))
except (TypeError, ValueError):
    steps = 28
try:
    width = max(512, min(1280, int(payload.get("width") or 1024)))
    height = max(512, min(1280, int(payload.get("height") or 768)))
except (TypeError, ValueError):
    width, height = 1024, 768
seed = payload.get("seed")
try:
    seed = int(seed) if seed not in (None, "") else None
except (TypeError, ValueError):
    seed = None

# Tambahkan kualitas foto bila pengguna meminta realistik namun belum menyebutnya.
low = prompt.lower()
if not re.search(r"photorealistic|photo[- ]?realistic|realistic|fotorealistik|realistis", low):
    prompt = "photorealistic, ultra detailed, cinematic lighting, sharp focus, " + prompt


def choose_subject(text):
    if re.search(r"naga|dragon", text):
        return "naga petir realistis" if re.search(r"petir|lightning|kilat|badai|storm", text) else "naga realistis"
    if re.search(r"grafik|chart|diagram|statistik|visualisasi data", text):
        return "visualisasi data"
    if re.search(r"logo|ikon|icon|brand|lambang", text):
        return "logo"
    if re.search(r"rumah|house|home|gedung|bangunan|arsitektur", text):
        return "desain rumah realistis"
    if re.search(r"kucing|cat", text):
        return "kucing realistis"
    if re.search(r"orang|manusia|people|portrait|potret", text):
        return "potret realistis"
    return "ilustrasi fotorealistik"


subject = choose_subject(low)

import torch
from diffusers import AutoencoderKL, StableDiffusionPipeline

device = "cuda" if torch.cuda.is_available() else "cpu"
dtype = torch.float16 if device == "cuda" else torch.float32

vae = AutoencoderKL.from_pretrained(
    VAE_ID, torch_dtype=dtype, use_safetensors=True, cache_dir=CACHE
)
pipe = StableDiffusionPipeline.from_pretrained(
    MODEL_ID,
    vae=vae,
    torch_dtype=dtype,
    safety_checker=None,
    requires_safety_checker=False,
    use_safetensors=True,
    cache_dir=CACHE,
)
pipe = pipe.to(device)
try:
    pipe.enable_attention_slicing()
except Exception:
    pass
try:
    pipe.enable_vae_slicing()
except Exception:
    pass
try:
    pipe.enable_vae_tiling()
except Exception:
    pass


def render(w, h):
    generator = torch.Generator(device=device).manual_seed(seed) if seed is not None else None
    return pipe(
        prompt=prompt,
        negative_prompt=negative,
        num_inference_steps=steps,
        guidance_scale=7.5,
        width=w,
        height=h,
        generator=generator,
    ).images[0]


try:
    image = render(width, height)
except RuntimeError as exc:
    # VRAM tidak cukup: turunkan resolusi dan bersihkan cache sekali.
    if "out of memory" not in str(exc).lower():
        raise
    gc.collect()
    if device == "cuda":
        torch.cuda.empty_cache()
    width, height = 768, 768
    image = render(width, height)

image.save(out, "PNG")
print(f"OK {out} {width}x{height} SUBJECT={subject} DEVICE={device} MODEL={MODEL_ID}")
