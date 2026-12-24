// Draws docs/preview.svg and docs/advice.svg from the demo data. Run with: node docs/render-preview.js
'use strict';
const fs = require('node:fs');
const path = require('node:path');
require('../js/advisor.js');
require('../js/demo-data.js');
require('../js/inventory.js');

const db = globalThis.DemoData.create().app;
const products = globalThis.Inventory.list(db);
const FILL = { out: '#cf2f30', low: '#fbb315', slow: '#c6cfdf', ok: '#dfe5ef' };
const MARK = { out: ' ×', low: ' !', slow: ' ~', ok: '' };
const count = (status) => products.filter((p) => p.status === status).length;
const text = (x, y, size, value, more = '') => `<text x="${x}" y="${y}" font-size="${size}" ${more}>${value}</text>`;

const parts = [
  '<rect width="1000" height="560" fill="#fff"/>',
  '<rect width="1000" height="64" fill="#1747a6"/><rect y="64" width="1000" height="6" fill="#ee6a1f"/>',
  text(24, 41, 24, 'Stockroom', 'fill="#fff" font-weight="700"'),
  text(160, 41, 14, 'Demo data, mock Amazon API', 'fill="#fff"'),
  text(24, 118, 32, `${count('out') + count('low')} products need reordering`, 'font-weight="700"'),
];
[['out', 'Out of stock'], ['low', 'Low'], ['slow', 'Slow mover'], ['ok', 'In stock']].forEach(([status, label], i) => {
  const x = 24 + i * 160;
  parts.push(`<rect x="${x}" y="140" width="16" height="16" rx="3" fill="${FILL[status]}"/>`, text(x + 24, 153, 14, `${label}: ${count(status)}`));
});
for (let rack = 0; rack < 5; rack += 1) {
  const y = 178 + rack * 74;
  const bins = products.slice(rack * 10, rack * 10 + 10);
  parts.push(text(24, y + 26, 15, `Rack ${bins[0].location[0]}`, 'font-weight="700"'), text(24, y + 46, 13, bins[0].category, 'fill="#5c5f66"'));
  bins.forEach((p, i) => {
    const x = 178 + i * 79;
    const ink = p.status === 'out' ? 'fill="#fff"' : '';
    parts.push(`<rect x="${x}" y="${y}" width="75" height="54" rx="3" fill="${FILL[p.status]}"/>`,
      text(x + 6, y + 17, 12, p.location.slice(2) + MARK[p.status], ink),
      text(x + 69, y + 45, 18, p.total, `${ink} font-weight="700" text-anchor="end"`));
  });
  parts.push(`<path d="M171 ${y}v57h801v-57" fill="none" stroke="#1747a6" stroke-width="6"/><rect x="168" y="${y + 54}" width="807" height="6" fill="#ee6a1f"/>`);
}
fs.writeFileSync(path.join(__dirname, 'preview.svg'),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 560" font-family="system-ui, Segoe UI, Arial, sans-serif" fill="#191919">\n${parts.join('\n')}\n</svg>\n`);

// ---- The advice page ----------------------------------------------------
const plan = globalThis.Advisor.plan(db);
const rupees = (n) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const cut = (value, max) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
const out = [
  '<rect width="1000" height="640" fill="#fff"/>',
  '<rect width="1000" height="64" fill="#1747a6"/><rect y="64" width="1000" height="6" fill="#ee6a1f"/>',
  text(24, 41, 24, 'Stockroom', 'fill="#fff" font-weight="700"'),
  text(160, 41, 14, 'Demo data, mock Amazon API', 'fill="#fff"'),
  text(24, 118, 32, `Reorder ${plan.reorder.length}, clear ${plan.clear.length}, send ${plan.send.length} to FBA`, 'font-weight="700"'),
];
[[rupees(plan.lost), 'Sales you could miss'], [rupees(plan.fees), 'FBA ageing fee this month'], [rupees(plan.stuck), 'Tied up in stock to clear']].forEach(([value, label], i) => {
  out.push(text(24 + i * 230, 162, 24, value, 'font-weight="700"'), text(24 + i * 230, 182, 13, label, 'fill="#5c5f66"'));
});
function table(y, title, rows) {
  out.push(text(24, y, 18, title, 'font-weight="700"'), `<rect x="24" y="${y + 10}" width="952" height="2" fill="#191919"/>`);
  rows.forEach(([name, reason, value], i) => {
    const top = y + 12 + i * 46;
    out.push(text(24, top + 20, 15, name, 'fill="#1747a6"'), text(24, top + 37, 12, cut(reason, 125), 'fill="#5c5f66"'),
      text(976, top + 28, 15, value, 'font-weight="700" text-anchor="end"'), `<rect x="24" y="${top + 45}" width="952" height="1" fill="#dcdee3"/>`);
  });
}
table(222, 'Reorder', plan.reorder.slice(0, 4).map((a) => [a.p.title, a.reason, `Order ${a.qty}`]));
table(446, 'Discount or take out of FBA', plan.clear.slice(0, 3).map((a) => [a.p.title, a.reason, a.type === 'remove' ? `Remove ${a.qty}` : `${a.percent}% off`]));
fs.writeFileSync(path.join(__dirname, 'advice.svg'),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 640" font-family="system-ui, Segoe UI, Arial, sans-serif" fill="#191919">\n${out.join('\n')}\n</svg>\n`);
