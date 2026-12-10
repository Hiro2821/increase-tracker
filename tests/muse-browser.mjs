import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { museSample } from './fictional.mjs';
import { yen } from '../finance.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const url = process.env.TEST_URL ?? 'http://localhost:3000/increase-tracker/';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] });

try {
  const context = await browser.newContext({ acceptDownloads: true, timezoneId: 'Asia/Tokyo' });
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  const dialog = page.getByRole('dialog');
  const nav = label => page.getByRole('navigation').getByRole('button', { name: label, exact: true });
  async function preview(data) {
    await page.getByRole('navigation').getByRole('button', { name: '請求', exact: true }).click();
    await page.getByRole('button', { name: 'データ取り込み' }).click();
    await dialog.getByLabel('JSONを貼り付け').fill(JSON.stringify(data));
    await dialog.getByRole('button', { name: 'プレビュー' }).click();
    await dialog.getByRole('heading', { name: '取り込みプレビュー' }).waitFor();
  }
  async function saveAndWait(action, message) {
    await dialog.getByRole('button', { name: action, exact: true }).click();
    // The previous save's status can still be visible while this dialog is open.
    await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('status').getByText(message, { exact: true }).waitFor();
  }
  async function importData() {
    await saveAndWait('取り込む', 'データを取り込みました。');
  }
  function updatedMuse(day, amount) {
    const data = museSample();
    data.retrieved_at = `2026-12-${day}T20:20+09:00`;
    data.target_period.to = `2026-12-${day}`;
    data.assets.as_of_date = data.target_period.to;
    const month = data.months[0];
    month.expenses.total_jpy = amount;
    month.expenses.categories[0].amount_jpy = amount;
    month.expenses.categories[0].subcategories[0].amount_jpy = amount;
    month.balance_jpy = month.income.total_jpy - amount;
    month.claim_subcategory[0].amount_jpy = amount;
    return data;
  }
  const due = page.locator('section').filter({ has: page.getByRole('heading', { name: '未請求額', exact: true }) }).locator('.amount');
  async function expectDue(expected) {
    await due.and(page.getByText(expected, { exact: true })).waitFor();
  }
  await preview(museSample());
  await dialog.getByLabel('初回の請求基準額').selectOption('yes');
  await importData();
  await nav('請求').click();
  await expectDue(yen(0));
  await page.locator('#view .row').filter({ hasText: '初期基準額設定' }).getByText(yen(1000)).waitFor();

  const failed = updatedMuse('11', 1600);
  failed.assets = null;
  failed.months[0].expenses.categories[0].subcategories[0].amount_jpy = null;
  failed.months[0].claim_subcategory[0].amount_jpy = null;
  await preview(failed);
  await dialog.getByText(/最新取得日時.*保存済み集計の取得日時/).waitFor();
  await importData();
  await expectDue('未取得');
  assert.ok(await page.getByRole('button', { name: '請求を確定' }).isDisabled());
  const gap = page.locator('#view .gaps');
  await gap.getByText(/2026\/12\/11.*2026\/12\/10/).waitFor();
  await nav('ホーム').click();
  await page.getByLabel('表示する年月').selectOption('2026-12');
  await page.locator('.metric').filter({ has: page.getByRole('heading', { name: '支出', exact: true }) }).getByText(yen(1000)).waitFor();

  await preview(updatedMuse('12', 1600));
  await importData();
  await nav('請求').click();
  await expectDue(yen(600));
  await page.getByRole('button', { name: '請求を確定' }).click();
  await dialog.getByText(new RegExp(yen(600))).waitFor();
  await saveAndWait('確定する', '請求を確定しました。');
  await expectDue(yen(0));

  await nav('設定').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'JSONバックアップ' }).click()]);
  const exported = await readFile(await download.path());
  const backup = JSON.parse(exported);
  assert.equal(backup.events.filter(event => event.type === 'import').length, 3);
  assert.equal(backup.events.filter(event => event.type === 'claim').length, 2);
  await page.getByRole('button', { name: 'データ初期化' }).click();
  await saveAndWait('初期化する', '資産台帳のデータを初期化しました。');
  await page.getByRole('button', { name: 'JSON復元' }).click();
  await dialog.getByLabel('JSONファイル').setInputFiles({ name: 'muse-backup.json', mimeType: 'application/json', buffer: exported });
  await dialog.getByRole('button', { name: 'プレビュー' }).click();
  await saveAndWait('復元する', 'バックアップを復元しました。');
  await nav('請求').click();
  await expectDue(yen(0));
  await page.locator('#view .row').filter({ hasText: '請求確定' }).getByText(yen(600)).waitFor();
  await page.locator('#view .row').filter({ hasText: '初期基準額設定' }).getByText(yen(1000)).waitFor();
  assert.deepEqual(errors, []);
  console.log('Muse互換JSONで初期基準額設定、取得失敗、既存月の保持、再取得、請求確定、バックアップ復元 OK');
} finally {
  await browser.close();
}
