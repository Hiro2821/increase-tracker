import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { sample } from './fictional.mjs';
import { musePromptForMonth } from '../muse.mjs';

const pagePrompt = page => page.evaluate(() => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}).then(month => musePromptForMonth(month));
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const url = process.env.TEST_URL ?? 'http://localhost:3000/increase-tracker/';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] });
const valid = JSON.stringify({ ...sample(), synthetic_padding: 'X'.repeat(24000) });
const fileName = 'fictional-' + 'x'.repeat(150) + '.json';

async function assertFit(page, label) {
  const box = await page.getByRole('dialog').evaluate(dialog => {
    const viewport = window.visualViewport;
    const bounds = dialog.getBoundingClientRect();
    const controls = [...dialog.querySelectorAll('textarea, .file-picker')].filter(node => !node.hidden).map(node => {
      const { left, right } = node.getBoundingClientRect();
      return left >= bounds.left && right <= bounds.right;
    });
    return {
      width: bounds.width, left: bounds.left, right: viewport.width - bounds.right,
      top: bounds.top - viewport.offsetTop, bottom: viewport.offsetTop + viewport.height - bounds.bottom,
      overflow: dialog.scrollWidth - dialog.clientWidth, controls
    };
  });
  assert.ok(box.left >= 11 && box.right >= 11 && Math.abs(box.left - box.right) <= 2, label + ' is not centered');
  assert.ok(box.top >= 9 && box.bottom >= 9, label + ' exceeds visible height');
  assert.ok(box.overflow <= 1 && box.controls.every(Boolean), label + ' has horizontal overflow');
  return box.width;
}

