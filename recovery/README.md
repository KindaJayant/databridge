# A worker died after crediting ₹399. Should we retry?

The order system still sees a pending payment. The bank simulator already recorded the credit. Retrying blindly risks paying twice. Ignoring it leaves the merchant waiting forever.

## Reproduce the failure

From the repository root with Node 24, run `npm run test:crash`. No dependencies or credentials are required. This starts real processes on ephemeral loopback ports with two temporary SQLite files. No external payment service is contacted.

1. Send 100 concurrent requests for a single payment under ten different event IDs. Expect one queued job and 99 duplicates.
2. Reuse the event ID with a different amount. The inbox must reject the conflict.
3. Exit the worker with code 42 after the bank commits but before the queue records success. Verify both sides independently.
4. Start two workers. After the original lease expires, one claims the payment again. The bank recognises the key and returns its previous outcome.
5. Check the final ledger. The test fails unless it contains one ₹399 credit and the inbox records a replay.

## Run by hand

Use a fresh throwaway directory for both databases. From the repository root, run each command in a separate terminal with the same DATA_DIR. The default is the current directory.

```sh
node recovery/service.mjs bank
node recovery/service.mjs inbox
node recovery/service.mjs worker --crash-after-credit
```

Send a synthetic provider event from another shell.

```sh
curl -s http://127.0.0.1:4311/events -H 'Content-Type: application/json' \
  -d '{"shop":"store7","event":"evt1","payment":"order9","account":"wallet3","paise":39900}'
curl -s http://127.0.0.1:4311/status
curl -s http://127.0.0.1:4312/status
```

After the worker exits, restart it with `node recovery/service.mjs worker`. The default lease is 30 seconds. Repeat the two status requests. The inbox audit should show a second send followed by a replay receipt. Stop the services with Ctrl+C.

## What the design guarantees

| Boundary | Decision | Failure handled |
| --- | --- | --- |
| Inbox | Store event, job and audit in one write transaction | Crash before acknowledgement |
| Worker | Claim a time-limited lease and compare the attempt number on completion | Concurrent consumers and late responses |
| Receiver | Enforce a unique shop and payment pair with immutable account and amount | Lost response after a successful credit |
| Retry | Back off transient failures and move the fifth failed attempt to review | Persistent endpoint failure |

The two databases never share a transaction. Delivery can occur more than once. A single credit depends on the receiver enforcing its unique key permanently. A provider without that contract needs a status lookup or manual investigation before retrying.

This is a local failure exercise. Both HTTP services bind to loopback, trust synthetic input and expose the latest 100 entries. There is no authentication, provider signature verification, automatic repair for review items or audit retention policy. Repeated hard crashes can reclaim expired leases beyond the normal retry limit. Keep these services off public networks.
