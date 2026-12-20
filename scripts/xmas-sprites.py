"""scripts/xmas-sprites.py — Builds the pixel portraits for the Christmas
banner on the Character sheet tab (public/xmas-banner.js).

Each character's portrait is cropped to head and shoulders, shrunk to a
32 x 32 sprite with a small palette and cut to a circle (a bauble on the
banner's garland). Only characters with a portrait are on the banner.
Writes public/xmas-sprites.png (one row of sprites) and
public/xmas-sprites.json (character name -> column).

Run by hand when portraits change; needs Pillow:
    python scripts/xmas-sprites.py C:/path/to/portraits [preview.png]

Portrait files are named after the character's first name (Quor.jpg).
"""

import json
import os
import sys

from PIL import Image, ImageEnhance

SIZE = 32
COLORS = 18
HERE = os.path.dirname(os.path.abspath(__file__))
OUT_PNG = os.path.join(HERE, '..', 'public', 'xmas-sprites.png')
OUT_JSON = os.path.join(HERE, '..', 'public', 'xmas-sprites.json')

# name: the character's full name as in the panel (the banner matches on it).
# file: the portrait's file name without extension.
# crop: (centre x, centre y) as fractions of the width and height, and the
#       square's side as a fraction of the shorter side.
# bright: lightens a dark portrait (1 = as it is).
CHARACTERS = [
    {'name': 'Eldarion Faen Amakire', 'file': 'Eldarion', 'crop': (0.36, 0.11, 0.26)},
    {'name': 'Tarbul', 'file': 'Tarbul', 'crop': (0.46, 0.09, 0.32)},
    {'name': 'Ev', 'file': 'Ev', 'crop': (0.65, 0.24, 0.45)},
    {'name': "Qual'danis Eversong", 'file': 'Qual', 'crop': (0.56, 0.21, 0.30)},
    {'name': 'Shi\u2019nnitra Vae\u2019Lhar', 'file': "shi'nnitra", 'crop': (0.49, 0.26, 0.36)},
    {'name': 'Gustav "Wielki Illuzo" Einskisson', 'file': 'Gustav', 'crop': (0.5, 0.50, 0.85)},
    {'name': 'Heanor Indirion III', 'file': 'Heanor', 'crop': (0.5, 0.45, 0.88)},
    {'name': 'Lor', 'file': 'Lor', 'crop': (0.47, 0.50, 0.90)},
    {'name': 'Eberon', 'file': 'Eberon', 'crop': (0.34, 0.14, 0.36), 'bright': 1.9},
    {'name': 'Belladona Civiti', 'file': 'Belladona', 'crop': (0.73, 0.21, 0.45)},
    {'name': 'Quor', 'file': 'Quor', 'crop': (0.34, 0.19, 0.40), 'bright': 1.4},
    {'name': 'Teves Istari', 'file': 'Teves', 'crop': (0.66, 0.19, 0.40)},
    {'name': 'Meissa Vaelisarien', 'file': 'Meissa', 'crop': (0.53, 0.36, 0.5)},
    {'name': 'Nara z plemienia Lisa', 'file': 'Nara', 'crop': (0.45, 0.13, 0.33)},
    {'name': 'Edgar Warsnout', 'file': 'Edgar', 'crop': (0.605, 0.26, 0.42)},
    {'name': 'Yostor Urraden', 'file': 'Yostor', 'crop': (0.48, 0.17, 0.3)},
    {'name': 'Anya Drossel', 'file': 'Anya', 'crop': (0.48, 0.08, 0.22)},
    {'name': 'Vesper Blackthorn', 'file': 'Vesper', 'crop': (0.52, 0.15, 0.34), 'bright': 1.6},
    {'name': 'Viera Thorn', 'file': 'Viera', 'crop': (0.5, 0.46, 0.60)},
    {'name': 'Ampesh Shakris', 'file': 'Ampesh', 'crop': (0.5, 0.29, 0.40)},
    {'name': 'Cuno Tesu', 'file': 'Cuno', 'crop': (0.5, 0.46, 0.85)},
    {'name': 'Baglis Unraidir', 'file': 'Baglis', 'crop': (0.45, 0.30, 0.46)},
    {'name': 'Bixtarvy Jooknip Timzust Arn Dalakpart', 'file': 'Bixtarvy', 'crop': (0.44, 0.17, 0.38)},
]


def circle_mask():
    mask = Image.new('L', (SIZE, SIZE), 0)
    centre = (SIZE - 1) / 2
    for y in range(SIZE):
        for x in range(SIZE):
            if (x - centre) ** 2 + (y - centre) ** 2 <= (SIZE / 2 - 0.3) ** 2:
                mask.putpixel((x, y), 255)
    return mask


def find_file(folder, stem):
    for name in os.listdir(folder):
        base, ext = os.path.splitext(name)
        if base.lower() == stem.lower() and ext.lower() in ('.png', '.jpg', '.jpeg', '.webp'):
            return os.path.join(folder, name)
    raise SystemExit(f'No portrait for {stem} in {folder}')


def from_portrait(path, crop, bright=1.0):
    image = Image.open(path).convert('RGB')
    width, height = image.size
    cx, cy, side = crop
    side_px = side * min(width, height)
    left = max(0, min(width - side_px, cx * width - side_px / 2))
    top = max(0, min(height - side_px, cy * height - side_px / 2))
    image = image.crop((round(left), round(top), round(left + side_px), round(top + side_px)))
    # Two steps keep faces readable: a smooth shrink, then a hard one.
    image = image.resize((SIZE * 4, SIZE * 4), Image.LANCZOS).resize((SIZE, SIZE), Image.BOX)
    image = ImageEnhance.Brightness(image).enhance(bright)
    image = ImageEnhance.Color(image).enhance(1.25)
    image = ImageEnhance.Contrast(image).enhance(1.15)
    image = image.quantize(colors=COLORS, method=Image.MEDIANCUT, dither=Image.NONE).convert('RGB')
    return image


def main():
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    folder = sys.argv[1]
    mask = circle_mask()
    atlas = Image.new('RGBA', (SIZE * len(CHARACTERS), SIZE), (0, 0, 0, 0))
    manifest = []
    for index, entry in enumerate(CHARACTERS):
        sprite = from_portrait(find_file(folder, entry['file']), entry['crop'], entry.get('bright', 1.0))
        sprite = sprite.convert('RGBA')
        sprite.putalpha(mask)
        atlas.paste(sprite, (index * SIZE, 0))
        manifest.append({'name': entry['name'], 'index': index})
    atlas.save(OUT_PNG, optimize=True)
    with open(OUT_JSON, 'w', encoding='utf-8') as out:
        json.dump({'size': SIZE, 'sprites': manifest}, out, ensure_ascii=False, indent=1)
        out.write('\n')
    if len(sys.argv) > 2:
        columns = 9
        preview = Image.new('RGBA', (SIZE * columns, SIZE * ((len(CHARACTERS) + columns - 1) // columns)), (240, 240, 240, 255))
        for index in range(len(CHARACTERS)):
            preview.paste(atlas.crop((index * SIZE, 0, (index + 1) * SIZE, SIZE)), ((index % columns) * SIZE, (index // columns) * SIZE))
        preview.resize((preview.width * 6, preview.height * 6), Image.NEAREST).save(sys.argv[2])
    print(f'{len(CHARACTERS)} sprites -> {os.path.normpath(OUT_PNG)}')


if __name__ == '__main__':
    main()
