import test from 'node:test';
import assert from 'node:assert/strict';
import { fresh, validate, plan, derive, claimSummary, appendClaim, restore, exportImport, pair } from '../finance.mjs';
import { sample, museSample } from './fictional.mjs';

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

test('accepts a timezone-qualified datetime without seconds and both source names', () => {
  for (const source of ['Money Forward ME', 'マネーフォワード ME']) {
    const result = validate({ ...sample(), source, retrieved_at: '2026-12-10T20:20+09:00' });
    assert.deepEqual(result.errors, []);
    assert.equal(result.payload.at, '2026-12-10T11:20:00.000Z');
  }
  assert.ok(validate({ ...sample(), retrieved_at: '2026-12-10T20:20' }).errors.length);
});
test('checks claim arrays by exact category pair, including offsets that sum to the same amount', () => {
  const input = museSample();
  input.months[0].expenses.categories.push({ large_category: '別の大項目', amount_jpy: 0, subcategories: [{ middle_category: '請求分', amount_jpy: 0 }] });
  input.months[0].claim_subcategory.push({ large_category: '別の大項目', middle_category: '請求分', amount_jpy: 0 });
  assert.deepEqual(validate(input).errors, []);
  input.months[0].claim_subcategory[0].amount_jpy--;
  input.months[0].claim_subcategory[1].amount_jpy++;
  assert.equal(validate(input).errors.filter(issue => issue.includes('claim_subcategory[')).length, 2);
  input.months[0].claim_subcategory = [];
  assert.ok(validate(input).errors.some(issue => issue.includes('配列にありません')));
});
test('normalizes debt signs and rejects contradictions after normalization', () => {
  const input = sample();
  input.assets.liabilities_jpy_calculated = -1500;
  assert.equal(validate(input).payload.assets.debt, 1500);
  input.assets.liabilities_jpy_calculated = -1600;
  assert.ok(validate(input).errors.some(issue => issue.includes('liabilities_jpy_calculated')));
});
test('checks net categories against account pairs and additional debts before normalizing them', () => {
  const input = museSample();
  input.assets.accounts[0].asset_category = '架空カード';
  input.assets.by_asset_category = [{ asset_category: '架空カード', amount_jpy: 13500 }];
  input.assets.accounts.push({ asset_category: '別のカード', account_name: '架空口座', balance_jpy: 0 });
  const result = validate(input);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.payload.assets.categories, [{ label: '架空カード', amount: 15000 }, { label: '別のカード', amount: 0 }]);
  assert.equal(result.payload.assets.liabilities[0].included, true);
  input.assets.by_asset_category[0].asset_category = '別のカード';
  assert.ok(validate(input).errors.some(issue => issue.includes('純額が口座')));
});
test('supports current_value_jpy holdings without adding them to the gross balance', () => {
  const input = sample();
  input.assets.holdings = [{ holding_name: '架空保有', current_value_jpy: 3500 }];
  const { assets } = validate(input).payload;
  assert.deepEqual(assets.holdings, [{ label: '架空保有', amount: 3500 }]);
  assert.equal(assets.gross, 15000);
});
test('accepts the combined Muse format and only infers status from definite dates', () => {
  const input = museSample();
  assert.equal(validate(input).payload.months[0].status, 'partial');
  input.months[0].status = 'final';
  assert.equal(validate(input).payload.months[0].status, 'final');
  delete input.months[0].status;
  input.validation = {};
  for (const period of ['2026-12', '2026-12-10']) {
    input.target_period = period;
    assert.equal(validate(input).payload.months[0].status, 'unknown');
  }
  input.target_period = { from: '2026-12-01', to: '2026-12-31' };
  input.retrieved_at = '2027-01-01T01:00+09:00';
  assert.equal(validate(input).payload.months[0].status, 'final');
});
test('known zero includes empty categories and stays distinct from a missing amount', () => {
  const data = sample({ claim: 0 });
  data.months[0].expenses.categories = [];
  let state = add(fresh(), data);
  assert.equal(claimSummary(state).due, 0);
  data.months[0].expenses.categories = null;
  state = add(fresh(), data);
  assert.equal(claimSummary(state).due, null);
});
test('blocks bills and initial baselines when a targeted month is missing or its amounts are unknown', () => {
  const first = sample({ claim: 350 });
  first.target_period.to = '2026-12';
  let state = add(fresh(), first);
  assert.equal(claimSummary(state).due, null);
  assert.equal(claimSummary(state).gaps[0].month, '2026-12');
  for (const kind of ['bill', 'baseline']) assert.throws(() => appendClaim(state, kind, at), /2026-12.*未取得/);
  const second = sample({ month: '2026-12', at, claim: 50, status: 'partial' });
  second.months[0].expenses.categories[0].subcategories[0].amount_jpy = null;
  state = add(state, second);
  assert.equal(claimSummary(state).due, null);
  assert.match(claimSummary(state).gaps[0].reason, /請求分/);
});
test('later collection of an older asset date does not replace the latest balance', () => {
  const first = sample();
  first.assets.as_of_date = '2026-11-30';
  const late = sample({ at });
  late.assets.as_of_date = '2026-11-01';
  late.assets.accounts[0].balance_jpy = 5000;
  late.assets.by_asset_category[0].amount_jpy = 5000;
  late.assets.gross_assets_jpy_calculated = 5000;
  late.assets.net_assets_jpy_calculated = 3500;
  let state = add(add(fresh(), first), late);
  const undated = sample({ at: '2026-12-06T01:00:00Z' });
  undated.assets.as_of_date = null;
  state = add(state, undated);
  assert.deepEqual(derive(state).assets.map(item => item.date), ['2026-11-30', '2026-11-01', null]);
  assert.equal(derive(state).assets[0].net, 13500);
});
test('category changes keep confirmed history and carry a disabled category refund exactly once', () => {
  let state = add(fresh(), sample());
  const [item] = claimSummary(state).rows;
  state = appendClaim(state, 'bill', at);
  const confirmed = state.claims[0];
  state = { ...state, claimKeys: [] };
  state = add(state, sample({ at, claim: 750 }));
  assert.equal(claimSummary(state).delta, -250);
  const following = sample({ month: '2026-12', at: '2026-12-06T01:00:00Z', claim: 700, status: 'partial' });
  following.months[0].expenses.categories[0].large_category = '別のカテゴリー';
  const followKey = pair('別のカテゴリー', '請求分');
  state = add({ ...state, claimKeys: [followKey] }, following);
  assert.equal(claimSummary(state).due, 450);
  state = appendClaim(state, 'bill', at);
  assert.deepEqual(state.claims[0], confirmed);
  assert.equal(claimSummary(state).due, 0);
  assert.equal(claimSummary({ ...state, claimKeys: [item.key, followKey] }).delta, 0);
  const original = sample();
  const reduction = sample({ at, claim: 750 });
  const event = data => ({ type: 'import', validationVersion: 2, data, savedAt: at });
  const configure = keys => ({ type: 'categories', keys });
  const bill = { type: 'claim', calculation: 2, kind: 'bill', at };
  const backup = { version: 1, theme: 'system', events: [
    event(original), bill, configure([]), event(reduction), configure([followKey]), event(following), bill, configure([item.key, followKey])
  ] };
  const restored = restore(JSON.parse(JSON.stringify(backup)));
  assert.deepEqual(restored.claims, state.claims);
  assert.deepEqual(restored.claims.map(entry => entry.due), [1000, 450]);
  assert.equal(claimSummary(restored).due, 0);
  assert.equal(claimSummary(restored).delta, 0);
});
test('backups round-trip normalized Muse imports, while legacy bills keep their original amounts', () => {
  const update = planned(fresh(), museSample());
  const roundTrip = JSON.parse(JSON.stringify(exportImport(update.record)));
  assert.deepEqual(validate(roundTrip).payload, update.record);
  const backup = { version: 1, theme: 'dark', events: [
    { type: 'import', data: roundTrip, savedAt: at },
    { type: 'claim', kind: 'bill', calculation: 2, at }
  ] };
  assert.equal(restore(backup).claims[0].due, 1000);
  const missing = sample({ month: '2026-11', at: '2026-11-30T01:00:00Z' });
  missing.months[0].expenses = null;
  missing.months[0].claim_subcategory = null;
  backup.events.splice(1, 0, { type: 'import', data: missing, savedAt: at });
  assert.throws(() => restore(backup), /2026-11.*未取得/);
  delete backup.events[2].calculation;
  assert.equal(restore(backup).claims[0].due, 1000);
});

