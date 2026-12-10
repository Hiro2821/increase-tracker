import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { sample } from './fictional.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const types = new Map([
  ['index.html', 'text/html'], ['styles.css', 'text/css'], ['app.mjs', 'text/javascript'],
  ['finance.mjs', 'text/javascript'], ['muse.mjs', 'text/javascript'], ['sw.js', 'text/javascript'],
  ['manifest.webmanifest', 'application/manifest+json'], ['icon.svg', 'image/svg+xml'],
  ['icon-192.png', 'image/png'], ['icon-512.png', 'image/png']
]);
const files = new Map(await Promise.all([...types].map(async ([name]) => [
  name, await readFile(new URL('../' + name, import.meta.url))
])));
const scope = '/increase-tracker/';
const original = files.get('sw.js').toString();
const updated = original.replace(/CACHE_PREFIX \+ '\d+'/,
  expression => expression.replace(/\d+/, version => String(Number(version) + 1)));
assert.notEqual(original, updated);
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const name = path.startsWith(scope) ? path.slice(scope.length) || 'index.html' : '';
  if (!types.has(name)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': types.get(name), 'Cache-Control': 'no-store' });
  res.end(files.get(name));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + scope);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  const key = 'finance_dashboard_v1';
  const saved = JSON.stringify({ version: 1, theme: 'dark', events: [
    { type: 'import', data: sample(), savedAt: '2026-12-01T01:00:00Z' },
    { type: 'claim', kind: 'bill', at: '2026-12-01T01:00:00Z' }
  ] });
  const oldCache = await page.evaluate(async ([key, saved]) => {
    localStorage.setItem(key, saved);
    localStorage.setItem('claim_app_data', 'legacy-fixture');
    await caches.open('finance-dashboard-shell-v1');
    await caches.open('unrelated-cache');
    return (await caches.keys()).find(name => name.startsWith('finance-dashboard-shell:'));
  }, [key, saved]);
  assert.ok(oldCache);
  await page.reload();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  files.set('sw.js', updated);
  await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
  const refresh = page.getByRole('button', { name: 'アプリを更新' });
  await refresh.waitFor();
  assert.ok(await page.evaluate(name => caches.has(name), oldCache));
  await Promise.all([page.waitForEvent('load'), refresh.click()]);
  await page.getByRole('heading', { name: '資産ダッシュボード' }).waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  assert.equal(await page.evaluate(key => localStorage.getItem(key), key), saved);
  assert.equal(await page.evaluate(() => localStorage.getItem('claim_app_data')), 'legacy-fixture');
  const cacheNames = await page.evaluate(() => caches.keys());
  assert.ok(!cacheNames.includes(oldCache));
  assert.ok(!cacheNames.includes('finance-dashboard-shell-v1'));
  assert.ok(cacheNames.includes('unrelated-cache'));
  await page.getByRole('navigation').getByRole('button', { name: '履歴' }).click();
  await page.locator('.row').filter({ hasText: '請求確定' }).getByText('￥1,000').waitFor();
  await context.setOffline(true);
  await page.reload();
  await page.getByRole('heading', { name: '資産ダッシュボード' }).waitFor();
  console.log('PWA更新通知、旧キャッシュ削除、既存データと請求履歴の保持、更新後のオフライン再読込 OK');
} finally {
  await browser?.close();
  server.close();
}
