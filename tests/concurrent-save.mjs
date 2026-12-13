import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { monthlyClaims, derive, restore } from '../finance.mjs';
import { sample } from './fictional.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const url = process.env.TEST_URL ?? 'http://localhost:3000/increase-tracker/';
const key = 'finance_dashboard_v1';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] });
const at = '2026-12-05T06:00:00Z';
const statuses = {
  import: 'データを取り込みました。', bill: '請求を確定しました。', restore: 'バックアップを復元しました。',
  manual: '請求済み額を修正しました。', reset: '資産台帳のデータを初期化しました。', categories: '請求対象を更新しました。', theme: 'テーマを変更しました。'
};
const dialog = page => page.getByRole('dialog');
const notice = (page, message) => page.getByRole('status').getByText(message, { exact: true });
const nav = (page, name) => page.getByRole('navigation').getByRole('button', { name, exact: true });
const read = page => page.evaluate(key => localStorage.getItem(key), key);
const initialImport = { type: 'import', validationVersion: 2, savedAt: at, data: sample() };
const initialBill = { type: 'claim', calculation: 2, kind: 'bill', at };
const backup = (...events) => ({ version: 1, theme: 'system', events });
const importedMonth = (month, day, claim) => sample({ month, at: `2026-12-${day}T01:00:00Z`, claim });
const secondMonth = importedMonth('2026-12', '09', 700);
const november1200 = importedMonth('2026-11', '08', 1200);
const november1500 = importedMonth('2026-11', '09', 1500);
const currentImport = { ...initialImport, validationVersion: 3 };
const restoration = backup({ ...initialImport, data: importedMonth('2026-10', '08', 400) });

async function seed(page, payload) {
  await page.goto(url);
  if (payload !== null) {
    const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
    await page.evaluate(([key, raw]) => localStorage.setItem(key, raw), [key, raw]);
    await page.reload();
  }
  await page.getByRole('heading', { name: '資産ダッシュボード' }).waitFor();
}
async function prepare(page, action, data) {
  const modal = dialog(page);
  if (action === 'import') {
    await page.getByRole('navigation').getByRole('button', { name: '履歴', exact: true }).click();
    await page.getByRole('button', { name: 'データ取り込み' }).click();
    await modal.getByLabel('JSONを貼り付け').fill(JSON.stringify(data));
    await modal.getByRole('button', { name: 'プレビュー' }).click();
    await modal.getByRole('heading', { name: '取り込みプレビュー' }).waitFor();
    return modal.getByRole('button', { name: '取り込む', exact: true });
  }
  if (action === 'bill' || action === 'manual') {
    await nav(page, '請求').click();
    await page.getByLabel('請求の対象年月').fill('2026-11');
    if (action === 'manual') {
      await page.getByRole('button', { name: '請求済み額を修正', exact: true }).click();
      await modal.getByLabel('月の請求済み合計（円）').fill(String(data));
      await modal.getByRole('button', { name: '修正内容を確認' }).click();
      return modal.getByRole('button', { name: '修正する', exact: true });
    }
    await page.getByRole('button', { name: '請求を確定', exact: true }).click();
    return modal.getByRole('button', { name: '確定する', exact: true });
  }
  await nav(page, '設定').click();
  if (action === 'restore') {
    await page.getByRole('button', { name: 'JSON復元', exact: true }).click();
    await modal.getByLabel('JSONファイル').setInputFiles({
      name: 'fictional-backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data))
    });
    await modal.getByRole('button', { name: 'プレビュー' }).click();
    return modal.getByRole('button', { name: '復元する', exact: true });
  }
  if (action === 'reset') {
    await page.getByRole('button', { name: 'データ初期化', exact: true }).click();
    return modal.getByRole('button', { name: '初期化する', exact: true });
  }
  assert.equal(action, 'categories');
  for (const checkbox of await page.getByRole('checkbox').all()) await checkbox.uncheck();
  await page.getByRole('button', { name: '選択内容を保存', exact: true }).click();
  return modal.getByRole('button', { name: '確定する', exact: true });
}
async function save(page, operation) {
  const [action, data] = operation;
  await (await prepare(page, action, data)).click();
  await dialog(page).waitFor({ state: 'hidden' });
  await notice(page, statuses[action]).waitFor();
}

