import { classifyInk, classifyRgb } from './colors';
import { chromaPlane } from './imaging/pixels';
import { close, connectedComponents, erode, fillHoles } from './imaging/morphology';
import type { Box, ColorName, HighlightRegion, InkColor, PixelImage } from './types';

const CHROMA_MIN = 30;
const MAX_REGIONS = 250;

export interface HighlightDetection {
  regions: HighlightRegion[];
  /** width*height, 0 = none, else HighlightRegion.id */
  map: Uint8Array;
}

/** Median of a sampled subset of values (fast enough for large masks). */
function sampledMedian(values: number[]): number {
  if (values.length === 0) return 0;
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)];
}

/** Most common colour (4 bits / channel) and the share of pixels near it. */
export function dominantColor(img: PixelImage): { rgb: [number, number, number]; share: number } {
  const { data, width, height } = img;
  const bins = new Uint32Array(4096);
  const step = Math.max(1, Math.floor((width * height) / 200000));
  let n = 0;
  for (let i = 0; i < width * height; i += step) {
    const p = i * 4;
    bins[((data[p] >> 4) << 8) | ((data[p + 1] >> 4) << 4) | (data[p + 2] >> 4)]++;
    n++;
  }
  let best = 0;
  for (let b = 1; b < 4096; b++) if (bins[b] > bins[best]) best = b;
  return {
    rgb: [((best >> 8) << 4) + 8, (((best >> 4) & 15) << 4) + 8, ((best & 15) << 4) + 8],
    share: bins[best] / n,
  };
}

/**
 * Finds text highlighted with a marker / selection colour.
 *
 * Idea: a highlight is a large, tall, uniformly coloured BLOCK whose interior contains small
 * "holes" where the glyphs are. Coloured text is the opposite: thin strokes. We
 *   1. mask chromatic pixels (not grey, not the page background),
 *   2. close + fill small holes so the glyphs inside a highlight are absorbed,
 *   3. keep components that are tall/wide enough, densely filled, and that survive an erosion
 *      sized to the glyph stroke (thin coloured letters vanish, real highlights do not).
 */
export function detectHighlights(img: PixelImage, glyphH: number, chroma = chromaPlane(img)): HighlightDetection {
  const { width: w, height: h, data } = img;
  const n = w * h;
  const m0 = new Uint8Array(n);
  for (let i = 0; i < n; i++) m0[i] = chroma[i] >= CHROMA_MIN ? 1 : 0;

  // Exclude a coloured page background (e.g. a pale yellow paper) so only things on it count.
  const dom = dominantColor(img);
  if (dom.share > 0.35 && Math.max(...dom.rgb) - Math.min(...dom.rgb) >= CHROMA_MIN) {
    for (let i = 0; i < n; i++) {
      if (!m0[i]) continue;
      const p = i * 4;
      const d = Math.max(
        Math.abs(data[p] - dom.rgb[0]),
        Math.abs(data[p + 1] - dom.rgb[1]),
        Math.abs(data[p + 2] - dom.rgb[2]),
      );
      if (d < 36) m0[i] = 0;
    }
  }

  const rClose = Math.max(1, Math.round(glyphH * 0.12));
  const filled = fillHoles(close(m0, w, h, rClose), w, h, Math.round(glyphH * glyphH * 3));
  const core = erode(filled, w, h, Math.max(1, Math.round(glyphH * 0.26)));
  const cc = connectedComponents(filled, w, h, 4);

  const coreCount = new Int32Array(cc.count + 1);
  const origCount = new Int32Array(cc.count + 1);
  for (let i = 0; i < n; i++) {
    const l = cc.labels[i];
    if (!l) continue;
    if (core[i]) coreCount[l]++;
    if (m0[i]) origCount[l]++;
  }

  type Cand = { label: number; area: number };
  const cands: Cand[] = [];
  const minDim = Math.max(5, glyphH * 0.75);
  for (let l = 1; l <= cc.count; l++) {
    const bw = cc.maxX[l] - cc.minX[l] + 1;
    const bh = cc.maxY[l] - cc.minY[l] + 1;
    const area = cc.area[l];
    if (bw < minDim || bh < minDim) continue;
    if (area > n * 0.6) continue; // page-sized colour field, not a highlight
    if (area / (bw * bh) < 0.72) continue; // not block-like
    if (coreCount[l] / area < 0.3) continue; // too thin: coloured text strokes, lines
    if (origCount[l] / area < 0.3) continue; // mostly hole: not a coloured block
    cands.push({ label: l, area });
  }
  cands.sort((a, b) => b.area - a.area);

  const map = new Uint8Array(n);
  const regions: HighlightRegion[] = [];
  const labelToId = new Map<number, number>();

  // Gather sampled colour of the chromatic pixels per candidate component.
  const wanted = new Set(cands.map((c) => c.label));
  const samples = new Map<number, [number[], number[], number[]]>();
  const stepFor = (area: number) => Math.max(1, Math.floor(area / 4000));
  const counters = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const l = cc.labels[i];
    if (!l || !m0[i] || !wanted.has(l)) continue;
    const c = (counters.get(l) ?? 0) + 1;
    counters.set(l, c);
    if (c % stepFor(cc.area[l]) !== 0) continue;
    let s = samples.get(l);
    if (!s) samples.set(l, (s = [[], [], []]));
    const p = i * 4;
    s[0].push(data[p]);
    s[1].push(data[p + 1]);
    s[2].push(data[p + 2]);
  }

  for (const cand of cands) {
    if (regions.length >= MAX_REGIONS) break;
    const s = samples.get(cand.label);
    if (!s || s[0].length < 8) continue;
    const rgb: [number, number, number] = [sampledMedian(s[0]), sampledMedian(s[1]), sampledMedian(s[2])];
    if (Math.max(...rgb) - Math.min(...rgb) < CHROMA_MIN) continue;
    // Uniformity: most chromatic pixels should be close to the median colour.
    let near = 0;
    for (let k = 0; k < s[0].length; k++) {
      if (Math.abs(s[0][k] - rgb[0]) + Math.abs(s[1][k] - rgb[1]) + Math.abs(s[2][k] - rgb[2]) < 60) near++;
    }
    if (near / s[0].length < 0.5) continue;

    const id = regions.length + 1;
    labelToId.set(cand.label, id);
    const l = cand.label;
    const box: Box = {
      x0: cc.minX[l] / w,
      y0: cc.minY[l] / h,
      x1: (cc.maxX[l] + 1) / w,
      y1: (cc.maxY[l] + 1) / h,
    };
    regions.push({ id, color: classifyRgb(rgb[0], rgb[1], rgb[2]), box, rgb, area: cand.area });
  }
  for (let i = 0; i < n; i++) {
    const l = cc.labels[i];
    if (l) {
      const id = labelToId.get(l);
      if (id) map[i] = id;
    }
  }
  return { regions, map };
}

