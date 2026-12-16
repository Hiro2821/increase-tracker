import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { sample } from './fictional.mjs';
import { monthlyClaims, restore, derive } from '../finance.mjs';
const require = createRequire(import.meta.url);
const { chromium, webkit, devices } = require(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const url = process.env.TEST_URL ?? 'http://localhost:3000/increase-tracker/';
const engine = process.env.BROWSER_ENGINE === 'webkit' ? webkit : chromium;
const browser = await engine.launch(engine === chromium ? { executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] } : {});
try {
  for (const name of ['iPhone 13', 'iPad Mini']) {
    const context = await browser.newContext({ ...devices[name] });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(url);
    const nav = label => page.getByRole('navigation').getByRole('button', { name: label, exact: true });
    const dialog = page.getByRole('dialog');
    const read = async () => restore(await page.evaluate(() => JSON.parse(localStorage.getItem('finance_dashboard_v1'))));
    const claim = async () => monthlyClaims(await read()).get('2026-11');
    async function preview(data) {
      await nav('履歴').click();
      await page.getByRole('button', { name: 'データ取り込み', exact: true }).click();
      await dialog.getByLabel('JSONを貼り付け').fill(JSON.stringify(data));
      await dialog.getByRole('button', { name: 'プレビュー' }).click();
    }
    async function apply(reset = 'keep') {
      await dialog.getByLabel('親への請求額の取り扱い').selectOption(reset);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.equal(await dialog.evaluate(e => e.scrollWidth <= e.clientWidth + 1), true);
      await dialog.getByRole('button', { name: '取り込む', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
    }
    await preview(sample());
    await apply('due');
    assert.equal((await claim()).baseline, 1000);
    assert.equal((await claim()).due, 0);
    await preview(sample({ claim: 1200 }));
    await dialog.getByRole('button', { name: '同日時の修正版として再取り込み' }).click();
    await apply();
    assert.equal((await claim()).due, 200);
    await preview(sample({ claim: 1200 }));
    await dialog.getByText('保存する変更はありません。').waitFor();
    await dialog.getByRole('button', { name: '閉じる' }).click();
    await page.getByRole('button', { name: '直前の取り込み・復元を取り消す' }).click();
    await dialog.getByRole('button', { name: '復元する' }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal((await claim()).total, 1000);
    assert.equal((await claim()).baseline, 1000);
    const actions = page.getByRole('button', { name: 'この時点に復元' });
    await actions.nth(1).click();
    await dialog.getByRole('button', { name: '復元する' }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal((await claim()).due, 200);
    await preview(sample({ claim: 1400, at: '2026-12-02T01:00:00Z' }));
    await apply('due');
    assert.equal((await claim()).baseline, 1400);
    assert.equal((await claim()).due, 0);
    assert.equal((await claim()).corrections.length, 2);
    await page.reload();
    assert.equal((await claim()).due, 0);
    assert.equal(derive(await read()).months.size, 1);
    assert.deepEqual(errors, []);
    console.log(name + ' / ' + engine.name() + ': OK');
    await context.close();
  }
} finally { await browser.close(); }
