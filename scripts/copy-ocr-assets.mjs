// Copies the OCR engine files out of node_modules into public/ocr so the app
// serves them itself. Nothing is fetched from a CDN at runtime (privacy + offline).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nm = (...p) => path.join(root, 'node_modules', ...p);
const out = path.join(root, 'public', 'ocr');

const files = [
  [nm('tesseract.js', 'dist', 'worker.min.js'), 'worker.min.js'],
  // Three LSTM-only cores; the engine picks one by CPU feature detection.
  [nm('tesseract.js-core', 'tesseract-core-relaxedsimd-lstm.wasm.js'), 'core/tesseract-core-relaxedsimd-lstm.wasm.js'],
  [nm('tesseract.js-core', 'tesseract-core-simd-lstm.wasm.js'), 'core/tesseract-core-simd-lstm.wasm.js'],
  [nm('tesseract.js-core', 'tesseract-core-lstm.wasm.js'), 'core/tesseract-core-lstm.wasm.js'],
  // "best_int": quantised LSTM model, ~2.9 MB, good accuracy for screenshots.
  [nm('@tesseract.js-data', 'eng', '4.0.0_best_int', 'eng.traineddata.gz'), 'lang/eng.traineddata.gz'],
];

let missing = false;
for (const [src, rel] of files) {
  if (!fs.existsSync(src)) { console.warn(`[copy-ocr-assets] missing ${src}`); missing = true; continue; }
  const dest = path.join(out, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (!fs.existsSync(dest) || fs.statSync(dest).size !== fs.statSync(src).size) fs.copyFileSync(src, dest);
}
if (missing) { console.error('[copy-ocr-assets] some OCR assets are missing - run `npm install` first.'); process.exit(1); }
console.log('[copy-ocr-assets] OCR assets ready in public/ocr');