try {
  const context = await browser.newContext({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true });
  try {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin });
    const page = await context.newPage();
    const dialog = page.getByRole('dialog');
    const textarea = dialog.getByLabel('JSONを貼り付け');
    const issues = [];
    page.on('pageerror', error => issues.push(error.message));
    await page.goto(url);
    const copyHome = page.getByRole('button', { name: 'Museプロンプト', exact: true });
    const importHome = page.getByRole('button', { name: 'JSON取り込み', exact: true });
    const headerImport = page.getByRole('button', { name: 'データ取り込み', exact: true });
    assert.equal(await headerImport.count(), 0);
    const [left, right] = await Promise.all([copyHome.boundingBox(), importHome.boundingBox()]);
    assert.equal(left.y, right.y);
    assert.equal(left.width, right.width);
    assert.equal(left.height, right.height);
    assert.ok(left.height >= 44 && left.x + left.width <= right.x);
    await copyHome.click();
    await page.getByRole('status').getByText('Muse用プロンプトをコピーしました。').waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), await pagePrompt(page));
    assert.equal(await dialog.count(), 0);
    await page.evaluate(text => navigator.clipboard.writeText(text), valid);
    await importHome.click();
    await dialog.getByRole('heading', { name: '取り込みプレビュー' }).waitFor();
    assert.equal(await textarea.count(), 0);
    assert.ok(await dialog.getByRole('button', { name: '取り込む' }).isEnabled());
    await dialog.getByRole('button', { name: '閉じる' }).click();
    assert.equal(await page.evaluate(() => localStorage.getItem('finance_dashboard_v1')), null);
    for (const [text, reason] of [['{', /JSONの構文/], ['{}', /source/], [' ', /空です/]]) {
      await page.evaluate(value => navigator.clipboard.writeText(value), text);
      await importHome.click();
      await dialog.getByRole('heading', { name: 'データ取り込み' }).waitFor();
      await dialog.getByText(reason).waitFor();
      await dialog.getByText(/JSONファイルを選択してください/).waitFor();
      await dialog.getByRole('button', { name: '閉じる' }).click();
    }
    for (const label of ['請求', '設定', '履歴']) {
      await page.getByRole('navigation').getByRole('button', { name: label, exact: true }).click();
      await headerImport.waitFor();
      assert.equal(await importHome.count(), label === '請求' ? 1 : 0);
    }
    await headerImport.click();
    const initialWidth = await assertFit(page, 'Narrow import dialog');
    const copy = dialog.getByRole('button', { name: 'Muse用プロンプトをコピー' });
    const paste = dialog.getByRole('button', { name: 'クリップボードから貼り付け' });
    await copy.click();
    await dialog.getByRole('status').getByText('Muse用プロンプトをコピーしました。').waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), await pagePrompt(page));
    const file = dialog.getByLabel('JSONファイル', { exact: true });
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), dialog.getByText('JSONファイルを選択', { exact: true }).click()]);
    await chooser.setFiles({ name: fileName, mimeType: 'application/json', buffer: Buffer.from('{}') });
    await dialog.getByText(fileName, { exact: true }).waitFor();
    assert.equal(await assertFit(page, 'Long filename'), initialWidth);
    await page.evaluate(payload => navigator.clipboard.writeText(payload), valid);
    await paste.click();
    await dialog.getByRole('status').getByText(/JSON入力欄に貼り付けました/).waitFor();
    assert.equal(await textarea.inputValue(), valid);
    assert.equal(await file.evaluate(input => input.files.length), 0);
    assert.equal(await assertFit(page, 'Long JSON'), initialWidth);
    assert.equal(await page.evaluate(() => localStorage.getItem('finance_dashboard_v1')), null);
    await textarea.focus();
    await page.setViewportSize({ width: 320, height: 325 });
    await page.waitForFunction(() => document.querySelector('dialog').style.getPropertyValue('--dialog-viewport-height') === '325px');
    assert.equal(await assertFit(page, 'Reduced visual viewport with focused textarea'), initialWidth);
    assert.ok(await dialog.evaluate(node => node.scrollHeight > node.clientHeight), 'Vertical scrolling must remain available');
    await dialog.getByRole('button', { name: 'プレビュー' }).click();
    await dialog.getByRole('heading', { name: '取り込みプレビュー' }).waitFor();
    await assertFit(page, 'Import preview');
    assert.equal(await page.evaluate(() => localStorage.getItem('finance_dashboard_v1')), null);
    await dialog.getByRole('button', { name: '閉じる' }).click();
    await page.getByRole('navigation').getByRole('button', { name: '設定' }).click();
    await page.getByRole('button', { name: 'JSON復元' }).click();
    await dialog.getByLabel('JSONを貼り付け').fill(valid);
    await assertFit(page, 'Restore dialog');
    await dialog.getByRole('button', { name: '閉じる' }).click();
    await page.getByRole('button', { name: 'Muse用プロンプト', exact: true }).click();
    await assertFit(page, 'Settings prompt dialog');
    await dialog.getByRole('button', { name: 'Muse用プロンプトをコピー' }).click();
    await dialog.getByRole('status').getByText('Muse用プロンプトをコピーしました。').waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), await pagePrompt(page));
    await dialog.getByRole('button', { name: '閉じる' }).click();
    await page.getByRole('button', { name: 'データ初期化' }).click();
    await assertFit(page, 'Confirmation dialog');
    await dialog.getByRole('button', { name: '閉じる' }).click();
    await page.getByRole('navigation').getByRole('button', { name: 'ホーム' }).click();
    await page.evaluate(text => navigator.clipboard.writeText(text), valid);
    await importHome.click();
    await dialog.getByRole('button', { name: '取り込む', exact: true }).click();
    await page.getByRole('status').getByText('データを取り込みました。').waitFor();
    const stored = await page.evaluate(() => localStorage.getItem('finance_dashboard_v1'));
    assert.deepEqual(JSON.parse(stored).events.map(event => event.type), ['import']);
    await importHome.click();
    await dialog.getByText('保存する変更はありません。').waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('finance_dashboard_v1')), stored);
    assert.deepEqual(issues, []);
  } finally {
    await context.close();
  }

  const denied = await browser.newContext({ colorScheme: 'dark', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await denied.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: {
      readText: () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError')),
      writeText: () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'))
    } }));
    const page = await denied.newPage();
    await page.goto(url);
    const dialog = page.getByRole('dialog');
    await page.getByRole('button', { name: 'Museプロンプト', exact: true }).click();
    await page.getByRole('status').getByText(/手動でコピー/).waitFor();
    assert.equal(await page.getByLabel('Muse用データ取得プロンプト').inputValue(), await pagePrompt(page));
    assert.equal(await dialog.count(), 0);
    await page.getByRole('button', { name: 'JSON取り込み', exact: true }).click();
    await dialog.getByText(/クリップボードを読み取れませんでした/).waitFor();
    const textarea = dialog.getByLabel('JSONを貼り付け');
    await textarea.fill(valid);
    await dialog.getByRole('button', { name: 'クリップボードから貼り付け' }).click();
    await dialog.getByRole('status').getByText(/JSON入力欄を長押し/).waitFor();
    assert.equal(await textarea.inputValue(), valid);
    await dialog.getByRole('button', { name: 'Muse用プロンプトをコピー' }).click();
    await dialog.getByRole('status').getByText(/プロンプト欄の文章を手動でコピー/).waitFor();
    assert.equal(await dialog.getByLabel('Muse用データ取得プロンプト').inputValue(), await pagePrompt(page));
    assert.equal(await textarea.inputValue(), valid);
    await assertFit(page, 'Dark dialog after denied clipboard permissions');
    await dialog.getByRole('button', { name: 'プレビュー' }).click();
    await dialog.getByRole('heading', { name: '取り込みプレビュー' }).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('finance_dashboard_v1')), null);
  } finally {
    await denied.close();
  }
  console.log('ダイアログの幅、縦スクロール、長いJSONとファイル名、クリップボード許可・拒否、手動入力、コピー全文、保存前プレビュー OK');
} finally {
  await browser.close();
}
