"""Turn the generated JPEG into a clean square PNG icon with transparent corners.

The generator baked its transparency checkerboard into the JPEG, so the
background is removed by flood-filling from the corners and punching those
pixels out of the alpha channel.
"""
from PIL import Image, ImageDraw

SRC = "assets/icon.src"
OUT = "assets/icon.png"

image = Image.open(SRC).convert("RGB")
alpha = Image.new("L", image.size, 255)
src = image.load()
alpha_pixels = alpha.load()
width, height = image.size
for y in range(height):
    for x in range(width):
        r, g, b = src[x, y]
        if min(r, g, b) > 195 and max(r, g, b) - min(r, g, b) < 22:
            alpha_pixels[x, y] = 0

bbox = alpha.getbbox()
print("content bbox:", bbox)
art = image.crop(bbox)
mask = alpha.crop(bbox)

# Trim the light rim the JPEG left on the rounded edge.
inset = 9
art = art.crop((inset, inset, art.size[0] - inset, art.size[1] - inset))
mask = mask.crop((inset, inset, mask.size[0] - inset, mask.size[1] - inset))
art.putalpha(mask)

size = max(art.size)
canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
canvas.paste(art, ((size - art.size[0]) // 2, (size - art.size[1]) // 2), art)

# Round the outer corners so the icon reads well on both light and dark chrome.
# DSH rejects icon files above 256 KiB, so keep the shipped size modest.
target = 384
canvas = canvas.resize((target, target), Image.LANCZOS)
rounded = Image.new("L", (target, target), 0)
# Sit the clip edge slightly inside the artwork's own rounded edge so the
# generator's pale rim falls outside the mask (values tuned at 512px).
inset_edge = round(12 * target / 512)
radius = round(100 * target / 512)
ImageDraw.Draw(rounded).rounded_rectangle(
    (inset_edge, inset_edge, target - 1 - inset_edge, target - 1 - inset_edge), radius=radius, fill=255)
canvas.putalpha(Image.composite(canvas.getchannel("A"), Image.new("L", (target, target), 0), rounded))

canvas.save(OUT, "PNG", optimize=True)
canvas.resize((256, 256), Image.LANCZOS).save("assets/icon-256.png", "PNG", optimize=True)
print("saved", OUT, canvas.size, "corner alpha:", canvas.getpixel((0, 0))[3])