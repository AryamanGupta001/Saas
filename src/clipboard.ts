/**
 * ClipboardHandler: turns paste / drop / picker events into an image Blob, or a clear, actionable error.
 * Nothing here touches the network: an http(s) image LINK on the clipboard is deliberately NOT
 * downloaded (CORS would block it and it would send a request to a third party); the user is told
 * how to copy the real image instead.
 */

export type ImageSource = { ok: true; blob: Blob; origin: string } | { ok: false; message: string; ignorable?: boolean };

const isImageType = (t: string) => t.toLowerCase().startsWith('image/');

async function dataUrlToBlob(dataUrl: string): Promise<Blob | null> {
  const m = /^data:(image\/[a-z0-9.+-]+)(;base64)?,(.*)$/is.exec(dataUrl.trim());
  if (!m) return null;
  try {
    if (m[2]) {
      const bin = atob(decodeURIComponent(m[3]).replace(/\s/g, ''));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new Blob([bytes], { type: m[1].toLowerCase() });
    }
    return new Blob([decodeURIComponent(m[3])], { type: m[1].toLowerCase() });
  } catch {
    return null;
  }
}

const REMOTE_IMAGE_HELP =
  'The clipboard holds a link to an image, not the image itself, and SnapText never downloads anything for you. ' +
  'Right-click the image and choose “Copy image” (not “Copy image address”), then paste again, or save it and use Upload.';

/** Inspects a ClipboardEvent. `target` is where the paste happened (text fields keep normal text paste). */
export async function imageFromPasteEvent(e: ClipboardEvent): Promise<ImageSource> {
  const dt = e.clipboardData;
  const target = e.target as HTMLElement | null;
  const inTextField = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
  if (!dt) return { ok: false, message: 'Your browser did not expose the clipboard. Use Upload instead.', ignorable: inTextField };

  // 1. A real image item (screenshots, "Copy image").
  for (const item of Array.from(dt.items ?? [])) {
    if (item.kind === 'file' && isImageType(item.type)) {
      const f = item.getAsFile();
      if (f) return { ok: true, blob: f, origin: 'clipboard' };
    }
  }
  // 2. Files copied from a file manager.
  for (const f of Array.from(dt.files ?? [])) {
    if (isImageType(f.type)) return { ok: true, blob: f, origin: f.name || 'clipboard file' };
  }
  if (dt.files?.length) {
    return { ok: false, message: `The copied file (${dt.files[0].type || 'unknown type'}) is not an image. Use PNG, JPG or WebP.` };
  }
  // 3. HTML containing <img>
  const html = dt.getData('text/html');
  if (html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const img = doc.querySelector('img');
    const src = img?.getAttribute('src') ?? '';
    if (src.startsWith('data:image/')) {
      const b = await dataUrlToBlob(src);
      if (b) return { ok: true, blob: b, origin: 'pasted image' };
    } else if (src) {
      return { ok: false, message: REMOTE_IMAGE_HELP };
    }
  }
  // 4. Plain text: a data: URL, or an image link
  const text = dt.getData('text/plain').trim();
  if (text.startsWith('data:image/')) {
    const b = await dataUrlToBlob(text);
    if (b) return { ok: true, blob: b, origin: 'pasted data URL' };
  }
  if (/^(https?:\/\/|file:\/\/)\S+$/i.test(text)) {
    return { ok: false, message: REMOTE_IMAGE_HELP, ignorable: inTextField && !/\.(png|jpe?g|webp)(\?|#|$)/i.test(text) };
  }
  if (inTextField && text) return { ok: false, message: '', ignorable: true }; // ordinary text paste
  return {
    ok: false,
    message: text
      ? 'The clipboard contains text, not an image. Copy an image or screenshot and paste again.'
      : 'The clipboard is empty or holds something that is not an image. Copy an image or take a screenshot, then press Ctrl + V.',
  };
}

/** Async Clipboard API (used by the "Paste" button; the only way to paste on most phones). */
export async function imageFromAsyncClipboard(): Promise<ImageSource> {
  if (!navigator.clipboard?.read) {
    return { ok: false, message: 'This browser cannot read the clipboard from a button. Press Ctrl + V (or ⌘ + V), long-press to paste, or use Upload.' };
  }
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const type = item.types.find(isImageType);
      if (type) return { ok: true, blob: await item.getType(type), origin: 'clipboard' };
    }
    return { ok: false, message: 'The clipboard does not contain an image.' };
  } catch (err) {
    const denied = err instanceof DOMException && err.name === 'NotAllowedError';
    return {
      ok: false,
      message: denied
        ? 'Clipboard access was blocked. Allow it in the browser prompt, or press Ctrl + V instead.'
        : 'The clipboard could not be read. Press Ctrl + V instead.',
    };
  }
}

export function imageFromFileList(files: FileList | File[] | null | undefined): ImageSource {
  const list = Array.from(files ?? []);
  if (list.length === 0) return { ok: false, message: 'No file was provided.' };
  const img = list.find((f) => isImageType(f.type)) ?? null;
  if (!img) return { ok: false, message: `“${list[0].name}” is not an image. Use PNG, JPG or WebP.` };
  return { ok: true, blob: img, origin: img.name };
}
