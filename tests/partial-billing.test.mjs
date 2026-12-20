import test from 'node:test';
import assert from 'node:assert/strict';
import { restore, monthlyClaims, makeMonthlyEvent, validate, plan, exportImport, pair, latestConfirmedBill, partialBillRows, partialBillingMessage, deleteLatestImport, outstandingOverview, yen } from '../finance.mjs';
import { twoItems } from './fictional.mjs';

const month = '2026-11';
const at = '2026-12-10T00:00:00Z';
const food = pair('食費','請求分'), edu = pair('教養','請求分');
const blank = () => ({version:2, theme:'system', events:[]});
function add(b,d=twoItems()) {
  const {errors,payload}=validate(d);
  assert.deepEqual(errors,[]);
  const update=plan(restore(b),payload,{monthly:true});
  assert.ok(update.changed);
  return {...b,events:[...b.events,{type:'import',validationVersion:3,data:exportImport(update.record),savedAt:payload.at}]};
}
function append(b,kind,options) {return {...b,events:[...b.events,makeMonthlyEvent(restore(b),month,kind,at,options)]};}
const claim=b=>monthlyClaims(restore(b)).get(month);
const select=(b,keys)=>append(b,'bill',{selectedKeys:keys});

test('selected category only is billed; remaining amount and latest confirmation are exact',()=>{
  const initial=add(blank());
  const initialRaw=JSON.stringify(initial);
  assert.deepEqual(partialBillRows(claim(initial)).map(x=>x.key).sort(),[food,edu].sort());
  const first=select(initial,[food]);
  const event=first.events.at(-1);
  assert.equal(event.policy,3); assert.equal(event.due,1200);
  assert.deepEqual(event.selectedKeys,[food]);
  assert.equal(JSON.stringify(initial),initialRaw);
  const saved=JSON.parse(JSON.stringify(first));
  assert.equal(claim(saved).paid.get(food),1200);
  assert.equal(claim(saved).paid.get(edu),undefined);
  assert.equal(claim(saved).due,800);
  assert.equal(latestConfirmedBill(restore(saved)).amount,1200);
  assert.equal(outstandingOverview(monthlyClaims(restore(saved))).total,800);
  assert.throws(()=>select(saved,[food]),/未請求の項目/);
  const second=select(saved,[edu]);
  assert.equal(claim(second).due,0);
  assert.deepEqual(claim(second).history.map(x=>x.due),[1200,800]);
  assert.equal(latestConfirmedBill(restore(second)).amount,800);
  assert.equal(partialBillRows(claim(second)).length,0);
});

test('partial then full confirmation and later input keep previous bill records',()=>{
  const first=select(add(blank()),[edu]);
  const next=add(first,twoItems({foodAmount:1300,eduAmount:900,at:'2026-12-03T01:00:00Z'}));
  assert.equal(claim(next).due,1400);
  const billed=append(next,'bill');
  assert.equal(claim(billed).due,0);
  assert.deepEqual(claim(billed).history.map(x=>x.due),[800,1400]);
  assert.equal(billed.events.at(-1).policy,2);
  assert.throws(()=>deleteLatestImport(billed,2),/請求確定/);
});

test('disallows empty, duplicate, unknown, already paid and unallocated items',()=>{
  const b=add(blank());
  for(const keys of [[],[food,food],['unknown'],null]) assert.throws(()=>select(b,keys),/項目/);
  const manual=append(b,'manual',{total:300});
  assert.equal(claim(manual).unallocated,300);
  assert.equal(partialBillRows(claim(manual)).length,0);
  assert.throws(()=>select(manual,[food]),/未配分/);
  const settled=select(b,[food]);
  assert.throws(()=>select(settled,[food]),/未請求/);
});

test('refund category cannot be selected and remains as a signed difference',()=>{
  const b=select(add(blank()),[food]);
  const revised=add(b,twoItems({foodAmount:1000,eduAmount:800,at:'2026-12-02T01:00:00Z'}));
  assert.equal(claim(revised).due,600);
  assert.throws(()=>select(revised,[food]),/未請求/);
  const result=select(revised,[edu]);
  assert.equal(claim(result).due,-200);
  assert.deepEqual(claim(result).history.map(x=>x.due),[1200,800]);
});

test('tampered partial events cannot change amounts, selection, or unrelated categories',()=>{
  const b=select(add(blank()),[food]);
  for(const mutate of [
    e=>e.due++, e=>e.after++, e=>e.rows[0].amount++, e=>e.rows[0].before++,
    e=>e.selectedKeys=[edu], e=>e.selectedKeys=[], e=>delete e.selectedKeys,
    e=>e.policy=2, e=>e.unallocated=1
  ]) {
    const bad=structuredClone(b); mutate(bad.events.at(-1));
    assert.throws(()=>restore(bad));
  }
  assert.equal(claim(b).due,800);
});

test('selected copy includes only those categories and does not change stored data',()=>{
  const b=add(blank()); const raw=JSON.stringify(b);
  const message=partialBillingMessage(month,claim(b),[edu]);
  assert.ok(message.includes(yen(800))); assert.ok(message.includes('教養')); assert.ok(!message.includes('食費'));
  assert.equal(JSON.stringify(b),raw);
  assert.throws(()=>partialBillingMessage(month,claim(b),[edu,edu]),/項目/);
  assert.throws(()=>partialBillingMessage(month,claim(b),[]),/項目/);
});
