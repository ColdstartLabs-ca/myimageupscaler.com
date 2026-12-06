---
name: credit-admin
description: Manage user credits and subscription state on Cloudflare (D1 and the CreditAuthority Durable Object) for support cases (webhook failures, missing credits, plan not activated). Use when a customer paid but didn't receive credits/plan activation.
---

# Credit Admin Operations

## When to use this

- Customer paid but subscription didn't activate (webhook failure)
- Missing credits after plan change
- Goodwill credit grants for support issues

## Rules

- Credits live in the `CreditAuthority` Durable Object. Never write balance columns in D1 directly. The D1 `credit_balance_projection` table is a read model.
- Use the admin API for every credit write. It needs an admin session (a user with `role = 'admin'`).
- Use `wrangler d1 execute APP_DB --remote` for READ-ONLY lookups. Take D1 Time Travel notes (`wrangler d1 time-travel info APP_DB`) before any manual write, and ask the owner first.
- Never print secrets. Production tokens come from the `gcloud-secrets` skill, read-only.

## Finding a user

```bash
npx wrangler d1 execute APP_DB --remote --config wrangler.json \
  --command "SELECT id, email FROM user WHERE email = 'customer@example.com'"
```

Or call `GET /api/admin/users?search=<email>` with an admin session.

## Checking user state

```bash
npx wrangler d1 execute APP_DB --remote --config wrangler.json --command \
  "SELECT p.id, p.stripe_customer_id, p.subscription_status, p.subscription_tier,
          b.subscription AS subscription_credits, b.purchased AS purchased_credits
   FROM profiles p LEFT JOIN credit_balance_projection b ON b.user_id = p.id
   WHERE p.id = '<user-uuid>'"
```

`GET /api/admin/subscription?userId=<uuid>` returns the subscription record.

## Setting a credit balance

`POST /api/admin/credits/adjust` with an admin session cookie:

```json
{
  "userId": "<uuid>",
  "newBalance": 220,
  "expectedBalance": 200,
  "reason": "Goodwill credits - support apology"
}
```

- `expectedBalance` makes the write fail with 409 if the balance changed meanwhile. Always send it.
- The endpoint sets the total balance. It records the admin id and the reason in the ledger.

## Paid but not activated (webhook failure)

Do not patch rows by hand. Replay the Stripe webhooks through the existing recovery routes (cron secret from the `gcloud-secrets` skill):

```bash
curl -s -X POST https://myimageupscaler.com/api/cron/recover-webhooks -H "x-cron-secret: $CRON_SECRET"
curl -s -X POST https://myimageupscaler.com/api/cron/reconcile -H "x-cron-secret: $CRON_SECRET"
```

Then re-check the user state with the query above. If the state is still wrong, resend the event from the Stripe Dashboard (Developers > Webhooks) and read the Worker logs.

## Changing or canceling a subscription

`POST /api/admin/subscription` with `{ "userId", "action": "cancel" | "change", "targetPriceId" }` and an admin session. It calls Stripe and the webhooks update D1.