async function runRace({ label, base, first, second, months, bills, due, retry }) {
  const context = await browser.newContext();
  try {
    const writer = await context.newPage();
    const queued = await context.newPage();
    for (const page of [writer, queued]) page.setDefaultTimeout(8000);
    await seed(writer, base);
    await queued.goto(url);
    const expectedClaims = typeof base === 'object' && base ? restore(base).claims : [];
    const firstButton = await prepare(writer, ...first);
    const secondButton = await prepare(queued, ...second);
    // Keep the real first save under its native lock and delay hand-off until
    // the second tab has applied the storage event while its write is queued.
    await writer.evaluate(key => {
      const request = navigator.locks.request.bind(navigator.locks);
      navigator.locks.request = (name, options, callback) => {
        navigator.locks.request = request;
        if (name !== key) return request(name, options, callback);
        return request(name, options, async lock => {
          await new Promise(resolve => { window.writeFirst = resolve; });
          const result = callback(lock);
          await new Promise(resolve => { window.releaseFirst = resolve; });
          return result;
        });
      };
    }, key);
    await firstButton.click();
    await writer.waitForFunction(() => typeof window.writeFirst === 'function');
    await secondButton.click();
    await queued.waitForFunction(async key => (await navigator.locks.query()).pending.some(lock => lock.name === key), key);
    await writer.evaluate(() => window.writeFirst());
    await writer.waitForFunction(() => typeof window.releaseFirst === 'function');
    await notice(queued, '別の画面からの変更を反映しました。').waitFor();
    const firstSave = await read(writer);
    assert.notEqual(firstSave, null);
    assert.equal(await read(queued), firstSave);
    await writer.evaluate(() => window.releaseFirst());
    await notice(writer, statuses[first[0]]).waitFor();
    await queued.getByRole('status').getByText(/今回の変更は保存されませんでした。/).waitFor();
    assert.equal(await notice(queued, statuses[second[0]]).count(), 0);
    assert.equal(await read(queued), firstSave);
    await writer.reload();
    await writer.getByRole('heading', { name: '資産ダッシュボード' }).waitFor();
    assert.equal(await read(writer), firstSave);
    const persisted = JSON.parse(firstSave);
    const state = restore(persisted);
    assert.deepEqual([...derive(state).months.keys()].sort(), months);
    assert.deepEqual(state.claims.slice(0, expectedClaims.length), expectedClaims);
    assert.deepEqual([...state.claims, ...(state.monthlyEvents ?? [])].filter(item => item.kind === 'bill').map(item => item.due), bills);
    assert.equal([...monthlyClaims(state).values()].reduce((sum, item) => sum + item.due, 0), due);
    assert.equal(state.claimKeys, null);
    if (second[0] === 'bill' && due === 0) {
      await nav(queued, '請求').click();
      assert.ok(await queued.getByRole('button', { name: '請求を確定', exact: true }).isDisabled());
    }
    if (retry) {
      await save(queued, retry.operation);
      const next = restore(JSON.parse(await read(queued)));
      assert.deepEqual([...derive(next).months.keys()].sort(), retry.months);
      assert.equal([...monthlyClaims(next).values()].reduce((sum, item) => sum + item.due, 0), retry.due);
      assert.deepEqual(next.claims, state.claims);
    } else {
      await nav(queued, '設定').click();
      await queued.getByLabel('テーマ', { exact: true }).selectOption('dark');
      await notice(queued, statuses.theme).waitFor();
      assert.deepEqual(JSON.parse(await read(queued)), { ...persisted, theme: 'dark' });
    }
    console.log(`PASS ${label}`);
  } finally {
    await context.close();
  }
}

