import test from 'node:test';
import assert from 'node:assert/strict';
import { fresh, validate, plan, derive, claimSummary, appendClaim, restore, exportImport, pair } from '../finance.mjs';
import { sample } from './fictional.mjs';

function planned(state, data) {
  const result = validate(data);
  assert.deepEqual(result.errors, []);
  return plan(state, result.payload);
}
function add(state, data) {
  const update = planned(state, data);
  assert.ok(update.changed);
  return { ...state, imports: [...state.imports, update.record] };
}
const at = '2026-12-05T01:00:00Z';
test('validates totals and gives paths for contradictory values', () => {
  const input = sample();
  input.months[0].income.categories[0].subcategories[0].amount_jpy = 0;
  input.months[0].expenses.total_jpy = 500;
  input.months[0].claim_subcategory = 400;
  input.assets.liabilities_jpy_calculated = 2500;
  const { errors, payload } = validate(input);
  assert.equal(payload, null);
  for (const path of ['income.categories[0].amount_jpy', 'expenses.total_jpy', 'balance_jpy', 'claim_subcategory', 'net_assets_jpy_calculated', 'assets.liabilities_jpy_calculated']) {
    assert.ok(errors.some(error => error.includes(path)), path);
  }
});
test('rejects invalid dates, currency and missing amount keys', () => {
  const input = sample();
  input.retrieved_at = '2026-02-30T10:00:00Z';
  input.currency = 'USD';
  delete input.months[0].income.total_jpy;
  const { errors } = validate(input);
  assert.equal(errors.length, 3);
});
test('avoids counting negative accounts and holdings twice', () => {
  const { assets } = validate(sample()).payload;
  assert.equal(assets.gross, 15000);
  assert.equal(assets.debt, 1500);
  assert.equal(assets.net, 13500);
  assert.equal(assets.liabilities[0].included, true);
});
test('rejects duplicate imports and protects newer and final month figures', () => {
  const state = add(fresh(), sample());
  assert.equal(planned(state, sample()).changed, false);
  assert.equal(planned(state, sample({ at: '2026-11-30T01:00:00Z', claim: 1 })).record.months.length, 0);
  assert.equal(planned(state, sample({ at, claim: 0, status: 'partial' })).record.months.length, 0);
  assert.equal(derive(add(state, sample({ at, claim: 0 }))).months.get('2026-11').expenses.total_jpy, 0);
});
test('incomplete updates preserve existing complete monthly data; unknown is distinct from zero', () => {
  const state = add(fresh(), sample());
  const data = sample({ at, claim: 0 });
  data.months[0].expenses.categories = null;
  data.months[0].claim_subcategory = null;
  assert.equal(planned(state, data).record.months.length, 0);
  assert.equal(planned(fresh(), data).record.months[0].expenses.total_jpy, 0);
  assert.equal(claimSummary(add(fresh(), data)).unavailable.length, 1);
});
test('carries prior-month gaps and credits across months with independent baselines', () => {
  let state = add(fresh(), sample());
  state = appendClaim(state, 'baseline', at);
  state = add(state, sample({ at, claim: 750 }));
  assert.equal(claimSummary(state).delta, -250);
  state = add(state, sample({ at: '2026-12-06T01:00:00Z', month: '2026-12', claim: 700, status: 'partial' }));
  assert.equal(claimSummary(state).due, 450);
  state = appendClaim(state, 'bill', new Date().toISOString());
  assert.equal(claimSummary(state).due, 0);
  assert.equal(state.claims.at(-1).due, 450);
});
test('category rules identify pairs and preserve already confirmed history', () => {
  let state = add(fresh(), sample());
  const [entry] = claimSummary(state).rows;
  state = appendClaim(state, 'bill', at);
  state.claimKeys = [pair('別の大項目', '請求分')];
  assert.equal(claimSummary(state).rows.length, 0);
  assert.equal(state.claims[0].due, 1000);
  state.claimKeys = [entry.key];
  assert.equal(claimSummary(state).baseline, 1000);
});
test('restores persisted events and removes unsupported properties before export', () => {
  const original = sample();
  original.unused_secret_key = 'synthetic';
  const { record } = planned(fresh(), original);
  const data = exportImport(record);
  assert.equal('unused_secret_key' in data, false);
  const backup = { version: 1, theme: 'dark', events: [
    { type: 'import', data, savedAt: at }, { type: 'claim', kind: 'bill', at }
  ] };
  const state = restore(JSON.parse(JSON.stringify(backup)));
  assert.equal(state.theme, 'dark');
  assert.equal(derive(state).months.size, 1);
  assert.equal(claimSummary(state).baseline, 1000);
  assert.equal(state.claims[0].due, 1000);
  assert.throws(() => restore({ ...backup, events: [...backup.events, backup.events[0]] }), /重複/);
});
