import assert from 'node:assert/strict';
import test from 'node:test';
import { derive, exportImport, importResetMonths, makeMonthlyEvent, monthlyClaims, pair, plan, preMonthlyBackup, restore, validate } from '../finance.mjs';
import { sample } from './fictional.mjs';

const nov = '2026-11';
const dec = '2026-12';
const oct = '2026-10';
const at = '2027-01-02T00:00:00Z';
const empty = () => ({ version: 1, events: [], theme: 'dark' });
const append = (backup, event) => ({ ...backup, events: [...backup.events, event] });
const view = (backup, month) => monthlyClaims(restore(backup)).get(month);
const source = (month, claim, day = '01') => sample({ month, claim, at: `2027-01-${day}T00:00:00Z` });
const legacyImport = (data) => ({ type: 'import', validationVersion: 2, data, savedAt: at });
function importData(backup, data) {
  const parsed = validate(data);
  assert.deepEqual(parsed.errors, []);
  const update = plan(restore(backup), parsed.payload, { monthly: true });
  return update.changed ? append(backup, {
    type: 'import', validationVersion: 3, data: exportImport(update.record), savedAt: at
  }) : backup;
}
function change(backup, month, kind, input) {
  return append(backup, makeMonthlyEvent(restore(backup), month, kind, at, input));
}

test('legacy paid November stays paid while an earlier month is added and December is confirmed', () => {
  const original = append(append(empty(), legacyImport(source(nov, 1000))),
    { type: 'claim', calculation: 2, kind: 'bill', at });
  let backup = importData(original, source(dec, 700, '02'));
  backup = importData(backup, source(oct, 400, '03'));
  assert.deepEqual([view(backup, oct).due, view(backup, nov).due, view(backup, dec).due], [400, 0, 700]);
  const november = view(backup, nov);
  const october = view(backup, oct);
  backup = change(backup, dec, 'bill');
  assert.deepEqual(view(backup, nov), november);
  assert.deepEqual(view(backup, oct), october);
  assert.equal(view(backup, dec).history[0].due, 700);
  assert.equal(view(backup, dec).lastConfirmed, at);
  assert.throws(() => change(backup, dec, 'bill'), /確定できる未請求額/);
  assert.equal(derive(restore(backup)).assets.length, 3);
  assert.deepEqual(preMonthlyBackup(JSON.parse(JSON.stringify(backup))), original);
});

test('multi-month JSON, duplicate data, failed retrieval and an older result preserve the paid baseline', () => {
  const combined = source(dec, 500);
  combined.months.push(source(nov, 1000).months[0]);
  combined.target_period.from = nov;
  let backup = importData(empty(), combined);
  backup = change(backup, nov, 'bill');
  assert.equal(importData(backup, combined), backup);
  const failed = source(nov, 1900, '04');
  failed.assets = null;
  failed.months = null;
  backup = importData(backup, failed);
  assert.equal(importData(backup, failed), backup);
  assert.equal(view(backup, nov).total, 1000);
  assert.equal(view(backup, nov).gaps.length, 1);
  assert.equal(view(backup, dec).due, 500);
  const older = source(nov, 2000, '03');
  older.assets = null;
  assert.equal(importData(backup, older), backup);
  const revised = source(nov, 1050, '05');
  revised.months[0].income = null;
  revised.months[0].balance_jpy = null;
  backup = importData(backup, revised);
  assert.equal(derive(restore(backup)).months.get(nov).income.total_jpy, 10000);
  assert.equal(view(backup, nov).total, 1050);
  assert.equal(view(backup, nov).baseline, 1000);
  assert.equal(view(backup, nov).due, 50);
  assert.equal(view(backup, nov).gaps.length, 0);
  assert.equal(view(backup, nov).history.length, 1);
});

