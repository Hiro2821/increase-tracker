import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { sample } from './fictional.mjs';
import { derive, restore, yen } from '../finance.mjs';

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
      await page.getByRole('navigation').getByRole('button', { name: '履歴', exact: true }).click();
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
    await dialog.getByRole('button', { name: '取り込む' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('status').getByText('データを取り込みました。').waitFor();
    if (process.env.FINANCE_SCREENSHOT && layout.label === 'PC') await page.screenshot({ path: process.env.FINANCE_SCREENSHOT, fullPage: true });
    await preview(sample());
    await dialog.getByText('保存する変更はありません。').waitFor();
    await dialog.getByRole('button', { name: '閉じる' }).click();
    await nav('ホーム').click();
    await page.getByLabel('表示する年月').selectOption('2026-11');
    await page.getByRole('heading', { name: '月別収支・前月比', exact: true }).waitFor();
    await page.locator('.metric').filter({ has: page.getByRole('heading', { name: '支出', exact: true }) }).getByText(yen(1000)).waitFor();
    await nav('請求').click();
    await page.getByLabel('請求の対象年月').fill('2026-11');
    const category = page.locator('summary').filter({ hasText: '架空支出 <img src=x onerror=alert(1)>' });
    await category.click();
    assert.equal(await page.locator('img[src=x]').count(), 0);
    await page.getByRole('button', { name: '請求を確定' }).click();
    await dialog.getByRole('button', { name: '確定する' }).click();
    await page.getByRole('status').getByText('請求を確定しました。').waitFor();
    await nav('ホーム').click();
    const home = page.locator('.hero');
    for (const [label, amount] of [['純資産', 13500], ['総資産', 15000], ['負債', 1500]]) {
      await home.getByText(label, { exact: true }).waitFor();
      await home.getByRole('strong').and(home.getByText(yen(amount), { exact: true })).waitFor();
    }
    await home.getByRole('img', { name: '残高基準日ごとの純資産の推移' }).waitFor();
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
    const savedBeforeReset = await page.evaluate(() => localStorage.getItem('finance_dashboard_v1'));
    const persisted = restore(JSON.parse(savedBeforeReset));
    assert.equal(derive(persisted).assets[0].accounts[0].label, '架空ウォレット');
    assert.deepEqual(persisted.monthlyEvents.map(item => item.due), [1000]);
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
    assert.deepEqual(JSON.parse(await page.evaluate(() => localStorage.getItem('finance_dashboard_v1'))), JSON.parse(savedBeforeReset));
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
    const unavailable = sample({ month: '2026-12', at: '2026-12-11T01:00:00Z', status: 'partial' });
    unavailable.assets = null;
    unavailable.months[0].expenses.categories[0].subcategories[0].amount_jpy = null;
    unavailable.months[0].claim_subcategory = null;
    await preview(unavailable);
    await dialog.locator('.gaps').getByText(/2026年12月.*未取得/).waitFor();
    await dialog.getByRole('button', { name: '取り込む' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('status').getByText('データを取り込みました。').waitFor();
    await nav('請求').click();
    await page.getByLabel('請求の対象年月').fill('2026-12');
    assert.ok(await page.getByRole('button', { name: '請求を確定' }).isDisabled());
    await page.locator('#view .gaps').getByText(/2026年12月.*未取得/).waitFor();
    const longName = '架空カテゴリー'.repeat(30);
    const large = sample({ month: '2027-01', at: '2027-01-11T01:00:00Z', claim: 8000000000000, status: 'partial' });
    large.assets = null;
    large.months[0].expenses.categories[0].large_category = longName;
    await preview(large);
    await dialog.getByRole('button', { name: '取り込む' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('status').getByText('データを取り込みました。').waitFor();
    await nav('ホーム').click();
    await page.getByLabel('表示する年月').selectOption('2027-01');
    await page.locator('.metric').filter({ has: page.getByRole('heading', { name: '支出', exact: true }) }).getByText(yen(8000000000000)).waitFor();
    try { await nav('請求').click(); }
    catch (error) {
      console.log('navigation diagnostic', await nav('請求').evaluate(node => {
        const r = node.getBoundingClientRect();
        const x = r.left + r.width / 2, y = r.top + r.height / 2;
        const v = window.visualViewport;
        return { rect: r.toJSON(), bar: node.closest('aside').getBoundingClientRect().toJSON(),
          width: innerWidth, height: innerHeight, scrollY, scrollWidth: document.documentElement.scrollWidth,
          vv: { x: v.offsetLeft, y: v.offsetTop, width: v.width, height: v.height, scale: v.scale },
          elements: document.elementsFromPoint(x, y).map(e => [e.tagName, e.className, getComputedStyle(e).zIndex]),
          main: getComputedStyle(document.querySelector('main')).zIndex,
          barStyle: getComputedStyle(node.closest('aside')).zIndex };
      }));
      throw error;
    }
    await page.getByLabel('請求の対象年月').fill('2027-01');
    await page.locator('summary').filter({ hasText: longName }).click();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Long claim category overflows');
    const labels = ['ホーム', '請求', '履歴', '設定'];
    assert.deepEqual(await page.getByRole('navigation').getByRole('button').allTextContents(), labels);
    for (const label of labels) {
      await nav(label).click();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${layout.label} ${label} overflows`);
    }
    const tabbar = await nav('ホーム').evaluate(node => node.closest('aside').getBoundingClientRect().toJSON());
    assert.equal(tabbar.bottom, layout.height);
    assert.equal(tabbar.width, layout.width);
    const widths = await page.getByRole('navigation').getByRole('button').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().width));
    assert.ok(Math.max(...widths) - Math.min(...widths) <= 1);
    await page.waitForFunction(() => navigator.serviceWorker.controller != null);
    await context.setOffline(true);
    await page.reload();
    await page.getByRole('heading', { name: '資産ダッシュボード' }).waitFor();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
    assert.deepEqual(issues, []);
    await context.close();
    console.log(`${layout.label} ${layout.width}×${layout.height}: 4画面、取り込み、請求、復元、オフライン OK`);
  }
} finally {
  await browser.close();
}
