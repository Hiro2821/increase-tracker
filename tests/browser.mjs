import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { sample } from './fictional.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const url = process.env.TEST_URL ?? 'http://localhost:3000/increase-tracker/';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] });

try {
  const sizes = [
    { label: 'iPhone', width: 390, height: 844, mobile: true },
    { label: 'iPad', width: 820, height: 1180, mobile: true },
    { label: 'PC', width: 1440, height: 900, mobile: false }
  ];
  for (const layout of sizes) {
    const context = await browser.newContext({
      viewport: { width: layout.width, height: layout.height },
      isMobile: layout.mobile, hasTouch: layout.mobile, acceptDownloads: true
    });
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const issues = [];
    page.on('pageerror', error => issues.push(error.message));
    page.on('request', request => { if (!request.url().startsWith(new URL(url).origin + '/')) issues.push(request.url()); });
    await page.goto(url);
    await page.getByRole('heading', { name: '資産ダッシュボード' }).waitFor();
    await page.evaluate(() => localStorage.setItem('claim_app_data', 'legacy-fixture'));
    const nav = label => page.getByRole('navigation').getByRole('button', { name: label, exact: true });
    const dialog = page.getByRole('dialog');
    async function preview(data, file = false) {
      await page.getByRole('button', { name: 'データ取り込み' }).click();
      if (file) await dialog.getByLabel('JSONファイル').setInputFiles({ name: 'fictional.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });
      else await dialog.getByLabel('JSONを貼り付け').fill(JSON.stringify(data));
      await dialog.getByRole('button', { name: 'プレビュー' }).click();
    }
    const data = sample();
    data.assets.net_assets_jpy_calculated++;
    await preview(data);
    await dialog.getByRole('alert').getByText(/net_assets_jpy_calculated/).waitFor();
    await dialog.getByRole('button', { name: '閉じる' }).click();
    await preview(sample(), true);
    await dialog.getByRole('heading', { name: '取り込みプレビュー' }).waitFor();
    assert.ok(await dialog.getByRole('button', { name: '取り込む' }).isDisabled());
    await dialog.getByLabel('初回の請求基準額').selectOption('no');
    await dialog.getByRole('button', { name: '取り込む' }).click();
    await page.getByRole('status').getByText('データを取り込みました。').waitFor();
    if (process.env.FINANCE_SCREENSHOT && layout.label === 'PC') await page.screenshot({ path: process.env.FINANCE_SCREENSHOT, fullPage: true });
    await preview(sample());
    await dialog.getByText('保存する変更はありません。').waitFor();
    await dialog.getByRole('button', { name: '閉じる' }).click();
    await nav('収支').click();
    await page.getByLabel('表示する年月').selectOption('2026-11');
    const category = page.locator('summary').filter({ hasText: '架空支出 <img src=x onerror=alert(1)>' });
    await category.click();
    assert.equal(await page.locator('img[src=x]').count(), 0);
    await nav('請求').click();
    await page.getByRole('button', { name: '請求を確定' }).click();
    await dialog.getByRole('button', { name: '確定する' }).click();
    await page.getByRole('status').getByText('請求を確定しました。').waitFor();
    await nav('資産').click();
    await page.locator('.row').filter({ hasText: '架空ウォレット' }).first().waitFor();
    await nav('履歴').click();
    await page.getByText('反映済み').waitFor();
    await nav('設定').click();
    await page.getByLabel('テーマ', { exact: true }).selectOption('dark');
    await page.getByRole('status').getByText('テーマを変更しました。').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
    await page.getByRole('button', { name: 'Muse用プロンプト' }).click();
    assert.match(await dialog.getByLabel('Muse用データ取得プロンプト').inputValue(), /month_status/);
    await dialog.getByRole('button', { name: '閉じる' }).click();
    const downloadReady = page.waitForEvent('download');
    await page.getByRole('button', { name: 'JSONバックアップ' }).click();
    const download = await downloadReady;
    const path = await download.path();
    await page.getByRole('button', { name: 'データ初期化', exact: true }).click();
    await dialog.getByRole('button', { name: '初期化する' }).click();
    await page.getByRole('status').getByText('資産台帳のデータを初期化しました。').waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('claim_app_data')), 'legacy-fixture');
    await page.getByRole('button', { name: 'JSON復元' }).click();
    const fs = await import('node:fs/promises');
    await dialog.getByLabel('JSONファイル').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: await fs.readFile(path) });
    await dialog.getByRole('button', { name: 'プレビュー' }).click();
    await dialog.getByRole('button', { name: '復元する' }).click();
    await page.getByRole('status').getByText('バックアップを復元しました。').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
    const unavailable = sample({ month: '2026-12', at: '2026-12-11T01:00:00Z', status: 'partial' });
    unavailable.assets = null;
    unavailable.months[0].expenses.categories[0].subcategories[0].amount_jpy = null;
    unavailable.months[0].claim_subcategory = null;
    await preview(unavailable);
    await dialog.getByText(/2026年12月.*未取得/).waitFor();
    await dialog.getByRole('button', { name: '取り込む' }).click();
    await page.getByRole('status').getByText('データを取り込みました。').waitFor();
    await nav('請求').click();
    assert.ok(await page.getByRole('button', { name: '請求を確定' }).isDisabled());
    await page.locator('#view .gaps').getByText(/2026年12月.*未取得/).waitFor();
    const longName = '架空カテゴリー'.repeat(30);
    const large = sample({ month: '2027-01', at: '2027-01-11T01:00:00Z', claim: 8000000000000, status: 'partial' });
    large.assets = null;
    large.months[0].expenses.categories[0].large_category = longName;
    await preview(large);
    await dialog.getByRole('button', { name: '取り込む' }).click();
    await page.getByRole('status').getByText('データを取り込みました。').waitFor();
    await nav('収支').click();
    await page.getByLabel('表示する年月').selectOption('2027-01');
    await page.getByRole('img', { name: '正の収入カテゴリー比率' }).waitFor();
    await page.locator('summary').filter({ hasText: longName }).click();
    for (const label of ['ホーム', '収支', '請求', '資産', '履歴', '設定']) {
      await nav(label).click();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${layout.label} ${label} overflows`);
    }
    const sidebar = await nav('ホーム').evaluate(node => node.closest('aside').getBoundingClientRect().toJSON());
    assert.equal(sidebar.bottom, layout.height);
    assert.equal(sidebar.width === layout.width, layout.width < 760);
    await page.waitForFunction(() => navigator.serviceWorker.controller != null);
    await context.setOffline(true);
    await page.reload();
    await page.getByRole('heading', { name: '資産ダッシュボード' }).waitFor();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
    assert.deepEqual(issues, []);
    await context.close();
    console.log(`${layout.label} ${layout.width}×${layout.height}: 6画面、取り込み、請求、復元、オフライン OK`);
  }
} finally {
  await browser.close();
}
