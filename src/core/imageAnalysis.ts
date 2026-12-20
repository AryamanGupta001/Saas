import { detectHighlights } from './colorDetector';
import { detectEnclosures } from './shapeDetector';
import { chromaPlane, estimateGlyphHeight, flattenAlpha, lumaPlane, resize } from './imaging/pixels';
import type { AnalysisResult, HighlightRegion, PixelImage } from './types';

/** Longest side (px) of the working image. Big enough for OCR, small enough to stay fast. */
export const MAX_WORKING_SIDE = 2200;
/** Images whose text is tiny get upscaled so OCR has enough pixels per glyph. */
const TARGET_GLYPH_HEIGHT = 22;
const MAX_UPSCALE = 3;

export interface PrepareOptions {
  maxSide?: number;
}

/**
 * Normalises the image into ONE working resolution that the OCR image, the highlight map and the
 * enclosure map all share. Every result is stored as normalised (0..1) coordinates, so the link to
 * the original image is preserved no matter how the image was scaled.
 */
export function analyzeImage(source: PixelImage, opts: PrepareOptions = {}): AnalysisResult {
  const maxSide = opts.maxSide ?? MAX_WORKING_SIDE;
  let img = flattenAlpha({ width: source.width, height: source.height, data: new Uint8ClampedArray(source.data) });

  // 1. Cap huge images.
  const longest = Math.max(img.width, img.height);
  let scale = 1;
  if (longest > maxSide) {
    scale = maxSide / longest;
    img = resize(img, img.width * scale, img.height * scale);
  }

  // 2. Upscale small-text images so glyphs are ~TARGET_GLYPH_HEIGHT px (OCR accuracy drops below ~15px).
  let glyphH = estimateGlyphHeight(img);
  if (glyphH < TARGET_GLYPH_HEIGHT * 0.75) {
    const up = Math.min(MAX_UPSCALE, TARGET_GLYPH_HEIGHT / glyphH, maxSide / Math.max(img.width, img.height));
    if (up > 1.15) {
      img = resize(img, img.width * up, img.height * up);
      scale *= up;
      glyphH *= up;
    }
  }

  // 3. Colour analysis at working resolution.
  const chroma = chromaPlane(img);
  const hl = detectHighlights(img, glyphH, chroma);
  const sh = detectEnclosures(img, glyphH, hl.map, chroma);

  return {
    width: img.width,
    height: img.height,
    scale,
    glyphHeight: glyphH,
    highlights: hl.regions,
    highlightMap: hl.map,
    enclosures: sh.enclosures,
    enclosureMap: sh.map,
    ocrImage: toOcrImage(img, hl.map, hl.regions, sh.eraseMask),
    colorImage: img,
  };
}

/**
 * Builds the greyscale image handed to the OCR engine. Output is always DARK text on a LIGHT page:
 *  - highlight / button backgrounds are lifted to white, with the polarity decided per region
 *    (dark text on a marker colour vs. white text on a coloured button or dark-mode highlight);
 *    otherwise a mid-tone colour confuses the engine's binarisation and the whole line is dropped,
 *  - a dark page (dark-mode screenshot) is inverted,
 *  - pen strokes of detected circles / boxes are erased so they are not read as glyphs,
 *  - the luma range is stretched so faint text is pushed apart from the page.
 */
function toOcrImage(
  img: PixelImage,
  highlightMap: Uint8Array,
  regions: HighlightRegion[],
  eraseMask: Uint8Array,
): PixelImage {
  const luma = lumaPlane(img);
  const n = luma.length;

  // Per-region background luma and ink polarity.
  const bgLuma = new Float32Array(regions.length + 1).fill(255);
  for (const r of regions) bgLuma[r.id] = (r.rgb[0] * 299 + r.rgb[1] * 587 + r.rgb[2] * 114) / 1000;
  const lighter = new Uint32Array(regions.length + 1);
  const darker = new Uint32Array(regions.length + 1);
  let pageSum = 0;
  let pageCount = 0;
  for (let i = 0; i < n; i++) {
    const id = highlightMap[i];
    if (id) {
      const d = luma[i] - bgLuma[id];
      if (d > 35) lighter[id]++;
      else if (d < -35) darker[id]++;
    } else if (!eraseMask[i]) {
      pageSum += luma[i];
      pageCount++;
    }
  }
  const lightInk = new Uint8Array(regions.length + 1);
  for (const r of regions) lightInk[r.id] = lighter[r.id] > darker[r.id] ? 1 : 0;
  const darkPage = pageCount > 0 && pageSum / pageCount < 110;

  const flat = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (eraseMask[i]) {
      flat[i] = 255;
      continue;
    }
    const id = highlightMap[i];
    if (!id) {
      flat[i] = darkPage ? 255 - luma[i] : luma[i];
      continue;
    }
    const bg = Math.max(1, bgLuma[id]);
    if (lightInk[id]) {
      // light text on a coloured background: background -> 255, brightest text -> 0
      const v = 255 - ((luma[i] - bg) * 255) / Math.max(1, 255 - bg);
      flat[i] = Math.max(0, Math.min(255, v));
    } else {
      flat[i] = Math.min(255, (luma[i] * 255) / bg);
    }
  }

  // 1st / 99th percentile stretch
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) hist[flat[i]]++;
  const cut = n * 0.01;
  let lo = 0;
  let acc = 0;
  while (lo < 255 && (acc += hist[lo]) < cut) lo++;
  let hi = 255;
  acc = 0;
  while (hi > 0 && (acc += hist[hi]) < cut) hi--;
  const range = hi - lo;
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const v = range < 24 ? flat[i] : Math.max(0, Math.min(255, ((flat[i] - lo) * 255) / range));
    out[p] = out[p + 1] = out[p + 2] = v;
    out[p + 3] = 255;
  }
  return { width: img.width, height: img.height, data: out };
}
