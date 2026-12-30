# DataBridge

**What happens when a payment succeeds and the worker crashes before recording success?**

[Run the crash test](recovery/README.md) · [Inspect the worker](recovery/service.mjs) · [Review the transaction logic](recovery/store.mjs) · [Try the separate CSV comparison](https://jayantsinghbisht.vercel.app/projects/databridge/)

The recovery exercise uses two HTTP services, independent SQLite databases and competing Node.js workers. Run `npm run test:crash` with Node 24 to send 100 deliveries for one synthetic ₹399 payment, interrupt the first worker and verify that the receiver credits the account once. The browser demo below covers reconciliation only.

## Reconciling two payment files

**The orders total ₹295.20. The bank deposits total ₹295.20. Four payments still need review.**



DataBridge compares two payment exports locally. An operator can inspect exceptions, download a JSON report and separately validate a batch before importing it into a ledger.

### Why matching totals can be misleading

| Payment | Order | Bank | Exception |
| --- | ---: | ---: | --- |
| P-402 | ₹80.01 | ₹75.01 | ₹5 short |
| P-404 | ₹40.00 | ₹45.00 | ₹5 extra |
| P-405 | ₹25.00 | — | Missing deposit |
| P-406 | — | ₹25.00 | Unrecognised deposit |

The net difference is zero. Adding the absolute differences across IDs gives ₹60 of discrepancies. This measures how much needs investigation, **not** a ₹60 loss.

### Try it in a minute

1. Open **Show all payments** to see the two matches alongside the four exceptions.
2. Click **Next issue** to walk through each discrepancy. Look for the two differences that cancel each other out.
3. Choose **See corrected example**, then download the comparison. The original inputs stay in your browser.

The matcher indexes both exports by payment ID, then compares account and integer paise across their union. It runs in expected O(n + m) time and space. A duplicate ID makes a settlement ambiguous, so the comparison stops. The separate import workflow can safely skip an identical retry.

### Where state lives

| Interface | Persistence | Boundary |
| --- | --- | --- |
| Browser comparison | Memory | Two CSVs, 500 rows each, exact header payment,account,amount |
| Browser ledger | Local storage | One previous snapshot, single tab |
| HTTP preflight | Stateless | Caller supplies the ledger and handles persistence |
| SQLite CLI | Local database | Transactional apply, replay, compensating undo and history |

Use synthetic inputs. There is no bank connection, authentication or tenant isolation. The comparison never automatically posts to the ledger.

## Run and verify

Use Node 22 or later. No packages or provider credentials are required.

```sh
npm test
npm start
# From another shell
curl -s http://127.0.0.1:3000/api/databridge -H 'Content-Type: application/json' -d @fixture.json
```

Open http://127.0.0.1:3000. The browser runs the same pure function as the HTTP service. Editing a fixture does not send it to a server. The optional POST endpoint accepts the JSON shape in fixture.json and returns an independent calculation. It has no accounts or shared database. Only submit synthetic inputs. The hosted endpoint is /api/databridge on the portfolio domain.

## Acceptance walkthrough

Expand **Advanced** below the comparison.

1. The invalid file has a conflicting transaction and a negative amount. Nothing can commit.
2. Choose Corrected batch. Three unique payments total ₹230.20. Apply once, then inspect the replay count. Undo restores the previous ledger.
3. Choose New format and inspect the remapped columns. Export the preflight calculation as JSON.

The browser keeps one previous snapshot in localStorage. This is a single-tab demo. Concurrent tabs can overwrite each other. Currency uses integer paise. The API calculates the proposed next ledger, leaving durable writes to the caller. It accepts CSV with quoted fields, escaped quotes and embedded newlines, 500 records and up to 5,000 ledger entries. A production adapter would need tenant-scoped unique keys and transactional writes.

## Durable local workflow

Use Node 24 or newer for the SQLite command line. Each command opens the same local database, obtains a write reservation before reading the latest state, and commits one complete operation. RUN_DB selects a separate file. The public website and HTTP handler remain stateless on the server.

```sh
npm run record -- apply fixture.json
npm run record -- apply fixture.json
npm run record -- undo
npm run record -- history
npm run record -- show 1
```

A replay writes nothing. A conflict rolls back the entire batch. Undo creates a compensating entry and preserves the original audit record. Full snapshots trade disk space for simple recovery.

The database contains raw inputs and results in plain text. Keep it local and use synthetic data. This single-operator tool has no tenant boundaries, tamper protection, remote backup or automated retention policy.


## Financial statement checks

[Try the claim checker](https://jayantsinghbisht.vercel.app/projects/databridge/#filings). Paste structured consolidated INR claims, one per line, with issuer, fiscal period, metric, number and unit separated by pipes. The checker normalises millions to crore and joins on the full issuer, period and metric. Unsupported keys go to review. A matching number on a different row is not evidence for the requested fact.

The frozen reference set includes 21 [Infosys consolidated IFRS figures](https://www.infosys.com/investors/reports-filings/financials/profit-loss-data.html) and 11 [TCS earnings release figures](https://www.tcs.com/content/dam/tcs/investor-relations/financial-statements/2025-26/q4/IND%20AS/Press%20Release%20-%20INR.pdf). The example set contains deliberate errors. It does not estimate model accuracy. Source rows are manually transcribed, exact and limited to the periods listed. Run npm test to exercise the matcher, unit conversions and unsupported inputs.

### What if the provider delivers the same webhook twice?

The [test receiver](recovery/webhook.mjs) answers one question for one expected order. Has a matching capture already been recorded? The first match stores only the event ID, payment ID, order ID and integer amount. A duplicate returns the original acknowledgement even after restart. A second payment on that order requires review. No money moves.

```mermaid
flowchart LR
  A[Raw event] --> B{Valid HMAC?}
  B -->|No| C[Reject]
  B -->|Yes| D[Check expected order and amount]
  D -->|Previously recorded| E[Acknowledge replay]
  D -->|New match| F[Fetch test payment]
  F -->|Captured and unrefunded| G[Unique SQLite insert]
  F -->|Unconfirmed| H[Hold for verification]
```

Run `node --test recovery/webhook.test.mjs` for a loopback HTTP test with a simulated provider. It changes one byte after signing, checks a refund, sends twelve concurrent copies and restarts the server. It does not establish provider connectivity.

For a manual sandbox check, supply RAZORPAY_TEST_KEY_ID, RAZORPAY_TEST_KEY_SECRET, RAZORPAY_TEST_WEBHOOK_SECRET, TEST_ORDER_ID and TEST_AMOUNT_PAISE through your local environment. Use a separate webhook secret. Run `node recovery/webhook.mjs` and forward the original signed test POST to `http://127.0.0.1:4391/test/captured` with both Razorpay headers intact. The endpoint listens only on loopback. It records the first capture observation, never subsequent refund status. Keep this isolated from live traffic.

[Signature and duplicate event guidance](https://razorpay.com/docs/webhooks/validate-test/)
