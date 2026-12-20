import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ImageViewer from './components/ImageViewer';
import ResultPanel from './components/ResultPanel';
import { imageFromAsyncClipboard, imageFromFileList, imageFromPasteEvent, type ImageSource } from './clipboard';
import { decodeImage, extract, prepare, UserError, type Prepared } from './core/pipeline';
import { warmUpOcr } from './core/ocr';
import type { Box, SelectionQuery, SelectionResult } from './core/types';

const EXAMPLES = [
  'Extract all text',
  'Only the blue-highlighted text',
  'Text in the top-right corner',
  'Text inside the red circle',
  'Only email addresses',
  'Yellow highlight from the bottom half',
  'Only the phone numbers',
  'The heading only',
];

interface LoadedImage {
  url: string;
  name: string;
  width: number;
  height: number;
}
type Prep =
  | { state: 'idle' }
  | { state: 'working'; stage: string; progress: number }
  | { state: 'ready'; data: Prepared }
  | { state: 'error'; message: string };

type Output = { result: SelectionResult; query: SelectionQuery; usedManual: boolean };

export default function App() {
  const [image, setImage] = useState<LoadedImage | null>(null);
  const [prep, setPrep] = useState<Prep>({ state: 'idle' });
  const [prompt, setPrompt] = useState('');
  const [out, setOut] = useState<Output | null>(null);
  const [region, setRegion] = useState<Box | null>(null);
  const [picks, setPicks] = useState<Set<number>>(new Set());
  const [showDetections, setShowDetections] = useState(false);
  const [drawMode, setDrawMode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));

  const fileInput = useRef<HTMLInputElement>(null);
  const promptInput = useRef<HTMLInputElement>(null);
  const job = useRef<{ id: number; promise: Promise<Prepared> | null }>({ id: 0, promise: null });
  const urlRef = useRef<string | null>(null);

  // ---------------------------------------------------------------- image loading
  const loadSource = useCallback(async (src: ImageSource) => {
    if (!src.ok) {
      if (!src.ignorable && src.message) setError(src.message);
      return false;
    }
    setError(null);
    const id = ++job.current.id;
    try {
      const pixels = await decodeImage(src.blob);
      if (id !== job.current.id) return false;
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      const url = URL.createObjectURL(src.blob);
      urlRef.current = url;
      setImage({ url, name: src.origin, width: pixels.width, height: pixels.height });
      setOut(null);
      setRegion(null);
      setPicks(new Set());
      setShowDetections(false);
      setPrep({ state: 'working', stage: 'Starting', progress: 0 });
      // Analysis + OCR start immediately so the result is ready (or nearly) when the user presses Extract.
      const promise = prepare(pixels, (m) => {
        if (id === job.current.id) setPrep({ state: 'working', stage: m.status, progress: m.progress });
      });
      job.current.promise = promise;
      promise.then(
        (data) => id === job.current.id && setPrep({ state: 'ready', data }),
        (err: unknown) =>
          id === job.current.id &&
          setPrep({ state: 'error', message: err instanceof Error ? err.message : 'Text recognition failed.' }),
      );
      setTimeout(() => promptInput.current?.focus(), 0);
      return true;
    } catch (err) {
      if (id !== job.current.id) return false;
      setError(err instanceof UserError ? err.message : 'That image could not be opened.');
      return false;
    }
  }, []);

  // Global paste (Ctrl/Cmd + V) and drag & drop
  useEffect(() => {
    const onPaste = async (e: ClipboardEvent) => {
      const src = await imageFromPasteEvent(e);
      if (src.ok) e.preventDefault();
      await loadSource(src);
    };
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) {
        e.preventDefault();
        setDragging(true);
      }
    };
    const onDragLeave = (e: DragEvent) => {
      if (e.relatedTarget === null) setDragging(false);
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      setDragging(false);
      void loadSource(imageFromFileList(e.dataTransfer?.files));
    };
    document.addEventListener('paste', onPaste);
    document.addEventListener('dragover', onDragOver);
    document.addEventListener('dragleave', onDragLeave);
    document.addEventListener('drop', onDrop);
    return () => {
      document.removeEventListener('paste', onPaste);
      document.removeEventListener('dragover', onDragOver);
      document.removeEventListener('dragleave', onDragLeave);
      document.removeEventListener('drop', onDrop);
    };
  }, [loadSource]);

  // Start loading the OCR engine as soon as the page opens (cached afterwards).
  useEffect(() => warmUpOcr(), []);

  // ---------------------------------------------------------------- extraction
  const ocr = prep.state === 'ready' ? prep.data.ocr : null;
  const analysis = prep.state === 'ready' ? prep.data.analysis : null;

  const pickedWordIds = useMemo(() => {
    const s = new Set<number>();
    if (ocr) for (const l of ocr.lines) if (picks.has(l.id)) l.wordIds.forEach((i) => s.add(i));
    return s;
  }, [ocr, picks]);

  const run = useCallback(async () => {
    if (!image || !job.current.promise || busy) return;
    setBusy(true);
    setError(null);
    try {
      const prepared = await job.current.promise;
      const { result, query } = await extract(prepared, prompt, { region, wordIds: pickedWordIds });
      setOut({ result, query, usedManual: !!region || pickedWordIds.size > 0 });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Extraction failed.');
    } finally {
      setBusy(false);
    }
  }, [image, prompt, region, pickedWordIds, busy]);

  const selectedWordIds = useMemo(() => new Set(out?.result.status === 'ok' ? out.result.wordIds : []), [out]);

  const clearAll = () => {
    setOut(null);
    setPrompt('');
    setRegion(null);
    setPicks(new Set());
    promptInput.current?.focus();
  };

  const toggleTheme = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle('dark', next);
    try {
      localStorage.setItem('snaptext-theme', next ? 'dark' : 'light');
    } catch {
      /* storage unavailable: theme simply is not remembered */
    }
  };

  const togglePick = (lineId: number) =>
    setPicks((prev) => {
      const n = new Set(prev);
      if (n.has(lineId)) n.delete(lineId);
      else n.add(lineId);
      return n;
    });

  const hasManual = !!region || picks.size > 0;
  const working = prep.state === 'working';

  const chip =
    'rounded-full border border-stone-300 bg-white px-3 py-1 text-xs text-stone-700 hover:border-indigo-400 hover:text-indigo-700 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-300 dark:hover:border-indigo-400';
  const tool =
    'rounded-lg border px-3 py-1.5 text-xs font-medium';
  const toolOff = `${tool} border-stone-300 bg-white text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200 dark:hover:bg-stone-800`;
  const toolOn = `${tool} border-indigo-500 bg-indigo-50 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-200`;

  return (
    <div className="mx-auto flex min-h-dvh max-w-3xl flex-col px-4 pb-10 pt-6 sm:px-6">
      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-indigo-600/10 backdrop-blur-[1px]">
          <div className="rounded-2xl border-2 border-dashed border-indigo-500 bg-white px-8 py-6 text-lg font-medium text-indigo-700 dark:bg-stone-900 dark:text-indigo-300">
            Drop the image to load it
          </div>
        </div>
      )}

      <header className="mb-6 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-600" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.4" strokeLinecap="round">
              <path d="M5 7h14M5 12h14M5 17h8" />
            </svg>
          </div>
          <div>
            <h1 className="text-lg font-semibold leading-none">SnapText</h1>
            <p className="mt-1 text-sm text-stone-500 dark:text-stone-400">Paste an image. Tell us what to extract.</p>
          </div>
        </div>
        <button
          type="button"
          onClick={toggleTheme}
          className="rounded-lg border border-stone-300 px-2.5 py-1.5 text-xs text-stone-600 hover:bg-stone-100 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
          aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
        >
          {dark ? 'Light' : 'Dark'}
        </button>
      </header>

      <input
        ref={fileInput}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        data-testid="file-input"
        onChange={(e) => {
          void loadSource(imageFromFileList(e.target.files));
          e.target.value = '';
        }}
      />

      <main className="flex flex-1 flex-col gap-5">
        {error && (
          <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200" data-testid="error">
            {error}
          </div>
        )}

        {/* ------------------------------------------------ image input */}
        {!image ? (
          <div
            role="button"
            tabIndex={0}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), fileInput.current?.click())}
            onClick={() => fileInput.current?.click()}
            className="flex cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-stone-300 bg-white px-6 py-16 text-center hover:border-indigo-400 dark:border-stone-700 dark:bg-stone-900"
            data-testid="dropzone"
          >
            <p className="text-lg font-medium">Paste your image here (Ctrl + V)</p>
            <p className="text-sm text-stone-500 dark:text-stone-400">
              or drag &amp; drop it, or{' '}
              <span className="font-medium text-indigo-600 underline dark:text-indigo-400">upload a file</span>. PNG, JPG or WebP.
            </p>
            <button
              type="button"
              onClick={async (e) => {
                e.stopPropagation();
                await loadSource(await imageFromAsyncClipboard());
              }}
              className="mt-2 rounded-lg border border-stone-300 px-3 py-1.5 text-sm hover:bg-stone-100 dark:border-stone-700 dark:hover:bg-stone-800"
              data-testid="paste-button"
            >
              Paste from clipboard
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <ImageViewer
              url={image.url}
              alt="Your image"
              ocr={ocr}
              analysis={analysis}
              selectedWordIds={selectedWordIds}
              region={region}
              picks={picks}
              showDetections={showDetections}
              drawMode={drawMode}
              onRegion={(b) => {
                setRegion(b);
                setOut(null);
              }}
              onTogglePick={(id) => {
                togglePick(id);
                setOut(null);
              }}
            />
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button type="button" className={drawMode ? toolOn : toolOff} onClick={() => setDrawMode((v) => !v)} aria-pressed={drawMode} data-testid="draw-toggle">
                Select region{drawMode ? ' (on)' : ''}
              </button>
              <button type="button" className={showDetections ? toolOn : toolOff} onClick={() => setShowDetections((v) => !v)} aria-pressed={showDetections} disabled={!ocr} data-testid="detections-toggle">
                Show detected text
              </button>
              {hasManual && (
                <button
                  type="button"
                  className={toolOff}
                  onClick={() => {
                    setRegion(null);
                    setPicks(new Set());
                    setOut(null);
                  }}
                  data-testid="clear-selection"
                >
                  Clear selection
                </button>
              )}
              <button type="button" className={toolOff} onClick={() => fileInput.current?.click()}>
                Replace image
              </button>
            </div>
            <p className="text-center text-xs text-stone-500 dark:text-stone-400">
              {image.width}×{image.height}px · Drag on the image to select a region
              {showDetections ? ' · click a detected line to pick it' : ''}. You can paste a new image any time.
            </p>
            {working && (
              <div className="mx-auto w-full max-w-md" role="status" aria-live="polite" data-testid="progress">
                <div className="mb-1 flex justify-between text-xs text-stone-500 dark:text-stone-400">
                  <span>{prep.stage}…</span>
                  <span>{Math.round(prep.progress * 100)}%</span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-stone-200 dark:bg-stone-800">
                  <div className="h-full bg-indigo-500" style={{ width: `${Math.round(prep.progress * 100)}%` }} />
                </div>
              </div>
            )}
            {prep.state === 'error' && (
              <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200" data-testid="prep-error">
                {prep.message} You can still try again by pasting the image once more.
              </div>
            )}
          </div>
        )}

        {/* ------------------------------------------------ instruction */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run();
          }}
          className="flex flex-col gap-3"
        >
          <div className="flex gap-2">
            <input
              ref={promptInput}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="What text do you need? e.g. Extract only the blue-highlighted text."
              aria-label="What text do you need?"
              className="min-w-0 flex-1 rounded-xl border border-stone-300 bg-white px-4 py-3 text-base placeholder:text-stone-400 dark:border-stone-700 dark:bg-stone-900"
              data-testid="prompt"
              autoComplete="off"
              enterKeyHint="go"
            />
            <button
              type="submit"
              disabled={!image || busy}
              className="rounded-xl bg-indigo-600 px-5 py-3 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
              data-testid="extract"
            >
              {busy ? 'Working…' : working ? 'Extract (reading…)' : 'Extract'}
            </button>
          </div>
          <div className="flex flex-wrap gap-2" aria-label="Example instructions">
            {EXAMPLES.map((ex) => (
              <button key={ex} type="button" className={chip} onClick={() => (setPrompt(ex), promptInput.current?.focus())} data-testid="example">
                {ex}
              </button>
            ))}
          </div>
          {hasManual && (
            <p className="text-xs text-stone-500 dark:text-stone-400" data-testid="manual-note">
              {region ? 'A region is selected: only text inside it is considered. ' : ''}
              {picks.size ? `${picks.size} line${picks.size === 1 ? '' : 's'} picked. ` : ''}
              Leave the instruction empty to take everything in your selection.
            </p>
          )}
        </form>

        {/* ------------------------------------------------ result */}
        {out && <ResultPanel result={out.result} query={out.query} usedManual={out.usedManual} onClear={clearAll} />}
      </main>

      <footer className="mt-10 text-center text-xs text-stone-500 dark:text-stone-400">
        Everything runs in your browser: your image is never uploaded. OCR can make mistakes, so check important text.
      </footer>
    </div>
  );
}
