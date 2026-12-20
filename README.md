# SnapText

**Paste an image. Tell us what to extract.** SnapText pulls out *only* the text you ask for:
"the blue-highlighted text", "the top-right corner", "the text inside the red circle", "only the email
addresses", "yellow highlight from the bottom half"...

Everything runs **in your browser**. There is no backend, no database, no account, no paid API and no
upload: the OCR engine, the colour/shape analysis and the instruction parser are all local code.

## Use it

1. Copy an image or take a screenshot (`Ctrl/⌘ + C`, or Win+Shift+S / ⌘+Shift+4 to clipboard).
2. Open SnapText and press `Ctrl/⌘ + V` (or drag & drop, or **upload a file**, or the **Paste from clipboard** button).
3. Type what you want and press **Enter**. OCR starts as soon as the image arrives, so the answer is usually instant.
4. **Copy**. Green boxes on the image show exactly which words were selected.

If automatic selection fails, **drag a rectangle** on the image (on touch screens press *Select region* first),
or press *Show detected text* and **click lines** to pick them. Manual selection always works and can be
combined with an instruction (or used with an empty instruction).

### What you can say

| Kind | Examples |
|---|---|
| Everything | "extract all text" |
| Position | "top-right corner", "bottom half", "left side", "upper left", "footer", "centre" |
| Highlight colour | "blue-highlighted", "highlighted in yellow", "pink marker", "any highlighted text" |
| Text colour | "the red text" (the *font* colour, as opposed to a highlight) |
| Circle / box | "inside the red circle", "boxed text", "the blue ellipse" |
| Text type | "phone numbers", "email addresses", "dates", "URLs", "prices / currency values", "order ID / numeric identifiers" |
| Heading | "the heading", "the title" |
| Combined | "yellow-highlighted text from the bottom half", "email addresses in the top half" |

Conditions are AND-ed. Anything the parser cannot map to a filter is **reported, not guessed**: you get an
explanation and the manual-selection fallback instead of invented output.

## Run locally

```bash
npm install        # also copies the OCR engine + English model into public/ocr (postinstall)
npm run dev        # http://localhost:5173
npm run build      # type-checks, then builds to dist/
npm run preview    # serve dist/ locally
```

Requires Node 20+ (developed on Node 22).

## Tests

```bash
npm test               # 20 unit tests (prompt parser, text-type matchers)
npm run build && npm run test:e2e      # 51 end-to-end checks against the production build
npm run test:offline                   # reload + extract with the network disabled
```

The end-to-end tests drive the real app in headless Chromium: real `Ctrl+V` with the real clipboard, drag & drop,
file upload, mouse-drag region selection, a Pixel 5 emulation, and a network log asserting that **no request ever left
the app's origin and no POST/PUT/PATCH was ever made**. They compare extracted text with ground truth from
generated fixtures in `test/fixtures/` (highlights, hand-wobbled circles, a circle with a gap, dark mode, rotated
90°, a 4200×3000 page, a UI-style screenshot, low-contrast + blur + 3° skew, and structured data).
Fixtures are synthetic. See *Limitations*.

## Deploy (free static hosting)

The output in `dist/` is plain static files (built with relative paths, so it works at a domain root or under a sub-path).

- **GitHub Pages**: push to `main` with the included `.github/workflows/deploy.yml`, and set *Settings → Pages → Source → GitHub Actions*.
- **Cloudflare Pages**: connect the repo; build command `npm run build`, output directory `dist`.
- **Netlify / any static host**: upload `dist/`.

No environment variables or secrets exist. The first visit downloads about 11 MB (engine + model); a service worker
(`public/sw.js`) caches it so later visits, including offline ones, are instant. Cloudflare Pages' 25 MB per-file limit is not an issue (largest file ≈ 4 MB).

## Architecture

```
src/
  App.tsx                    one-page UI + state; global paste / drop handling
  clipboard.ts               ClipboardHandler: paste, drop, picker -> image Blob or a clear error
  components/
    ImageViewer.tsx          image + normalised-coordinate SVG overlay, drag-to-select, click-to-pick
    ResultPanel.tsx          ResultRenderer: text, Copy, Select all, Clear, warnings, confidence
  core/                      UI-free, unit-testable
    pipeline.ts              decode -> analysis (Web Worker) -> OCR -> extract
    analysis.worker.ts       runs colour/shape analysis off the UI thread
    imageAnalysis.ts         ImageProcessor: resize/upscale, one working resolution, OCR-image preparation
    colorDetector.ts         ColorDetector: highlight blocks vs coloured text strokes; ink colour of a word
    shapeDetector.ts         ShapeDetector: closed coloured loops -> circle / ellipse / rectangle / loop
    ocr.ts                   OCRService: Tesseract.js (own worker), word/line boxes, rotation retry
    promptParser.ts          PromptParser: deterministic English instruction -> SelectionQuery
    textTypes.ts             phone / email / date / URL / currency / identifier matchers + validation
    selectionEngine.ts       SelectionEngine: filters OCR words, keeps reading order, builds text
    imaging/                 pure typed-array pixel + morphology primitives (no DOM)
public/sw.js                 offline cache (same-origin GET only)
scripts/copy-ocr-assets.mjs  copies engine + model from node_modules to public/ocr (nothing loads from a CDN)
```

