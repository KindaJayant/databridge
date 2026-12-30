# A worker died after crediting ₹399. Should we retry?

The order system still sees a pending payment. The bank simulator already recorded the credit. Retrying blindly risks paying twice. Ignoring it leaves the merchant waiting forever.

## Reproduce the failure

From the repository root with Node 24, run `npm run test:crash`. No dependencies or credentials are required. This starts real processes on ephemeral loopback ports with two temporary SQLite files. No external payment service is contacted.

1. Send 100 concurrent requests for a single payment under ten different event IDs. Expect one queued job and 99 duplicates.
2. Reuse the event ID with a different amount. The inbox must reject the conflict.
3. Exit the worker with code 42 after the bank commits but before the queue records success. Verify both sides independently.
4. Start two workers. After the original lease expires, one claims the payment again. The bank recognises the key and returns its previous outcome.
5. Check the final ledger. The test fails unless it contains one ₹399 credit and the inbox records a replay.

## Five local runs on 30 December 2026

Each run used new SQLite files, Node 26.13.0, loopback HTTP, a 650 ms lease and 100 simultaneous deliveries for **one** payment. All five runs ended with 99 duplicates, one replay and one credit each. The conflict probe was sent separately.

| Measurement | Median across five runs | Range |
| --- | ---: | ---: |
| Time until all 100 inbox responses arrived | 156 ms | 150–164 ms |
| Client latency at the 95th percentile within each burst | 122 ms | 118–128 ms |
| Starting replacement workers to observing completion | 726 ms | 722–726 ms |

Recovery includes waiting for the lease and polling every 100 ms. This measures duplicate handling on one machine. It cannot predict throughput for distinct payments or a remote provider. Run `npm run test:crash` to print a new sample.

### Monitoring and intervention

Read `GET /metrics` on the inbox for aggregate state counts, expired leases, duplicate and conflict totals, and successful replays. Counters reflect retained audit history. The endpoint scans that history, so avoid high-frequency polling. A growing expired count suggests workers have stalled. A review item needs a receiver lookup by shop and payment before any further transfer. A late acknowledgement cannot change a reviewed job.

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

This is a local failure exercise. Both HTTP services bind to loopback, trust synthetic input and expose the latest 100 entries. There is no authentication, provider signature verification, automatic repair for review items or audit retention policy. On the next claim after the fifth lease expires, the job moves to review. Inspect the receiver before any manual action. Keep these services off public networks.

## Check a Razorpay test payment against an order

The local crash test proves behaviour against a simulator. This separate read-only adapter checks a [Razorpay payment](https://razorpay.com/docs/api/payments/fetch-with-id/) against the order ID and amount from the merchant side. It cannot confirm bank settlement.

Set RAZORPAY_TEST_KEY_ID and RAZORPAY_TEST_KEY_SECRET in your local environment using a personal test account. Run `npm run verify:test -- pay_EXAMPLE order_EXAMPLE 39900` with actual test IDs and expected INR paise. Only test-prefixed keys are allowed. The command performs one GET and refuses redirects. Exit 0 means a matching captured payment with no refund, 1 means configuration error, and 2 means manual review. Never retry a charge based on that result.

Automated checks use synthetic responses. Provider acceptance still needs a credentialed test against a known sandbox order.

### Handling an outage

New jobs take their arrival timestamp. Workers claim the earliest eligible timestamp, then row order. A new arrival cannot jump ahead of an overdue retry. For an unavailable receiver the four delays are 5, 10, 20 and 40 seconds, giving approximately 75 seconds before review. Lease expiry is separate.

A conflicting delivery is logged and rejected. The original accepted instruction remains eligible. This assumes a trusted first instruction and is unsuitable for unauthenticated real transfers.

For a transient review, compare the shop, payment, account and amount with the receiver. Stop on a conflict. After checking, run `node recovery/requeue.mjs SEQUENCE --receiver-checked` locally with the review audit sequence from /status and the same DATA_DIR. This grants one attempt using the original payment key. A rejected credit cannot be requeued this way. The worker retains lifetime attempt numbers so a stale response cannot settle the new attempt.
