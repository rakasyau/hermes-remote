"""Generate Hermes Remote branding assets, Expo icons, and Android launcher WebPs/splash."""
import math
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[3]
MOBILE_DIR = Path(__file__).resolve().parents[1]
ASSETS_DIR = MOBILE_DIR / 'assets'
DOCS_ASSETS_DIR = ROOT / 'docs' / 'assets'
ANDROID_RES_DIR = MOBILE_DIR / 'android' / 'app' / 'src' / 'main' / 'res'

BG_DARK = (13, 16, 21, 255)        # #0D1015
BG_GLOW = (23, 36, 58, 255)        # #17243A
BORDER_COL = (39, 52, 73, 255)     # #273449
BLUE_LIGHT = (139, 208, 255, 255)  # #8BD0FF
BLUE_MID = (76, 141, 255, 255)     # #4C8DFF
BLUE_CORE = (98, 165, 255, 255)    # #62A5FF
BLUE_DEEP = (47, 107, 216, 255)    # #2F6BD8
BEACON_HI = (207, 228, 255, 255)   # #CFE4FF


def _draw_thick_polyline(draw: ImageDraw.ImageDraw, pts: list[tuple[float, float]], width: float, fill: tuple[int, int, int, int]):
    r = width / 2.0
    for i in range(len(pts) - 1):
        x1, y1 = pts[i]
        x2, y2 = pts[i + 1]
        draw.line([(x1, y1), (x2, y2)], fill=fill, width=round(width))
        draw.ellipse((x1 - r, y1 - r, x1 + r, y1 + r), fill=fill)
        draw.ellipse((x2 - r, y2 - r, x2 + r, y2 + r), fill=fill)


def _draw_thick_arc(
    draw: ImageDraw.ImageDraw,
    cx: float,
    cy: float,
    radius: float,
    start_deg: float,
    end_deg: float,
    width: float,
    fill: tuple[int, int, int, int],
    steps: int = 72,
):
    pts: list[tuple[float, float]] = []
    for i in range(steps + 1):
        ang = math.radians(start_deg + (end_deg - start_deg) * (i / steps))
        pts.append((cx + radius * math.cos(ang), cy + radius * math.sin(ang)))
    _draw_thick_polyline(draw, pts, width, fill)


def render_background(size: int) -> Image.Image:
    """Create the smooth radial slate background at final pixel resolution."""
    img = Image.new('RGBA', (size, size), BG_DARK)
    px = img.load()
    cx = size * 0.50
    cy = size * 0.42
    max_r = size * 0.62
    for y in range(size):
        dy = y - cy
        dy2 = dy * dy
        for x in range(size):
            dx = x - cx
            d = math.sqrt(dx * dx + dy2) / max_r
            t = max(0.0, 1.0 - min(1.0, d))
            t = t * t * (3.0 - 2.0 * t)
            r = round(BG_DARK[0] + (BG_GLOW[0] - BG_DARK[0]) * t)
            g = round(BG_DARK[1] + (BG_GLOW[1] - BG_DARK[1]) * t)
            b = round(BG_DARK[2] + (BG_GLOW[2] - BG_DARK[2]) * t)
            px[x, y] = (r, g, b, 255)
    return img


