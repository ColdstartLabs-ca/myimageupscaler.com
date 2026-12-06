import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { supportRepairs } from '../../../server/cloudflare/support-repair.mjs';

// The real worker.mjs routing (OpenNext app stubbed): the repair runs inside the write gate.
const { outputFiles } = await build({
  stdin: {
    contents: `import worker from '../../../worker.mjs';
      export { CreditAuthority, CutoverControl } from '../../../worker.mjs';
      export default {
        async fetch(request, env, ctx) {
          const { pathname } = new URL(request.url);
          const target = pathname === '/authority' ? env.CREDIT_AUTHORITY.getByName(env.CREDIT_AUTHORITY_NAME)
            : pathname === '/control' ? env.CUTOVER_CONTROL.getByName('application') : null;
          if (!target) return worker.fetch(request, env, ctx);
          const { method, args } = await request.json();
          try {
            return Response.json((await target[method](...args)) ?? null);
          } catch (error) {
            return Response.json({ error: error.message }, { status: 409 });
          }
        },
      };`,
    resolveDir: import.meta.dirname,
  },
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'esm',
  external: ['cloudflare:*', 'node:*'],
  plugins: [
    {
      name: 'open-next-stub',
      setup(build) {
        build.onResolve({ filter: /\.open-next\/worker\.js$/ }, () => ({
          path: 'open-next-stub',
          namespace: 'stub',
        }));
        build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: "export default { fetch: () => new Response('app') };",
        }));
      },
    },
  ],
});

const caseId = 'taire-20261206';
const repair = supportRepairs[caseId];
const token = 'operator-token-for-tests';

function paidInvoice(id) {
  return {
    id,
    object: 'invoice',
    status: 'paid',
    livemode: true,
    amount_paid: 4900,
    amount_remaining: 0,
    currency: 'usd',
    post_payment_credit_notes_amount: 0,
    billing_reason: 'subscription_cycle',
    customer: repair.customerId,
    subscription: null,
    parent: {
      type: 'subscription_details',
      subscription_details: { subscription: repair.subscriptionId, metadata: {} },
    },
    lines: {
      data: [
        {
          amount: 4900,
          pricing: { type: 'price_details', price_details: { price: repair.priceId } },
          parent: {
            type: 'subscription_item_details',
            subscription_item_details: { proration: false, subscription: repair.subscriptionId },
          },
        },
      ],
    },
  };
}

async function start({ operatorToken = token, stripe = {} } = {}) {
  const stripeCalls = [];
  const mf = new Miniflare({
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: '2024-12-30',
    compatibilityFlags: ['nodejs_compat'],
    d1Databases: ['APP_DB'],
    durableObjects: {
      CREDIT_AUTHORITY: { className: 'CreditAuthority', useSQLite: true },
      CUTOVER_CONTROL: { className: 'CutoverControl', useSQLite: true },
    },
    bindings: {
      CREDIT_AUTHORITY_NAME: 'production-billing',
      CUTOVER_WRITE_LEASES: '1',
      WRITE_AUTHORITY: 'cloudflare',
      STRIPE_SECRET_KEY: 'sk_test_fixture',
      ...(operatorToken ? { CUTOVER_OPERATOR_TOKEN: operatorToken } : {}),
    },
    outboundService: async request => {
      const { hostname, pathname } = new URL(request.url);
      assert.equal(hostname, 'api.stripe.com');
      assert.equal(request.headers.get('authorization'), 'Bearer sk_test_fixture');
      assert.equal(request.headers.get('stripe-version'), '2026-04-22.dahlia');
      stripeCalls.push(pathname);
      if (pathname === '/v1/account')
        return Response.json({ id: stripe.account ?? repair.stripeAccount });
      const { searchParams } = new URL(request.url);
      if (pathname === '/v1/invoice_payments') {
        const id = searchParams.get('invoice');
        return Response.json({
          object: 'list',
          has_more: false,
          data: [
            {
              status: 'paid',
              payment: { type: 'payment_intent', payment_intent: 'pi_' + id.slice(3) },
            },
          ],
        });
      }
      if (pathname.startsWith('/v1/payment_intents/')) {
        assert.equal(searchParams.get('expand[]'), 'latest_charge');
        const id = 'in_' + pathname.replace('/v1/payment_intents/pi_', '');
        return Response.json({
          id: pathname.split('/').at(-1),
          latest_charge: {
            object: 'charge',
            status: 'succeeded',
            customer: repair.customerId,
            amount: 4900,
            currency: 'usd',
            refunded: false,
            amount_refunded: 0,
            disputed: false,
            ...(stripe.charges?.[id] ?? {}),
          },
        });
      }
      const id = pathname.replace('/v1/invoices/', '');
      return Response.json({ ...paidInvoice(id), ...(stripe.invoices?.[id] ?? {}) });
    },
  });
  const rpc =
    path =>
    async (method, ...args) => {
      const response = await mf.dispatchFetch('http://localhost' + path, {
        method: 'POST',
        body: JSON.stringify({ method, args }),
      });
      const value = await response.json();
      if (!response.ok) throw new Error(value.error);
      return value;
    };
  const authority = rpc('/authority');
  const control = rpc('/control');
  const db = await mf.getD1Database('APP_DB');
  const projection = await readFile(
    new URL('../../../d1/migrations/0003_credit_projection.sql', import.meta.url),
    'utf8'
  );
  await db.batch(
    [
      ...projection.split(';'),
      'CREATE TABLE profiles (id TEXT PRIMARY KEY, stripe_customer_id TEXT)',
      'CREATE TABLE subscriptions (id TEXT PRIMARY KEY, user_id TEXT)',
    ]
      .map(statement => statement.trim())
      .filter(Boolean)
      .map(statement => db.prepare(statement))
  );
  await db.batch([
    db.prepare('INSERT INTO profiles VALUES (?, ?)').bind(repair.userId, repair.customerId),
    db
      .prepare('INSERT INTO subscriptions VALUES (?, ?)')
      .bind(repair.subscriptionId, repair.userId),
  ]);
  // Production state after the cutover: authority cloudflare, epoch 2, open.
  await control('fence', 1);
  await control('activate', 'cloudflare', 1, 'test promotion');
  const send = (body, { auth = 'Bearer ' + token, method = 'POST' } = {}) =>
    mf.dispatchFetch('http://localhost/api/operator/support-repair', {
      method,
      headers: auth ? { authorization: auth } : {},
      body: method === 'POST' ? JSON.stringify(body) : undefined,
    });
  return { mf, db, authority, control, send, stripeCalls };
}

