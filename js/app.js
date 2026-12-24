/*
 * app.js
 * Draws the five screens and handles clicks. Every change follows the same
 * path: call a rule in inventory.js, save(), then draw() the screen again.
 */
{
  const { Advisor, DemoData, Inventory, MockAmazon, AmazonClient, AmazonSync } = globalThis;
  const KEY = 'stockroom-demo-v2';
  const $ = (id) => document.getElementById(id);
  const framed = window.top !== window; // A page inside a preview frame cannot start downloads.

  // ---- State -----------------------------------------------------------

  let store = load();
  let amazon;
  let client;
  let busy = false;
  let calls = []; // Recent API calls, newest first. Not saved.
  const filters = { search: '', status: '', channel: '', category: '', type: '', shown: 40 };

  function load() {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY));
      if (saved?.app?.products && saved?.amazon?.listings) return saved;
    } catch { /* No saved data, or storage is blocked. Start fresh. */ }
    return DemoData.create();
  }

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(store)); } catch { /* Keep working in memory. */ }
  }

  function connect() {
    const outage = amazon?.outage || false;
    amazon = new MockAmazon(store.amazon);
    amazon.outage = outage;
    client = new AmazonClient({
      seller: MockAmazon.SELLER,
      marketplace: MockAmazon.MARKETPLACE,
      // A short wait stands in for the network.
      send: async (request) => { await new Promise((r) => setTimeout(r, 60)); return amazon.handle(request); },
      onCall: (call) => { calls.unshift(call); calls.length = Math.min(calls.length, 40); },
    });
  }

  // ---- Small helpers ---------------------------------------------------

  /** Text from people or files must be escaped before it goes into HTML. */
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const number = (n) => n.toLocaleString('en-IN');
  const rupees = (n) => n.toLocaleString('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
  const time = (t) => new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const plural = (n, one, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`;
  const options = (pairs, chosen) => pairs.map(([v, label]) => `<option value="${esc(v)}"${v === chosen ? ' selected' : ''}>${esc(label)}</option>`).join('');

  const STATUS = { out: ['×', 'Out of stock'], low: ['!', 'Low'], slow: ['~', 'Slow mover'], ok: ['✓', 'In stock'] };
  const badge = (s, extra = '') => `<span class="status ${s}"><i aria-hidden="true">${STATUS[s][0]}</i>${STATUS[s][1]}${extra}</span>`;
  const productLink = (p) => `<button class="link" data-do="open" data-sku="${esc(p.sku)}">${esc(p.title)}</button>`;

  let toastTimer;
  function toast(message) {
    $('toast').textContent = message;
    $('toast').classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $('toast').classList.remove('show'), 5000);
  }

  // ---- Overview --------------------------------------------------------

  function overview() {
    const plan = Advisor.plan(store.app);
    const { products, clear, send } = plan;
    const of = (status) => products.filter((p) => p.status === status);
    const reorder = plan.reorder;
    const slow = of('slow').sort((a, b) => b.value - a.value);
    const sum = (list, field) => list.reduce((total, p) => total + p[field], 0);

    const racks = {};
    for (const p of products) (racks[p.location.split('-')[0] || 'No shelf'] ||= []).push(p);
    const rackHtml = Object.keys(racks).sort().map((name) => {
      const bins = racks[name].sort((a, b) => a.location.localeCompare(b.location));
      const groups = [...new Set(bins.map((p) => p.category))];
      return `<div class="rack"><h3>${name === 'No shelf' ? name : `Rack ${esc(name)}`}<br><span class="soft small">${esc(groups.length === 1 ? groups[0] : 'Mixed')}</span></h3>
        <div class="shelf">${bins.map((p) => `<button class="bin ${p.status}" data-do="open" data-sku="${esc(p.sku)}"
          data-tip="${esc(`${p.title}: ${p.total} in stock${p.daysLeft === null ? '' : `, ${plural(p.daysLeft, 'day')} left`}`)}"
          aria-label="${esc(`${p.title}, ${p.total} in stock, ${STATUS[p.status][1]}`)}"><span>${esc(p.location.split('-')[1] || p.sku)}${p.status === 'ok' ? '' : ` ${STATUS[p.status][0]}`}</span><b>${p.total}</b></button>`).join('')}</div></div>`;
    }).join('');

    const days = Inventory.salesByDay(store.app);
    const sold = days.reduce((total, d) => total + d.units, 0);
    const peak = Math.max(...days.map((d) => d.units), 4);
    const step = [1, 2, 5, 10, 20, 50, 100, 200, 500].find((s) => peak / s <= 4) || 1000;
    const top = Math.ceil(peak / step) * step;
    const lines = Array.from({ length: top / step }, (_, i) => (i + 1) * step);
    const day = (d) => d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

    return `
      <h1>${reorder.length ? `${plural(reorder.length, 'product needs', 'products need')} reordering` : 'Every product has enough stock'}</h1>
      <p class="soft">Last sync ${time(store.app.lastSync)}. Select any shelf to open that product.</p>
      <div class="next">
        <a href="#advice"><b>Reorder ${reorder.length}</b><span>${reorder.length ? `Start with ${esc(reorder[0].p.title)}. ${rupees(plan.lost)} of sales could be missed.` : 'Every product has enough stock.'}</span></a>
        <a href="#advice"><b>Clear ${clear.length}</b><span>${clear.length ? `Start with ${esc(clear[0].p.title)}. Ageing fees are ${rupees(plan.fees)} this month.` : 'No old or slow stock.'}</span></a>
        <a href="#advice"><b>Send ${send.length} to FBA</b><span>${send.length ? `${esc(send[0].p.title)}: ${send[0].qty} units are on your own shelf.` : 'FBA stock is topped up.'}</span></a>
      </div>
      <dl class="facts">
        <div><dt>Stock value at cost</dt><dd>${rupees(sum(products, 'value'))}</dd></div>
        <div><dt>Units in own warehouse</dt><dd>${number(sum(products, 'warehouse'))}</dd></div>
        <div><dt>Units at Amazon (FBA)</dt><dd>${number(sum(products, 'fba'))}</dd></div>
        <div><dt>Units sold, last 30 days</dt><dd>${number(sum(products, 'sold30'))}</dd></div>
      </dl>
      <section aria-label="Shelf map">
        <div class="legend">${['out', 'low', 'slow', 'ok'].map((s) => badge(s, `: ${of(s).length}`)).join('')}</div>
        <div class="racks">${rackHtml}</div>
      </section>
      <section class="two">
        <div>
          <h2>Units sold per day</h2>
          <p class="soft small">Last 30 days, FBA and own shipping together. ${number(sold)} in total.</p>
          <div class="chart" role="img" aria-label="Column chart of units sold on each of the last 30 days, ${sold} in total">
            ${lines.map((v) => `<div class="grid" style="bottom:${(v / top) * 100}%"><span>${v}</span></div>`).join('')}
            <div class="cols">${days.map((d) => `<div class="col" data-tip="${day(d.date)}: ${plural(d.units, 'unit')}"><i style="height:${(d.units / top) * 100}%"></i></div>`).join('')}</div>
          </div>
          <div class="axis"><span>${day(days[0].date)}</span><span>${day(days[14].date)}</span><span>Today</span></div>
        </div>
        <div>
          <h2>Slow movers</h2>
          <p class="soft small">More than 180 days of stock at the current pace.</p>
          ${slow.length ? `<table><thead><tr><th>Product</th><th class="n">In stock</th><th class="n">Value</th></tr></thead><tbody>${slow.map((p) => `<tr><td>${productLink(p)}</td><td class="n">${number(p.total)}</td><td class="n">${rupees(p.value)}</td></tr>`).join('')}</tbody></table>` : '<p class="empty">No slow movers.</p>'}
        </div>
      </section>`;
  }

  // ---- Advice ----------------------------------------------------------

  const TREND = { up: ['▲', 'speeding up'], down: ['▼', 'slowing down'], steady: ['', ''] };
  const speed = (p) => `${(p.perDay).toFixed(1)}${p.trend === 'steady' ? '' : ` <span title="Sales are ${TREND[p.trend][1]}" aria-label="${TREND[p.trend][1]}">${TREND[p.trend][0]}</span>`}`;

  function advice() {
    const plan = Advisor.plan(store.app);
    const { reorder, send, clear, settings } = plan;
    const most = Math.max(...plan.ages.map((a) => a.units), 1);
    const setting = (name, label) => `<label>${label}<input id="s-${name}" data-setting="${name}" type="number" min="0" step="1" value="${settings[name]}"></label>`;
    const cell = (p, reason) => `<td class="name wide">${productLink(p)}<small>${esc(reason)}</small></td>`;
    return `
      <h1>${[reorder.length && `reorder ${reorder.length}`, clear.length && `clear ${clear.length}`, send.length && `send ${send.length} to FBA`].filter(Boolean).join(', ').replace(/^./, (c) => c.toUpperCase()) || 'Nothing to do right now'}</h1>
      <p class="soft">Worked out from sales speed, delivery time, stock age and margin. Demo data, so the numbers are made up.</p>
      <dl class="facts">
        <div><dt>Sales you could miss before stock arrives</dt><dd>${rupees(plan.lost)}</dd></div>
        <div><dt>FBA ageing fee this month</dt><dd>${rupees(plan.fees)}</dd></div>
        <div><dt>Money tied up in stock to clear</dt><dd>${rupees(plan.stuck)}</dd></div>
      </dl>
      <section>
        <h2>Reorder</h2>
        <p class="soft small">Biggest possible loss first. An arrow means sales really are speeding up or slowing down, not just a random good or bad week.</p>
        ${reorder.length ? `<div class="scroll"><table><thead><tr><th class="name">Product</th><th class="n">In stock</th><th class="n">Sold a day</th><th class="n">Days left</th><th class="n">Could miss</th><th class="n">Order</th><th></th></tr></thead><tbody>
          ${reorder.map(({ p, qty, lost, reason }) => `<tr>${cell(p, reason)}<td class="n">${number(p.total)}</td><td class="n">${speed(p)}</td><td class="n">${p.daysLeft ?? 'No sales'}</td><td class="n">${rupees(lost)}</td><td class="n"><b>${number(qty)}</b></td>
            <td class="n"><button data-do="receive" data-sku="${esc(p.sku)}" data-qty="${qty}">Receive</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">Nothing to reorder. Simulate some orders to see stock run down.</p>'}
      </section>
      <section>
        <h2>Discount or take out of FBA</h2>
        <p class="soft small">Never below cost plus Amazon's fees. The last column shows how fast it must sell to clear the old stock in 60 days. A discount may not get it there.</p>
        ${clear.length ? `<div class="scroll"><table><thead><tr><th class="name">Product</th><th class="n">Fee a month</th><th class="n">Suggested price</th><th class="n">Sold a day, now and needed</th><th></th></tr></thead><tbody>
          ${clear.map((a) => { const { p } = a; const cut = salePrice(p, a.percent); return `<tr>${cell(p, a.reason)}<td class="n">${a.fee ? rupees(a.fee) : 'None'}</td>
            <td class="n">${p.fullPrice ? `${rupees(p.price)}<br><span class="soft small">on sale, was ${rupees(p.fullPrice)}</span>` : a.percent ? `${rupees(cut)}<br><span class="soft small">${a.percent}% off ${rupees(p.price)}</span>` : 'No room to cut'}</td>
            <td class="n">${p.perDay.toFixed(1)} / ${a.needPerDay.toFixed(1)}</td>
            <td class="n">${a.type === 'remove' ? `<button data-do="remove" data-sku="${esc(p.sku)}" data-qty="${a.qty}">Remove ${number(a.qty)}</button>` : p.fullPrice ? `<button data-do="price" data-sku="${esc(p.sku)}" data-price="${p.fullPrice}">End sale</button>` : a.percent ? `<button data-do="price" data-sku="${esc(p.sku)}" data-price="${cut}">Set price</button>` : ''}</td></tr>`; }).join('')}</tbody></table></div>` : '<p class="empty">No old or slow stock to clear.</p>'}
      </section>
      <section class="two">
        <div>
          <h2>How old your FBA stock is</h2>
          <p class="soft small">Amazon's ageing fee starts at 181 days and jumps at 271.</p>
          <div class="ages">${plan.ages.map((a) => `<div><span>${a.label}</span><span class="track"><i style="width:${(a.units / most) * 100}%"></i></span><b>${number(a.units)}</b></div>`).join('')}</div>
        </div>
        <div>
          <h2>Send to FBA</h2>
          <p class="soft small">Less than 28 days of sales left at Amazon, with units on your own shelf.</p>
          ${send.length ? `<table><tbody>${send.map(({ p, qty, reason }) => `<tr>${cell(p, reason)}<td class="n"><button data-do="send" data-sku="${esc(p.sku)}" data-qty="${qty}">Send ${number(qty)}</button></td></tr>`).join('')}</tbody></table>` : '<p class="empty">FBA stock is topped up.</p>'}
        </div>
      </section>
      <section>
        <h2>Your rules</h2>
        <p class="soft small">Ageing fees use Amazon's 2026 rates for the US store, turned into rupees with an example exchange rate. Amazon India has its own fees, so treat them as an illustration.</p>
        <div class="row">${setting('cover', 'Days of stock to order')}${setting('safety', 'Safety days')}${setting('fees', 'Amazon fees, % of price')}${setting('dollar', 'Rupees per dollar')}</div>
        <p class="error" id="s-error" role="alert"></p>
      </section>`;
  }

  const salePrice = (p, percent) => Math.ceil(p.price * (1 - percent / 100));

  // ---- Products --------------------------------------------------------

  function products() {
    const categories = [...new Set(store.app.products.map((p) => p.category))].sort();
    return `
      <div class="spread"><h1>Products</h1>
        <div class="row"><button data-do="import">Import CSV</button><button data-do="export">Export CSV</button><button class="main" data-do="add">Add product</button></div></div>
      <div class="row">
        <label class="grow">Search name, SKU, ASIN or shelf<input id="f-search" type="search" data-filter="search" value="${esc(filters.search)}"></label>
        <label>Status<select id="f-status" data-filter="status">${options([['', 'All'], ['out', 'Out of stock'], ['low', 'Low'], ['slow', 'Slow mover'], ['ok', 'In stock'], ['archived', 'Archived']], filters.status)}</select></label>
        <label>Channel<select id="f-channel" data-filter="channel">${options([['', 'All'], ['FBA', 'FBA'], ['FBM', 'Own shipping (FBM)']], filters.channel)}</select></label>
        <label>Category<select id="f-category" data-filter="category">${options([['', 'All'], ...categories.map((c) => [c, c])], filters.category)}</select></label>
      </div>
      <div id="rows" style="margin-top:20px">${productRows()}</div>`;
  }

  function productRows() {
    const words = filters.search.trim().toLowerCase();
    const found = Inventory.list(store.app).filter((p) => p.archived === (filters.status === 'archived')
      && (!filters.status || filters.status === 'archived' || p.status === filters.status)
      && (!filters.channel || p.channel === filters.channel)
      && (!filters.category || p.category === filters.category)
      && (!words || `${p.title} ${p.sku} ${p.asin} ${p.location}`.toLowerCase().includes(words)));
    if (!found.length) return '<p class="empty">No products match. Clear the search or change a filter.</p>';
    return `<p class="soft small">${plural(found.length, 'product')}</p><div class="scroll"><table><thead><tr>
      <th class="name">Product</th><th>Status</th><th>Shelf</th><th>Channel</th><th class="n">Warehouse</th><th class="n">FBA</th><th class="n">Days left</th><th class="n">Cost</th><th class="n">Price</th></tr></thead><tbody>
      ${found.map((p) => `<tr><td class="name">${productLink(p)}<small>${esc(p.sku)}</small></td><td>${badge(p.status)}</td><td>${esc(p.location)}</td><td>${p.channel}</td>
        <td class="n${p.warehouse < 0 ? ' bad' : ''}">${number(p.warehouse)}</td><td class="n">${p.channel === 'FBA' ? number(p.fba) : ''}</td><td class="n">${p.daysLeft ?? 'No sales'}</td><td class="n">${rupees(p.cost)}</td><td class="n">${rupees(p.price)}</td></tr>`).join('')}
      </tbody></table></div>`;
  }

  // ---- Stock moves -----------------------------------------------------

  function moveTypes(product) {
    return Object.entries(Inventory.MOVE_TYPES).filter(([key, m]) => m.manual && (key !== 'fba' || !product || product.channel === 'FBA')).map(([key, m]) => [key, m.label]);
  }

  function moveRows(moves, withProduct) {
    if (!moves.length) return '<p class="empty">No stock moves yet.</p>';
    const names = Object.fromEntries(store.app.products.map((p) => [p.sku, p]));
    return `<div class="scroll"><table><thead><tr><th>When</th>${withProduct ? '<th class="name">Product</th>' : ''}<th>What happened</th><th class="n">Change</th><th class="n">Stock after</th></tr></thead><tbody>
      ${moves.map((m) => `<tr><td class="when">${time(m.t)}</td>${withProduct ? `<td class="name">${productLink(names[m.sku])}<small>${esc(m.sku)}</small></td>` : ''}
        <td>${Inventory.MOVE_TYPES[m.type].label}${m.note ? `<br><span class="soft small">${esc(m.note)}</span>` : ''}</td><td class="n">${m.qty > 0 ? '+' : '−'}${number(Math.abs(m.qty))}</td><td class="n${m.balance < 0 ? ' bad' : ''}">${number(m.balance)}</td></tr>`).join('')}</tbody></table></div>`;
  }

  function moves() {
    const active = store.app.products.filter((p) => !p.archived);
    const found = store.app.moves.filter((m) => !filters.type || m.type === filters.type).sort((a, b) => b.t - a.t || b.id - a.id);
    return `
      <h1>Stock moves</h1>
      <p class="soft">Every change to your warehouse stock. FBA stock is counted by Amazon and arrives with each sync.</p>
      <form data-form="move" class="row">
        <label class="grow">Product<select id="m-sku" name="sku">${options(active.map((p) => [p.sku, `${p.title} (${p.warehouse})`]))}</select></label>
        <label>What happened<select id="m-type" name="type">${options(moveTypes())}</select></label>
        <label style="width:110px">Quantity<input id="m-qty" name="qty" type="number" step="1" required></label>
        <label class="grow">Note, optional<input id="m-note" name="note" maxlength="120"></label>
        <button class="main">Record move</button>
        <p class="error" role="alert" style="flex-basis:100%"></p>
      </form>
      <section>
        <div class="spread"><h2>History</h2><label>Show<select id="f-type" data-filter="type">${options([['', 'All moves'], ...Object.entries(Inventory.MOVE_TYPES).map(([k, m]) => [k, m.label])], filters.type)}</select></label></div>
        ${moveRows(found.slice(0, filters.shown), true)}
        ${found.length > filters.shown ? `<p style="margin-top:16px"><button data-do="more">Show 40 more of ${number(found.length)}</button></p>` : ''}
      </section>`;
  }

  // ---- Amazon sync -----------------------------------------------------

  function amazonView() {
    const wrong = Inventory.mismatches(store.app);
    const known = new Set(store.app.sales.map((s) => s.id));
    const waiting = store.amazon.orders.filter((o) => !known.has(o.orderId)).length;
    return `
      <h1>Amazon sync</h1>
      <p class="soft">This demo talks to a mock of Amazon's Selling Partner API (SP-API) that runs in your browser. Nothing is sent to Amazon.</p>
      <dl class="facts">
        <div><dt>Orders waiting to import</dt><dd>${waiting}</dd></div>
        <div><dt>Quantities that differ</dt><dd>${wrong.length}</dd></div>
        <div><dt>Last good sync</dt><dd>${time(store.app.lastSync)}</dd></div>
      </dl>
      <label class="check" style="margin-top:16px"><input id="outage" type="checkbox"${amazon.outage ? ' checked' : ''}> Pretend Amazon is down, to see how a failed sync is handled</label>
      <section>
        <div class="spread"><div><h2>Quantities that differ</h2><p class="soft small" style="margin:0">Products you ship yourself, where Amazon shows a different number from your shelf.</p></div>
          ${wrong.length ? '<button class="main" data-do="push-all">Send all to Amazon</button>' : ''}</div>
        ${wrong.length ? `<div class="scroll"><table><thead><tr><th class="name">Product</th><th class="n">On your shelf</th><th class="n">On Amazon</th><th></th></tr></thead><tbody>
          ${wrong.map((p) => `<tr><td class="name">${productLink(p)}<small>${esc(p.sku)}</small></td><td class="n">${number(p.warehouse)}</td><td class="n">${number(p.amazonQty)}</td><td class="n"><button data-do="push" data-sku="${esc(p.sku)}">Send</button></td></tr>`).join('')}
          </tbody></table></div>` : '<p class="empty">All quantities match. Record a stock move to create a difference.</p>'}
      </section>
      <section class="two">
        <div><h2>API calls</h2><p class="soft small">Newest first. Open one to see its request and response. A 429 means the rate limit was reached, so the app waited and tried again.</p>
          ${calls.length ? calls.map(callRow).join('') : '<p class="empty">No calls yet. Press Sync now to see them.</p>'}</div>
        <div><h2>Sync history</h2>
          <table><thead><tr><th>When</th><th>Result</th></tr></thead><tbody>${store.app.syncs.map((s) => `<tr><td class="when">${time(s.t)}</td><td${s.ok ? '' : ' class="bad"'}>${esc(s.message)}${s.ok ? `<br><span class="soft small">${plural(s.orders, 'new order')}, ${plural(s.changed, 'product')} changed, ${plural(s.retries, 'retry', 'retries')}</span>` : ''}</td></tr>`).join('')}</tbody></table>
          <p style="margin-top:24px"><button data-do="reset">Reset demo data</button></p></div>
      </section>`;
  }

  function callRow({ ms, request, response }) {
    const query = new URLSearchParams(request.query || {}).toString();
    const show = (value) => { const text = JSON.stringify(value, null, 2) || ''; return esc(text.length > 4000 ? `${text.slice(0, 4000)}\n... shortened` : text); };
    return `<details><summary><b class="${response.status >= 300 ? 'bad' : ''}">${response.status}</b> ${request.method} ${esc(request.path)} <span class="soft small">${ms} ms</span></summary>
      <pre tabindex="0">${esc(`${request.method} ${request.path}${query ? `?${query}` : ''}`)}${request.body ? `\n${show(request.body)}` : ''}</pre><pre tabindex="0">${show(response.body)}</pre></details>`;
  }

  // ---- Dialogs ---------------------------------------------------------

  function openDialog(html) {
    $('dialog').innerHTML = html;
    if (!$('dialog').open) $('dialog').showModal();
    $('dialog').scrollTop = 0;
  }
  const heading = (title) => `<div class="spread"><h2 id="dialog-title">${esc(title)}</h2><button type="button" data-do="close">Close</button></div>`;

  function fields(p = {}) {
    const input = (name, label, more = '') => `<label>${label}<input name="${name}" value="${esc(p[name] ?? '')}" ${more}></label>`;
    const whole = 'type="number" min="0" step="1"';
    return `<div class="fields">
      <label class="full">Name<input name="title" value="${esc(p.title ?? '')}" required maxlength="200"></label>
      ${p.sku ? '' : input('sku', 'SKU', 'required maxlength="40"')}
      ${p.sku ? '' : `<label>Channel<select name="channel">${options([['FBM', 'Own shipping (FBM)'], ['FBA', 'FBA']])}</select></label>`}
      ${input('category', 'Category')}${input('supplier', 'Supplier')}${input('location', 'Shelf, such as A-04')}
      ${input('lead', 'Delivery days', whole)}${input('cost', 'Cost (₹)', 'type="number" min="0" step="0.01"')}${input('price', 'Price (₹)', 'type="number" min="0" step="0.01"')}${input('reorder', 'Reorder level', whole)}</div>`;
  }

  const ADVICE = {
    reorder: (a) => `Order ${a.qty}.`,
    send: (a) => `Send ${a.qty} to FBA.`,
    discount: (a) => (a.percent ? `Try ${a.percent}% off.` : 'No room to discount at this cost.'),
    remove: (a) => `Take ${a.qty} out of FBA.`,
  };

  function productDialog(sku) {
    const p = Advisor.advise(Inventory.list(store.app).find((x) => x.sku === sku), Inventory.settings(store.app));
    const tips = p.archived ? [] : p.actions;
    const history = store.app.moves.filter((m) => m.sku === sku).sort((a, b) => b.t - a.t || b.id - a.id).slice(0, 10);
    openDialog(`${heading(p.title)}
      <p>${badge(p.status)}</p>
      <p class="soft">${esc([p.sku, p.asin, p.channel === 'FBA' ? 'Fulfilled by Amazon' : 'Own shipping', p.location && `Shelf ${p.location}`, p.listed ? '' : 'Not listed on Amazon'].filter(Boolean).join(', '))}</p>
      <dl class="facts"><div><dt>Warehouse</dt><dd>${number(p.warehouse)}</dd></div>
        ${p.channel === 'FBA' ? `<div><dt>At FBA</dt><dd>${number(p.fba)}</dd></div><div><dt>On its way to FBA</dt><dd>${number(p.inbound)}</dd></div>` : `<div><dt>Shown on Amazon</dt><dd>${p.amazonQty === null ? 'None' : number(p.amazonQty)}</dd></div>`}
        <div><dt>Sold, 30 days</dt><dd>${number(p.sold30)}</dd></div><div><dt>Days left</dt><dd>${p.daysLeft ?? 'No sales'}</dd></div></dl>
      ${tips.length ? `<h2 style="margin-top:24px">Advice</h2><ul>${tips.map((a) => `<li>${esc(ADVICE[a.type](a))} <span class="soft">${esc(a.reason)}</span></li>`).join('')}</ul>` : ''}
      <form data-form="move" data-sku="${esc(sku)}" style="margin-top:24px"><h2>Change stock</h2>
        <div class="row"><label class="grow">What happened<select name="type">${options(moveTypes(p))}</select></label><label style="width:110px">Quantity<input name="qty" type="number" step="1" required></label><button class="main">Record move</button></div>
        <p class="error" role="alert" style="margin-top:8px"></p></form>
      <section style="margin-top:28px"><h2>Recent moves</h2>${moveRows(history, false)}</section>
      <form data-form="edit" data-sku="${esc(sku)}" style="margin-top:28px"><h2>Details</h2>${fields(p)}<p class="error" role="alert"></p>
        <div class="spread" style="margin:14px 0 0"><button class="main">Save details</button><button type="button" data-do="archive" data-sku="${esc(sku)}">${p.archived ? 'Restore product' : 'Archive product'}</button></div></form>`);
  }

  // ---- Actions ---------------------------------------------------------

  /** Run one Amazon job at a time, with the buttons switched off meanwhile. */
  async function withAmazon(work) {
    if (busy) return;
    busy = true;
    lockButtons();
    try { toast(await work()); } catch (error) { toast(`${error.message} Your stock was not changed by the failed step.`); }
    busy = false;
    save();
    draw();
  }

  function lockButtons() {
    $('sync').textContent = busy ? 'Syncing…' : 'Sync now';
    document.querySelectorAll('#sync, #simulate, [data-do=push], [data-do=push-all], [data-do=reset], [data-do=price]').forEach((b) => { b.disabled = busy; });
  }

  function doMove(values) {
    // Goods sent to FBA must reach the mock warehouse too.
    const move = Inventory.addMove(store.app, values);
    if (values.type === 'fba') {
      try {
        amazon.receiveFba(move.sku, -move.qty);
        const p = Inventory.find(store.app, move.sku);
        p.fba -= move.qty;
        p.ages = { ...p.ages, '0-90': (p.ages?.['0-90'] || 0) - move.qty };
      } catch (error) {
        store.app.moves.pop();
        Inventory.find(store.app, move.sku).warehouse -= move.qty;
        throw error;
      }
    }
    save();
    draw();
    toast(`${Inventory.find(store.app, move.sku).title}: ${move.balance} now in the warehouse.`);
  }

  const actions = {
    open: ({ sku }) => productDialog(sku),
    close: () => $('dialog').close(),
    more: () => { filters.shown += 40; draw(); },
    receive: ({ sku, qty }) => {
      const p = Inventory.find(store.app, sku);
      openDialog(`${heading('Receive a delivery')}<p>${esc(p.title)}, from ${esc(p.supplier || 'your supplier')}.</p>
        <form data-form="move" data-sku="${esc(sku)}" data-close="1"><input type="hidden" name="type" value="purchase"><input type="hidden" name="note" value="${esc(`Delivery from ${p.supplier || 'supplier'}`)}">
        <div class="row"><label class="grow">Units received<input name="qty" type="number" min="1" step="1" value="${Number(qty) || 1}" required></label><button class="main">Receive</button></div><p class="error" role="alert"></p></form>`);
    },
    add: () => openDialog(`${heading('Add product')}<form data-form="add">${fields()}<p class="error" role="alert"></p><button class="main">Add product</button></form>`),
    archive: ({ sku }) => {
      const p = Inventory.find(store.app, sku);
      p.archived = !p.archived;
      save(); $('dialog').close(); draw();
      toast(p.archived ? `${p.title} archived. Find it under the Archived status.` : `${p.title} restored.`);
    },
    export: () => openDialog(`${heading('Export CSV')}<p class="soft">All products that are not archived. Opens in Excel or Google Sheets.</p>
      <label>CSV<textarea id="csv-out" rows="9" readonly>${esc(Inventory.toCsv(store.app))}</textarea></label>
      <div class="row" style="margin-top:14px"><button class="main" data-do="copy">Copy CSV</button>${framed ? '' : '<button data-do="download">Download file</button>'}</div>`),
    copy: async () => {
      try { await navigator.clipboard.writeText($('csv-out').value); toast('CSV copied.'); } catch { $('csv-out').select(); toast('Press Ctrl+C to copy the selected text.'); }
    },
    download: () => {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob(['\uFEFF', $('csv-out').value], { type: 'text/csv' }));
      link.download = 'stockroom-products.csv';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    },
    import: () => openDialog(`${heading('Import CSV')}<p class="soft">Rows with a SKU you already have update that product. New SKUs are added. A changed warehouse number is saved as a count correction.</p>
      <form data-form="import"><label>Choose a file<input id="csv-file" type="file" accept=".csv,text/csv"></label>
      <label style="margin-top:12px">Or paste CSV<textarea id="csv-in" name="csv" rows="7" required placeholder="sku,title,cost,price,reorder,warehouse"></textarea></label><p class="error" role="alert" style="margin:10px 0"></p><button class="main">Import</button></form>`),
    send: ({ sku, qty }) => doMove({ sku, type: 'fba', qty: Number(qty), note: 'Top up FBA' }),
    price: ({ sku, price }) => withAmazon(async () => {
      const p = Inventory.find(store.app, sku);
      const next = Number(price);
      await client.setPrice(sku, next);
      if (p.fullPrice) delete p.fullPrice; else p.fullPrice = p.price;
      p.price = next;
      return `${p.title} is now ${rupees(next)} on the mock Amazon.`;
    }),
    remove: ({ sku, qty }) => {
      const p = Inventory.find(store.app, sku);
      openDialog(`${heading('Take units out of FBA?')}<p>${esc(p.title)}: the ${Number(qty)} oldest units come back to your warehouse. On real Amazon a removal takes time and has its own fee, which this demo leaves out.</p><button class="main" data-do="remove-now" data-sku="${esc(sku)}" data-qty="${Number(qty)}">Remove ${Number(qty)} units</button>`);
    },
    'remove-now': ({ sku, qty }) => {
      const units = Number(qty);
      const p = Inventory.find(store.app, sku);
      try { amazon.removeFba(sku, units); } catch (error) { toast(`${error.message} Sync and try again.`); return; }
      p.fba -= units;
      let left = units;
      for (const { key } of [...Advisor.AGE_BANDS].reverse()) {
        const taken = Math.min(left, p.ages?.[key] || 0);
        if (taken) { p.ages[key] -= taken; left -= taken; }
      }
      Inventory.addMove(store.app, { sku, type: 'removal', qty: units, note: 'Old stock taken out of FBA' });
      save(); $('dialog').close(); draw(); toast(`${units} units are back in your warehouse.`);
    },
    push: ({ sku }) => push([sku]),
    'push-all': () => push(),
    reset: () => openDialog(`${heading('Reset demo data?')}<p>Your changes to products, stock and orders will be replaced by the original demo data.</p><button class="main" data-do="reset-now">Reset demo data</button>`),
    'reset-now': () => {
      if (busy) return;
      store = DemoData.create(); calls = []; amazon = null; connect(); save(); $('dialog').close(); draw(); toast('Demo data reset.');
    },
  };

  const push = (skus) => withAmazon(async () => {
    const sent = await AmazonSync.pushQuantities(store.app, client, skus);
    return sent ? `${plural(sent, 'quantity', 'quantities')} sent to Amazon.` : 'After syncing, the quantity already matched.';
  });

  const forms = {
    move: (form, values) => { doMove({ sku: form.dataset.sku, ...values }); if (form.dataset.close) $('dialog').close(); else if (form.dataset.sku) productDialog(form.dataset.sku); },
    add: (form, values) => { const p = Inventory.addProduct(store.app, values); save(); draw(); productDialog(p.sku); toast('Product added. Record a move to give it stock.'); },
    edit: (form, values) => { Inventory.updateProduct(store.app, form.dataset.sku, values); save(); draw(); productDialog(form.dataset.sku); toast('Details saved.'); },
    import: (form, values) => { const r = Inventory.importCsv(store.app, values.csv); save(); $('dialog').close(); draw(); toast(`${r.added} added, ${r.updated} updated.`); },
  };

  // ---- Events ----------------------------------------------------------

  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-do]');
    if (button) actions[button.dataset.do](button.dataset);
  });

  document.addEventListener('submit', (event) => {
    event.preventDefault();
    const form = event.target;
    const error = form.querySelector('.error');
    error.textContent = '';
    try { forms[form.dataset.form](form, Object.fromEntries(new FormData(form))); } catch (problem) { error.textContent = problem.message; }
  });

  document.addEventListener('input', (event) => {
    const name = event.target.dataset.filter;
    if (!name) return;
    filters[name] = event.target.value;
    filters.shown = 40;
    if ($('rows')) $('rows').innerHTML = productRows(); // Leaves the search box alone, so typing keeps focus.
    else { draw(); $(event.target.id)?.focus(); }
  });

  document.addEventListener('change', async (event) => {
    const rule = event.target.dataset.setting;
    if (rule) {
      const value = Number(event.target.value);
      const top = { cover: 365, safety: 90, fees: 90, dollar: 1000 }[rule];
      if (event.target.value === '' || !(value >= 0 && value <= top)) { $('s-error').textContent = `Enter a number from 0 to ${top}.`; return; }
      store.app.settings = { ...store.app.settings, [rule]: value };
      save(); draw();
    }
    if (event.target.id === 'outage') amazon.outage = event.target.checked;
    if (event.target.id === 'csv-file' && event.target.files[0]) $('csv-in').value = await event.target.files[0].text();
  });

  // One tooltip for the shelf map and the chart.
  document.addEventListener('pointermove', (event) => {
    const target = event.target.closest?.('[data-tip]');
    const tip = $('tip');
    tip.style.display = target && event.pointerType !== 'touch' ? 'block' : 'none';
    if (!target) return;
    tip.textContent = target.dataset.tip;
    tip.style.left = `${Math.max(8, Math.min(event.clientX + 14, innerWidth - tip.offsetWidth - 8))}px`;
    tip.style.top = `${event.clientY > 60 ? event.clientY - 44 : event.clientY + 20}px`;
  });

  $('simulate').addEventListener('click', () => {
    const placed = amazon.placeOrders(5);
    save();
    draw();
    toast(placed.length ? `${plural(placed.length, 'new order')} on the mock Amazon. Press Sync now to import.` : 'Nothing is left to sell. Receive stock and send it to Amazon.');
  });
  $('sync').addEventListener('click', () => withAmazon(async () => {
    const r = await AmazonSync.sync(store.app, client);
    return `Synced. ${plural(r.orders, 'new order')}, ${plural(r.changed, 'product')} changed.`;
  }));

  // ---- Screens ---------------------------------------------------------

  const views = { overview, advice, products, moves, amazon: amazonView };
  function draw() {
    const name = views[location.hash.slice(1)] ? location.hash.slice(1) : 'overview';
    $('main').innerHTML = views[name]();
    document.querySelectorAll('nav a').forEach((a) => (a.hash === `#${name}` ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
    $('tip').style.display = 'none';
    lockButtons();
  }
  window.addEventListener('hashchange', () => { draw(); scrollTo(0, 0); });

  connect();
  draw();
}
