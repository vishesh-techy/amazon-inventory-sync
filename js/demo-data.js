/*
 * demo-data.js
 * Builds the made-up catalogue, 90 days of sales and the stock history.
 * The random generator is seeded, so every reset gives the same shop.
 */
(function (root) {
  'use strict';

  const DAY = 24 * 60 * 60 * 1000;
  const HOUR = 60 * 60 * 1000;

  // name | cost in rupees | selling price | average units sold per day
  const CATALOGUE = {
    Kitchen: [
      'Steel water bottle 1 L|210|449|1.6', 'Bamboo chopping board|180|399|0.7',
      'Glass spice jars, set of 12|260|599|0.9', 'Silicone spatula set|120|299|1.1',
      'Cast iron tawa 26 cm|480|949|0.5', 'Airtight snack box, 3 pack|150|349|1.3',
      'Hand coffee grinder|540|1099|0.4', 'Digital kitchen scale|320|699|0.8',
      'Tea infuser mug|140|329|0.6', 'Vegetable chopper 500 ml|160|379|1.4',
    ],
    'Home and storage': [
      'Under-bed storage bag, 2 pack|230|499|0.8', 'Cotton cushion covers, set of 5|280|649|0.7',
      'Foldable laundry basket|190|429|0.6', 'Over-door hanger, 6 hooks|110|279|0.9',
      'LED night light, 2 pack|130|319|1.2', 'Microfibre cloths, 10 pack|140|299|1.5',
      'Bathroom corner shelf|210|479|0.5', 'Blackout curtain 7 ft|390|849|0.4',
      'Drawer organiser, 8 pieces|170|389|0.8', 'Jute doormat 40 x 60 cm|150|349|0.6',
    ],
    'Desk and mobile': [
      'Aluminium phone stand|160|399|1.4', 'USB-C cable 2 m, braided|90|249|1.8',
      'Laptop riser, foldable|420|899|0.7', 'Wireless mouse, silent click|240|549|0.9',
      'Cable clips, 20 pack|50|149|1.0', 'Desk mat 80 x 30 cm|220|499|0.8',
      'Webcam privacy cover, 3 pack|35|129|0.6', 'Screen cleaning kit|80|199|0.7',
      'A5 dotted notebook|95|229|1.1', 'Gel pens, 12 pack|110|249|1.2',
    ],
    'Fitness and travel': [
      'Yoga mat 6 mm|330|749|0.9', 'Resistance bands, set of 5|190|449|1.1',
      'Skipping rope with counter|130|329|0.7', 'Packing cubes, set of 6|360|799|0.8',
      'Neck pillow, memory foam|290|649|0.5', 'Luggage scale 50 kg|210|479|0.4',
      'Quick-dry towel|170|399|0.6', 'Shaker bottle 700 ml|120|289|1.0',
      'Foam roller 33 cm|340|749|0.4', 'Passport holder|100|259|0.5',
    ],
    'Garden and pets': [
      'Fabric grow bags, 5 pack|180|399|0.8', 'Mini garden tool set|230|499|0.5',
      'Spray bottle 1 L|70|179|0.9', 'Solar path lights, 4 pack|380|849|0.6',
      'Coir plant pots, 10 pack|140|319|0.5', 'Pet grooming glove|90|229|0.8',
      'Steel pet bowl|130|299|0.7', 'Retractable dog lead 5 m|260|579|0.4',
      'Bird feeder, hanging|150|349|0.3', 'Garden kneeling pad|120|279|0.3',
    ],
  };
  const PREFIX = { Kitchen: 'KIT', 'Home and storage': 'HOM', 'Desk and mobile': 'DSK', 'Fitness and travel': 'FIT', 'Garden and pets': 'GDN' };
  const SUPPLIERS = ['Kaveri Traders', 'Northline Supply', 'Banyan Wholesale', 'Sagar Imports'];

  // Positions in the catalogue that get a story, so every alert has examples.
  const OUT = new Set([9, 21, 33]);
  const LOW = new Set([0, 5, 14, 23, 31, 40, 43]);
  const SLOW = new Set([6, 17, 38, 48]);
  const RISING = new Set([2, 15, 28]); // Sales doubled in the last 30 days.
  const FALLING = new Set([1, 25]); // Sales dropped by 70%.
  // How old the FBA stock is: [days at FBA, share of the units].
  const AGED = {
    6: [[410, 0.3], [290, 0.4], [150, 0.3]],
    12: [[215, 0.3], [130, 0.4], [40, 0.3]],
    27: [[190, 0.4], [120, 0.4], [30, 0.2]],
    45: [[255, 0.3], [160, 0.4], [70, 0.3]],
    48: [[480, 0.4], [330, 0.4], [200, 0.2]],
  };

  /** Small seeded random generator (mulberry32). Returns numbers from 0 to 1. */
  function seeded(seed) {
    return function () {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** How many units sell in one day when the average is `mean`. */
  function poisson(mean, random) {
    const limit = Math.exp(-mean);
    let count = 0;
    let p = random();
    while (p > limit) { count += 1; p *= random(); }
    return count;
  }

  /** Units in each of Amazon's age bands, oldest stock included. */
  function ageBands(batches, now) {
    const ages = {};
    for (const { t, qty } of batches) {
      const key = root.Advisor.bandFor(Math.floor((now - t) / DAY));
      ages[key] = (ages[key] || 0) + qty;
    }
    return ages;
  }

  function orderId(random) {
    const digits = (n) => String(Math.floor(random() * 10 ** n)).padStart(n, '0');
    return `${digits(3)}-${digits(7)}-${digits(7)}`;
  }

  /**
   * Returns { app, amazon }.
   * `app` is this program's own database. `amazon` is what the mock API knows.
   * They are separate on purpose: only a sync moves data between them.
   */
  function create(now = Date.now()) {
    const random = seeded(2026);
    const lastSync = now - 3 * HOUR;
    const products = [];
    const sales = [];
    const moves = [];
    const listings = [];
    let i = 0;

    for (const [category, items] of Object.entries(CATALOGUE)) {
      const rack = String.fromCharCode(65 + Math.floor(i / 10));
      for (const line of items) {
        const [title, cost, price, rateText] = line.split('|');
        const slow = SLOW.has(i);
        const rate = slow ? 0.03 : Number(rateText);
        const sku = `${PREFIX[category]}-${String((i % 10) + 1).padStart(3, '0')}`;
        const channel = i % 3 === 0 ? 'FBA' : 'FBM';
        const lead = 7 + (i % 4) * 3;
        const reorder = Math.ceil(rate * lead * 1.3) + 3;

        let target = Math.round(reorder * (1.6 + random() * 2.2));
        if (slow) target = 45 + Math.floor(random() * 50);
        if (LOW.has(i)) target = Math.max(1, Math.round(reorder * (0.2 + random() * 0.6)));
        if (OUT.has(i)) target = 0;
        if (RISING.has(i)) target = Math.round(rate * 30); // Fine at the old pace, short at the new one.
        if (AGED[i] && !slow) target = Math.round(rate * 150);

        // Sales, day by day, split into three 30-day blocks.
        const sold = [0, 0, 0];
        for (let day = 90; day >= 1; day -= 1) {
          const change = day > 30 ? 1 : RISING.has(i) ? 2 : FALLING.has(i) ? 0.3 : 1;
          const units = poisson(rate * change, random);
          if (!units) continue;
          const t = Math.min(now - day * DAY + Math.floor(random() * 20 * HOUR), lastSync - 60000);
          const id = orderId(random);
          sales.push({ id, sku, qty: units, t, channel });
          if (channel === 'FBM') moves.push({ sku, t, type: 'order', qty: -units, note: `Amazon order ${id}` });
          // Purchases land exactly 60 and 30 days ago, so split on time.
          sold[t < now - 60 * DAY ? 0 : t < now - 30 * DAY ? 1 : 2] += units;
        }

        const add = (daysAgo, type, qty, note) => {
          if (qty) moves.push({ sku, t: now - daysAgo * DAY, type, qty, note });
        };
        const supplier = SUPPLIERS[i % SUPPLIERS.length];
        let warehouse = target;
        if (channel === 'FBM') {
          const buffer = Math.min(target, 4);
          const damaged = i % 7 === 1 ? 2 : 0;
          add(91, 'opening', sold[0] + buffer, 'Opening stock');
          add(60, 'purchase', sold[1], `Delivery from ${supplier}`);
          add(30, 'purchase', sold[2] + target - buffer + damaged, `Delivery from ${supplier}`);
          add(0.3, 'damage', -damaged, 'Box crushed in storage');
        } else {
          // FBA goods sit at Amazon. Some have spare units on our own shelf.
          warehouse = LOW.has(i) || OUT.has(i) ? 0 : Math.round(target * 0.4);
          add(91, 'opening', warehouse, 'Opening stock');
        }

        // Three listings are deliberately out of step with the shelf.
        const drift = { 7: 5, 19: -4, 28: 6 }[i] || 0;
        const listing = {
          sku, asin: `B0DEMO${String(1001 + i)}`, title, channel,
          qty: channel === 'FBA' ? target : Math.max(0, target + drift),
          inbound: channel === 'FBA' && LOW.has(i) ? 10 : 0,
          price: Number(price),
          volume: Math.round((0.03 + cost / 1200) * 100) / 100, // Cubic feet, made up.
          batches: [],
        };
        if (channel === 'FBA' && target) {
          let left = target;
          const parts = AGED[i] || [[45, 0.5], [15, 0.5]];
          parts.forEach(([days, share], n) => {
            const qty = n === parts.length - 1 ? left : Math.min(left, Math.round(target * share));
            left -= qty;
            if (qty) listing.batches.push({ t: now - days * DAY, qty });
          });
        }
        listings.push(listing);
        products.push({
          sku, asin: listing.asin, title, category, supplier, channel,
          location: `${rack}-${String((i % 10) + 1).padStart(2, '0')}`,
          cost: Number(cost), price: Number(price), reorder, lead,
          warehouse,
          fba: channel === 'FBA' ? target : 0,
          inbound: listing.inbound,
          volume: listing.volume,
          ages: ageBands(listing.batches, now),
          amazonQty: channel === 'FBM' ? listing.qty : null,
          listed: true, archived: false, created: now - 500 * DAY,
        });
        i += 1;
      }
    }

    // Running balance after each move.
    moves.sort((a, b) => a.t - b.t);
    const balance = {};
    moves.forEach((move, index) => {
      move.id = index + 1;
      balance[move.sku] = (balance[move.sku] || 0) + move.qty;
      move.balance = balance[move.sku];
    });

    return {
      app: {
        products, sales, moves, lastSync,
        syncs: [{ t: lastSync, ok: true, orders: 4, changed: 9, retries: 1, message: 'Sync finished' }],
      },
      amazon: { listings, orders: [] },
    };
  }

  root.DemoData = { ageBands, create, seeded, orderId };
})(globalThis);