const ledger = (db, userId = repair.userId) =>
  db
    .prepare(
      'SELECT amount, type, reference_id FROM credit_transactions WHERE user_id = ? ORDER BY created_at, reference_id'
    )
    .bind(userId)
    .all()
    .then(result => result.results);

test('only the operator can run a pinned case, and a refused request writes nothing', async () => {
  const { mf, authority, send, stripeCalls } = await start();
  try {
    await authority('importBalances', repair.userId, 204, 5);
    assert.equal((await send({ caseId }, { auth: null })).status, 401);
    assert.equal((await send({ caseId }, { auth: 'Bearer wrong' })).status, 401);
    assert.equal((await send({ caseId }, { auth: token })).status, 401);
    assert.equal((await send(null, { method: 'GET' })).status, 404);
    assert.equal((await send({ caseId: 'someone-else' })).status, 400);
    assert.equal((await send({ caseId: '__proto__' })).status, 400);
    assert.equal((await send({ caseId, dryRun: 'true' })).status, 400);
    assert.equal((await send({ caseId, dryRun: 1 })).status, 400);
    assert.deepEqual(stripeCalls, []);
    assert.deepEqual(await authority('readBalancePools', repair.userId), {
      subscription: 204,
      purchased: 5,
    });
  } finally {
    await mf.dispose();
  }
  const unconfigured = await start({ operatorToken: null });
  try {
    assert.equal((await unconfigured.send({ caseId })).status, 404);
  } finally {
    await unconfigured.mf.dispose();
  }
});

test('a provider or ownership mismatch refuses the whole case before any grant', async () => {
  const mismatches = [
    { stripe: { account: 'acct_other' }, error: /Unexpected Stripe account/ },
    { stripe: { invoices: { [repair.invoices[1]]: { status: 'open' } } }, error: /paid/ },
    {
      stripe: { invoices: { [repair.invoices[2]]: { customer: 'cus_other' } } },
      error: /customer/,
    },
    {
      stripe: {
        invoices: {
          [repair.invoices[2]]: {
            parent: { subscription_details: { subscription: 'sub_other' } },
          },
        },
      },
      error: /subscription/,
    },
    { stripe: { invoices: { [repair.invoices[0]]: { amount_paid: 2614 } } }, error: /amount/ },
    {
      stripe: { invoices: { [repair.invoices[0]]: { billing_reason: 'subscription_update' } } },
      error: /renewal/,
    },
    {
      stripe: { invoices: { [repair.invoices[0]]: { post_payment_credit_notes_amount: 4900 } } },
      error: /unrefunded/,
    },
    { stripe: { invoices: { [repair.invoices[0]]: { livemode: false } } }, error: /livemode/ },
    {
      stripe: { charges: { [repair.invoices[1]]: { refunded: true, amount_refunded: 4900 } } },
      error: /chargeUnrefunded/,
    },
    {
      stripe: { charges: { [repair.invoices[1]]: { amount_refunded: 1000 } } },
      error: /chargeUnrefunded/,
    },
    { stripe: { charges: { [repair.invoices[2]]: { disputed: true } } }, error: /undisputed/ },
    { stripe: { charges: { [repair.invoices[0]]: { customer: 'cus_other' } } }, error: /charge/ },
  ];
  for (const { stripe, error } of mismatches) {
    const { mf, authority, db, send } = await start({ stripe });
    try {
      await authority('importBalances', repair.userId, 204, 5);
      const response = await send({ caseId });
      assert.equal(response.status, 409);
      assert.match((await response.json()).error, error);
      assert.deepEqual(await authority('readBalancePools', repair.userId), {
        subscription: 204,
        purchased: 5,
      });
      assert.deepEqual(await ledger(db), []);
    } finally {
      await mf.dispose();
    }
  }

  const { mf, authority, db, send } = await start();
  try {
    await authority('importBalances', repair.userId, 204, 5);
    await db.prepare('UPDATE subscriptions SET user_id = ?').bind('someone-else').run();
    const response = await send({ caseId });
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /do not match/);
    assert.deepEqual(await ledger(db), []);
  } finally {
    await mf.dispose();
  }
});

