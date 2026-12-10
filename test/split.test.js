import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allocate, computeSplit } from '../public/split.js';

const all = ['kiran', 'meera', 'riya', 'dev', 'sam'];
const one = (name, rupees, id) => ({ name, amount: rupees * 100, kind: 'item', split: { mode: 'equal', people: [id] } });

// The PRD example: a ₹5,000 dinner for five.
export const dinner = (dessert) => [
  one('Paneer tikka masala', 600, 'meera'), one('Dal and rice', 600, 'kiran'), one('Biryani', 788, 'riya'),
  one('Thali', 341, 'dev'), one('Mixed grill', 882, 'sam'),
  { name: 'Starters platter', amount: 100000, kind: 'item', split: { mode: 'equal', people: all } },
  { name: 'Brownie sundae', amount: 52000, kind: 'item', split: dessert },
  { name: 'GST and service', amount: 26900, kind: 'charge' },
];
const byId = (r) => Object.fromEntries(r.shares.map((s) => [s.memberId, s]));

test('shares and their rows always add up', () => {
  const r = computeSplit(dinner({ mode: 'covered', by: 'dev', people: all }), 500000);
  assert.ok(r.ok, r.problems.join());
  assert.equal(r.shares.reduce((a, s) => a + s.amount, 0), 500000);
  for (const s of r.shares) {
    assert.equal(s.rows.reduce((a, x) => a + x.amount, 0), s.amount);
    assert.equal(s.amount % 100, 0, 'whole-rupee bill gives whole-rupee shares');
  }
  assert.ok(byId(r).meera.rows.some((x) => x.type === 'covered' && x.by === 'dev' && x.amount === 0));
});

test('covering dessert moves its cost to the person who treats', () => {
  const treat = byId(computeSplit(dinner({ mode: 'covered', by: 'dev', people: all }), 500000));
  const shared = byId(computeSplit(dinner({ mode: 'equal', people: all }), 500000));
  assert.ok(treat.dev.amount > shared.dev.amount + 41000);
  assert.ok(treat.meera.amount < shared.meera.amount);
});

test('sharing is blocked until every line is assigned and the total matches', () => {
  const lines = [one('Tea', 50, 'sam'), { name: 'Cake', amount: 10000, kind: 'item', split: { mode: 'equal', people: [] } }];
  assert.match(computeSplit(lines, 15000).problems[0], /Cake.*not assigned/);
  assert.match(computeSplit([one('Tea', 50, 'sam')], 6000).problems[0], /adds up to ₹50, but the bill total is ₹60\. That's ₹10 too little/);
  assert.match(computeSplit([one('Tea', 50, 'sam')], 4000).problems[0], /adds up to ₹50, but the bill total is ₹40\. That's ₹10 too much/);
  assert.match(computeSplit([{ name: 'Cab', amount: 30000, kind: 'item', split: { mode: 'custom', amounts: { sam: 10000, dev: 10000 } } }], 30000).problems[0], /adding up to ₹200/);
});

test('a discount is shared in proportion', () => {
  const r = byId(computeSplit([one('A', 300, 'sam'), one('B', 100, 'dev'), { name: 'Offer', amount: -4000, kind: 'charge' }], 36000));
  assert.equal(r.sam.amount, 27000);
  assert.equal(r.dev.amount, 9000);
});

test('awkward divisions never lose or invent money', () => {
  assert.deepEqual(allocate(10000, [1, 1, 1]), [3400, 3300, 3300]);
  for (let i = 0; i < 2000; i += 1) {
    const weights = Array.from({ length: 1 + Math.floor(Math.random() * 12) }, () => Math.random() * 1e5 + 1);
    const total = 1 + Math.floor(Math.random() * 1e7);
    const parts = allocate(total, weights);
    assert.equal(parts.reduce((a, b) => a + b, 0), total);
    assert.ok(parts.every((p) => p >= 0 && Number.isInteger(p)));
  }
});
