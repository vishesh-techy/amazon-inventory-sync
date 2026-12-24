/*
 * amazon-client.js
 * Talks to the Amazon API and keeps our stock in step with it.
 *
 * AmazonClient knows about tokens, pages and retries, and nothing about stock.
 * `send` is the only link to the outside: here it calls the mock. To use the
 * real API you would replace `send` with calls to a small server of your own.
 */
(function (root) {
  'use strict';

  const { Inventory } = root;
  const MAX_TRIES = 6;
  const HOUR = 60 * 60 * 1000;

  class AmazonClient {
    constructor({ send, seller, marketplace, onCall = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
      Object.assign(this, { send, seller, marketplace, onCall, sleep });
      this.accessToken = null;
      this.expires = 0;
      this.retries = 0;
    }

    /** Swap the long-lived refresh token for a one-hour access token. */
    async token() {
      if (this.accessToken && Date.now() < this.expires - 60000) return this.accessToken;
      const body = { grant_type: 'refresh_token', refresh_token: 'demo-refresh-token', client_id: 'demo-client', client_secret: 'demo-secret' };
      const response = await this.attempt({ method: 'POST', path: '/auth/o2/token', body });
      this.accessToken = response.access_token;
      this.expires = Date.now() + response.expires_in * 1000;
      return this.accessToken;
    }

    async call(method, path, query = {}, body) {
      const headers = { 'x-amz-access-token': await this.token() };
      return this.attempt({ method, path, query, headers, body });
    }

    /** Send a request. If Amazon says "slow down" or "busy", wait and retry. */
    async attempt(request) {
      for (let tries = 1; ; tries += 1) {
        const started = Date.now();
        const response = await this.send(request);
        this.onCall({ t: started, ms: Date.now() - started, request, response });
        if (response.status < 300) return response.body;

        const canRetry = response.status === 429 || response.status === 503;
        if (!canRetry || tries >= MAX_TRIES) {
          const message = response.body?.errors?.[0]?.message || response.body?.error_description || 'Unknown error';
          throw new Error(`Amazon answered ${response.status}: ${message}`);
        }
        this.retries += 1;
        await this.sleep(Math.min(200 * 2 ** (tries - 1), 1600)); // 200, 400, 800, 1600 ms
      }
    }

    /** Keep asking for pages until there is no next token. */
    async allPages(path, query, tokenName, getRows, getToken) {
      const rows = [];
      let next;
      do {
        const body = await this.call('GET', path, next ? { ...query, [tokenName]: next } : query);
        rows.push(...getRows(body));
        next = getToken(body);
      } while (next);
      return rows;
    }

    fbaInventory() {
      return this.allPages(
        '/fba/inventory/v1/summaries',
        { details: true, granularityType: 'Marketplace', granularityId: this.marketplace, marketplaceIds: this.marketplace },
        'nextToken', (b) => b.payload.inventorySummaries, (b) => b.pagination?.nextToken,
      );
    }

    listings() {
      return this.allPages(
        `/listings/2021-08-01/items/${this.seller}`,
        { marketplaceIds: this.marketplace, includedData: 'summaries,fulfillmentAvailability', pageSize: 20 },
        'pageToken', (b) => b.items, (b) => b.pagination?.nextToken,
      );
    }

    orders(createdAfter) {
      return this.allPages(
        '/orders/2026-01-01/orders',
        { marketplaceIds: this.marketplace, createdAfter: new Date(createdAfter).toISOString(), includedData: 'FULFILLMENT' },
        'paginationToken', (b) => b.orders, (b) => b.pagination?.nextToken,
      );
    }

    /** How long each FBA unit has been stored. Amazon only gives this as a report. */
    async stockAge() {
      const base = '/reports/2021-06-30';
      const { reportId } = await this.call('POST', `${base}/reports`, {}, { reportType: 'GET_FBA_INVENTORY_PLANNING_DATA', marketplaceIds: [this.marketplace] });
      let report;
      for (let tries = 0; tries < 10; tries += 1) {
        report = await this.call('GET', `${base}/reports/${reportId}`);
        if (report.processingStatus !== 'IN_PROGRESS' && report.processingStatus !== 'IN_QUEUE') break;
        await this.sleep(400);
      }
      if (report.processingStatus !== 'DONE') throw new Error(`The stock age report ended as ${report.processingStatus}.`);
      const { url } = await this.call('GET', `${base}/documents/${report.reportDocumentId}`);
      const text = await this.attempt({ method: 'GET', path: url });
      const [head, ...rows] = text.split('\n').map((line) => line.split('\t'));
      return rows.map((cells) => Object.fromEntries(head.map((name, n) => [name, cells[n]])));
    }

    setPrice(sku, price) {
      return this.call('PATCH', `/listings/2021-08-01/items/${this.seller}/${encodeURIComponent(sku)}`, { marketplaceIds: this.marketplace }, {
        productType: 'PRODUCT',
        patches: [{ op: 'replace', path: '/attributes/purchasable_offer', value: [{ currency: 'INR', our_price: [{ schedule: [{ value_with_tax: price }] }] }] }],
      });
    }

    setQuantity(sku, quantity) {
      return this.call('PATCH', `/listings/2021-08-01/items/${this.seller}/${encodeURIComponent(sku)}`, { marketplaceIds: this.marketplace }, {
        productType: 'PRODUCT',
        patches: [{ op: 'replace', path: '/attributes/fulfillment_availability', value: [{ fulfillment_channel_code: 'DEFAULT', quantity }] }],
      });
    }
  }

  /**
   * Pull stock, listings and new orders from Amazon into our database.
   * Everything is downloaded first and applied after, so a failure half way
   * through leaves our stock untouched.
   */
  async function sync(db, client) {
    const started = Date.now();
    client.retries = 0;
    try {
      // Ask for one extra hour in case an order arrived during the last sync.
      // Orders we already have are skipped below, so overlap is safe.
      const orders = await client.orders(db.lastSync - HOUR);
      const listings = await client.listings();
      const summaries = await client.fbaInventory();
      const stockAge = await client.stockAge();

      const known = new Set(db.sales.map((s) => `${s.id}|${s.sku}`));
      const products = new Map(db.products.map((p) => [p.sku, p]));
      const changed = new Set();
      const set = (product, field, value) => {
        if (product[field] !== value) { product[field] = value; changed.add(product.sku); }
      };

      for (const item of listings) {
        const { asin } = item.summaries[0];
        const own = item.fulfillmentAvailability.find((f) => f.fulfillmentChannelCode === 'DEFAULT');
        const product = products.get(item.sku);
        if (!product) continue; // In this demo every Amazon listing is already in the catalogue.
        set(product, 'listed', true);
        set(product, 'asin', asin);
        set(product, 'channel', own ? 'FBM' : 'FBA');
        set(product, 'amazonQty', own ? own.quantity : null);
      }
      for (const row of summaries) {
        const product = products.get(row.sellerSku);
        if (!product) continue;
        set(product, 'fba', row.inventoryDetails.fulfillableQuantity);
        set(product, 'inbound', row.inventoryDetails.inboundShippedQuantity);
      }

      for (const row of stockAge) {
        const product = products.get(row.sku);
        if (!product) continue;
        product.volume = Number(row['item-volume']);
        product.ages = {};
        for (const { key } of root.Advisor.AGE_BANDS) {
          const units = Number(row[`units-aged-${key}-days`]);
          if (units) product.ages[key] = units;
        }
      }

      let count = 0;
      for (const order of orders) {
        if (order.fulfillment.fulfillmentStatus === 'CANCELLED') continue;
        let fresh = false;
        for (const item of order.orderItems) {
          const sku = item.product.sellerSku;
          const key = `${order.orderId}|${sku}`;
          if (known.has(key) || !products.has(sku)) continue;
          known.add(key);
          fresh = true;
          const t = Date.parse(order.createdTime);
          const own = order.fulfillment.fulfilledBy === 'MERCHANT';
          db.sales.push({ id: order.orderId, sku, qty: item.quantityOrdered, t, channel: own ? 'FBM' : 'FBA' });
          // FBA stock was already lowered by Amazon. Only our own shelf changes here.
          if (own) Inventory.addMove(db, { sku, type: 'order', qty: item.quantityOrdered, note: `Amazon order ${order.orderId}` });
          changed.add(sku);
        }
        if (fresh) count += 1;
      }

      db.lastSync = started;
      return record(db, { t: started, ok: true, orders: count, changed: changed.size, retries: client.retries, message: 'Sync finished' });
    } catch (error) {
      record(db, { t: started, ok: false, orders: 0, changed: 0, retries: client.retries, message: error.message });
      throw error;
    }
  }

  function record(db, entry) {
    db.syncs.unshift(entry);
    db.syncs.length = Math.min(db.syncs.length, 20);
    return entry;
  }

  /**
   * Send warehouse quantities to Amazon. It syncs first: if an order came in
   * that we had not seen, sending the old number would sell stock twice.
   */
  async function pushQuantities(db, client, skus) {
    await sync(db, client);
    const wanted = skus ? new Set(skus) : null;
    let sent = 0;
    for (const product of Inventory.mismatches(db)) {
      if (wanted && !wanted.has(product.sku)) continue;
      const quantity = Math.max(0, product.warehouse);
      await client.setQuantity(product.sku, quantity);
      product.amazonQty = quantity;
      sent += 1;
    }
    return sent;
  }

  root.AmazonClient = AmazonClient;
  root.AmazonSync = { sync, pushQuantities };
})(globalThis);
