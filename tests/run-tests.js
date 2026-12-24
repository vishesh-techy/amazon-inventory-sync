// Run with: node tests/run-tests.js   (no packages needed)
'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
for (const file of ['advisor', 'demo-data', 'inventory', 'mock-amazon', 'amazon-client']) require(`../js/${file}.js`);
const { Advisor, DemoData, Inventory, MockAmazon, AmazonClient, AmazonSync } = globalThis;

function shop() {
  const { app: db, amazon: data } = DemoData.create();
  // A pretend clock: waiting moves it forward, so tests never really wait.
  let time = Date.now();
  const amazon = new MockAmazon(data, { clock: () => time, random: DemoData.seeded(7) });
  const calls = [];
  const client = new AmazonClient({
    send: async (request) => amazon.handle(request),
    seller: MockAmazon.SELLER, marketplace: MockAmazon.MARKETPLACE,
    onCall: (call) => calls.push(call), sleep: async (ms) => { time += ms; },
  });
  return { db, amazon, client, calls };
}
const historyAddsUp = (db) => db.products.every((p) => p.warehouse === db.moves.filter((m) => m.sku === p.sku).reduce((sum, m) => sum + m.qty, 0));

test('demo data is complete and its history adds up', () => {
  const { db } = shop();
  assert.equal(db.products.length, 50);
  assert.ok(historyAddsUp(db));
  assert.ok(db.moves.every((m) => m.balance >= 0));
  const count = (s) => Inventory.list(db).filter((p) => p.status === s).length;
  assert.equal(count('out'), 3);
  assert.ok(count('low') >= 7);
  assert.ok(count('slow') >= 4);
  assert.equal(Inventory.mismatches(db).length, 3);
});

test('stock moves change the shelf and refuse impossible amounts', () => {
  const { db } = shop();
  const p = db.products[1];
  const before = p.warehouse;
  Inventory.addMove(db, { sku: p.sku, type: 'purchase', qty: 10 });
  assert.equal(p.warehouse, before + 10);
  assert.throws(() => Inventory.addMove(db, { sku: p.sku, type: 'damage', qty: 9999 }), /Only/);
  assert.throws(() => Inventory.addMove(db, { sku: p.sku, type: 'purchase', qty: 1.5 }), /whole number/);
  assert.throws(() => Inventory.addMove(db, { sku: p.sku, type: 'purchase', qty: -5 }), /minus/);
  assert.equal(p.warehouse, before + 10);
});

test('sync imports each order once, through pages and rate limits', async () => {
  const { db, amazon, client, calls } = shop();
  amazon.placeOrders(30);
  const first = await AmazonSync.sync(db, client);
  assert.equal(first.orders, 30);
  assert.ok(calls.some((c) => c.response.status === 429), 'the rate limit was reached');
  const stock = db.products.map((p) => p.warehouse);
  assert.equal((await AmazonSync.sync(db, client)).orders, 0);
  assert.deepEqual(db.products.map((p) => p.warehouse), stock);
  assert.ok(historyAddsUp(db));
  for (const l of amazon.data.listings.filter((x) => x.channel === 'FBA')) assert.equal(Inventory.find(db, l.sku).fba, l.qty);
});

test('a failed sync changes no stock', async () => {
  const { db, amazon, client } = shop();
  amazon.placeOrders(5);
  amazon.outage = true;
  const before = JSON.stringify([db.products, db.sales, db.moves, db.lastSync]);
  await assert.rejects(AmazonSync.sync(db, client), /503/);
  assert.equal(JSON.stringify([db.products, db.sales, db.moves, db.lastSync]), before);
  assert.equal(db.syncs[0].ok, false);
  amazon.outage = false;
  assert.equal((await AmazonSync.sync(db, client)).orders, 5);
});

test('sending quantities imports waiting orders first', async () => {
  const { db, amazon, client } = shop();
  amazon.placeOrders(20);
  await AmazonSync.pushQuantities(db, client);
  assert.equal(Inventory.mismatches(db).length, 0);
  for (const l of amazon.data.listings.filter((x) => x.channel === 'FBM')) assert.equal(l.qty, Math.max(0, Inventory.find(db, l.sku).warehouse));
});