test('refund remains a signed balance for its own month after another month is billed', () => {
  let backup = change(importData(empty(), source(nov, 1000)), nov, 'bill');
  backup = importData(backup, source(nov, 800, '02'));
  backup = importData(backup, source(dec, 500, '03'));
  assert.equal(view(backup, nov).due, -200);
  assert.equal(view(backup, nov).rows[0].delta, -200);
  assert.throws(() => change(backup, nov, 'bill'), /確定できる未請求額/);
  backup = change(backup, dec, 'bill');
  assert.equal(view(backup, dec).history[0].due, 500);
  assert.equal(view(backup, nov).due, -200);
  backup = change(backup, nov, 'manual', { total: 800, reason: '返金を確認' });
  assert.equal(view(backup, nov).due, 0);
  assert.equal(view(backup, nov).history[0].due, 1000);
  assert.deepEqual(view(backup, nov).corrections[0].rows.map(row => [row.before, row.amount]), [[1000, 800]]);
});

test('manual month and category corrections round-trip without guessing the allocation', () => {
  const data = source(nov, 1000);
  data.months[0].expenses.categories.push({
    large_category: '架空の別カテゴリー', amount_jpy: 200,
    subcategories: [{ middle_category: '請求分', amount_jpy: 200 }]
  });
  data.months[0].expenses.total_jpy += 200;
  data.months[0].balance_jpy -= 200;
  data.months[0].claim_subcategory += 200;
  let backup = importData(empty(), data);
  backup = change(backup, nov, 'manual', { total: 400 });
  assert.equal(view(backup, nov).unallocated, 400);
  assert.equal(view(backup, nov).due, 800);
  backup = change(backup, nov, 'manual', { amounts: [[pair('架空の別カテゴリー', '請求分'), 150]] });
  assert.equal(view(backup, nov).baseline, 400);
  assert.deepEqual(view(backup, nov).corrections.map(event => [event.before, event.after]), [[0, 400], [400, 400]]);
  backup = change(backup, nov, 'full');
  const restored = JSON.parse(JSON.stringify(backup));
  assert.deepEqual(view(restored, nov), view(backup, nov));
  assert.equal(view(restored, nov).unallocated, 0);
  assert.equal(view(restored, nov).due, 0);
  restored.events.at(-1).before = 1;
  assert.throws(() => restore(restored), /一致しません/);
});

test('legacy cross-month offsets and unrecorded historical bills require review', () => {
  let backup = append(append(empty(), legacyImport(source(nov, 1000))),
    { type: 'claim', calculation: 2, kind: 'bill', at });
  const mixed = source(dec, 500, '02');
  mixed.months.push(source(nov, 800, '02').months[0]);
  mixed.validation.month_status[nov] = 'final';
  backup = append(backup, legacyImport(mixed));
  backup = append(backup, { type: 'claim', calculation: 2, kind: 'bill', at });
  backup = append(backup, legacyImport(source(oct, 200, '03')));
  assert.deepEqual(restore(backup).claims.map(item => item.due), [1000, 300]);
  for (const month of [oct, nov, dec]) assert.equal(view(backup, month).needsReview, true);
  backup = change(backup, nov, 'manual', { total: 1000, reason: '旧相殺の実額を確認', confirmReviewed: true });
  assert.equal(view(backup, nov).needsReview, false);
  assert.equal(view(backup, nov).due, -200);
  assert.equal(view(backup, dec).needsReview, true);
  assert.equal(view(backup, oct).needsReview, true);
  assert.deepEqual(restore(backup).claims.map(item => item.due), [1000, 300]);
});

test('a zero-amount retrieval is distinct from an unacquired month', () => {
  const data = source(dec, 0);
  data.target_period = { months: [nov, dec] };
  const backup = importData(empty(), data);
  assert.equal(view(backup, dec).hasData, true);
  assert.equal(view(backup, dec).due, 0);
  assert.equal(view(backup, nov).hasData, false);
  assert.equal(view(backup, nov).due, null);
});

