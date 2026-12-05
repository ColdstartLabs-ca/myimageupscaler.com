---
name: credit-system
description: Work with the credit system (subscription pool, purchased pool, rollover, atomic deduct and refund) that runs in the CreditAuthority Durable Object. Use when working with credit deductions, refunds, subscriptions, and billing.
---

# Credit System

## Overview

Two credit pools:

- **Subscription credits**: monthly allocation from the plan. Unused credits roll over with a plan cap.
- **Purchased credits**: one-time purchases that never expire. They do not count toward rollover caps.

Always deduct subscription credits first. Refunds go back to the pool that paid.

## Where the code lives

- `server/cloudflare/credit-authority.mjs`: the `CreditAuthority` Durable Object. It is the only writer of balances and the credit ledger. Each call is atomic inside the object.
- `server/cloudflare/credit-authority-binding.ts`: `configuredCreditAuthority()` returns the stub (binding `CREDIT_AUTHORITY`, name from `CREDIT_AUTHORITY_NAME`). It throws if the binding is missing.
- `server/cloudflare/account-database.ts`: `configuredApplicationDatabase()` returns D1 (`APP_DB`). `credit_balance_projection` in D1 is a read model of the authority.
- `server/services/replicate/utils/credit-manager.ts`: upscale and background-removal deduct and refund.
- `app/api/webhooks/stripe/handlers/*`: grants from invoices and credit-pack payments.
- `app/api/admin/credits/adjust/route.ts`: admin balance changes (see the `credit-admin` skill).

## Authority methods (selected)

| Method                                           | Use                                           |
| ------------------------------------------------ | --------------------------------------------- |
| `consumeCredits(userId, amount, jobId, desc)`    | Sync deduct, subscription pool first          |
| `admitAsyncJob(input)` / `refundReservation`     | Async upscale reservation and refund          |
| `addSubscriptionCredits` / `addPurchasedCredits` | Grants with a unique `reference` (idempotent) |
| `applySubscriptionInvoice(...)`                  | Renewal grant with rollover                   |
| `clawbackCreditGrant` / `holdDisputedCredits`    | Refund and dispute handling                   |
| `setAdminCreditBalance(...)`                     | Admin set with `expected` balance check       |
| `readBalancePools(userId)`                       | Read both pools                               |

## Best practices

- Pass a unique, stable `reference` for every grant. A replayed webhook must not grant twice.
- Call `flush()` after a write when the D1 projection must be current for the next read.
- Never write balance columns in D1. Only the authority writes balances.
- Refund exactly once per job id. The authority is idempotent on `jobId`.
- Keep Worker CPU low: one authority call per request, no loops of calls.

## Testing patterns

- Unit tests mock `@server/cloudflare/credit-authority-binding` and return a fake `{ authority, env }`.
- Authority behavior has Miniflare tests in `scripts/cloudflare-exit/qualification/credit-authority.test.mjs`.
- Assert the exact pool split and the ledger entries, not only the HTTP status.

## Monitoring

- Failed refunds, projection lag (D1 vs authority), and insufficient-credit rates.
- Cron `reconcile` and `recover-webhooks` repair missed webhook grants.
