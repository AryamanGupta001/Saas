import { createWorker, type Worker as TessWorker } from 'tesseract.js';
import { rotateQuarterTurns } from './imaging/pixels';
import type { Box, OcrLine, OcrResult, OcrWord, PixelImage } from './types';

/**
 * OCR engine: Tesseract.js v7 (WASM + LSTM). It runs inside its OWN Web Worker, so recognition never
 * blocks the UI thread, and every file it needs is served from this site (see scripts/copy-ocr-assets.mjs):
 * nothing is fetched from a CDN and no image data leaves the browser.
 *
 * Why Tesseract.js rather than PaddleOCR.js: both were run on the same test images in a real browser.
 * Tesseract returns word-level boxes + confidences natively in a stable, documented structure,
 * needs one 2.9 MB model, and is a single dependency. See README "OCR engine choice".
 */

export type OcrProgress = (info: { status: string; progress: number }) => void;

let workerPromise: Promise<TessWorker> | null = null;
let currentProgress: OcrProgress | null = null;

const base = () => new URL(import.meta.env.BASE_URL || './', document.baseURI).href;

export class OcrAssetError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'OcrAssetError';
  }
}

export async function getWorker(): Promise<TessWorker> {
  if (!workerPromise) {
    const root = base();
    workerPromise = createWorker('eng', 1, {
      workerPath: `${root}ocr/worker.min.js`,
      corePath: `${root}ocr/core/`,
      langPath: `${root}ocr/lang`,
      gzip: true,
      // IndexedDB cache of the model after the first load (works offline afterwards).
      cacheMethod: 'write',
      logger: (m: { status: string; progress: number }) => currentProgress?.(m),
      errorHandler: () => undefined,
    }).catch((err: unknown) => {
      workerPromise = null;
      throw new OcrAssetError(
        'The OCR engine could not be loaded. If you are offline and this is your first visit, connect once so the engine files can be cached; otherwise reload the page.',
        { cause: err },
      );
    });
  }
  return workerPromise;
}

export function warmUpOcr(): void {
  void getWorker().catch(() => undefined);
}

export function imageToCanvas(img: PixelImage): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D is not available in this browser.');
  ctx.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  return c;
}

interface RawWord {
  text: string;
  confidence: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}
interface RawLine {
  text: string;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  words: RawWord[];
}
interface RawParagraph {
  lines: RawLine[];
}
interface RawBlock {
  paragraphs: RawParagraph[];
}

/** Maps a normalised box from the rotated frame back to the original (unrotated) frame. */
function unrotateBox(b: Box, turns: 0 | 1 | 2 | 3): Box {
  if (turns === 0) return b;
  const pt = (u: number, v: number): [number, number] =>
    turns === 1 ? [v, 1 - u] : turns === 2 ? [1 - u, 1 - v] : [1 - v, u];
  const [ax, ay] = pt(b.x0, b.y0);
  const [bx, by] = pt(b.x1, b.y1);
  return { x0: Math.min(ax, bx), y0: Math.min(ay, by), x1: Math.max(ax, bx), y1: Math.max(ay, by) };
}

function parseBlocks(blocks: RawBlock[] | null | undefined, w: number, h: number, turns: 0 | 1 | 2 | 3): OcrResult {
  const words: OcrWord[] = [];
  const lines: OcrLine[] = [];
  let paragraphId = 0;
  (blocks ?? []).forEach((block, blockId) => {
    for (const para of block.paragraphs ?? []) {
      paragraphId++;
      for (const line of para.lines ?? []) {
        const wordIds: number[] = [];
        const lineId = lines.length;
        for (const rw of line.words ?? []) {
          const text = (rw.text ?? '').trim();
          if (!text) continue;
          const box = unrotateBox(
            { x0: rw.bbox.x0 / w, y0: rw.bbox.y0 / h, x1: rw.bbox.x1 / w, y1: rw.bbox.y1 / h },
            turns,
          );
          const id = words.length;
          words.push({ id, text, confidence: rw.confidence, box, lineId, paragraphId, blockId });
          wordIds.push(id);
        }
        if (wordIds.length === 0) continue;
        const ws = wordIds.map((i) => words[i]);
        lines.push({
          id: lineId,
          text: ws.map((x) => x.text).join(' '),
          box: {
            x0: Math.min(...ws.map((x) => x.box.x0)),
            y0: Math.min(...ws.map((x) => x.box.y0)),
            x1: Math.max(...ws.map((x) => x.box.x1)),
            y1: Math.max(...ws.map((x) => x.box.y1)),
          },
          wordIds,
          paragraphId,
          blockId,
        });
      }
    }
  });
  const meanConfidence = words.length ? words.reduce((s, x) => s + x.confidence, 0) / words.length : 0;
  return { words, lines, meanConfidence, rotation: (turns * 90) as 0 | 90 | 180 | 270 };
}

