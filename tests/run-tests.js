// Run with: node tests/run-tests.js   (no packages needed)
'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
for (const file of ['demo-data', 'inventory', 'mock-amazon', 'amazon-client']) require(`../js/${file}.js`);
const { DemoData, Inventory, MockAmazon, AmazonClient, AmazonSync } = globalThis;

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
  assert.deepEqual([count('out'), count('low'), count('slow')], [3, 7, 4]);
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
