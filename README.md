# Stockroom

An inventory system for an online seller that tells you what to do next: what to reorder, what to discount, and what to take out of Amazon's warehouse (FBA) before the ageing fees pile up.

I made it as part of my e-commerce research, to work out how a stock sync with the Amazon Selling Partner API (SP-API) really works. Knowing how much stock you have is the easy part. The useful part is knowing that a product sells twice as fast as last month and will run out before the next delivery, or that 38 units have been sitting at FBA for most of a year and cost you money every month.

> **What's real and what's simulated**
> - **Real:** the advice rules, the stock rules and the sync logic. Tokens, paged results, rate limits, retries.
> - **Simulated:** Amazon. The app talks to a mock SP-API that lives in this repo, with made-up products and orders. It has never been connected to a live Amazon account.
> - **AI-assisted:** the code was written with AI assistance.

![The advice page: reorder list, then stock to discount or remove](docs/advice.svg)
<sub>The advice page, drawn from the demo data (shortened).</sub>

**[Try the live demo](https://vishesh-techy.github.io/amazon-inventory-sync/)**

It all runs in the browser. Nothing to install, no account needed.

## Run it

```bash
git clone https://github.com/vishesh-techy/amazon-inventory-sync.git
```

Then double-click `index.html`. That's it.

Your changes stay saved in that browser. If you break something, **Amazon sync > Reset demo data** brings everything back.

## How it decides

| Advice | When | What it suggests |
|---|---|---|
| **Reorder** | Stock is at the reorder level, or won't last the delivery time plus 7 safety days | Enough for the delivery time plus 45 days |
| **Send to FBA** | Less than 28 days of sales left at FBA, and units on your own shelf | Top FBA up to 45 days |
| **Discount** | Old or slow stock that won't clear in 60 days by itself | 10 to 30% off, never below cost plus Amazon's fees |
| **Take out of FBA** | Units past 270 days that won't sell within a year | Remove the oldest units |

A few things I wanted it to get right:

- **Sales speed, not just stock.** It compares the last 30 days with the 30 before. If sales really changed, it uses the last 14 days.
- **A good week isn't a trend.** A change only counts if it's bigger than normal random ups and downs, about 2 x the square root of the units sold.
- **Every suggestion shows its reason**, so you can disagree with it.
- **No discount on something you need to reorder.** And none on old stock that's already selling fast enough.

You can change the days of stock, safety days, fee percentage and exchange rate on the page.

**About the fees:** the ageing fee uses Amazon's 2026 rates for the US store (starts at 181 days, jumps at 271), turned into rupees with an example rate. Amazon India has its own fees. The 30% for Amazon's other fees is an assumption too. Change both before using this on real stock. Also it can't tell you how much extra a discount will sell, it only shows how fast the stock would need to move.

![Shelf map with stock levels](docs/preview.svg)
<sub>The shelf map. Red is out of stock, yellow is low, grey-blue is a slow mover.</sub>

## Features

- Advice page with reorder, discount, remove and send-to-FBA lists
- Age of FBA stock and the ageing fee per product
- Shelf map coloured by stock level
- 50 demo products with 90 days of sales, split between FBA and own shipping
- Add, edit, search, filter and archive products
- Stock moves with a full history: deliveries, returns, damage, corrections, FBA
- Amazon sync: imports orders, FBA stock, stock age and listing quantities
- Sends quantities and sale prices back to the mock Amazon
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
  UI --> Advice[advisor.js<br>what to do next]
  Advice --> Rules
  UI --> Client[amazon-client.js<br>tokens, pages, retries, sync]
  Client --> Rules
  Client -->|request| Mock[mock-amazon.js<br>pretend SP-API]
  Mock -->|response| Client
  Demo[demo-data.js] --> UI
```

| File | What it does |
|---|---|
| `js/demo-data.js` | Builds the products, sales and stock history |
| `js/advisor.js` | The advice: ageing fees, discounts, what to reorder or remove |
| `js/inventory.js` | Stock rules, sales speed, reorder sizes and CSV |
| `js/mock-amazon.js` | Pretend Amazon with tokens, pages and rate limits |
| `js/amazon-client.js` | API client and the sync itself |
| `js/app.js` | Draws the screens |
| `docs/render-preview.js` | Draws the pictures in this README |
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
| `PATCH /listings/2021-08-01/items/{sellerId}/{sku}` | Update a quantity or a price |
| `GET /orders/2026-01-01/orders` | New orders |
| `/reports/2021-06-30/...` | FBA stock age report: ask, wait, download |

The mock returns only the fields this app uses, and its stock age report uses simpler column names than the real one. Check
[Amazon's documentation](https://developer-docs.amazon.com/sp-api) for the full,
current format.

## Using a real Amazon account

This isn't included. You'd need a Professional seller account, a registered
private developer app and a small server of your own. You need the server
because API secrets should never be put in browser code. After that you'd replace
the `send` function in `js/app.js` with calls to that server, and test it properly
before sending any quantities.

## Tests

12 tests cover the advice, the stock rules and the sync.

With [Node.js](https://nodejs.org) 18 or newer:

```
node tests/run-tests.js
```

## Notes

Products, suppliers, ASINs and orders are all made up. This project is not
affiliated with or endorsed by Amazon. MIT license.

---

Vishesh Gyanchandani · [LinkedIn](https://www.linkedin.com/in/vishesh-gyanchandanii) · vigyan86@gmail.com