test('unusual paid input requires a reason and a supported yen amount', () => {
  let backup = change(importData(empty(), source(nov, 1000)), nov, 'bill');
  const reason = '架空の返金記録を確認';
  for (const total of [-100, 600, 1100]) {
    assert.throws(() => change(backup, nov, 'manual', { total }), /理由/);
    assert.throws(() => change(backup, nov, 'manual', { total, reason: ' ' }), /理由/);
  }
  for (const total of [1.25, Infinity, Number.MAX_SAFE_INTEGER + 1, '900', null]) {
    assert.throws(() => change(backup, nov, 'manual', { total, reason }), /円額/);
  }
  const key = view(backup, nov).rows[0].key;
  assert.throws(() => change(backup, nov, 'manual', { amounts: [[key, 800]], total: 700, reason }), /合計を下回って/);
  assert.throws(() => change(backup, nov, 'manual', { amounts: [[key, -100]] }), /理由/);
  backup = change(backup, nov, 'manual', { total: -100, reason });
  const restored = view(JSON.parse(JSON.stringify(backup)), nov);
  assert.equal(restored.baseline, -100);
  assert.equal(restored.rows[0].baseline, -100);
  assert.equal(restored.corrections[0].reason, reason);
  const removedReason = JSON.parse(JSON.stringify(backup));
  delete removedReason.events.at(-1).reason;
  assert.throws(() => restore(removedReason), /理由/);
});

test('partially paid legacy month retains its known baseline on same-month reacquisition', () => {
  let backup = append(empty(), legacyImport(source(nov, 300)));
  backup = append(backup, { type: 'claim', calculation: 2, kind: 'bill', at });
  backup = append(backup, legacyImport(source(nov, 1000, '02')));
  assert.equal(view(backup, nov).needsReview, false);
  assert.equal(view(backup, nov).due, 700);
  const revised = source(nov, 1200, '03');
  backup = importData(backup, revised);
  assert.equal(importData(backup, revised), backup);
  assert.equal(view(backup, nov).baseline, 300);
  assert.equal(view(backup, nov).due, 900);
  backup = change(backup, nov, 'bill');
  assert.equal(view(backup, nov).due, 0);
  assert.throws(() => change(backup, nov, 'bill'), /確定できる未請求額/);
});

test('legacy paid review remains scoped to the known categories after settings change', () => {
  const data = source(nov, 1000);
  const expense = data.months[0].expenses;
  const activeKey = pair(expense.categories[0].large_category, '請求分');
  const newKey = pair('交通費', '交通');
  expense.categories.push({
    large_category: '交通費', amount_jpy: 200,
    subcategories: [{ middle_category: '交通', amount_jpy: 200 }]
  });
  expense.total_jpy += 200;
  data.months[0].balance_jpy -= 200;

  let backup = append(empty(), legacyImport(data));
  assert.throws(() => change(backup, nov, 'bill'), /確定できる未請求額/);
  assert.throws(() => change(backup, nov, 'manual', { total: 400 }), /実際の請求済み額/);
  backup = change(backup, nov, 'manual', { total: 400, confirmReviewed: true });
  assert.equal(view(backup, nov).needsReview, false);
  backup = append(backup, { type: 'categories', keys: [activeKey, newKey] });
  assert.equal(view(backup, nov).baseline, 400);
  assert.equal(view(backup, nov).needsReview, true);
  assert.throws(() => change(backup, nov, 'bill'), /確定できる未請求額/);
  backup = change(backup, nov, 'manual', { amounts: [[newKey, 100]], confirmReviewed: true });
  const restored = view(JSON.parse(JSON.stringify(backup)), nov);
  assert.equal(restored.needsReview, false);
  assert.equal(restored.baseline, 500);
  assert.equal(restored.unallocated, 0);
  assert.deepEqual(restored.corrections.at(-1).reviewedKeys, [activeKey, newKey].sort());
});

test('a backup written before the stricter correction policy retains its original events', () => {
  let backup = importData(empty(), source(nov, 1000));
  const key = view(backup, nov).rows[0].key;
  backup = append(backup, { type: 'monthlyClaim', month: nov, kind: 'manual', at,
    before: 0, after: -100, rows: [{ key, before: 0, amount: -100 }], unallocated: 0 });
  assert.equal(view(backup, nov).baseline, -100);
  assert.equal(view(backup, nov).corrections[0].after, -100);
  backup = change(backup, nov, 'manual', { total: 600 });
  assert.equal(view(backup, nov).baseline, 600);
  assert.equal(view(backup, nov).corrections.length, 2);
});

