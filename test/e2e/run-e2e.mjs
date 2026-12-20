// End-to-end tests: drives the REAL app in headless Chrome and checks extracted text against ground truth.
//   node test/e2e/run-e2e.mjs            -> against the Vite dev server
//   E2E_MODE=preview node ...            -> against the production build in dist/ (run `npm run build` first)
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FX = path.join(root, 'test', 'fixtures');
const mode = process.env.E2E_MODE || 'dev';
const only = process.argv[2]; // optional substring filter on case names
const chromePath = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));

// ---------------------------------------------------------------- server
let server, baseURL;
if (mode === 'preview') {
  const dist = path.join(root, 'dist');
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.gz': 'application/gzip', '.svg': 'image/svg+xml' };
  server = http.createServer((q, r) => {
    let p = path.join(dist, decodeURIComponent(q.url.split('?')[0]));
    if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, 'index.html');
    if (!p.startsWith(dist) || !fs.existsSync(p)) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'content-type': types[path.extname(p)] || 'application/octet-stream' });
    fs.createReadStream(p).pipe(r);
  }).listen(0);
  baseURL = `http://localhost:${server.address().port}/`;
} else {
  const { createServer } = await import('vite');
  server = await createServer({ root, server: { port: 0, strictPort: false }, logLevel: 'error' });
  await server.listen();
  baseURL = server.resolvedUrls.local[0];
}
console.log(`mode=${mode}  url=${baseURL}`);

const browser = await chromium.launch({ executablePath: chromePath, args: ['--no-sandbox'] });
const results = [];
const allRequests = new Set();

const norm = (s) => s.replace(/\s+/g, ' ').trim().toLowerCase();

async function newPage(contextOpts = {}) {
  const context = await browser.newContext({ viewport: { width: 1100, height: 1000 }, deviceScaleFactor: 1, ...contextOpts });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseURL).origin }).catch(() => {});
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => m.type() === 'error' && !/favicon/.test(m.text()) && errors.push('console: ' + m.text()));
  page.on('request', (r) => allRequests.add(new URL(r.url()).origin + ' ' + r.method()));
  await page.goto(baseURL);
  await page.waitForSelector('[data-testid=dropzone]');
  return { page, context, errors };
}

/** Real Ctrl+V: put the PNG on the real clipboard, then press the keyboard shortcut. */
async function pasteWithCtrlV(page, file) {
  const b64 = fs.readFileSync(path.join(FX, file)).toString('base64');
  await page.evaluate(async (b64) => {
    const bin = atob(b64); const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })]);
  }, b64);
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Control+V');
}

async function waitReady(page) {
  await page.waitForSelector('[data-testid=viewer]', { timeout: 20000 });
  await page.waitForFunction(() => !document.querySelector('[data-testid=progress]'), null, { timeout: 120000 });
  await page.waitForFunction(() => !document.querySelector('[data-testid=prep-error]') || (() => { throw new Error('prep error: ' + document.querySelector('[data-testid=prep-error]').textContent); })(), null, { timeout: 5000 });
}

async function ask(page, prompt) {
  await page.fill('[data-testid=prompt]', prompt);
  await page.press('[data-testid=prompt]', 'Enter');
  await page.waitForSelector('[data-testid=result]', { timeout: 60000 });
  // Optional elements: use short timeouts (a missing element would otherwise wait 30 s).
  const opt = { timeout: 300 };
  const text = await page.locator('[data-testid=result-text]').inputValue(opt).catch(() => null);
  const empty = await page.locator('[data-testid=empty-msg]').textContent(opt).catch(() => null);
  const messages = await page.locator('[data-testid=messages] li').allTextContents().catch(() => []);
  const interpretation = await page.locator('[data-testid=interpretation]').textContent(opt).catch(() => '');
  const uncertain = (await page.locator('[data-testid=uncertain]').count()) > 0;
  const boxes = await page.locator('[data-testid=sel-box]').count();
  return { text, empty, messages, interpretation, uncertain, boxes };
}

async function clearResult(page) {
  await page.click('[data-testid=clear]');
  await page.waitForSelector('[data-testid=result]', { state: 'detached' });
}

