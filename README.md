# DataBridge

[Try the demo](https://jayantsinghbisht.vercel.app/projects/databridge/) · [Portfolio](https://jayantsinghbisht.vercel.app/)

Map the columns, inspect exceptions and apply a batch to a local ledger.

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

1. The exceptions fixture has a conflicting transaction and a negative amount. Nothing can commit.
2. Choose Corrected batch. Three unique payments total ₹230.20. Apply once, then inspect the replay count. Undo restores the previous ledger.
3. For Alternate schema choose reference, customer_id and inr in that order. Export the preflight calculation as JSON.

The browser keeps one previous snapshot in localStorage. This is a single-tab demo. Concurrent tabs can overwrite each other. Currency uses integer paise. The API calculates the proposed next ledger, leaving durable writes to the caller. It accepts unquoted comma-delimited text, 500 lines and up to 5,000 ledger entries. A production adapter would need tenant-scoped unique keys and transactional writes.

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
