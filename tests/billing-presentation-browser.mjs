import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { sample } from './fictional.mjs';
import { restore, plan, validate, exportImport, makeMonthlyEvent, yen } from '../finance.mjs';

const require = createRequire(import.meta.url);
const { chromium, webkit } = require(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const engine = process.env.BROWSER_ENGINE === 'webkit' ? webkit : chromium;
const browser = await engine.launch(engine === chromium ? { executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] } : {});
const url = process.env.TEST_URL ?? 'http://localhost:3000/increase-tracker/';
const key = 'finance_dashboard_v1';
const nov = '2026-11', dec = '2026-12';
const claimAt = '2026-12-02T01:00:00Z';
const backup = { version: 2, theme: 'system', events: [] };
function importData(data) {
  const { errors, payload } = validate(data);
  assert.deepEqual(errors, []);
  const update = plan(restore(backup), payload, { monthly: true });
  backup.events.push({ type: 'import', validationVersion: 3, data: exportImport(update.record), savedAt: data.retrieved_at });
}
importData(sample());
backup.events.push(makeMonthlyEvent(restore(backup), nov, 'bill', claimAt));
importData(sample({ month: dec, at: '2026-12-19T01:00:00Z', claim: 1500, status: 'partial' }));
backup.events.push(makeMonthlyEvent(restore(backup), dec, 'manual', '2026-12-20T01:00:00Z', { total: 500 }));
const serialized = JSON.stringify(backup);

try {
  for (const width of [320, 390, 820, 1440]) {
    for (const theme of ['light', 'dark']) {
      const context = await browser.newContext({ viewport: { width, height: width < 800 ? 844 : 1180 }, colorScheme: theme, timezoneId: 'Asia/Tokyo', locale: 'ja-JP' });
      const page = await context.newPage();
      page.setDefaultTimeout(7000);
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(url);
      await page.evaluate(([key, serialized]) => localStorage.setItem(key, serialized), [key, serialized]);
      await page.reload();
      const focus = page.locator('.claim-focus');
      const recent = page.locator('.recent-bill');
      const noOverflow = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Unexpected horizontal scroll');
      await page.getByLabel('表示する年月').selectOption(dec);
      assert.equal(await focus.locator('.claim-amount').textContent(), yen(1000));
      assert.equal(await recent.locator('.recent-amount').textContent(), yen(1000));
      assert.equal(await recent.locator('time').getAttribute('datetime'), claimAt);
      assert.doesNotMatch(await recent.textContent(), /false|undefined/);
      await recent.getByText('2026年11月', { exact: true }).waitFor();
      assert.ok((await focus.boundingBox()).y < (await page.locator('.hero').boundingBox()).y);
      await noOverflow();
      if (process.env.BILLING_SCREENSHOT_DIR && (width === 390 || width === 820)) {
        await page.screenshot({ path: process.env.BILLING_SCREENSHOT_DIR + '/home-' + width + '-' + theme + '.png', fullPage: true });
      }
      await focus.getByRole('button', { name: '請求を確認' }).click();
      assert.equal(await page.getByLabel('請求の対象年月').inputValue(), dec);
      await recent.getByText('請求確定の記録はありません。').waitFor();
      assert.equal(await focus.locator('.claim-amount').textContent(), yen(1000));
      await page.locator('.claim-group summary').getByText(yen(1000), { exact: true }).waitFor();
      await noOverflow();
      if (process.env.BILLING_SCREENSHOT_DIR && (width === 390 || width === 820)) {
        await page.screenshot({ path: process.env.BILLING_SCREENSHOT_DIR + '/claims-' + width + '-' + theme + '.png', fullPage: true });
      }
      await page.getByRole('button', { name: '2026年11月', exact: true }).click();
      assert.equal(await focus.locator('.claim-amount').textContent(), yen(0));
      assert.equal(await recent.locator('.recent-amount').textContent(), yen(1000));
      assert.equal(await recent.locator('time').getAttribute('datetime'), claimAt);
      assert.doesNotMatch(await recent.textContent(), /false|undefined/);
      assert.ok(await page.getByRole('button', { name: '請求を確定' }).isDisabled());
      await noOverflow();
      assert.equal(await page.evaluate(key => localStorage.getItem(key), key), serialized);
      assert.deepEqual(errors, []);
      await context.close();
      console.log(engine.name() + ' ' + width + 'px ' + theme + ': billing display OK');
    }
  }
} finally { await browser.close(); }