function check(name, cond, detail) {
  results.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '\n      ' + detail}`);
}
const has = (text, s) => !!text && norm(text).includes(norm(s));

async function textCase(name, file, prompt, { contains = [], excludes = [], exact, via = 'ctrlv' }) {
  if (only && !name.includes(only)) return;
  const { page, context, errors } = await newPage();
  try {
    if (via === 'ctrlv') await pasteWithCtrlV(page, file);
    else await page.setInputFiles('[data-testid=file-input]', path.join(FX, file));
    await waitReady(page);
    const r = await ask(page, prompt);
    const t = r.text ?? '';
    const missing = contains.filter((s) => !has(t, s));
    const extra = excludes.filter((s) => has(t, s));
    const exactOk = exact === undefined || JSON.stringify(t.split('\n').map(norm).filter(Boolean)) === JSON.stringify(exact.map(norm));
    check(name, missing.length === 0 && extra.length === 0 && exactOk && errors.length === 0,
      `prompt="${prompt}"\n      got=${JSON.stringify(t)}\n      empty=${r.empty}\n      interpretation=${r.interpretation}\n      missing=${JSON.stringify(missing)} unexpected=${JSON.stringify(extra)} exactOk=${exactOk}\n      messages=${JSON.stringify(r.messages)}\n      errors=${JSON.stringify(errors)}`);
    if (process.env.VERBOSE) console.log(`      got=${JSON.stringify(t)}  [${r.interpretation}] boxes=${r.boxes} uncertain=${r.uncertain}`);
    return r;
  } catch (e) {
    check(name, false, 'exception: ' + e.message + '\n      errors=' + JSON.stringify(errors));
  } finally { await context.close(); }
}

// ================================================================ cases
await textCase('1. Ctrl+V screenshot -> extract all text', 'plain.png', 'Extract all text.', {
  contains: ['Quarterly Report', 'Revenue increased by twelve percent this quarter', 'Customer retention remained stable across regions', 'The new onboarding flow reduced churn noticeably', 'Confidential - internal use only'],
});
await textCase('2. only blue-highlighted text', 'highlights.png', 'Only extract the text highlighted in blue.', {
  exact: ['Alpha budget approved by finance', 'Delta hiring plan under review'],
});
await textCase('2b. yellow-highlighted text', 'highlights.png', 'Extract the yellow-highlighted paragraphs.', {
  exact: ['Gamma vendor contract signed', 'Zeta offsite booked in Lisbon'],
});
await textCase('2c. highlight vs coloured text: "blue highlighted"', 'colortext.png', 'blue highlighted text only', {
  contains: ['Highlighted in blue marker'], excludes: ['Blue coloured text only', 'Plain black'],
});
await textCase('2d. highlight vs coloured text: "blue text"', 'colortext.png', 'extract the blue text', {
  contains: ['Blue coloured text only'], excludes: ['Plain black'],
});
await textCase('3. top-right corner', 'corners.png', 'Extract only the text in the top-right corner.', { exact: ['TOPRIGHT'] });
await textCase('3b. bottom-left section', 'corners.png', 'Get the text from the bottom-left section.', { exact: ['BOTTOMLEFT'] });
await textCase('4. text inside the red circle', 'circle.png', 'Give me the text inside the red circle.', { exact: ['Refund pending'] });
await textCase('5. only email addresses', 'structured.png', 'Extract only email addresses', { exact: ['jane.miller@acme-corp.com', 'help@example.org'] });
await textCase('5b. phone numbers', 'structured.png', 'Extract only the phone numbers.', { exact: ['(415) 555-0132'] });
await textCase('5c. dates / urls / currency / ids', 'structured.png', 'dates', { exact: ['2026-03-14'] });
await textCase('5d. urls', 'structured.png', 'all urls', { exact: ['https://www.example.com/pricing'] });
await textCase('5e. currency', 'structured.png', 'currency values', { exact: ['$1,249.50'] });
await textCase('5f. identifiers', 'structured.png', 'order id', { exact: ['88421907'] });
await textCase('6. combined: yellow highlight + bottom half', 'combined.png', 'Extract yellow-highlighted text from the bottom half.', {
  exact: ['Bottom yellow target one', 'Bottom yellow target two'],
});
await textCase('6b. heading only', 'plain.png', 'Extract the heading and ignore everything else.', { exact: ['Quarterly Report'] });
await textCase('6c. degraded (low contrast, blur, rotated 3deg)', 'degraded.png', 'Extract all text', {
  contains: ['Low contrast sample text', 'Second faint line of words'],
});

// ================================================================ robustness set (harder fixtures)
await textCase('R1. 90-degree rotated image -> extract all text', 'rot90.png', 'extract all text', {
  contains: ['Quarterly Report', 'Revenue increased by twelve percent', 'Confidential - internal use only'],
});
await textCase('R2. dark-mode screenshot -> all text', 'dark.png', 'extract all text', {
  contains: ['Dark Theme Notes', 'Light text on a dark page', 'Remember to rotate the keys', 'Ship the release on Friday'],
});
await textCase('R3. dark-mode green highlight', 'dark.png', 'only the green highlighted text', { exact: ['Remember to rotate the keys'] });
await textCase('R4. multi-line yellow paragraph (line breaks kept)', 'paragraphs.png', 'Extract the yellow-highlighted paragraphs.', {
  exact: ['The committee reviewed the proposal', 'and agreed to proceed with phase two', 'pending final approval from legal.'],
});
await textCase('R5. pink highlight', 'paragraphs.png', 'only pink highlighted text', { exact: ['Pink marker sentence number one'] });
await textCase('R6. green highlight', 'paragraphs.png', 'green highlighted', { exact: ['Green marker sentence number two'] });
await textCase('R7. blue ellipse with a gap + bottom-right', 'gapcircle.png', 'text inside the blue circle in the bottom-right corner', { exact: ['Target inside blue'] });
await textCase('R8. choose the RED circle, not the blue one', 'gapcircle.png', 'give me the text inside the red circle', { exact: ['Decoy item inside red'] });
await textCase('R10. UI screenshot: e-mail only', 'ui.png', 'only email addresses', { exact: ['help@acme-dashboard.io'] });
await textCase('R10b. UI screenshot: all text incl. button + currency', 'ui.png', 'extract all text', {
  contains: ['Acme Dashboard', 'Monthly revenue', '$48,200', 'Submit', 'help@acme-dashboard.io', 'Last synced 2026-11-30'],
});
await textCase('R10c. UI screenshot: date', 'ui.png', 'the dates', { exact: ['2026-11-30'] });
if (!only || only.includes('R9')) {
  const { page, context, errors } = await newPage();
  try {
    const t0 = Date.now();
    await page.setInputFiles('[data-testid=file-input]', path.join(FX, 'big.png'));
    await page.waitForSelector('[data-testid=viewer]');
    await page.waitForFunction(() => !document.querySelector('[data-testid=progress]'), null, { timeout: 120000 });
    const secs = (Date.now() - t0) / 1000;
    const r = await ask(page, 'Extract all text');
    check(`R9. large 4200x3000 image: all 70 lines read (prepared in ${secs.toFixed(1)}s)`, has(r.text, 'Line 01') && has(r.text, 'Line 35') && has(r.text, 'Line 70') && errors.length === 0, `len=${r.text?.length} err=${JSON.stringify(errors)} ${r.empty}`);
    const lines = (r.text ?? '').split('\n').filter((l) => /^Line \d\d/.test(l)).length;
    check(`R9b. large image: at least 66/70 lines recognised (got ${lines})`, lines >= 66, `lines=${lines}`);
  } catch (e) { check('R9. large image', false, e.message); } finally { await context.close(); }
}

// ---- 7. manual region + 8. copy + unsupported prompt + errors
if (!only || only.includes('7')) {
  const { page, context, errors } = await newPage();
  try {
    await page.setInputFiles('[data-testid=file-input]', path.join(FX, 'corners.png'));
    await waitReady(page);
    // drag a rectangle over the CENTER word (normalised x .35-.65, y .42-.58)
    const box = await page.locator('[data-testid=surface]').boundingBox();
    const at = (nx, ny) => [box.x + nx * box.width, box.y + ny * box.height];
    await page.mouse.move(...at(0.33, 0.40)); await page.mouse.down(); await page.mouse.move(...at(0.5, 0.5), { steps: 5 }); await page.mouse.move(...at(0.68, 0.6), { steps: 5 }); await page.mouse.up();
    await page.waitForSelector('[data-testid=region]');
    const r = await ask(page, '');
    check('7. manual region (empty prompt) selects only drawn area', r.text && norm(r.text) === 'center', `got=${JSON.stringify(r.text)} empty=${r.empty} msgs=${JSON.stringify(r.messages)}`);
    // 8. copy button
    await page.click('[data-testid=copy]');
    await page.waitForFunction(() => document.querySelector('[data-testid=copy]')?.textContent?.includes('Copied'));
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    check('8. one-click Copy puts the extracted text on the clipboard', norm(clip) === 'center', `clipboard=${JSON.stringify(clip)}`);
    // Select all
    await page.click('[data-testid=select-all]');
    const selected = await page.evaluate(() => { const t = document.querySelector('[data-testid=result-text]'); return t.value.substring(t.selectionStart, t.selectionEnd); });
    check('8b. Select all selects the result text', norm(selected) === 'center', `selected=${JSON.stringify(selected)}`);
    // clear & retry
    await clearResult(page);
    check('8c. Clear removes the result and returns to the prompt', (await page.locator('[data-testid=prompt]').inputValue()) === '', 'prompt not cleared');
    check('7b. no page errors', errors.length === 0, JSON.stringify(errors));
  } catch (e) { check('7/8. manual region + copy', false, e.message + JSON.stringify(errors)); } finally { await context.close(); }
}

// manual region as the fallback when automatic circle detection fails (black circle: not auto-detectable)
if (!only || only.includes('7c')) {
  const { page, context } = await newPage();
  try {
    await page.setInputFiles('[data-testid=file-input]', path.join(FX, 'circle.png'));
    await waitReady(page);
    const auto = await ask(page, 'text inside the black circle');
    check('7c-i. undetectable shape: says so instead of inventing text', auto.text === null && /black|circle|detected/i.test(auto.empty ?? ''), JSON.stringify(auto));
    check('7c-ii. ...and points the user to manual selection', /rectangle|manual|drag/i.test((auto.empty ?? '') + auto.messages.join(' ')), JSON.stringify(auto));
    await clearResult(page);
    const box = await page.locator('[data-testid=surface]').boundingBox();
    const at = (nx, ny) => [box.x + nx * box.width, box.y + ny * box.height];
    // "Refund pending" sits in the 3rd row (y~0.49), left side
    await page.mouse.move(...at(0.05, 0.43)); await page.mouse.down(); await page.mouse.move(...at(0.4, 0.55), { steps: 8 }); await page.mouse.up();
    const m = await ask(page, 'text');
    check('7c-iii. manual rectangle recovers the text', has(m.text, 'Refund pending') && !has(m.text, 'Invoice') && !has(m.text, 'Ticket'), `got=${JSON.stringify(m.text)} ${m.empty}`);
  } catch (e) { check('7c. manual fallback', false, e.message); } finally { await context.close(); }
}

// unsupported instruction -> explanation, not invented output
if (!only || only.includes('U')) {
  const { page, context } = await newPage();
  try {
    await page.setInputFiles('[data-testid=file-input]', path.join(FX, 'plain.png'));
    await waitReady(page);
    const r = await ask(page, 'translate the sarcastic parts into French');
    check('U1. unsupported instruction is declined with an explanation', r.text === null && /could not|Supported/i.test((r.empty ?? '') + r.messages.join(' ')), JSON.stringify(r));
    await clearResult(page);
    const r2 = await ask(page, 'extract only the red text');
    check('U2. missing attribute -> clear "nothing found" message', r2.text === null && /red/i.test(r2.empty ?? ''), JSON.stringify(r2));
    await clearResult(page);
    const r3 = await ask(page, 'only the green highlighted text');
    check('U3. no matching highlight -> clear message, not all text', r3.text === null && /highlight/i.test(r3.empty ?? ''), JSON.stringify(r3));
  } catch (e) { check('U. unsupported prompts', false, e.message); } finally { await context.close(); }
}

// error handling: bad file type, empty clipboard, text on clipboard, image URL on clipboard
if (!only || only.includes('E')) {
  const { page, context } = await newPage();
  try {
    fs.writeFileSync('/tmp/snaptext-not-image.txt', 'hello');
    await page.setInputFiles('[data-testid=file-input]', { name: 'notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
    await page.waitForSelector('[data-testid=error]');
    check('E1. unsupported file type shows a clear error', /not an image|PNG, JPG/i.test(await page.textContent('[data-testid=error]')), await page.textContent('[data-testid=error]'));
    await page.evaluate(() => navigator.clipboard.writeText('just some words'));
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Control+V');
    await page.waitForFunction(() => /text, not an image/.test(document.querySelector('[data-testid=error]')?.textContent ?? ''));
    check('E2. text-only clipboard -> explains it is not an image', true, '');
    // synthetic paste of an <img src="https://..."> clipboard
    await page.evaluate(() => {
      const dt = new DataTransfer(); dt.setData('text/html', '<img src="https://example.com/cat.png">'); dt.setData('text/plain', 'https://example.com/cat.png');
      document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    await page.waitForFunction(() => /Copy image/.test(document.querySelector('[data-testid=error]')?.textContent ?? ''));
    check('E3. clipboard holding an image URL -> explains how to copy the real image (and does not fetch it)', true, '');
    // pasting text into the prompt box must keep working and must not show an error
    await page.setInputFiles('[data-testid=file-input]', path.join(FX, 'plain.png'));
    await waitReady(page);
    await page.fill('[data-testid=prompt]', '');
    await page.focus('[data-testid=prompt]');
    await page.evaluate(() => navigator.clipboard.writeText('extract all text'));
    await page.keyboard.press('Control+V');
    check('E4. pasting plain text into the prompt box still works', (await page.inputValue('[data-testid=prompt]')) === 'extract all text', await page.inputValue('[data-testid=prompt]'));
    check('E4b. ...and shows no error', (await page.locator('[data-testid=error]').count()) === 0, '');
  } catch (e) { check('E. error handling', false, e.message); } finally { await context.close(); }
}

// drag & drop
if (!only || only.includes('D')) {
  const { page, context } = await newPage();
  try {
    const b64 = fs.readFileSync(path.join(FX, 'corners.png')).toString('base64');
    await page.evaluate(async (b64) => {
      const bin = atob(b64); const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const dt = new DataTransfer(); dt.items.add(new File([bytes], 'corners.png', { type: 'image/png' }));
      document.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
      document.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, b64);
    await waitReady(page);
    const r = await ask(page, 'bottom right corner');
    check('D1. drag & drop loads an image and extraction works', norm(r.text ?? '') === 'bottomright', JSON.stringify(r));
  } catch (e) { check('D1. drag & drop', false, e.message); } finally { await context.close(); }
}

// 10. mobile
if (!only || only.includes('10')) {
  const { page, context, errors } = await newPage({ ...devices['Pixel 5'], viewport: undefined });
  try {
    await page.setInputFiles('[data-testid=file-input]', path.join(FX, 'highlights.png'));
    await waitReady(page);
    const r = await ask(page, 'Only the yellow highlighted text');
    check('10. mobile (Pixel 5 emulation): upload + extract', has(r.text, 'Gamma vendor contract signed') && has(r.text, 'Zeta offsite booked in Lisbon') && !has(r.text, 'Alpha'), JSON.stringify(r) + JSON.stringify(errors));
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    check('10b. mobile: no horizontal overflow', !overflow, 'page is wider than the viewport');
  } catch (e) { check('10. mobile', false, e.message); } finally { await context.close(); }
}

// 9. privacy: nothing but the app's own origin was contacted, and no request carried an image body
const origins = [...allRequests];
const appOrigin = new URL(baseURL).origin;
const foreign = origins.filter((o) => !o.startsWith(appOrigin) && !o.startsWith('blob:') && !o.startsWith('data:'));
const posts = origins.filter((o) => /(POST|PUT|PATCH)$/.test(o));
check('9. no request left the app origin during all tests', foreign.length === 0, JSON.stringify(foreign));
check('9b. no POST/PUT/PATCH request was ever made (no upload)', posts.length === 0, JSON.stringify(posts));
console.log('origins/methods seen:', origins.join(' | '));

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
await browser.close();
if (mode === 'preview') server.close(); else await server.close();
process.exit(failed.length ? 1 : 0);