def render_glyph(size: int, monochrome: bool = False) -> Image.Image:
    """Render the transparent winged-H + signal arc glyph cleanly inside a 1024-unit virtual grid."""
    scale = 4
    hi = size * scale
    s = hi / 1024.0
    canvas = Image.new('RGBA', (hi, hi), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas)

    def col(rgba: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
        return (255, 255, 255, 255) if monochrome else rgba

    # Outer & inner wireless signal arcs centered above crossbar
    _draw_thick_arc(draw, 512 * s, 434 * s, 146 * s, -133, -47, 30 * s, col(BLUE_MID))
    _draw_thick_arc(draw, 512 * s, 434 * s, 86 * s, -131, -49, 28 * s, col(BLUE_LIGHT))
    br = 25 * s
    draw.ellipse((512 * s - br, 434 * s - br, 512 * s + br, 434 * s + br), fill=col(BEACON_HI))

    # Winged H pillars & crossbar (fits safely inside adaptive mask inner circle)
    _draw_thick_polyline(draw, [(274 * s, 336 * s), (354 * s, 396 * s), (354 * s, 706 * s)], 64 * s, col(BLUE_MID))
    _draw_thick_polyline(draw, [(750 * s, 336 * s), (670 * s, 396 * s), (670 * s, 706 * s)], 64 * s, col(BLUE_MID))

    # Subtle top wing edge sheen for depth on full-color icons
    if not monochrome:
        _draw_thick_polyline(draw, [(274 * s, 336 * s), (354 * s, 396 * s)], 36 * s, BLUE_LIGHT)
        _draw_thick_polyline(draw, [(750 * s, 336 * s), (670 * s, 396 * s)], 36 * s, BLUE_LIGHT)

    _draw_thick_polyline(draw, [(354 * s, 554 * s), (670 * s, 554 * s)], 60 * s, col(BLUE_CORE))
    nr = 13 * s
    draw.ellipse((512 * s - nr, 554 * s - nr, 512 * s + nr, 554 * s + nr), fill=col(BEACON_HI))

    return canvas.resize((size, size), Image.Resampling.LANCZOS)


def apply_squircle_mask(img: Image.Image, radius_ratio: float = 0.225, border: bool = True) -> Image.Image:
    size = img.size[0]
    hi = size * 4
    pad = round(size * 0.025) * 4 if border else 0
    rad = round(size * radius_ratio) * 4

    mask = Image.new('L', (hi, hi), 0)
    mdraw = ImageDraw.Draw(mask)
    mdraw.rounded_rectangle((pad, pad, hi - 1 - pad, hi - 1 - pad), radius=rad, fill=255)
    mask = mask.resize((size, size), Image.Resampling.LANCZOS)

    out = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)

    if border:
        bimg = Image.new('RGBA', (hi, hi), (0, 0, 0, 0))
        bdraw = ImageDraw.Draw(bimg)
        stroke = max(4, round(size * 0.014) * 4)
        bdraw.rounded_rectangle(
            (pad, pad, hi - 1 - pad, hi - 1 - pad),
            radius=rad,
            outline=BORDER_COL,
            width=stroke,
        )
        bimg = bimg.resize((size, size), Image.Resampling.LANCZOS)
        out = Image.alpha_composite(out, bimg)

    return out


def apply_circle_mask(img: Image.Image) -> Image.Image:
    size = img.size[0]
    hi = size * 4
    mask = Image.new('L', (hi, hi), 0)
    ImageDraw.Draw(mask).ellipse((4, 4, hi - 5, hi - 5), fill=255)
    mask = mask.resize((size, size), Image.Resampling.LANCZOS)
    out = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)
    return out