/**
 * Classifies the colour of the INK (the glyph pixels) inside a word box, ignoring the
 * background behind it. Lets "blue text" be told apart from "text on a blue highlight".
 */
export function classifyWordInk(img: PixelImage, box: Box): { color: InkColor; ratio: number } | null {
  const { width: w, height: h, data } = img;
  const x0 = Math.max(0, Math.floor(box.x0 * w));
  const x1 = Math.min(w, Math.ceil(box.x1 * w));
  const y0 = Math.max(0, Math.floor(box.y0 * h));
  const y1 = Math.min(h, Math.ceil(box.y1 * h));
  if (x1 - x0 < 2 || y1 - y0 < 2) return null;

  // Background = most common colour in the box.
  const bins = new Uint32Array(4096);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const p = (y * w + x) * 4;
      bins[((data[p] >> 4) << 8) | ((data[p + 1] >> 4) << 4) | (data[p + 2] >> 4)]++;
    }
  }
  let best = 0;
  for (let b = 1; b < 4096; b++) if (bins[b] > bins[best]) best = b;
  const bg = [((best >> 8) << 4) + 8, (((best >> 4) & 15) << 4) + 8, ((best & 15) << 4) + 8];

  const R: number[] = [];
  const G: number[] = [];
  const B: number[] = [];
  let ink = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const p = (y * w + x) * 4;
      const d = Math.max(Math.abs(data[p] - bg[0]), Math.abs(data[p + 1] - bg[1]), Math.abs(data[p + 2] - bg[2]));
      if (d < 90) continue;
      ink++;
      const ch = Math.max(data[p], data[p + 1], data[p + 2]) - Math.min(data[p], data[p + 1], data[p + 2]);
      if (ch >= 50) {
        R.push(data[p]);
        G.push(data[p + 1]);
        B.push(data[p + 2]);
      }
    }
  }
  if (ink < 6) return null;
  const ratio = R.length / ink;
  if (ratio >= 0.5) {
    const color = classifyInk(sampledMedian(R), sampledMedian(G), sampledMedian(B));
    return { color, ratio };
  }
  // Neutral ink: report by darkness of the ink pixels.
  return { color: 'black', ratio: 1 - ratio };
}

export function isColorName(c: InkColor): c is ColorName {
  return c !== 'black' && c !== 'gray' && c !== 'white';
}
