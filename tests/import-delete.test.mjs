import test from 'node:test';
import assert from 'node:assert/strict';
import { deleteLatestImport, restore, derive, monthlyClaims, validate, exportImport, plan, makeMonthlyEvent, pair } from '../finance.mjs';
import { sample } from './fictional.mjs';

const blank = () => ({version: 2, theme: 'dark', events: []});
const nov = '2026-11', dec = '2026-12';
const append = (b, e) => ({...b, events: [...b.events, e]});
function add(b, claim, day, month = nov, replaceSameTime = false) {
  const data = sample({claim, month, at: `2027-01-${day}T00:00:00Z`});
  const {errors, payload} = validate(data);
  assert.deepEqual(errors, []);
  const update = plan(restore(b), payload, {monthly: true, replaceSameTime});
  assert.ok(update.changed);
  return append(b, {type: 'import', validationVersion: replaceSameTime ? 4 : 3,
    data: exportImport(update.record), savedAt: `2027-01-${day}T01:00:00Z`});
}
const amount = (b, month = nov) => monthlyClaims(restore(b)).get(month);
const bill = (b, month = nov) => append(b, makeMonthlyEvent(restore(b), month, 'bill', '2027-02-01T00:00:00Z'));
const latest = b => restore(b).importHistory.findLast(item => item.type === 'import').index;
const remove = b => deleteLatestImport(b, latest(b)).next;

test('deletes only newest registration, restores prior totals/assets, permits reimport and repeat deletion', () => {
  const first = add(blank(), 1000, '01');
  const old = bill(first);
  const wrong = add(old, 1400, '02');
  const snapshot = JSON.stringify(wrong);
  assert.throws(() => deleteLatestImport(wrong, 0), /最新/);
  const result = remove(wrong);
  assert.deepEqual(result, old);
  assert.equal(JSON.stringify(wrong), snapshot);
  assert.equal(derive(restore(result)).assets.length, 1);
  assert.equal(amount(result).total, 1000);
  assert.equal(amount(result).history[0].due, 1000);
  assert.deepEqual(add(result, 1400, '02'), wrong);
  assert.throws(() => remove(result), /請求確定/);
  assert.deepEqual(remove(first), blank());
  assert.deepEqual(remove(remove(add(first, 2000, '02'))), blank());
});

test('same-datetime revision can be deleted and corrected again', () => {
  const first = add(blank(), 1000, '01');
  const revised = add(first, 1200, '01', nov, true);
  assert.deepEqual(remove(revised), first);
  assert.equal(amount(add(remove(revised), 1100, '01', nov, true)).total, 1100);
});

test('automatic reset is reverted, but an existing confirmed bill is preserved', () => {
  const old = bill(add(blank(), 1000, '01'));
  let wrong = add(old, 1800, '02');
  wrong = append(wrong, makeMonthlyEvent(restore(wrong), nov, 'full', wrong.events.at(-1).savedAt,
    {reason: '取り込み時に利用者が請求額リセットを選択', confirmReviewed: true}));
  assert.equal(amount(wrong).baseline, 1800);
  const result = deleteLatestImport(wrong, latest(wrong));
  assert.equal(result.resets.length, 1);
  assert.deepEqual(result.next, old);
  assert.equal(amount(result.next).baseline, 1000);
});

test('keeps a later independent monthly bill and category setting, refuses a dependent bill', () => {
  const original = add(blank(), 1000, '01');
  let b = add(original, 2000, '02', dec);
  const dependent = bill(b, dec);
  assert.throws(() => remove(dependent), /請求確定/);
  b = bill(b, nov);
  const keys = [pair('架空支出 <img src=x onerror=alert(1)>','請求分')];
  b = append(b, {type:'categories', keys});
  const result = remove(b);
  assert.deepEqual(result.events, [original.events[0], ...b.events.slice(2)]);
  assert.equal(amount(result).history[0].due, 1000);
  assert.equal(amount(result, dec), undefined);
  assert.deepEqual(restore(result).claimKeys, keys);
  assert.equal(result.theme, 'dark');
});

test('dependent legacy confirmation is never silently recalculated', () => {
  const b = add(blank(), 1000, '01');
  const event = {...b.events[0], validationVersion: 2};
  const legacy = append(append(blank(), event), {type:'claim', calculation:2, kind:'bill', at:'2027-02-01T00:00:00Z'});
  assert.throws(() => remove(legacy), /請求確定/);
});

test('handles existing undo/redo of newest import; unrelated restore is protected', () => {
  const a = add(blank(), 1000, '01');
  const b = add(a, 1300, '02');
  const operation = (target, side) => ({type:'importRestore', target, side, savedAt:'2027-02-01T00:00:00Z'});
  const undone = append(b, operation(1, 'before'));
  const redone = append(undone, operation(2, 'before'));
  assert.equal(deleteLatestImport(redone, 1).restores, 2);
  assert.deepEqual(remove(undone), a);
  assert.deepEqual(remove(redone), a);
  const unrelated = append(b, operation(0, 'before'));
  assert.throws(() => remove(unrelated), /別の時点/);
});