test('CSV survives a round trip and bad files change nothing', () => {
  const { db } = shop();
  Inventory.updateProduct(db, 'KIT-002', { title: '=SUM "big", board', supplier: 'A,\nB' });
  const csv = Inventory.toCsv(db);
  const moves = db.moves.length;
  assert.deepEqual(Inventory.importCsv(db, csv), { added: 0, updated: 50 });
  assert.equal(db.moves.length, moves);
  assert.equal(Inventory.find(db, 'KIT-002').title, '=SUM "big", board');
  const before = JSON.stringify(db);
  assert.throws(() => Inventory.importCsv(db, 'sku,title,warehouse\nNEW-1,Lamp,5\nNEW-2,,3'), /Row 3/);
  assert.equal(JSON.stringify(db), before);
  Inventory.importCsv(db, 'sku,title,warehouse\nNEW-1,Lamp,5');
  assert.equal(Inventory.find(db, 'NEW-1').warehouse, 5);
  assert.ok(historyAddsUp(db));
});

const rules = Inventory.DEFAULTS;
const item = (more) => ({ sku: 'T', channel: 'FBA', listed: true, warehouse: 0, fba: 100, inbound: 0, reorder: 5, lead: 10, cost: 100, price: 400, volume: 0.5, ages: {}, created: 0, ...more });
const look = (more, sold) => Advisor.advise(Inventory.describe(item(more), sold, rules), rules);

test('the ageing fee follows the rate table', () => {
  assert.equal(Advisor.agedFee(item({ ages: { '91-180': 50 } }), rules), 0);
  assert.equal(Advisor.agedFee(item({ ages: { '241-270': 10 } }), rules), 10 * 0.5 * 1.5 * 85);
  // Small items pay the per-unit minimum after a year.
  assert.equal(Advisor.agedFee(item({ volume: 0.02, ages: { '366-455': 10 } }), rules), 10 * 0.3 * 85);
  assert.deepEqual([0, 90, 91, 180, 181, 271, 365, 366, 456, 2000].map(Advisor.bandFor), ['0-90', '0-90', '91-180', '91-180', '181-210', '271-300', '331-365', '366-455', '456+', '456+']);
});

test('a trend needs more than a random wobble', () => {
  assert.equal(Inventory.trendOf(60, 30), 'up');
  assert.equal(Inventory.trendOf(10, 40), 'down');
  assert.equal(Inventory.trendOf(6, 4), 'steady');
  assert.equal(Inventory.trendOf(33, 27), 'steady');
});

test('faster sales trigger a reorder before the fixed level does', () => {
  const steady = look({ fba: 40 }, { sold30: 30, sold14: 14, before30: 30 });
  const rising = look({ fba: 40 }, { sold30: 80, sold14: 42, before30: 30 });
  assert.equal(steady.actions.length, 0);
  assert.equal(rising.actions[0].type, 'reorder');
  assert.equal(rising.actions[0].qty, 3 * (10 + 45) - 40);
});

test('discounts stay above cost and fees, and never hit a product that needs stock', () => {
  const tight = look({ price: 160, ages: { '181-210': 100 } }, { sold30: 20, sold14: 9 });
  assert.equal(tight.actions[0].percent, 10); // Break-even is 143, so 10% off is the limit.
  assert.equal(Advisor.maxDiscount(item({ price: 120 }), rules), 0);
  const { db } = shop();
  for (const p of Advisor.plan(db).products) {
    const types = p.actions.map((a) => a.type);
    assert.ok(!(types.includes('reorder') && types.includes('discount')));
    for (const a of p.actions.filter((x) => x.percent)) assert.ok(p.price * (1 - a.percent / 100) * 0.7 >= p.cost - 1e-6);
  }
});

test('stock ages always add up to the FBA count, and the oldest sell first', async () => {
  const { db, amazon, client } = shop();
  const total = (p) => Object.values(p.ages).reduce((a, b) => a + b, 0);
  for (const p of db.products) assert.equal(total(p), p.fba);
  const old = () => db.products.reduce((sum, p) => sum + (p.ages['456+'] || 0), 0);
  const before = old();
  amazon.placeOrders(300);
  await AmazonSync.sync(db, client);
  for (const p of db.products) assert.equal(total(p), p.fba);
  assert.ok(old() < before);
});

test('old stock that is already selling fast enough gets no discount', () => {
  const ages = { '0-90': 70, '181-210': 30 };
  assert.equal(look({ ages }, { sold30: 30, sold14: 14 }).actions.length, 0);
  assert.equal(look({ ages: { '0-90': 20, '181-210': 80 } }, { sold30: 20, sold14: 9 }).actions[0].type, 'discount');
});
