// Offline test: visit once, go offline, reload, and extract text with the network completely disabled.
//   npm run build && node test/e2e/offline.mjs
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dist = path.join(root, 'dist');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.gz': 'application/gzip', '.svg': 'image/svg+xml' };
const srv = http.createServer((q, r) => {
  let p = path.join(dist, decodeURIComponent(q.url.split('?')[0]));
  if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, 'index.html');
  if (!fs.existsSync(p)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': types[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(r);
}).listen(0);
const url = `http://localhost:${srv.address().port}/`;
const chrome = ['/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 1100, height: 900 } });
const page = await context.newPage();
const fail = (m) => { console.log('FAIL ' + m); process.exitCode = 1; };

// Visit 1 (online): load an image so the OCR engine + model are fetched and cached.
await page.goto(url);
await page.waitForSelector('[data-testid=dropzone]');
await page.setInputFiles('[data-testid=file-input]', path.join(root, 'test/fixtures/plain.png'));
await page.waitForSelector('[data-testid=viewer]');
await page.waitForFunction(() => !document.querySelector('[data-testid=progress]'), null, { timeout: 60000 });
await page.evaluate(() => navigator.serviceWorker.ready);
await page.reload(); // now controlled by the service worker
await page.waitForSelector('[data-testid=dropzone]');
await page.waitForFunction(() => !!navigator.serviceWorker.controller);

// Visit 2 (offline)
await context.setOffline(true);
let failedRequests = 0;
page.on('requestfailed', () => failedRequests++);
await page.reload();
await page.waitForSelector('[data-testid=dropzone]', { timeout: 15000 }).catch(() => fail('app shell did not load offline'));
await page.setInputFiles('[data-testid=file-input]', path.join(root, 'test/fixtures/structured.png'));
await page.waitForSelector('[data-testid=viewer]');
await page.waitForFunction(() => !document.querySelector('[data-testid=progress]'), null, { timeout: 60000 });
await page.fill('[data-testid=prompt]', 'only email addresses');
await page.press('[data-testid=prompt]', 'Enter');
await page.waitForSelector('[data-testid=result]', { timeout: 30000 });
const text = await page.locator('[data-testid=result-text]').inputValue({ timeout: 1000 }).catch(() => '');
const ok = text.split('\n').join('|') === 'jane.miller@acme-corp.com|help@example.org';
console.log(`${ok ? 'PASS' : 'FAIL'}  offline: reload + OCR + selective extraction with the network disabled -> ${JSON.stringify(text)} (failed requests: ${failedRequests})`);
if (!ok) process.exitCode = 1;
await browser.close();
srv.close();