test('persists a failed latest claim retrieval without overwriting a complete saved month', () => {
  const initial = sample({ claim: 900 });
  const failed = sample({ at, claim: 950 });
  failed.months[0].expenses.categories[0].subcategories[0].amount_jpy = null;
  failed.months[0].claim_subcategory = null;
  failed.assets = null;
  const backup = { version: 1, theme: 'system', events: [] };
  const importEvent = data => {
    const update = planned(restore(backup), data);
    if (update.changed) backup.events.push({ type: 'import', validationVersion: 2, data: exportImport(update.record), savedAt: at });
    return update;
  };
  importEvent(initial);
  const skipped = importEvent(failed);
  assert.equal(skipped.changed, true);
  assert.equal(skipped.record.months.length, 0);
  assert.equal(importEvent(failed).changed, false);
  let state = restore(JSON.parse(JSON.stringify(backup)));
  assert.equal(derive(state).months.get('2026-11').expenses.total_jpy, 900);
  const [gap] = claimSummary(state).gaps;
  assert.equal(gap.previousAt, '2026-12-01T01:00:00.000Z');
  assert.equal(gap.attemptedAt, '2026-12-05T01:00:00.000Z');
  for (const kind of ['bill', 'baseline']) assert.throws(() => appendClaim(state, kind, at), /2026-11/);
  importEvent({ ...sample({ claim: 930, at: '2026-12-04T01:00:00Z' }), assets: null });
  assert.equal(claimSummary(restore(backup)).due, null);
  importEvent({ ...sample({ claim: 950, at: '2026-12-06T01:00:00Z' }), assets: null });
  state = restore(backup);
  assert.equal(claimSummary(state).due, 950);
  assert.deepEqual(claimSummary(state).gaps, []);
});