test('the repair grants each paid renewal once under its webhook reference, plus goodwill once', async () => {
  const { mf, authority, db, send } = await start();
  try {
    await authority('importBalances', repair.userId, 204, 5);

    const dry = await send({ caseId, dryRun: true });
    assert.equal(dry.status, 200);
    assert.deepEqual(await dry.json(), {
      caseId,
      dryRun: true,
      before: { subscription: 204, purchased: 5 },
    });
    assert.deepEqual(await ledger(db), []);

    const first = await send({ caseId });
    assert.equal(first.status, 200);
    const result = await first.json();
    assert.deepEqual(
      result.invoices.map(({ reference, applied, creditsAdded }) => [
        reference,
        applied,
        creditsAdded,
      ]),
      repair.invoices.map(id => ['invoice_' + id, true, 1000])
    );
    assert.deepEqual(result.after, { subscription: 3204, purchased: 15 });

    // Concurrent duplicates and a later webhook replay of the same invoice add nothing.
    const reruns = await Promise.all([send({ caseId }), send({ caseId })]);
    for (const rerun of reruns) {
      assert.equal(rerun.status, 200);
      const value = await rerun.json();
      assert.ok(value.invoices.every(invoice => invoice.applied === false));
      assert.deepEqual(value.after, { subscription: 3204, purchased: 15 });
    }
    assert.deepEqual(
      await authority(
        'applySubscriptionInvoice',
        repair.userId,
        'invoice_' + repair.invoices[2],
        1000,
        6000,
        'never',
        'Professional'
      ),
      { applied: false, creditsAdded: 1000 }
    );
    await authority('flush');

    // The D1 projection carries exactly one row per reference and the authority's balance.
    const rows = await ledger(db);
    assert.deepEqual(
      rows.map(row => [row.reference_id, row.type, row.amount]).sort(),
      [
        ...repair.invoices.map(id => ['invoice_' + id, 'subscription', 1000]),
        [repair.goodwill.reference, 'purchase', 10],
      ].sort()
    );
    const projected = await db
      .prepare('SELECT subscription, purchased FROM credit_balance_projection WHERE user_id = ?')
      .bind(repair.userId)
      .first();
    assert.deepEqual(projected, { subscription: 3204, purchased: 15 });
  } finally {
    await mf.dispose();
  }
});

test('the real authority keeps the plan rollover cap and the purchased pool separate', async () => {
  const { mf, authority, send } = await start();
  try {
    await authority('importBalances', repair.userId, 5200, 300);
    const result = await (await send({ caseId })).json();
    // Pro caps subscription + purchased at 6000 for a renewal; goodwill is purchased credit.
    assert.deepEqual(
      result.invoices.map(invoice => invoice.creditsAdded),
      [500, 0, 0]
    );
    assert.deepEqual(result.after, { subscription: 5700, purchased: 310 });
  } finally {
    await mf.dispose();
  }
});

test('a fenced cutover control pauses the repair before any Stripe call or grant', async () => {
  const { mf, authority, control, send, stripeCalls } = await start();
  try {
    await authority('importBalances', repair.userId, 204, 5);
    await control('fence', 2);
    const response = await send({ caseId });
    assert.equal(response.status, 503);
    assert.deepEqual(stripeCalls, []);
    assert.deepEqual(await authority('readBalancePools', repair.userId), {
      subscription: 204,
      purchased: 5,
    });
  } finally {
    await mf.dispose();
  }
});
