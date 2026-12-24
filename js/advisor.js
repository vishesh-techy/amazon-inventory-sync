/*
 * advisor.js
 * Turns stock, sales speed and stock age into things to do:
 * reorder, send to FBA, discount, or take out of FBA.
 *
 * The advice is a set of plain rules, not a forecast. Each one returns the
 * reason next to the action so a person can disagree with it.
 */
(function (root) {
  'use strict';

  // Amazon's aged inventory surcharge for the US store, from 16 January 2026.
  // Dollars per cubic foot per month. From 366 days a minimum per unit applies.
  // Fees differ by country, so replace this table before using real stock.
  const AGE_BANDS = [
    { key: '0-90', label: '0 to 90 days', rate: 0 },
    { key: '91-180', label: '91 to 180 days', rate: 0 },
    { key: '181-210', label: '181 to 210 days', rate: 0.5 },
    { key: '211-240', label: '211 to 240 days', rate: 1 },
    { key: '241-270', label: '241 to 270 days', rate: 1.5 },
    { key: '271-300', label: '271 to 300 days', rate: 5.45 },
    { key: '301-330', label: '301 to 330 days', rate: 5.7 },
    { key: '331-365', label: '331 to 365 days', rate: 5.9 },
    { key: '366-455', label: '366 to 455 days', rate: 6.9, perUnit: 0.3 },
    { key: '456+', label: '456 days or more', rate: 7.9, perUnit: 0.35 },
  ];
  const FBA_COVER = 28; // Keep at least this many days of sales at FBA.

  const bandFor = (days) => AGE_BANDS.find((b) => days <= (Number(b.key.split('-')[1]) || Infinity)).key;
  const units = (ages, from) => AGE_BANDS.reduce((sum, b) => sum + (parseInt(b.key, 10) >= from ? ages?.[b.key] || 0 : 0), 0);

  /** This month's ageing surcharge for one product, in rupees. */
  function agedFee(product, settings) {
    return AGE_BANDS.reduce((sum, band) => {
      const each = Math.max(product.volume * band.rate, band.perUnit || 0);
      return sum + (product.ages?.[band.key] || 0) * each * settings.dollar;
    }, 0);
  }

  /** The biggest discount, in steps of 5%, that still covers cost and Amazon's fees. */
  function maxDiscount(product, settings) {
    const breakEven = product.cost / (1 - settings.fees / 100);
    if (!product.price || breakEven >= product.price) return 0;
    return Math.floor(((1 - breakEven / product.price) * 100 + 1e-9) / 5) * 5;
  }

  /** `p` comes from Inventory.list(), so it already has its speed and status. */
  function advise(p, settings) {
    const actions = [];
    const aged = units(p.ages, 181);
    const old = units(p.ages, 271);
    const fee = agedFee(p, settings);
    // Oldest units sell first. What is over 90 days old now and still unsold
    // in 90 days will be past the 181-day line by then.
    const heading = Math.max(0, Math.round(units(p.ages, 91) - p.perDay * 90) - aged);

    if (p.status === 'out' || p.status === 'low') {
      // Days with nothing to sell, counting units already on their way to FBA.
      const gap = p.perDay ? Math.max(0, p.lead - (p.total + p.inbound) / p.perDay) : 0;
      const why = p.trend === 'up' ? 'Sales are speeding up. ' : p.trend === 'down' ? 'Sales are slowing, so order less. ' : '';
      actions.push({
        type: 'reorder', qty: p.suggest, lost: gap * p.perDay * p.price,
        reason: why + (p.status === 'out' ? `Out of stock, delivery takes ${p.lead} days.`
          : gap > 0 ? `Runs out about ${Math.ceil(gap)} ${Math.ceil(gap) === 1 ? 'day' : 'days'} before a delivery could arrive.`
            : `Delivery takes ${p.lead} days, so order now.`),
      });
    }

    const need = Math.ceil(p.perDay * settings.cover) - p.fba - p.inbound;
    if (p.channel === 'FBA' && p.listed && p.warehouse > 0 && need > 0 && p.fba + p.inbound < p.perDay * FBA_COVER) {
      actions.push({ type: 'send', qty: Math.min(p.warehouse, need), reason: `Only ${Math.floor((p.fba + p.inbound) / p.perDay)} days of stock at FBA, and ${p.warehouse} on your own shelf.` });
    }

    const slow = p.status === 'slow';
    // What to clear: old units, or anything beyond 90 days of sales if slow.
    const target = Math.max(aged + heading, slow ? Math.ceil(p.total - p.perDay * 90) : 0);
    // If it will clear within 60 days anyway, a discount only gives money away.
    const clearsItself = target <= p.perDay * 60;
    if (p.total > 0 && !actions.length && target > 0 && !clearsItself) {
      const limit = maxDiscount(p, settings);
      const wanted = old || (slow && !p.sold30) ? 30 : aged || slow ? 20 : 10;
      const parts = [];
      if (aged) parts.push(`${aged} units are past 180 days at FBA.`);
      if (heading) parts.push(`${heading} more will pass 180 days within 90 days.`);
      if (slow) parts.push(p.daysLeft === null ? 'Nothing sold in 30 days.' : `${p.daysLeft} days of stock at this pace.`);
      const hopeless = old > 0 && (p.daysLeft === null || p.daysLeft > 365);
      if (hopeless) parts.push('It will not sell through within a year, so take the oldest units out of FBA.');
      actions.push({
        type: hopeless ? 'remove' : 'discount', qty: hopeless ? old : target, fee,
        percent: Math.min(wanted, limit), reason: parts.join(' '),
        needPerDay: target / 60, // To clear those units in 60 days.
      });
    }
    return { ...p, aged, heading, fee, actions };
  }

  /** Advice for every active product, plus the totals shown at the top. */
  function plan(db, now = Date.now()) {
    const settings = root.Inventory.settings(db);
    const products = root.Inventory.list(db, now).filter((p) => !p.archived).map((p) => advise(p, settings));
    const pick = (...types) => products.flatMap((p) => p.actions.filter((a) => types.includes(a.type)).map((a) => ({ ...a, p })));
    const reorder = pick('reorder').sort((a, b) => b.lost - a.lost || (a.p.daysLeft ?? 999) - (b.p.daysLeft ?? 999));
    const clear = pick('discount', 'remove').sort((a, b) => b.fee - a.fee || b.p.value - a.p.value);
    return {
      settings, products, reorder, send: pick('send'), clear,
      lost: reorder.reduce((sum, a) => sum + a.lost, 0),
      fees: products.reduce((sum, p) => sum + p.fee, 0),
      stuck: clear.reduce((sum, a) => sum + a.p.value, 0),
      ages: AGE_BANDS.map((b) => ({ ...b, units: products.reduce((sum, p) => sum + (p.ages?.[b.key] || 0), 0) })),
    };
  }

  root.Advisor = { AGE_BANDS, bandFor, agedFee, maxDiscount, advise, plan };
})(globalThis);