test('a newer retained import can clear a claim warning when its amounts match the saved month', () => {
  const state = add(fresh(), sample());
  const different = sample({ at, claim: 990 });
  different.months[0].income = null;
  const retained = add(state, different);
  assert.equal(claimSummary(retained).due, null);
  assert.match(claimSummary(retained).gaps[0].reason, /照合できません/);
  const sameAmounts = sample({ at: '2026-12-06T01:00:00Z' });
  sameAmounts.months[0].income = null;
  const corrected = add(retained, sameAmounts);
  assert.equal(claimSummary(corrected).due, 1000);
  assert.deepEqual(claimSummary(corrected).gaps, []);
});

test('rejects contradictory monthly statuses and accepts matching declarations', () => {
  const input = museSample();
  input.months[0].status = 'final';
  input.validation.month_status = { '2026-12': 'partial' };
  assert.match(validate(input).errors.join(' '), /months\[0\].status.*validation.month_status.2026-12/);
  input.validation.month_status['2026-12'] = 'final';
  assert.equal(validate(input).payload.months[0].status, 'final');
});

test('checks gross category totals individually even when the overall sum matches', () => {
  const data = sample();
  const a = data.assets;
  a.accounts.push({ asset_category: '架空預金', account_name: '架空普通預金', balance_jpy: 3000 });
  a.gross_assets_jpy_calculated += 3000;
  a.net_assets_jpy_calculated += 3000;
  a.by_asset_category.push({ asset_category: '架空預金', amount_jpy: 3000 });
  assert.deepEqual(validate(data).errors, []);
  a.by_asset_category[0].amount_jpy -= 100;
  a.by_asset_category[1].amount_jpy += 100;
  assert.equal(validate(data).errors.filter(entry => entry.includes('assets.by_asset_category')).length, 2);
  const oldEvent = { type: 'import', data, savedAt: at };
  const backup = { version: 1, theme: 'system', events: [oldEvent] };
  assert.equal(derive(restore(backup)).assets[0].net, a.net_assets_jpy_calculated);
  oldEvent.validationVersion = 2;
  assert.throws(() => restore(backup), /assets.by_asset_category/);
  a.accounts[0].balance_jpy = null;
  assert.deepEqual(validate(data).errors, []);
});
