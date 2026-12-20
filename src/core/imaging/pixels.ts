import type { PixelImage } from '../types';
import { connectedComponents } from './morphology';

export function createImage(width: number, height: number, fill = 255): PixelImage {
  const data = new Uint8ClampedArray(width * height * 4);
  data.fill(fill);
  return { width, height, data };
}

/** Rec.601 luma plane, 0..255. */
export function lumaPlane(img: PixelImage): Uint8Array {
  const { data, width, height } = img;
  const out = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    out[i] = (data[p] * 299 + data[p + 1] * 587 + data[p + 2] * 114) / 1000;
  }
  return out;
}

/** max(R,G,B) - min(R,G,B) plane, 0..255. */
export function chromaPlane(img: PixelImage): Uint8Array {
  const { data, width, height } = img;
  const out = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    out[i] = Math.max(r, g, b) - Math.min(r, g, b);
  }
  return out;
}

/** Flattens any transparency onto white (screenshots from some tools have alpha). */
export function flattenAlpha(img: PixelImage): PixelImage {
  const d = img.data;
  for (let p = 0; p < d.length; p += 4) {
    const a = d[p + 3];
    if (a === 255) continue;
    const t = a / 255;
    d[p] = d[p] * t + 255 * (1 - t);
    d[p + 1] = d[p + 1] * t + 255 * (1 - t);
    d[p + 2] = d[p + 2] * t + 255 * (1 - t);
    d[p + 3] = 255;
  }
  return img;
}

/** Bilinear resample (good for upscaling) with box pre-filter when downscaling a lot. */
export function resize(img: PixelImage, newW: number, newH: number): PixelImage {
  newW = Math.max(1, Math.round(newW));
  newH = Math.max(1, Math.round(newH));
  if (newW === img.width && newH === img.height) return img;
  let src = img;
  // For strong downscaling, average in integer blocks first to avoid aliasing.
  const fx = Math.floor(src.width / newW);
  const fy = Math.floor(src.height / newH);
  if (fx >= 2 || fy >= 2) src = boxDownscale(src, Math.max(1, fx), Math.max(1, fy));
  const out = createImage(newW, newH);
  const sx = src.width / newW;
  const sy = src.height / newH;
  for (let y = 0; y < newH; y++) {
    const fyy = Math.min(src.height - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const y0 = Math.floor(fyy);
    const y1 = Math.min(src.height - 1, y0 + 1);
    const wy = fyy - y0;
    for (let x = 0; x < newW; x++) {
      const fxx = Math.min(src.width - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      const x0 = Math.floor(fxx);
      const x1 = Math.min(src.width - 1, x0 + 1);
      const wx = fxx - x0;
      const o = (y * newW + x) * 4;
      for (let c = 0; c < 3; c++) {
        const a = src.data[(y0 * src.width + x0) * 4 + c];
        const b = src.data[(y0 * src.width + x1) * 4 + c];
        const cc = src.data[(y1 * src.width + x0) * 4 + c];
        const d = src.data[(y1 * src.width + x1) * 4 + c];
        out.data[o + c] = (a * (1 - wx) + b * wx) * (1 - wy) + (cc * (1 - wx) + d * wx) * wy;
      }
      out.data[o + 3] = 255;
    }
  }
  return out;
}

function boxDownscale(img: PixelImage, fx: number, fy: number): PixelImage {
  const w = Math.floor(img.width / fx);
  const h = Math.floor(img.height / fy);
  const out = createImage(w, h);
  const n = fx * fy;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let dy = 0; dy < fy; dy++) {
        for (let dx = 0; dx < fx; dx++) {
          const p = ((y * fy + dy) * img.width + (x * fx + dx)) * 4;
          r += img.data[p];
          g += img.data[p + 1];
          b += img.data[p + 2];
        }
      }
      const o = (y * w + x) * 4;
      out.data[o] = r / n;
      out.data[o + 1] = g / n;
      out.data[o + 2] = b / n;
      out.data[o + 3] = 255;
    }
  }
  return out;
}

/** Rotates by quarter turns clockwise. */
export function rotateQuarterTurns(img: PixelImage, turns: 0 | 1 | 2 | 3): PixelImage {
  if (turns === 0) return img;
  const { width: w, height: h } = img;
  const swap = turns === 1 || turns === 3;
  const out = createImage(swap ? h : w, swap ? w : h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let nx: number;
      let ny: number;
      if (turns === 1) {
        nx = h - 1 - y;
        ny = x;
      } else if (turns === 2) {
        nx = w - 1 - x;
        ny = h - 1 - y;
      } else {
        nx = y;
        ny = w - 1 - x;
      }
      const s = (y * w + x) * 4;
      const d = (ny * out.width + nx) * 4;
      out.data[d] = img.data[s];
      out.data[d + 1] = img.data[s + 1];
      out.data[d + 2] = img.data[s + 2];
      out.data[d + 3] = 255;
    }
  }
  return out;
}

/** Otsu threshold of a luma plane (0..255). */
export function otsu(luma: Uint8Array): number {
  const hist = new Float64Array(256);
  for (let i = 0; i < luma.length; i++) hist[luma[i]]++;
  const total = luma.length;
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let threshold = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      threshold = t;
    }
  }
  return threshold;
}

/**
 * Estimates the typical glyph height (about cap / ascender height) in pixels, from the connected
 * components of dark ink. Robust to circles, highlights and images because it uses a percentile of
 * small-component heights. Falls back to a size-based guess when no text-like components exist.
 */
export function estimateGlyphHeight(img: PixelImage, luma = lumaPlane(img)): number {
  const { width: w, height: h } = img;
  const t = otsu(luma);
  // Ink is the minority class: if most pixels are dark, the page is dark-mode and ink is light.
  let dark = 0;
  for (let i = 0; i < luma.length; i++) if (luma[i] <= t) dark++;
  const inkIsDark = dark <= luma.length / 2;
  const ink = new Uint8Array(w * h);
  for (let i = 0; i < ink.length; i++) ink[i] = (inkIsDark ? luma[i] <= t : luma[i] > t) ? 1 : 0;
  const cc = connectedComponents(ink, w, h, 8);
  const heights: number[] = [];
  const maxH = h * 0.12;
  for (let l = 1; l <= cc.count; l++) {
    const bw = cc.maxX[l] - cc.minX[l] + 1;
    const bh = cc.maxY[l] - cc.minY[l] + 1;
    if (cc.area[l] < 6 || bh < 4 || bh > maxH || bw > bh * 6) continue;
    heights.push(bh);
  }
  if (heights.length < 4) return Math.max(10, Math.min(w, h) * 0.03);
  heights.sort((a, b) => a - b);
  return heights[Math.floor(heights.length * 0.75)];
}
