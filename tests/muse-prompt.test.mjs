import assert from 'node:assert/strict';
import test from 'node:test';
import { musePromptForMonth } from '../muse.mjs';
import { pair, validate } from '../finance.mjs';
import { sample } from './fictional.mjs';

test('general and billing prompts share Japanese month rules and use different defaults', () => {
  const general = musePromptForMonth();
  const billing = musePromptForMonth('2026-11', [pair('交通費', '電車')]);
  for (const prompt of [general, billing]) {
    assert.match(prompt, /「2026年12月分を出して」は 2026-12/);
    assert.match(prompt, /「2026年11月分を出して」は 2026-11/);
    assert.match(prompt, /「今月分を出して」は日本時間（Asia\/Tokyo、UTC\+09:00）/);
    assert.match(prompt, /「先月分を出して」はその直前の年月.*1月の先月は前年12月/);
    assert.match(prompt, /年月を絶対指定または相対指定した場合、その指定を優先/);
  }
  assert.match(general, /何年何月分を取得しますか/);
  assert.doesNotMatch(general, /対象年月は \d{4}-\d{2} です/);
  assert.match(billing, /対象年月は 2026-11 です/);
  assert.match(billing, /交通費 ／ 電車/);
  assert.doesNotMatch(billing, /何年何月分を取得しますか/);
});

test('prompt-compatible ISO time, one-month period and unavailable fields validate', () => {
  for (const month of ['2026-11', '2026-12']) {
    const data = sample({ month, at: '2026-12-13T09:00:00+09:00' });
    assert.deepEqual(validate(data).errors, []);
    data.months = null;
    data.assets = null;
    data.unavailable = [{ path: 'months', reason: '架空の取得不可' }];
    const { errors, payload } = validate(data);
    assert.deepEqual(errors, []);
    assert.deepEqual(payload.months.map(row => [row.month, row.claimAmount]), [[month, null]]);
  }
});