**Coordinates.** Every box (OCR words, highlights, circles, your manual region) is stored *normalised* (0-1) relative to the
image, so large images can be downscaled and tiny text upscaled for OCR without losing the link to the original.
If an image had to be rotated to be readable (90/180/270°), boxes are mapped back to the orientation you see.

**How highlights are told from coloured text.** A highlight is a large, uniformly coloured *block* with small holes where the
glyphs are; coloured text is thin strokes. Chromatic pixels are closed and hole-filled, then kept only if the component is
block-like and survives an erosion sized to the glyph stroke. A word matches when ≥ 40 % of its box lies inside a
highlight of the requested colour. "Blue text" separately classifies the colour of the word's *ink* pixels.

**How circles are found.** Saturated pen strokes are dilated slightly to close small gaps, background not reachable from the
image border is an "enclosed" interior, glyph-sized holes (the inside of an "o") and filled blobs are rejected, and the
interior is classified by how much of its bounding box it fills (≈ 0.79 ellipse, ≈ 1.0 rectangle). A word must lie ≥ 50 % inside.

### OCR engine choice

**Tesseract.js 7** (WASM, LSTM) was chosen and its API was verified against the installed version rather than assumed:
`worker.recognize(image, {}, { blocks: true })` returns blocks → paragraphs → lines → words, each with `bbox` and
`confidence`; it runs in its own Web Worker; the "best_int" English model is ~2.9 MB; and it is one dependency that
bundles cleanly with Vite. I also built a PaddleOCR probe (`@gutenye/ocr-browser` on onnxruntime-web) in a scratch project;
it needed a patch to a transitive dependency's file encoding to build under Vite, and I did **not** carry out a rigorous
accuracy comparison, so I make no accuracy claim against it. If you need CJK or other non-Latin scripts, PaddleOCR is the
better thing to evaluate next.

OCR input is pre-processed (see `toOcrImage`): marker backgrounds and coloured buttons are lifted to white with
per-region polarity, dark-mode pages are inverted, detected circle strokes are erased, contrast is stretched. Without
this, Tesseract silently dropped highlighted lines in the first tests.

## Privacy

No image data is ever sent anywhere. The only network traffic is loading the app's own files (and fetching the model
once). A pasted image **link** is deliberately *not* downloaded: you get instructions to "Copy image" instead.

## Limitations (honest list)

- **English OCR only.** Other languages need their `.traineddata.gz` added to `public/ocr/lang` and a code change in `ocr.ts`.
- **Handwriting, heavily skewed or perspective photos, and very small or very blurry text** are weak points of Tesseract.
  Only 90/180/270° rotation and small skew (a few degrees) are handled; arbitrary tilt (e.g. 30°) is not corrected.
- **Circle detection** finds only *coloured*, *closed* (or nearly closed) outlines. Black/grey pen circles are not auto-detectable
  (they look like the text itself); SnapText says so and points to manual selection. Large gaps in a stroke, or a circle
  that overlaps the text it surrounds, can fail. Highlighter-like thick strokes may be read as highlights instead.
- **Highlight detection** treats any solid colour block with text on it as a highlight, so a blue UI button counts as "blue-highlighted" text.
  Gradient or textured backgrounds, translucent highlights over photos, and very pale highlights (low saturation) may be missed.
- **"Text colour"** matching is a heuristic on the dominant pen colour of each word and is flagged "uncertain".
- **The parser is deterministic English.** No negation ("everything except…"), no relative references ("the second paragraph"),
  no translation/summarising. Position words use fixed thirds/halves/quarters of the image, judged by each word's centre.
- **Reading order** within multi-column layouts follows Tesseract's own layout analysis; far-apart words on one line are separated by a tab.
- **Pattern matching** (phones, dates, IDs) is heuristic: an 8-digit run is an identifier, not a phone number, and international formats vary.
  OCR confusions (0/O, 1/l) are possible, and the app says to check them.
- **Verification scope.** Tests use synthetic images generated by script (including hand-wobbled circles) and ran in headless
  **Chromium only**: Firefox and Safari were not tested, and "mobile" means Chrome's Pixel 5 emulation, not a physical phone.
  The "Paste from clipboard" button (async Clipboard API) is only exercised indirectly, and
  real-world photographs, scans and other people's marker colours have not been measured, so expect to tune thresholds
  (`colorDetector.ts`, `shapeDetector.ts`) for your own material.
- The OCR confidence figure is Tesseract's own estimate, not a measured accuracy.

## Dependencies

Runtime: `react`, `react-dom`, `tesseract.js` (7.0.0, pinned, which also pulls in `tesseract.js-core`). The English model
comes from the dev dependency `@tesseract.js-data/eng` and is copied into `public/ocr` at install time.
Build/test: `vite`, `@vitejs/plugin-react`, `typescript`, `tailwindcss` + `@tailwindcss/vite`, `vitest`, `playwright` (e2e only).
No OpenCV.js: the loop/highlight analysis is ~600 lines of plain TypeScript (a 13 MB download avoided).
