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
const backup = { version: 2, theme: 'system', events: [] };
function importData(month, at, claim, status) {
  const data = sample({ month, at, claim, status });
  data.months[0].expenses.categories[0].large_category = '食費';
  data.months[0].expenses.categories[0].subcategories[0].middle_category = '請求分';
  data.months[0].income.categories[0].large_category = '収入';
  data.months[0].income.categories[0].subcategories[0].middle_category = 'その他収入';
  data.assets.accounts[0].account_name = '電子マネー';
  const { errors, payload } = validate(data);
  assert.deepEqual(errors, []);
  const update = plan(restore(backup), payload, { monthly: true });
  backup.events.push({ type: 'import', validationVersion: 3, data: exportImport(update.record), savedAt: at });
}
importData(nov, '2026-12-01T01:00:00Z', 4100, 'final');
backup.events.push(makeMonthlyEvent(restore(backup), nov, 'bill', '2026-12-02T01:00:00Z'));
importData(dec, '2026-12-19T01:00:00Z', 7800, 'partial');
backup.events.push(makeMonthlyEvent(restore(backup), dec, 'manual', '2026-12-20T01:00:00Z', { total: 3500 }));
const serialized = JSON.stringify(backup);

try {
  for (const [width, height] of [[320, 568], [375, 667], [390, 844], [402, 874], [440, 956]]) {
    for (const theme of ['light', 'dark']) {
      const context = await browser.newContext({
        viewport: { width, height }, isMobile: true, hasTouch: true, deviceScaleFactor: 1,
        colorScheme: theme, timezoneId: 'Asia/Tokyo', locale: 'ja-JP'
      });
      const page = await context.newPage();
      page.setDefaultTimeout(7000);
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(url);
      await page.evaluate(([key, data]) => localStorage.setItem(key, data), [key, serialized]);
      await page.reload();
      const nav = label => page.getByRole('navigation').getByRole('button', { name: label, exact: true });
      const focus = page.locator('.claim-focus');
      const currentAmount = async amount => assert.equal(await focus.locator('.claim-amount').textContent(), yen(amount));
      async function fit() {
        const status = await page.evaluate(() => {
          const bar = document.querySelector('.tabbar').getBoundingClientRect();
          const targets = [...document.querySelectorAll('nav button, .month-step, .home-actions button, .history-filters button, .setting-action, .month-list-button, .claim-copy, .outstanding-row, .history-clear')]
            .filter(e => e.getClientRects().length && !e.disabled).map(e => { const r = e.getBoundingClientRect(); return r.width >= 44 && r.height >= 44; });
          return { noOverflow: document.documentElement.scrollWidth <= innerWidth, barVisible: Math.abs(bar.bottom - innerHeight) <= 1, targets: targets.every(Boolean) };
        });
        assert.deepEqual(status, { noOverflow: true, barVisible: true, targets: true });
      }
      async function shot(name) {
        if (process.env.IPHONE_SCREENSHOT_DIR && width === 402) {
          await page.evaluate(() => scrollTo(0, 0));
          await page.screenshot({ path: process.env.IPHONE_SCREENSHOT_DIR + '/' + name + '-' + theme + '.png' });
        }
      }
      await page.getByLabel('表示する年月').selectOption(dec);
      await currentAmount(4300);
      await page.getByRole('button', { name: '前の月', exact: true }).tap();
      assert.equal(await page.getByLabel('表示する年月').inputValue(), nov);
      await currentAmount(0);
      await page.getByRole('button', { name: '次の月', exact: true }).tap();
      await currentAmount(4300);
      await fit(); await shot('home');
      await page.getByRole('button', { name: '請求確定履歴を見る' }).tap();
      const filters = page.getByRole('group', { name: '履歴の絞り込み' });
      assert.equal(await filters.getByRole('button', { name: '請求', exact: true }).getAttribute('aria-pressed'), 'true');
      await page.getByRole('heading', { name: '請求確定履歴', exact: true }).waitFor();
      assert.equal(await page.getByRole('heading', { name: '取り込み履歴', exact: true }).count(), 0);
      await fit(); await shot('history');
      for (const [label, heading] of [['取込', '取り込み履歴'], ['資産', '資産取得履歴'], ['収支', '過去の月別収支']]) {
        await filters.getByRole('button', { name: label, exact: true }).tap();
        await page.getByRole('heading', { name: heading, exact: true }).waitFor();
        assert.equal(await page.locator('.history-card').count(), 1);
        await fit();
      }
      await filters.getByRole('button', { name: 'すべて', exact: true }).tap();
      assert.equal(await page.locator('.history-card').count(), 4);
      await nav('請求').tap();
      assert.equal(await page.getByLabel('請求の対象年月').inputValue(), dec);
      await currentAmount(4300);
      await page.getByRole('button', { name: '前の月', exact: true }).tap();
      assert.equal(await page.getByLabel('請求の対象年月').inputValue(), nov);
      await currentAmount(0);
      assert.ok(await page.getByRole('button', { name: '請求を確定', exact: true }).isDisabled());
      await page.getByRole('button', { name: '次の月', exact: true }).tap();
      await currentAmount(4300);
      assert.equal(await page.locator('.month-readout').textContent(), '2026年12月');
      await fit(); await shot('claims');
      await page.locator('.claim-group summary').tap();
      await page.locator('.claim-group[open] .row').waitFor();
      await fit();
      await page.getByRole('button', { name: '2026年11月', exact: true }).tap();
      await currentAmount(0);
      await nav('ホーム').tap();
      assert.equal(await page.getByLabel('表示する年月').inputValue(), nov);
      await nav('設定').tap();
      for (const label of ['JSONバックアップ','JSON復元','Muse用プロンプト','データ初期化']) assert.equal(await page.getByRole('button', { name: label, exact: true }).count(), 1);
      await page.getByText('資産台帳 2.2', { exact: false }).waitFor();
      await fit(); await shot('settings');
      assert.equal(await page.evaluate(key => localStorage.getItem(key), key), serialized);
      assert.deepEqual(errors, []);
      await context.close();
      console.log(engine.name() + ' ' + width + 'x' + height + ' ' + theme + ': iPhone touch navigation, filters, month sync, 44px targets and unchanged data OK');
    }
  }
} finally { await browser.close(); }
