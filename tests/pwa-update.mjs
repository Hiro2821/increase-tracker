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
const nextCache = script => script.replace(/CACHE_PREFIX \+ '\d+'/,
  expression => expression.replace(/\d+/, version => String(Number(version) + 1)));
const updated = nextCache(original);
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
    { type: 'claim', kind: 'bill', at: '2026-12-01T01:00:00Z' },
    { type: 'import', data: sample({ month: '2026-10', at: '2026-12-02T01:00:00Z' }), savedAt: '2026-12-02T01:00:00Z' }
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
  await page.getByRole('navigation').getByRole('button', { name: '設定', exact: true }).click();
  const legacyDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: '移行前のJSONを保存' }).click();
  const download = await legacyDownload;
  assert.deepEqual(JSON.parse(await readFile(await download.path())), JSON.parse(saved));
  const nav = label => page.getByRole('navigation').getByRole('button', { name: label, exact: true });
  await nav('請求').click();
  const dialog = page.getByRole('dialog');
  const bill = page.getByRole('button', { name: '請求を確定', exact: true });
  await page.getByRole('button', { name: '2026年10月', exact: true }).click();
  assert.ok(await bill.isDisabled());
  await page.getByRole('button', { name: '請求済み額を修正', exact: true }).click();
  await dialog.getByLabel('月の請求済み合計（円）').fill('400');
  await dialog.getByRole('button', { name: '修正内容を確認' }).click();
  assert.ok(await dialog.getByRole('button', { name: '修正する', exact: true }).isDisabled());
  await dialog.getByLabel('この月の実際の請求済み金額を確認しました').check();
  await dialog.getByRole('button', { name: '修正する', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(await bill.isEnabled());
  await page.getByRole('button', { name: '2026年11月', exact: true }).click();
  await page.getByRole('button', { name: '請求済み額を修正', exact: true }).click();
  await dialog.getByLabel('月の請求済み合計（円）').fill('1200');
  await dialog.getByRole('button', { name: '修正内容を確認' }).click();
  await dialog.getByRole('alert').getByText(/理由を入力/).waitFor();
  await dialog.getByLabel('返金・訂正理由').fill('架空の過払い記録');
  await dialog.getByRole('button', { name: '修正内容を確認' }).click();
  await dialog.getByRole('button', { name: '修正する', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.getByRole('status').getByText('請求済み額を修正しました。').waitFor();
  const migrated = await page.evaluate(key => localStorage.getItem(key), key);
  assert.equal(JSON.parse(migrated).version, 2);
  files.set('sw.js', nextCache(updated));
  await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
  await refresh.waitFor();
  await Promise.all([page.waitForEvent('load'), refresh.click()]);
  assert.equal(await page.evaluate(key => localStorage.getItem(key), key), migrated);
  await context.setOffline(true);
  await page.reload();
  await page.getByRole('heading', { name: '資産ダッシュボード' }).waitFor();
  await nav('請求').click();
  await page.getByRole('button', { name: '2026年11月', exact: true }).click();
  await page.getByText('返金・減額訂正', { exact: true }).first().waitFor();
  await page.locator('summary').getByText(/￥1,000 → ￥1,200/).click();
  await page.getByText(/返金・訂正理由.*架空の過払い記録/).waitFor();
  console.log('PWA更新通知、旧キャッシュ削除、既存データと請求履歴の保持、更新後のオフライン再読込 OK');
} finally {
  await browser?.close();
  server.close();
}