async function readOnlyWithoutLocks() {
  const context = await browser.newContext();
  try {
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'locks', { value: undefined });
      Object.defineProperty(navigator.serviceWorker, 'register', {
        value: () => Promise.reject(new Error('Service Worker unavailable in this test'))
      });
    });
    const page = await context.newPage();
    await seed(page, backup(currentImport));
    const initial = await read(page);
    await page.getByRole('status').getByText(/読み取り専用/).waitFor();
    for (const operation of [['import', secondMonth], ['bill'], ['manual', 500], ['restore', restoration], ['reset'], ['categories']]) {
      const [action, data] = operation;
      await (await prepare(page, action, data)).click();
      await dialog(page).getByRole('alert').getByText(/読み取り専用/).waitFor();
      assert.equal(await notice(page, statuses[action]).count(), 0);
      assert.equal(await read(page), initial);
      await dialog(page).getByRole('button', { name: '閉じる', exact: true }).click();
    }
    await page.getByLabel('テーマ', { exact: true }).selectOption('dark');
    await page.getByRole('status').getByText(/読み取り専用/).waitFor();
    assert.equal(await page.getByLabel('テーマ', { exact: true }).inputValue(), 'system');
    assert.equal(await read(page), initial);
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'JSONバックアップ' }).click()]);
    assert.equal(download.suggestedFilename().startsWith('finance-backup-'), true);
    console.log('PASS Web Locks 非対応時の読み取り専用・バックアップ書き出し');
  } finally {
    await context.close();
  }
}

try {
  await runRace({ label: '異なる月の同時取り込み', base: null, first: ['import', sample()], second: ['import', secondMonth],
    months: ['2026-11'], bills: [], due: 1000, retry: { operation: ['import', secondMonth], months: ['2026-11', '2026-12'], due: 1700 } });
  await runRace({ label: '同じ月の同時更新', base: backup(initialImport), first: ['import', november1200], second: ['import', november1500],
    months: ['2026-11'], bills: [], due: 1200, retry: { operation: ['import', november1500], months: ['2026-11'], due: 1500 } });
  await runRace({ label: '同じ請求の同時確定', base: backup(currentImport), first: ['bill'], second: ['bill'],
    months: ['2026-11'], bills: [1000], due: 0 });
  await runRace({ label: '同じ月の請求済み額の同時修正', base: backup(currentImport),
    first: ['manual', 400], second: ['manual', 800], months: ['2026-11'], bills: [], due: 600 });
  await runRace({ label: '取り込みと請求確定', base: backup(currentImport), first: ['bill'], second: ['import', secondMonth],
    months: ['2026-11'], bills: [1000], due: 0, retry: { operation: ['import', secondMonth], months: ['2026-11', '2026-12'], due: 700 } });
  await runRace({ label: 'バックアップ復元と通常保存', base: backup(initialImport, initialBill), first: ['import', secondMonth], second: ['restore', restoration],
    months: ['2026-11', '2026-12'], bills: [1000], due: 700 });
  await runRace({ label: '初期化と通常保存', base: backup(initialImport, initialBill), first: ['import', secondMonth], second: ['reset'],
    months: ['2026-11', '2026-12'], bills: [1000], due: 700 });
  await runRace({ label: '請求対象変更と請求確定', base: backup(initialImport, initialBill, { ...initialImport, data: november1200 }),
    first: ['bill'], second: ['categories'], months: ['2026-11'], bills: [1000, 200], due: 0 });
  await runRace({ label: '破損データ回復のロック待機中に storage イベント受信', base: '{invalid',
    first: ['restore', restoration], second: ['reset'], months: ['2026-10'], bills: [], due: 400 });
  await readOnlyWithoutLocks();
} finally {
  await browser.close();
}