test('explicit same-timestamp corrected import is idempotent and keeps paid totals', () => {
  let backup = change(importData(empty(), source(nov, 1000)), nov, 'bill');
  const corrected = source(nov, 1200);
  const parsed = validate(corrected).payload;
  assert.equal(plan(restore(backup), parsed, { monthly: true }).changed, false);
  const options = { monthly: true, replaceSameTime: true };
  const update = plan(restore(backup), parsed, options);
  assert.equal(update.changed, true);
  backup = append(backup, { type: 'import', validationVersion: 4, data: exportImport(update.record), savedAt: at });
  assert.equal(view(backup, nov).baseline, 1000);
  assert.equal(view(backup, nov).due, 200);
  assert.equal(derive(restore(backup)).months.get(nov).expenses.total_jpy, 1200);
  assert.equal(plan(restore(backup), parsed, options).changed, false);
  assert.equal(derive(restore(backup)).assets.length, 1);
});

test('undo and restore import snapshots preserve later bills, manual corrections and settings', () => {
  let backup = importData(empty(), source(nov, 1000));
  backup = importData(backup, source(nov, 1200, '02'));
  backup = change(backup, nov, 'bill');
  backup = change(backup, nov, 'manual', { total: 1100, reason: '架空の訂正' });
  backup = append(backup, { type: 'categories', keys: null });
  const original = restore(backup);
  const action = (target, side) => ({ type: 'importRestore', target, side, savedAt: at });
  backup = append(backup, action(1, 'before'));
  assert.equal(view(backup, nov).total, 1000);
  assert.equal(view(backup, nov).baseline, 1100);
  assert.equal(view(backup, nov).due, -100);
  assert.deepEqual(restore(backup).monthlyEvents, original.monthlyEvents);
  assert.deepEqual(restore(backup).claimKeys, original.claimKeys);
  assert.equal(restore(backup).importHistory.length, 3);
  backup = append(backup, action(1, 'after'));
  assert.equal(view(backup, nov).total, 1200);
  assert.equal(view(backup, nov).baseline, 1100);
  assert.equal(view(backup, nov).due, 100);
  assert.throws(() => restore(append(backup, action(1, 'after'))), /変更はありません/);
  assert.throws(() => restore(append(backup, action(99, 'before'))), /復元履歴が無効/);
  backup = append(backup, action(0, 'before'));
  assert.equal(derive(restore(backup)).months.size, 0);
  assert.equal(view(backup, nov).baseline, 1100);
  assert.equal(view(backup, nov).due, null);
  backup = importData(backup, source(nov, 1000));
  assert.equal(view(backup, nov).due, -100);
});

test('same-date correction cannot overwrite known cashflow with missing data', () => {
  const backup = importData(empty(), source(nov, 1000));
  const revised = source(nov, 1000);
  revised.months[0].income = null;
  revised.months[0].balance_jpy = null;
  const update = plan(restore(backup), validate(revised).payload, { monthly: true, replaceSameTime: true });
  assert.equal(update.record.months.length, 0);
  assert.equal(update.record.retained.length, 1);
  const next = append(backup, { type: 'import', validationVersion: 4, data: exportImport(update.record), savedAt: at });
  assert.equal(derive(restore(next)).months.get(nov).income.total_jpy, 10000);
});

test('import reset matches only accepted JSON months and preserves old claim history', () => {
  let backup = importData(empty(), source(nov, 1000));
  backup = change(backup, nov, 'bill');
  backup = importData(backup, source(nov, 1400, '02'));
  backup = importData(backup, source(dec, 600, '02'));
  assert.deepEqual(importResetMonths(restore(backup), validate(source(nov, 1000)).payload), []);
  assert.deepEqual(importResetMonths(restore(backup), validate(source(nov, 1500, '02')).payload), []);
  const matches = importResetMonths(restore(backup), validate(source(nov, 1400, '02')).payload);
  assert.deepEqual(matches, [nov]);
  backup = change(backup, nov, 'full', { reason: '取り込み時リセット' });
  assert.equal(view(backup, nov).due, 0);
  assert.equal(view(backup, nov).baseline, 1400);
  assert.equal(view(backup, nov).history[0].due, 1000);
  assert.equal(view(backup, dec).due, 600);
  assert.equal(view(backup, nov).corrections.length, 1);
  assert.equal(view(backup, nov).corrections[0].reason, '取り込み時リセット');
});
