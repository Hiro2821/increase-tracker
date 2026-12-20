import test from 'node:test';
import assert from 'node:assert/strict';
import { billable, billingMessage, outstandingOverview, presentationDiff, historyMatches, yen, restore, plan, exportImport, validate, monthlyClaims, makeMonthlyEvent } from '../finance.mjs';
import { sample } from './fictional.mjs';

const nov = '2026-11', dec = '2026-12';
const blank = () => ({version:2, theme:'system', events:[]});
function imported(backup, data) {
  const {errors, payload} = validate(data);
  assert.deepEqual(errors, []);
  const update = plan(restore(backup), payload, {monthly:true});
  assert.ok(update.changed);
  return {...backup, events:[...backup.events,{type:'import',validationVersion:3,data:exportImport(update.record),savedAt:payload.at}]};
}
const record = (backup, month, kind, input) => ({...backup,events:[...backup.events,makeMonthlyEvent(restore(backup),month,kind,'2027-01-09T01:00:00Z',input)]});

test('copies exact amount and category breakdown without touching any records', () => {
  const b = imported(blank(), sample({claim:1800}));
  const paid = record(b, nov, 'manual', {total:400});
  const s = restore(paid), claim = monthlyClaims(s).get(nov);
  const original = JSON.stringify(paid);
  assert.equal(billable(claim), true);
  assert.equal(billingMessage(nov,claim).split('\n')[0], `2026年11月分の請求額：${yen(1400)}`);
  assert.ok(billingMessage(nov,claim).includes(yen(1400)));
  assert.equal(JSON.stringify(paid),original);
  for (const invalid of [{...claim,needsReview:true},{...claim,held:true},{...claim,gaps:[{}]},{...claim,due:0}]) {
    assert.throws(()=>billingMessage(nov,invalid),/請求可能/);
  }
  assert.throws(()=>billingMessage(dec,claim),/請求可能/);
});

test('does not offset refunds and excludes disputed or missing months', () => {
  let b = imported(blank(),sample());
  b = record(b,nov,'bill');
  b = imported(b,sample({claim:700,at:'2026-12-02T01:00:00Z'}));
  b = imported(b,sample({month:dec,claim:1500,at:'2027-01-02T01:00:00Z'}));
  const claims = monthlyClaims(restore(b));
  claims.set('2026-10',{...claims.get(dec),needsReview:true});
  const info = outstandingOverview(claims);
  assert.equal(info.total,1500);
  assert.equal(info.refundTotal,-300);
  assert.deepEqual(info.ready.map(x=>x.month),[dec]);
  assert.deepEqual(info.refunds.map(x=>x.month),[nov]);
  assert.deepEqual(info.review.map(x=>x.month),['2026-10']);
  assert.equal(outstandingOverview(new Map()).total,0);
  const huge = new Map([['2026-11',{...claims.get(dec),due:Number.MAX_SAFE_INTEGER}],['2026-12',{...claims.get(dec),due:1}]]);
  assert.equal(outstandingOverview(huge).total,null);
});

test('actual replay diff distinguishes missing from zero and includes reset and deletion', () => {
  const start = blank(), original = imported(start,sample({claim:1000}));
  const next = imported(original,sample({claim:1400,at:'2026-12-02T01:00:00Z'}));
  const reset = record(next,nov,'full');
  const diff = (a,b)=>presentationDiff(restore(a),restore(b));
  const due = (a,b)=>diff(a,b).months[0].rows.find(x=>x.label==='未請求額');
  assert.deepEqual(due(start,original),{label:'未請求額',before:null,after:1000,text:false});
  assert.equal(due(original,next).after,1400);
  assert.equal(due(original,reset).after,0);
  assert.equal(due(reset,original).before,0);
  assert.equal(due(reset,original).after,1000);
  assert.deepEqual(diff(original,original),{months:[],assets:[]});
  assert.equal(diff(start,original).assets[0].after,13500);
});

test('search normalizes yen, width and words and respects period independently', () => {
  assert.ok(historyMatches('請求確定 ￥1,400 2026/12/1',['2026-11'],'１４００ 請求','2026-11'));
  assert.ok(historyMatches('取り込み',['2026-11'],'2026年11月'));
  assert.ok(!historyMatches('取り込み',['2026-11'],'取り込み','2026-12'));
  assert.ok(!historyMatches('資産',['2026-11'],'請求'));
});
