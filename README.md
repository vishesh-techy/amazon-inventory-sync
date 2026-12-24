# Stockroom

A small inventory system for an online seller. It tracks stock on your own shelves and stock at Amazon's warehouse (FBA), and keeps the two in step.

I made it as part of my e-commerce research, to work out how a stock sync with the Amazon Selling Partner API (SP-API) really works. The hard part isn't the screen, it's what happens when the same order arrives twice, or the API goes down halfway through.

> **What's real and what's simulated**
> - **Real:** the stock rules and the sync logic. Tokens, paged results, rate limits, retries.
> - **Simulated:** Amazon. The app talks to a mock SP-API that lives in this repo, with made-up products and orders. It has never been connected to a live Amazon account.
> - **AI-assisted:** the code was written with Claude.

![Shelf map with stock levels, drawn from the demo data](docs/preview.svg)
<sub>The shelf map. Red is out of stock, yellow is low, grey-blue is a slow mover.</sub>

**[Try the live demo](https://vishesh-techy.github.io/amazon-inventory-sync/)**

It all runs in the browser. Nothing to install, no account needed.

## Run it

```bash
git clone https://github.com/vishesh-techy/amazon-inventory-sync.git
```

Then double-click `index.html`. That's it.

Your changes stay saved in that browser. If you break something, **Amazon sync > Reset demo data** brings everything back.

## Features

- Shelf map coloured by stock level, with a reorder list and suggested quantities
- 50 demo products with 90 days of sales, split between FBA and own shipping
- Add, edit, search, filter and archive products
- Stock moves with a full history: deliveries, returns, damage, corrections, FBA
- Amazon sync: imports orders, FBA stock and listing quantities
- Sends warehouse quantities back to the mock Amazon
- API call log that shows every request and response
- Simulated orders and a simulated Amazon outage
- CSV import and export

## Try this first

1. Press **Simulate 5 orders**, then open **Amazon sync**. Five orders are waiting.
2. Press **Sync now**. The orders are imported and stock goes down.
3. Look at the **API calls**. The red 429 lines are the rate limit being reached,
   followed by a retry.
4. Tick **Pretend Amazon is down** and sync again. It fails and no stock changes.

## How it fits together

```mermaid
flowchart LR
  UI[app.js<br>screens and clicks] --> Rules[inventory.js<br>stock rules]
  UI --> Client[amazon-client.js<br>tokens, pages, retries, sync]
  Client --> Rules
  Client -->|request| Mock[mock-amazon.js<br>pretend SP-API]
  Mock -->|response| Client
  Demo[demo-data.js] --> UI
```

| File | What it does |
|---|---|
| `js/demo-data.js` | Builds the products, sales and stock history |
| `js/inventory.js` | Stock rules, status, reorder sizes and CSV |
| `js/mock-amazon.js` | Pretend Amazon with tokens, pages and rate limits |
| `js/amazon-client.js` | API client and the sync itself |
| `js/app.js` | Draws the screens |
| `docs/render-preview.js` | Draws the picture at the top of this README |
| `tests/run-tests.js` | Tests for the rules and the sync |

## What makes the sync safe

- **Stock is a history, not just a number.** Every change goes through `addMove()`,
  so the moves always add up to the number on the shelf.
- **Syncing twice is safe.** Orders already imported are skipped by order ID and SKU.
- **Download first, apply after.** A sync that fails half way changes no stock.
- **Wait and retry.** After a 429 or 503 the client waits longer each time.
- **Sync before sending.** Otherwise a new order could be missed and stock sold twice.

## API paths the mock copies

| Request | Used for |
|---|---|
| `POST /auth/o2/token` | Access token |
| `GET /fba/inventory/v1/summaries` | FBA stock |
| `GET /listings/2021-08-01/items/{sellerId}` | Listings and quantities |
| `PATCH /listings/2021-08-01/items/{sellerId}/{sku}` | Update a quantity |
| `GET /orders/2026-01-01/orders` | New orders |

The mock returns only the fields this app uses. Check
[Amazon's documentation](https://developer-docs.amazon.com/sp-api) for the full,
current format.

## Using a real Amazon account

This is not included. You would need a Professional seller account, a registered
private developer app and a small server of your own. The server is required
because API secrets must never be placed in browser code. You would then replace
the `send` function in `js/app.js` with calls to that server, and test carefully
before sending any quantities.

## Tests

With [Node.js](https://nodejs.org) 18 or newer:

```
node tests/run-tests.js
```

## Notes

Products, suppliers, ASINs and orders are invented. This project is not
affiliated with or endorsed by Amazon. MIT license.

---

Vishesh Gyanchandani · [LinkedIn](https://www.linkedin.com/in/vishesh-gyanchandanii) · vigyan86@gmail.com
