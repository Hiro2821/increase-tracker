import assert from 'node:assert/strict';
import test from 'node:test';
import { fresh, latestConfirmedBill, restore, plan, validate, exportImport, makeMonthlyEvent } from '../finance.mjs';
import { sample } from './fictional.mjs';

const nov = '2026-11';
const dec = '2026-12';
const earlier = '2026-12-02T01:00:00Z';
const later = '2027-01-04T01:00:00Z';
const correctionAt = '2027-01-05T01:00:00Z';
const blank = () => ({ version: 2, theme: 'system', events: [] });
const add = (backup, event) => ({ ...backup, events: [...backup.events, event] });
function imported(backup, data) {
  const { errors, payload } = validate(data);
  assert.deepEqual(errors, []);
  const update = plan(restore(backup), payload, { monthly: true });
  return add(backup, { type: 'import', validationVersion: 3, data: exportImport(update.record), savedAt: data.retrieved_at });
}
function event(backup, month, kind, at, input) {
  return add(backup, makeMonthlyEvent(restore(backup), month, kind, at, input));
}
test('no actual bill exists before the first confirmation, including full resets and manual corrections', () => {
  assert.equal(latestConfirmedBill(fresh()), null);
  let backup = imported(blank(), sample());
  backup = event(backup, nov, 'full', earlier);
  backup = event(backup, nov, 'manual', later, { total: 800, reason: '架空の訂正' });
  assert.equal(latestConfirmedBill(restore(backup)), null);
  assert.equal(latestConfirmedBill(restore(backup), nov), null);
});
test('read-only previous bill selects by actual timestamp, scope and amount, ignoring later adjustments', () => {
  let backup = imported(blank(), sample());
  backup = event(backup, nov, 'bill', earlier);
  backup = imported(backup, sample({ month: dec, at: '2027-01-03T01:00:00Z', claim: 700 }));
  backup = event(backup, dec, 'bill', later);
  backup = event(backup, dec, 'manual', correctionAt, { total: 500, reason: '架空の訂正' });
  const state = restore(backup);
  const before = JSON.stringify(state);
  assert.deepEqual(latestConfirmedBill(state), { at: later, amount: 700, months: [dec] });
  assert.deepEqual(latestConfirmedBill(state, nov), { at: earlier, amount: 1000, months: [nov] });
  assert.deepEqual(latestConfirmedBill(state, dec), { at: later, amount: 700, months: [dec] });
  assert.equal(latestConfirmedBill(state, '2026-10'), null);
  assert.equal(JSON.stringify(state), before);
});
test('old multi-month bill is shown once globally and never attributed as a monthly amount', () => {
  const data = sample({ month: dec, at: '2027-01-01T01:00:00Z', claim: 700 });
  data.months.push(sample().months[0]);
  data.target_period.from = nov;
  data.validation.month_status[nov] = 'final';
  const backup = { version: 1, theme: 'system', events: [
    { type: 'import', validationVersion: 2, data, savedAt: data.retrieved_at },
    { type: 'claim', kind: 'bill', calculation: 2, at: later }
  ] };
  const state = restore(backup);
  assert.deepEqual(latestConfirmedBill(state), { at: later, amount: 1700, months: [nov, dec] });
  assert.equal(latestConfirmedBill(state, nov).amount, null);
  assert.equal(latestConfirmedBill(state, dec).amount, null);
});
