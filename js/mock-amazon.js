/*
 * mock-amazon.js
 * A pretend Amazon Selling Partner API (SP-API) that runs inside the browser.
 *
 * It copies the paths and the main field names of the real API, plus the three
 * things that make real integrations hard: access tokens that expire, results
 * split into pages, and rate limits that answer 429. It is much smaller than
 * the real thing and it never contacts Amazon.
 *
 *   POST  /auth/o2/token
 *   GET   /fba/inventory/v1/summaries
 *   GET   /listings/2021-08-01/items/{sellerId}
 *   PATCH /listings/2021-08-01/items/{sellerId}/{sku}
 *   GET   /orders/2026-01-01/orders
 *   POST  /reports/2021-06-30/reports            ask for the FBA stock age report
 *   GET   /reports/2021-06-30/reports/{id}       is it ready yet?
 *   GET   /reports/2021-06-30/documents/{id}     where to download it
 */
(function (root) {
  'use strict';

  const SELLER = 'DEMOSELLER';
  const MARKETPLACE = 'A21TJRUUN4KGV'; // India
  const PAGE = { fba: 6, listings: 20, orders: 20 };
  // Requests allowed at once, and how many come back each second.
  const LIMITS = {
    fba: { burst: 2, perSecond: 2 },
    listings: { burst: 5, perSecond: 5 },
    patch: { burst: 5, perSecond: 5 },
    orders: { burst: 3, perSecond: 1 },
    reports: { burst: 10, perSecond: 2 },
  };

  class MockAmazon {
    /** `data` is { listings, orders }. `clock` can be replaced in tests. */
    constructor(data, { clock = Date.now, random = Math.random } = {}) {
      this.data = data;
      this.clock = clock;
      this.random = random;
      this.outage = false;
      this.tokens = {};
      this.buckets = {};
      this.polls = {};
    }

    /** One request in, one response out: { status, body }. */
    handle({ method, path, query = {}, headers = {}, body }) {
      if (this.outage) return this.fail(503, 'ServiceUnavailable', 'The service is temporarily unavailable.');
      if (method === 'POST' && path === '/auth/o2/token') return this.token(body);

      // The real download link is a signed address on another host, with no token.
      if (method === 'GET' && path.startsWith('/demo-download/')) return { status: 200, body: this.planningReport() };

      const expires = this.tokens[headers['x-amz-access-token']];
      if (!expires || expires < this.clock()) {
        return this.fail(403, 'Unauthorized', 'The access token is missing, wrong or expired.');
      }
      const oneListing = path.match(/^\/listings\/2021-08-01\/items\/([^/]+)\/(.+)$/);
      if (method === 'GET' && path === '/fba/inventory/v1/summaries') return this.limited('fba', () => this.inventory(query));
      if (method === 'GET' && path === `/listings/2021-08-01/items/${SELLER}`) return this.limited('listings', () => this.listings(query));
      if (method === 'PATCH' && oneListing) return this.limited('patch', () => this.patch(decodeURIComponent(oneListing[2]), body));
      if (method === 'GET' && path === '/orders/2026-01-01/orders') return this.limited('orders', () => this.orders(query));
      if (path.startsWith('/reports/2021-06-30/')) return this.limited('reports', () => this.reports(method, path, body));
      return this.fail(404, 'NotFound', `No operation at ${method} ${path}.`);
    }

    fail(status, code, message) {
      return { status, body: { errors: [{ code, message, details: '' }] } };
    }

    /** Token bucket: each call takes one token, and tokens refill over time. */
    limited(name, work) {
      const { burst, perSecond } = LIMITS[name];
      const now = this.clock();
      const bucket = this.buckets[name] || { left: burst, t: now };
      const left = Math.min(burst, bucket.left + ((now - bucket.t) / 1000) * perSecond);
      this.buckets[name] = { left: left >= 1 ? left - 1 : left, t: now };
      if (left < 1) return this.fail(429, 'QuotaExceeded', 'You exceeded your quota for the requested resource.');
      return work();
    }

    page(rows, token, size) {
      const start = token ? Number(token.replace('page-', '')) : 0;
      const next = start + size < rows.length ? `page-${start + size}` : undefined;
      return { rows: rows.slice(start, start + size), next };
    }

    token(body = {}) {
      if (body.grant_type !== 'refresh_token' || body.refresh_token !== 'demo-refresh-token') {
        return { status: 400, body: { error: 'invalid_grant', error_description: 'The refresh token is not valid.' } };
      }
      const token = `demo-access-${this.clock()}`;
      this.tokens = { [token]: this.clock() + 3600 * 1000 };
      return { status: 200, body: { access_token: token, token_type: 'bearer', expires_in: 3600 } };
    }

    inventory(query) {
      const rows = this.data.listings.filter((l) => l.channel === 'FBA');
      const { rows: part, next } = this.page(rows, query.nextToken, PAGE.fba);
      return {
        status: 200,
        body: {
          payload: {
            granularity: { granularityType: 'Marketplace', granularityId: MARKETPLACE },
            inventorySummaries: part.map((l) => ({
              asin: l.asin, sellerSku: l.sku, condition: 'NewItem', productName: l.title,
              totalQuantity: l.qty + l.inbound,
              inventoryDetails: { fulfillableQuantity: l.qty, inboundShippedQuantity: l.inbound },
            })),
          },
          pagination: next ? { nextToken: next } : {},
        },
      };
    }

    listings(query) {
      const { rows, next } = this.page(this.data.listings, query.pageToken, PAGE.listings);
      return {
        status: 200,
        body: {
          numberOfResults: this.data.listings.length,
          pagination: next ? { nextToken: next } : {},
          items: rows.map((l) => ({
            sku: l.sku,
            summaries: [{ marketplaceId: MARKETPLACE, asin: l.asin, itemName: l.title, status: ['BUYABLE', 'DISCOVERABLE'] }],
            fulfillmentAvailability: l.channel === 'FBM'
              ? [{ fulfillmentChannelCode: 'DEFAULT', quantity: l.qty }]
              : [{ fulfillmentChannelCode: 'AMAZON_IN' }],
          })),
        },
      };
    }

    patch(sku, body) {
      const listing = this.data.listings.find((l) => l.sku === sku);
      if (!listing) return this.fail(404, 'NotFound', `SKU ${sku} was not found.`);
      const offer = body?.patches?.find((p) => p.path === '/attributes/purchasable_offer');
      if (offer) {
        const price = offer.value?.[0]?.our_price?.[0]?.schedule?.[0]?.value_with_tax;
        if (!(price > 0)) return this.fail(400, 'InvalidInput', 'Send a price above 0.');
        listing.price = price;
        return { status: 200, body: { sku, status: 'ACCEPTED', submissionId: `demo-${this.clock()}`, issues: [] } };
      }
      const change = body?.patches?.find((p) => p.path === '/attributes/fulfillment_availability');
      const quantity = change?.value?.[0]?.quantity;
      if (listing.channel !== 'FBM' || !Number.isInteger(quantity) || quantity < 0) {
        return this.fail(400, 'InvalidInput', 'Send a whole quantity, 0 or more, for a seller-fulfilled SKU.');
      }
      listing.qty = quantity;
      return { status: 200, body: { sku, status: 'ACCEPTED', submissionId: `demo-${this.clock()}`, issues: [] } };
    }

    orders(query) {
      const since = Date.parse(query.createdAfter);
      if (Number.isNaN(since)) return this.fail(400, 'InvalidInput', 'createdAfter must be an ISO 8601 date.');
      const rows = this.data.orders.filter((o) => Date.parse(o.createdTime) >= since);
      const { rows: part, next } = this.page(rows, query.paginationToken, PAGE.orders);
      return { status: 200, body: { orders: part, pagination: next ? { nextToken: next } : {} } };
    }

    /** Reports are slow on purpose: ask, check again until DONE, then download. */
    reports(method, path, body) {
      const [kind, id] = path.replace('/reports/2021-06-30/', '').split('/');
      if (method === 'POST' && kind === 'reports') {
        if (body?.reportType !== 'GET_FBA_INVENTORY_PLANNING_DATA') return this.fail(400, 'InvalidInput', 'This demo has one report type.');
        const reportId = `demo-${this.clock()}`;
        this.polls[reportId] = 0;
        return { status: 202, body: { reportId } };
      }
      if (kind === 'reports' && id in this.polls) {
        this.polls[id] += 1;
        return this.polls[id] < 2
          ? { status: 200, body: { reportId: id, processingStatus: 'IN_PROGRESS' } }
          : { status: 200, body: { reportId: id, processingStatus: 'DONE', reportDocumentId: `doc-${id}` } };
      }
      if (kind === 'documents' && id) return { status: 200, body: { reportDocumentId: id, url: `/demo-download/${id}` } };
      return this.fail(404, 'NotFound', 'No such report.');
    }

    /** Tab-separated text, like the real report, with far fewer columns. */
    planningReport() {
      const bands = root.Advisor.AGE_BANDS.map((b) => b.key);
      const rows = this.data.listings.filter((l) => l.channel === 'FBA').map((l) => {
        const ages = root.DemoData.ageBands(l.batches, this.clock());
        return [l.sku, l.qty, l.volume, ...bands.map((b) => ages[b] || 0)].join('\t');
      });
      return [['sku', 'available', 'item-volume', ...bands.map((b) => `units-aged-${b}-days`)].join('\t'), ...rows].join('\n');
    }

    // ---- Demo helpers. The real API has nothing like these. -------------

    /** Pretend customers buy things. Stock drops at "Amazon" straight away. */
    placeOrders(count) {
      const placed = [];
      for (let n = 0; n < count; n += 1) {
        const available = this.data.listings.filter((l) => l.qty > 0);
        if (!available.length) break;
        const listing = available[Math.floor(this.random() * available.length)];
        const quantity = Math.min(listing.qty, 1 + Math.floor(this.random() * 3));
        listing.qty -= quantity;
        this.takeOldest(listing, quantity);
        const order = {
          orderId: root.DemoData.orderId(this.random),
          createdTime: new Date(this.clock()).toISOString(),
          salesChannel: { channelName: 'AMAZON', marketplaceId: MARKETPLACE },
          fulfillment: { fulfilledBy: listing.channel === 'FBA' ? 'AMAZON' : 'MERCHANT', fulfillmentStatus: 'UNSHIPPED' },
          orderItems: [{
            orderItemId: String(Math.floor(this.random() * 1e14)).padStart(14, '0'),
            quantityOrdered: quantity,
            product: { asin: listing.asin, sellerSku: listing.sku, title: listing.title },
          }],
        };
        this.data.orders.push(order);
        placed.push(order);
      }
      return placed;
    }

    /** Units arrive at a pretend fulfilment centre, with no delivery time. */
    receiveFba(sku, quantity) {
      const listing = this.data.listings.find((l) => l.sku === sku && l.channel === 'FBA');
      if (!listing) throw new Error(`${sku} is not an FBA listing on Amazon.`);
      listing.qty += quantity;
      listing.batches.push({ t: this.clock(), qty: quantity });
    }

    /** Units taken out of FBA, oldest first. The real API uses a removal order. */
    removeFba(sku, quantity) {
      const listing = this.data.listings.find((l) => l.sku === sku && l.channel === 'FBA');
      if (!listing || quantity > listing.qty) throw new Error('FBA does not hold that many units.');
      listing.qty -= quantity;
      this.takeOldest(listing, quantity);
    }

    takeOldest(listing, quantity) {
      while (quantity > 0 && listing.batches.length) {
        const oldest = listing.batches[0];
        const taken = Math.min(oldest.qty, quantity);
        oldest.qty -= taken;
        quantity -= taken;
        if (!oldest.qty) listing.batches.shift();
      }
    }
  }

  root.MockAmazon = MockAmazon;
  root.MockAmazon.SELLER = SELLER;
  root.MockAmazon.MARKETPLACE = MARKETPLACE;
})(globalThis);
