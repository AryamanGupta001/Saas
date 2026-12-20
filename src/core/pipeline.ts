import type { AnalysisRequest, AnalysisResponse } from './analysis.worker';
import { analyzeImage } from './imageAnalysis';
import { recognize, recognizeCrop, type OcrProgress } from './ocr';
import { parsePrompt } from './promptParser';
import { selectText, type ManualSelection } from './selectionEngine';
import type { AnalysisResult, OcrResult, PixelImage, SelectionResult } from './types';

export const ACCEPTED_TYPES = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
export const MAX_FILE_BYTES = 40 * 1024 * 1024;
export const MAX_PIXELS = 80_000_000;

export class UserError extends Error {}

/** Validates the file and decodes it to RGBA pixels (EXIF orientation applied). */
export async function decodeImage(blob: Blob): Promise<PixelImage> {
  const type = (blob.type || '').toLowerCase();
  if (!ACCEPTED_TYPES.includes(type)) {
    throw new UserError(
      `"${type || 'unknown'}" is not supported. Use a PNG, JPG or WebP image (a screenshot or copied image works best).`,
    );
  }
  if (blob.size === 0) throw new UserError('That image is empty.');
  if (blob.size > MAX_FILE_BYTES) throw new UserError('That image is larger than 40 MB. Please crop or downscale it first.');
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  } catch {
    throw new UserError('The image could not be decoded. It may be corrupted or in an unsupported variant.');
  }
  try {
    if (bmp.width * bmp.height > MAX_PIXELS) throw new UserError('That image is extremely large (over 80 megapixels). Please downscale it.');
    const canvas = document.createElement('canvas');
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new UserError('Canvas is not available in this browser.');
    ctx.drawImage(bmp, 0, 0);
    const d = ctx.getImageData(0, 0, bmp.width, bmp.height);
    return { width: d.width, height: d.height, data: d.data };
  } finally {
    bmp.close();
  }
}

let analysisWorker: Worker | null = null;
let seq = 0;

/** Colour / shape analysis in a Web Worker (falls back to the main thread if workers are unavailable). */
export function analyse(image: PixelImage): Promise<AnalysisResult> {
  if (typeof Worker === 'undefined') return Promise.resolve(analyzeImage(image));
  return new Promise((resolve, reject) => {
    try {
      analysisWorker ??= new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      resolve(analyzeImage(image));
      return;
    }
    const w = analysisWorker;
    const id = ++seq;
    const onMsg = (e: MessageEvent<AnalysisResponse>) => {
      if (e.data.id !== id) return;
      w.removeEventListener('message', onMsg);
      w.removeEventListener('error', onErr);
      if (e.data.ok) resolve(e.data.result);
      else reject(new Error(e.data.error));
    };
    const onErr = (e: ErrorEvent) => {
      w.removeEventListener('message', onMsg);
      w.removeEventListener('error', onErr);
      analysisWorker = null;
      reject(new Error(e.message || 'Image analysis failed.'));
    };
    w.addEventListener('message', onMsg);
    w.addEventListener('error', onErr);
    const req: AnalysisRequest = { id, image: { width: image.width, height: image.height, data: new Uint8ClampedArray(image.data) } };
    w.postMessage(req, [req.image.data.buffer]);
  });
}

export interface Prepared {
  analysis: AnalysisResult;
  ocr: OcrResult;
}

/** Everything that does not depend on the instruction: analysis + OCR. Runs once per image. */
export async function prepare(image: PixelImage, onStage: OcrProgress): Promise<Prepared> {
  onStage({ status: 'Analysing colours and shapes', progress: 0.05 });
  const analysis = await analyse(image);
  const ocr = await recognize(analysis.ocrImage, (m) =>
    onStage({ status: m.status === 'recognizing text' ? 'Reading text' : cap(m.status), progress: 0.15 + m.progress * 0.85 }),
  );
  return { analysis, ocr };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Instruction + (optional) manual selection -> text. If the user drew a region and the main OCR pass
 * found no words in it, that region is re-read on its own at full resolution before giving up.
 */
export async function extract(
  prepared: Prepared,
  instruction: string,
  manual: ManualSelection,
): Promise<{ result: SelectionResult; query: ReturnType<typeof parsePrompt> }> {
  const query = parsePrompt(instruction);
  let result = selectText(prepared, query, manual);
  if (result.status === 'empty' && manual.region && !manual.wordIds?.size) {
    const crop = await recognizeCrop(prepared.analysis.ocrImage, manual.region);
    if (crop.words.length) {
      const r2 = selectText({ analysis: prepared.analysis, ocr: crop }, query, manual);
      if (r2.status === 'ok') {
        r2.messages.unshift('The full-image pass missed this area, so it was re-read on its own.');
        result = r2;
      }
    }
  }
  return { result, query };
}
