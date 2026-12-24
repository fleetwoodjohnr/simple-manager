// The dock's icon tiles without any of GNOME's objects (Simple Manager): plain functions, tested in tests/unit/dock.test.ts.
import {luminance, mixHex} from './chromeLogic.js';

const SOLID = 128; // alpha from which a pixel counts as drawn; soft shadows are below it

/**
 * What an app's icon looks like, from its pixels: `full` is one that already is a filled tile (its picture reaches the
 * edges, squarely), so it needs no tile under it; everything else is a logo.
 * `reach` is how much of the width the drawn part takes, `color` its most typical strong color.
 */
export function iconShape(pixels, width, height, stride, channels) {
    let x1 = width, y1 = height, x2 = -1, y2 = -1, drawn = 0;
    const alpha = (x, y) => channels === 4 ? pixels[y * stride + x * 4 + 3] : 255;
    const bins = new Map();
    let dark = 0;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (alpha(x, y) < SOLID)
                continue;
            drawn++;
            x1 = Math.min(x1, x);
            x2 = Math.max(x2, x);
            y1 = Math.min(y1, y);
            y2 = Math.max(y2, y);
            const at = y * stride + x * channels, r = pixels[at], g = pixels[at + 1], b = pixels[at + 2];
            const most = Math.max(r, g, b), strength = most ? (most - Math.min(r, g, b)) / most * (most / 255) : 0;
            if (0.2126 * r + 0.7152 * g + 0.0722 * b < 70)
                dark++;
            // Colors that are nearly the same share a bin; gray hardly counts.
            const key = (r >> 5) << 6 | (g >> 5) << 3 | b >> 5, bin = bins.get(key) ?? [0, 0, 0, 0, 0];
            bin[0] += r;
            bin[1] += g;
            bin[2] += b;
            bin[3]++;
            bin[4] += strength + 0.02;
            bins.set(key, bin);
        }
    }
    if (!drawn)
        return null;
    const w = x2 - x1 + 1, h = y2 - y1 + 1, reach = Math.max(w / width, h / height);
    const best = [...bins.values()].sort((a, b) => b[4] - a[4])[0];
    const color = `#${best.slice(0, 3).map(sum => Math.round(sum / best[3]).toString(16).padStart(2, '0')).join('')}`;
    // A circle fills 79% of its square, a tile with round corners 90% or more.
    const full = drawn / (w * h) >= 0.88 && Math.min(w, h) / Math.max(w, h) >= 0.92 && reach >= 0.6;
    return {full, reach, color, dark: dark / drawn > 0.6};
}

/** The tile under a logo: tinted from the logo, dark on dark glass, unless the logo itself is too dark to be seen there. */
export function tileColors({color, dark}) {
    if (dark || luminance(color) < 0.03)
        return ['#f4f2fa', '#d9d5e6'];
    return [mixHex(color, '#2c2740', 0.62), mixHex(color, '#171424', 0.74)];
}

/** Sizes for an icon of `size`: the picture inside its tile, and the tile's corners. */
export function tileFit(shape, size) {
    return {radius: Math.round(size * 0.25), inner: Math.round(shape.full ? size / shape.reach : size * 0.68 / Math.max(0.7, shape.reach))};
}
