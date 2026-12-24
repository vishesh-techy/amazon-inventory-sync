/*
 * inventory.js
 * The stock rules. No screen code and no Amazon code in here, which is why
 * the tests can run it on its own.
 *
 * The main rule: warehouse stock only changes through addMove(), so the
 * history always adds up to the number on the shelf.
 */
(function (root) {
  'use strict';

  const DAY = 24 * 60 * 60 * 1000;

  // sign: which way the move goes. 0 means the person types + or -.
  const MOVE_TYPES = {
    purchase: { label: 'Received from supplier', sign: 1, manual: true },
    return: { label: 'Customer return', sign: 1, manual: true },
    damage: { label: 'Damaged or lost', sign: -1, manual: true },
    correction: { label: 'Count correction', sign: 0, manual: true },
    fba: { label: 'Sent to FBA', sign: -1, manual: true },
    removal: { label: 'Back from FBA', sign: 1, manual: false },
    order: { label: 'Amazon order', sign: -1, manual: false },
    opening: { label: 'Opening stock', sign: 1, manual: false },
  };

  const CSV_COLUMNS = ['sku', 'title', 'asin', 'category', 'supplier', 'location', 'channel', 'cost', 'price', 'reorder', 'lead', 'warehouse', 'fba'];

  // Numbers a seller would want to set. `dollar` is an example exchange rate.
  const DEFAULTS = { cover: 45, safety: 7, fees: 30, dollar: 85 };
  const settings = (db) => ({ ...DEFAULTS, ...db.settings });

  function find(db, sku) {
    const product = db.products.find((p) => p.sku === sku);
    if (!product) throw new Error(`No product has the SKU ${sku}.`);
    return product;
  }

  /** Change warehouse stock and write the change into the history. */
  function addMove(db, { sku, type, qty, note = '', t = Date.now() }) {
    const product = find(db, sku);
    const kind = MOVE_TYPES[type];
    if (!kind) throw new Error('Choose what happened to the stock.');
    qty = Number(qty);
    if (!Number.isInteger(qty) || qty === 0) throw new Error('Enter a whole number that is not zero.');
    if (kind.sign !== 0) {
      if (qty < 0) throw new Error('Enter the quantity without a minus sign.');
      qty *= kind.sign;
    }
    if (type === 'fba' && product.channel !== 'FBA') throw new Error('Only FBA products can be sent to FBA.');

    const balance = product.warehouse + qty;
    // An Amazon order has already happened, so it may take stock below zero.
    // That is an oversell and it should be visible, not hidden.
    if (balance < 0 && qty < 0 && type !== 'order') {
      throw new Error(`Only ${Math.max(0, product.warehouse)} in the warehouse.`);
    }
    product.warehouse = balance;
    const last = db.moves.length ? db.moves[db.moves.length - 1].id : 0;
    const move = { id: last + 1, sku, t, type, qty, note: String(note).trim(), balance };
    db.moves.push(move);
    return move;
  }

  /** Units sold per SKU in the last `days` calendar days, today included. */
  function soldBySku(db, days = 30, now = Date.now()) {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - (days - 1));
    const since = start.getTime();
    const totals = {};
    for (const sale of db.sales) {
      if (sale.t >= since) totals[sale.sku] = (totals[sale.sku] || 0) + sale.qty;
    }
    return totals;
  }

  /**
   * Is a product speeding up or slowing down? Compares the last 30 days with
   * the 30 before. The square root is a noise check: small random swings in
   * daily sales should not look like a trend.
   */
  function trendOf(recent, before) {
    const change = recent - before;
    if (Math.abs(change) < 2 * Math.sqrt(recent + before) || Math.abs(change) < before * 0.3) return 'steady';
    return change > 0 ? 'up' : 'down';
  }

  /** Everything worked out from the raw numbers: speed, status, reorder size. */
  function describe(product, sold, rules = DEFAULTS, now = Date.now()) {
    const { sold30, sold14 = 0, before30 = sold30 } = sold;
    const total = product.warehouse + product.fba;
    const trend = trendOf(sold30, before30);
    // When sales are changing, the last 14 days say more than the last 30.
    const perDay = trend === 'steady' ? sold30 / 30 : sold14 / 14;
    const daysLeft = total <= 0 ? 0 : perDay > 0 ? Math.floor(total / perDay) : null;
    const isNew = now - product.created < 30 * DAY;

    let status = 'ok';
    if (total <= 0) status = 'out';
    else if (total <= product.reorder || total + product.inbound <= perDay * (product.lead + rules.safety)) status = 'low';
    else if (!isNew && (daysLeft === null || daysLeft > 180)) status = 'slow';

    // Cover the supplier's delivery time plus the days of stock you want after it.
    let suggest = 0;
    if (status === 'out' || status === 'low') {
      suggest = Math.ceil(Math.max(perDay * (product.lead + rules.cover), product.reorder + 1)) - total - product.inbound;
      suggest = Math.max(0, suggest);
    }
    return { ...product, total, sold30, before30, perDay, trend, daysLeft, status, suggest, value: Math.max(0, total) * product.cost };
  }

  function list(db, now = Date.now()) {
    const [d14, d30, d60] = [14, 30, 60].map((days) => soldBySku(db, days, now));
    const rules = settings(db);
    return db.products.map((p) => {
      const sold30 = d30[p.sku] || 0;
      return describe(p, { sold30, sold14: d14[p.sku] || 0, before30: (d60[p.sku] || 0) - sold30 }, rules, now);
    });
  }

  /** Units sold on each of the last `days` local calendar days, oldest first. */
  function salesByDay(db, days = 30, now = Date.now()) {
    const key = (t) => new Date(t).toDateString();
    const totals = {};
    for (const sale of db.sales) totals[key(sale.t)] = (totals[key(sale.t)] || 0) + sale.qty;
    const result = [];
    for (let back = days - 1; back >= 0; back -= 1) {
      const date = new Date(now);
      date.setHours(12, 0, 0, 0);
      date.setDate(date.getDate() - back);
      result.push({ date, units: totals[date.toDateString()] || 0 });
    }
    return result;
  }

  /** Check a product form. Returns clean values or throws a readable error. */
  function clean(input) {
    const text = (name) => String(input[name] ?? '').trim();
    const number = (name, label, whole) => {
      const value = text(name) === '' ? 0 : Number(text(name));
      if (!Number.isFinite(value) || value < 0 || (whole && !Number.isInteger(value))) {
        throw new Error(`${label} must be ${whole ? 'a whole number' : 'a number'}, 0 or more.`);
      }
      return value;
    };
    const sku = text('sku').toUpperCase();
    if (!/^[A-Z0-9._-]{1,40}$/.test(sku)) throw new Error('SKU needs 1 to 40 letters, numbers, dots, dashes or underscores.');
    if (!text('title')) throw new Error('Give the product a name.');
    const channel = (text('channel') || 'FBM').toUpperCase();
    if (!['FBA', 'FBM'].includes(channel)) throw new Error('Channel must be FBA or FBM.');
    return {
      sku, channel, title: text('title'), asin: text('asin').toUpperCase(),
      category: text('category') || 'Uncategorised', supplier: text('supplier'), location: text('location').toUpperCase(),
      cost: number('cost', 'Cost'), price: number('price', 'Price'),
      reorder: number('reorder', 'Reorder level', true), lead: number('lead', 'Delivery days', true),
    };
  }

  function addProduct(db, input) {
    const values = clean(input);
    if (db.products.some((p) => p.sku === values.sku)) throw new Error(`${values.sku} already exists.`);
    const product = { ...values, warehouse: 0, fba: 0, inbound: 0, volume: 0, ages: {}, amazonQty: null, listed: false, archived: false, created: Date.now() };
    db.products.push(product);
    return product;
  }

  function updateProduct(db, sku, input) {
    const product = find(db, sku);
    const values = clean({ ...product, ...input, sku });
    // Amazon decides the channel of a listed product.
    if (product.listed) { values.channel = product.channel; values.asin = product.asin; }
    return Object.assign(product, values);
  }

  /** FBM products where Amazon shows a different quantity from the shelf. */
  function mismatches(db) {
    return db.products.filter((p) => !p.archived && p.listed && p.channel === 'FBM' && p.amazonQty !== Math.max(0, p.warehouse));
  }

  // ---- CSV -------------------------------------------------------------

  function toCsv(db) {
    const cell = (value) => {
      let text = String(value ?? '');
      // A leading = + - or @ could run as a formula in Excel, so add a quote.
      if (typeof value === 'string' && /^[=+\-@]/.test(text)) text = `'${text}`;
      return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const rows = db.products.filter((p) => !p.archived).map((p) => CSV_COLUMNS.map((c) => cell(p[c])).join(','));
    return [CSV_COLUMNS.join(','), ...rows].join('\r\n');
  }

  function parseCsv(text) {
    const rows = [];
    let row = [];
    let cell = '';
    let quoted = false;
    text = text.replace(/^\uFEFF/, '');
    for (let i = 0; i < text.length; i += 1) {
      const c = text[i];
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i += 1; }
        else if (c === '"') quoted = false;
        else cell += c;
      } else if (c === '"') quoted = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
      else if (c !== '\r') cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows.filter((r) => r.some((value) => value.trim() !== ''));
  }

  /** Add or update products from CSV. If any row is wrong, nothing changes. */
  function importCsv(db, text) {
    const [head, ...rows] = parseCsv(text);
    if (!head) throw new Error('The CSV is empty.');
    const names = head.map((h) => h.trim().toLowerCase());
    if (!names.includes('sku') || !names.includes('title')) throw new Error('The first row must name the columns, including sku and title.');

    const errors = [];
    const seen = new Set();
    const ready = [];
    rows.forEach((cells, index) => {
      try {
        const input = {};
        names.forEach((name, n) => {
          if (CSV_COLUMNS.includes(name) && cells[n] !== undefined) input[name] = cells[n].replace(/^'(?=[=+\-@])/, '');
        });
        const old = db.products.find((p) => p.sku === String(input.sku || '').trim().toUpperCase());
        const values = clean({ ...old, ...input });
        if (seen.has(values.sku)) throw new Error(`${values.sku} appears twice.`);
        seen.add(values.sku);
        let stock = null;
        if (input.warehouse !== undefined && input.warehouse.trim() !== '') {
          stock = Number(input.warehouse);
          if (!Number.isInteger(stock)) throw new Error('Warehouse must be a whole number.');
          if (stock < 0 && !(old && old.warehouse === stock)) throw new Error('Warehouse cannot be below zero.');
        }
        ready.push({ values, stock, old });
      } catch (error) {
        errors.push(`Row ${index + 2}: ${error.message}`);
      }
    });
    if (errors.length) throw new Error(errors.slice(0, 5).join('\n') + (errors.length > 5 ? `\nand ${errors.length - 5} more` : ''));

    let added = 0;
    for (const { values, stock, old } of ready) {
      const product = old ? updateProduct(db, old.sku, values) : addProduct(db, values);
      if (!old) added += 1;
      const difference = stock === null ? 0 : stock - product.warehouse;
      if (difference) addMove(db, { sku: product.sku, type: 'correction', qty: difference, note: 'CSV import' });
    }
    return { added, updated: ready.length - added };
  }

  root.Inventory = {
    MOVE_TYPES, CSV_COLUMNS, DEFAULTS, settings, trendOf, find, addMove, describe, list, salesByDay, soldBySku,
    addProduct, updateProduct, mismatches, toCsv, parseCsv, importCsv,
  };
})(globalThis);