def main():
    DOCS_ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)

    bg_1024 = render_background(1024)
    fg_1024 = render_glyph(1024, monochrome=False)
    mono_1024 = render_glyph(1024, monochrome=True)
    full_1024 = Image.alpha_composite(bg_1024, fg_1024)

    # Expo & doc assets
    full_1024.save(ASSETS_DIR / 'icon.png', 'PNG')
    fg_1024.save(ASSETS_DIR / 'android-icon-foreground.png', 'PNG')
    bg_1024.save(ASSETS_DIR / 'android-icon-background.png', 'PNG')
    mono_1024.save(ASSETS_DIR / 'android-icon-monochrome.png', 'PNG')
    fg_1024.resize((512, 512), Image.Resampling.LANCZOS).save(ASSETS_DIR / 'splash-icon.png', 'PNG')

    squircle_512 = apply_squircle_mask(full_1024.resize((512, 512), Image.Resampling.LANCZOS))
    squircle_512.save(DOCS_ASSETS_DIR / 'logo.png', 'PNG')

    favicon_64 = apply_squircle_mask(full_1024.resize((64, 64), Image.Resampling.LANCZOS), border=False)
    favicon_64.save(ASSETS_DIR / 'favicon.png', 'PNG')

    # Android mipmap launcher icons (adaptive 108dp canvas = 1.5x of legacy 48dp crop -> safe zone matched)
    densities = {
        'mdpi': (48, 108),
        'hdpi': (72, 162),
        'xhdpi': (96, 216),
        'xxhdpi': (144, 324),
        'xxxhdpi': (192, 432),
    }
    for density, (legacy_px, adaptive_px) in densities.items():
        mdir = ANDROID_RES_DIR / f'mipmap-{density}'
        mdir.mkdir(parents=True, exist_ok=True)

        fg_1024.resize((adaptive_px, adaptive_px), Image.Resampling.LANCZOS).save(
            mdir / 'ic_launcher_foreground.webp', 'WEBP', quality=95, method=6
        )
        bg_1024.resize((adaptive_px, adaptive_px), Image.Resampling.LANCZOS).save(
            mdir / 'ic_launcher_background.webp', 'WEBP', quality=95, method=6
        )
        mono_1024.resize((adaptive_px, adaptive_px), Image.Resampling.LANCZOS).save(
            mdir / 'ic_launcher_monochrome.webp', 'WEBP', quality=95, method=6
        )

        # Crop inner 72% of adaptive icon cleanly for legacy launcher & round icons
        crop_margin = round(1024 * 0.14)
        cropped = full_1024.crop((crop_margin, crop_margin, 1024 - crop_margin, 1024 - crop_margin))
        legacy_base = cropped.resize((legacy_px, legacy_px), Image.Resampling.LANCZOS)
        apply_squircle_mask(legacy_base, radius_ratio=0.20, border=False).save(
            mdir / 'ic_launcher.webp', 'WEBP', quality=95, method=6
        )
        apply_circle_mask(legacy_base).save(
            mdir / 'ic_launcher_round.webp', 'WEBP', quality=95, method=6
        )

    # Non-stretched Android splash mark across drawables + centered layer-list XML
    splash_sizes = {
        'mdpi': 144,
        'hdpi': 216,
        'xhdpi': 288,
        'xxhdpi': 432,
        'xxxhdpi': 576,
    }
    for density, spx in splash_sizes.items():
        ddir = ANDROID_RES_DIR / f'drawable-{density}'
        ddir.mkdir(parents=True, exist_ok=True)
        old_logo = ddir / 'splashscreen_logo.png'
        if old_logo.exists():
            old_logo.unlink()
        fg_1024.resize((spx, spx), Image.Resampling.LANCZOS).save(ddir / 'splash_mark.png', 'PNG')

    drawable_dir = ANDROID_RES_DIR / 'drawable'
    drawable_dir.mkdir(parents=True, exist_ok=True)
    (drawable_dir / 'splashscreen_logo.xml').write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<layer-list xmlns:android="http://schemas.android.com/apk/res/android">\n'
        '  <item android:drawable="@color/splashscreen_background"/>\n'
        '  <item>\n'
        '    <bitmap android:gravity="center" android:src="@drawable/splash_mark"/>\n'
        '  </item>\n'
        '</layer-list>\n',
        encoding='utf-8',
    )

    colors_path = ANDROID_RES_DIR / 'values' / 'colors.xml'
    colors_path.write_text(
        '<resources>\n'
        '  <color name="splashscreen_background">#0D1015</color>\n'
        '  <color name="iconBackground">#0D1015</color>\n'
        '  <color name="colorPrimary">#4C8DFF</color>\n'
        '</resources>\n',
        encoding='utf-8',
    )

    print('ICONS_GENERATED_OK')


if __name__ == '__main__':
    main()
