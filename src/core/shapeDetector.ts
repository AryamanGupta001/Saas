import { classifyRgb } from './colors';
import { chromaPlane } from './imaging/pixels';
import { connectedComponents, dilate, floodFromBorder } from './imaging/morphology';
import type { Box, Enclosure, PixelImage, ShapeKind } from './types';

const CHROMA_MIN = 40;

export interface EnclosureDetection {
  enclosures: Enclosure[];
  /** width*height, 0 = none, else Enclosure.id (interior pixels only). */
  map: Uint8Array;
  /** width*height, 1 where a detected loop's pen stroke is; used to erase it before OCR. */
  eraseMask: Uint8Array;
}

function median(v: number[]): number {
  if (v.length === 0) return 0;
  v.sort((a, b) => a - b);
  return v[Math.floor(v.length / 2)];
}

/**
 * Detects closed loops drawn in a pen colour (circles, ellipses, rectangles, free-form loops)
 * and returns their INTERIOR as a label map.
 *
 * Method (pure TypeScript, no OpenCV needed for this):
 *   1. Stroke mask = saturated pixels that are not part of a highlight block.
 *   2. Dilate by a fraction of the glyph height so small gaps in a hand-drawn loop close.
 *   3. Background not reachable from the image border is "enclosed" -> candidate interiors.
 *   4. Reject interiors that are glyph-sized (the hole inside an "o"), or whose surrounding
 *      stroke is a filled blob rather than a thin line.
 *   5. Classify by how much of the bounding box the interior fills:
 *      ~0.785 = ellipse/circle, ~1.0 = rectangle, otherwise a free-form loop.
 *
 * Loops drawn in black/grey are NOT auto-detected, because black ink is indistinguishable from the
 * text itself at this level; the UI offers manual region selection for those.
 */
export function detectEnclosures(
  img: PixelImage,
  glyphH: number,
  highlightMap: Uint8Array,
  chroma = chromaPlane(img),
): EnclosureDetection {
  const { width: w, height: h, data } = img;
  const n = w * h;
  const stroke = new Uint8Array(n);
  let strokeCount = 0;
  for (let i = 0; i < n; i++) {
    if (chroma[i] >= CHROMA_MIN && !highlightMap[i]) {
      stroke[i] = 1;
      strokeCount++;
    }
  }
  const empty: EnclosureDetection = { enclosures: [], map: new Uint8Array(n), eraseMask: new Uint8Array(n) };
  if (strokeCount < glyphH * 6) return empty;

  const r = Math.max(2, Math.round(glyphH * 0.22));
  const D = dilate(stroke, w, h, r);
  const outside = floodFromBorder(D, w, h);

  const hole = new Uint8Array(n);
  for (let i = 0; i < n; i++) hole[i] = !D[i] && !outside[i] ? 1 : 0;
  const holes = connectedComponents(hole, w, h, 4);
  if (holes.count === 0) return empty;
  const rings = connectedComponents(D, w, h, 8);

  // First (top-left-most) pixel of every hole -> the pixel above it belongs to its surrounding ring.
  const firstPixel = new Int32Array(holes.count + 1).fill(-1);
  for (let i = 0; i < n; i++) {
    const l = holes.labels[i];
    if (l && firstPixel[l] < 0) firstPixel[l] = i;
  }

  const enclosures: Enclosure[] = [];
  const map = new Uint8Array(n);
  const acceptedRings = new Set<number>();
  const minHoleDim = glyphH * 1.1;

  // Strokes per ring: count + colour samples (sampled to stay cheap).
  const ringStroke = new Int32Array(rings.count + 1);
  for (let i = 0; i < n; i++) if (stroke[i] && rings.labels[i]) ringStroke[rings.labels[i]]++;

  for (let l = 1; l <= holes.count; l++) {
    const bw = holes.maxX[l] - holes.minX[l] + 1;
    const bh = holes.maxY[l] - holes.minY[l] + 1;
    const area = holes.area[l];
    if (bw < minHoleDim * 1.5 || bh < minHoleDim) continue; // glyph counters and tiny gaps
    if (area < glyphH * glyphH * 1.5) continue;
    if (area > n * 0.6) continue;

    const fp = firstPixel[l];
    if (fp < 0 || fp < w) continue;
    const ringLabel = rings.labels[fp - w];
    if (!ringLabel) continue;

    // The ring must be a thin line around the interior, not a big filled coloured object.
    const rbw = rings.maxX[ringLabel] - rings.minX[ringLabel] + 1;
    const rbh = rings.maxY[ringLabel] - rings.minY[ringLabel] + 1;
    if (ringStroke[ringLabel] / (rbw * rbh) > 0.35) continue;
    // ... and it must actually surround the hole (interior bbox lies inside the ring bbox).
    if (holes.minX[l] < rings.minX[ringLabel] || holes.maxX[l] > rings.maxX[ringLabel]) continue;

    const fill = area / (bw * bh);
    const aspect = bw / bh;
    let shape: ShapeKind;
    if (fill >= 0.9) shape = 'rectangle';
    else if (fill >= 0.66 && fill <= 0.88) shape = aspect > 0.8 && aspect < 1.25 ? 'circle' : 'ellipse';
    else shape = 'loop';

    // Stroke colour: sample this ring's saturated pixels near the interior.
    const R: number[] = [];
    const G: number[] = [];
    const B: number[] = [];
    const pad = r + Math.ceil(glyphH * 0.4);
    const sx0 = Math.max(0, holes.minX[l] - pad);
    const sx1 = Math.min(w - 1, holes.maxX[l] + pad);
    const sy0 = Math.max(0, holes.minY[l] - pad);
    const sy1 = Math.min(h - 1, holes.maxY[l] + pad);
    let seen = 0;
    for (let y = sy0; y <= sy1; y++) {
      for (let x = sx0; x <= sx1; x++) {
        const i = y * w + x;
        if (!stroke[i] || rings.labels[i] !== ringLabel) continue;
        if (++seen % 3 !== 0 && R.length > 200) continue;
        R.push(data[i * 4]);
        G.push(data[i * 4 + 1]);
        B.push(data[i * 4 + 2]);
      }
    }
    if (R.length < 8) continue;
    const rgb: [number, number, number] = [median(R), median(G), median(B)];

    const id = enclosures.length + 1;
    if (id > 250) break;
    const box: Box = {
      x0: holes.minX[l] / w,
      y0: holes.minY[l] / h,
      x1: (holes.maxX[l] + 1) / w,
      y1: (holes.maxY[l] + 1) / h,
    };
    enclosures.push({ id, color: classifyRgb(rgb[0], rgb[1], rgb[2]), shape, box, rgb });
    acceptedRings.add(ringLabel);
    for (let y = holes.minY[l]; y <= holes.maxY[l]; y++) {
      for (let x = holes.minX[l]; x <= holes.maxX[l]; x++) {
        if (holes.labels[y * w + x] === l) map[y * w + x] = id;
      }
    }
  }

  // Pen strokes of accepted loops (+1px halo for anti-aliasing) so OCR does not read them as glyphs.
  const raw = new Uint8Array(n);
  if (acceptedRings.size > 0) {
    for (let i = 0; i < n; i++) if (stroke[i] && acceptedRings.has(rings.labels[i])) raw[i] = 1;
  }
  const eraseMask = acceptedRings.size > 0 ? dilate(raw, w, h, 2) : raw;
  return { enclosures, map, eraseMask };
}