async function recognizeOnce(img: PixelImage, turns: 0 | 1 | 2 | 3): Promise<OcrResult> {
  const worker = await getWorker();
  const src = turns === 0 ? img : rotateQuarterTurns(img, turns);
  const canvas = imageToCanvas(src);
  const res = await worker.recognize(canvas, {}, { blocks: true });
  return parseBlocks(res.data.blocks as unknown as RawBlock[], src.width, src.height, turns);
}

/** A reading is "good enough" when it has enough confident words. */
const score = (r: OcrResult) => r.words.filter((w) => w.confidence >= 60).length * (r.meanConfidence / 100);

/**
 * Runs OCR on the (greyscale, pre-processed) working image and returns word / line boxes
 * normalised to 0..1. If the first pass looks like nonsense (rotated photo), the image is retried
 * rotated by 90/180/270 degrees and the best reading wins; boxes are mapped back to the original
 * orientation either way.
 */
export async function recognize(img: PixelImage, onProgress?: OcrProgress): Promise<OcrResult> {
  currentProgress = onProgress ?? null;
  try {
    let best = await recognizeOnce(img, 0);
    const confident = best.words.length >= 3 && best.meanConfidence >= 65;
    if (!confident) {
      onProgress?.({ status: 'trying other orientations', progress: 0.5 });
      for (const turns of [1, 3, 2] as const) {
        const alt = await recognizeOnce(img, turns);
        if (score(alt) > score(best) * 1.5 + 1) best = alt;
      }
    }
    return best;
  } finally {
    currentProgress = null;
  }
}

/** OCR of a cropped part of the image (used when a manual region contains text the full pass missed). */
export async function recognizeCrop(img: PixelImage, box: Box, onProgress?: OcrProgress): Promise<OcrResult> {
  const pad = 0.004;
  const x0 = Math.max(0, Math.floor((box.x0 - pad) * img.width));
  const y0 = Math.max(0, Math.floor((box.y0 - pad) * img.height));
  const x1 = Math.min(img.width, Math.ceil((box.x1 + pad) * img.width));
  const y1 = Math.min(img.height, Math.ceil((box.y1 + pad) * img.height));
  const cw = x1 - x0;
  const ch = y1 - y0;
  if (cw < 4 || ch < 4) return { words: [], lines: [], meanConfidence: 0, rotation: 0 };
  const margin = 12;
  const out = new Uint8ClampedArray((cw + margin * 2) * (ch + margin * 2) * 4).fill(255);
  const W = cw + margin * 2;
  for (let y = 0; y < ch; y++) {
    const s = ((y0 + y) * img.width + x0) * 4;
    out.set(img.data.subarray(s, s + cw * 4), ((y + margin) * W + margin) * 4);
  }
  currentProgress = onProgress ?? null;
  try {
    const worker = await getWorker();
    const res = await worker.recognize(imageToCanvas({ width: W, height: ch + margin * 2, data: out }), {}, { blocks: true });
    const r = parseBlocks(res.data.blocks as unknown as RawBlock[], W, ch + margin * 2, 0);
    // map from the padded crop back to full-image normalised coordinates
    const mapBox = (b: Box): Box => ({
      x0: (x0 + b.x0 * W - margin) / img.width,
      x1: (x0 + b.x1 * W - margin) / img.width,
      y0: (y0 + b.y0 * (ch + margin * 2) - margin) / img.height,
      y1: (y0 + b.y1 * (ch + margin * 2) - margin) / img.height,
    });
    return {
      ...r,
      words: r.words.map((w) => ({ ...w, box: mapBox(w.box) })),
      lines: r.lines.map((l) => ({ ...l, box: mapBox(l.box) })),
    };
  } finally {
    currentProgress = null;
  }
}

export async function terminateOcr(): Promise<void> {
  if (!workerPromise) return;
  const w = await workerPromise.catch(() => null);
  workerPromise = null;
  await w?.terminate();
}
