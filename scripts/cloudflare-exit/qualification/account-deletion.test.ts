import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import type Stripe from 'stripe';
import { deleteD1Account } from '../../../server/cloudflare/account-deletion';
import { stripe } from '../../../server/stripe';

test('D1 deletion verifies the Stripe owner, purges the selected account and blocks late credit projection', async () => {
  const { outputFiles } = await build({
    stdin: {
      contents: `export { CreditAuthority } from '../../../server/cloudflare/credit-authority.mjs';
        export default { fetch() { return new Response(null, { status: 404 }); } };`,
      resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    external: ['cloudflare:*'],
  });
  const runtime = new Miniflare({
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: '2024-12-30',
    d1Databases: ['APP_DB'],
    durableObjects: { CREDIT_AUTHORITY: { className: 'CreditAuthority', useSQLite: true } },
  });
  const bindings = globalThis as Record<PropertyKey, unknown>;
  const ctx = Symbol.for('__cloudflare-context__');
  const previous = bindings[ctx];
  const retrieve = stripe.customers.retrieve;
  const del = stripe.customers.del;
  try {
    const db = await runtime.getD1Database('APP_DB');
    const authority = await runtime.getDurableObjectNamespace('CREDIT_AUTHORITY');
    bindings[ctx] = {
      env: { CREDIT_AUTHORITY: authority, CREDIT_AUTHORITY_NAME: 'account-delete' },
    };
    for (const migration of [
      '0002_migration_checkpoints',
      '0003_credit_projection',
      '0004_processing_credit_reservations',
      '0005_account_reads',
      '0012_native_auth',
      '0017_legacy_identity_blocks',
      '0049_deleted_account_projection_fence',
    ]) {
      const sql = await readFile(
        new URL(`../../../d1/migrations/${migration}.sql`, import.meta.url),
        'utf8'
      );
      const statements = /^(0017|0049)/.test(migration)
        ? sql.split(/;\s*\n(?=CREATE|INSERT|$)/)
        : sql.split(';');
      await db.batch(
        statements
          .map(stmt => stmt.trim())
          .filter(Boolean)
          .map(stmt => db.prepare(stmt))
      );
    }
    const owner = '2aa69096-1334-4cf7-8ed1-697963bd5fb2';
    const other = 'cfd03666-e8a7-40ef-8e9b-78a26031cbc0';
    const date = new Date().toISOString();
    const email = 'preview-delete@example.test';
    for (const [id, address, customer] of [
      [owner, email, 'cus_delete_fixture'],
      [other, 'other@example.test', 'cus_other'],
    ]) {
      await db.batch([
        db
          .prepare(
            'INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)'
          )
          .bind(id, address, address, date, date),
        db
          .prepare(
            'INSERT INTO profiles(id,stripe_customer_id,created_at,updated_at) VALUES (?,?,?,?)'
          )
          .bind(id, customer, date, date),
        db
          .prepare(
            'INSERT INTO session(id,expiresAt,token,createdAt,updatedAt,userId) VALUES (?,?,?,?,?,?)'
          )
          .bind('session-' + id, date, 'token-' + id, date, date, id),
      ]);
    }
    const stub = authority.getByName('account-delete');
    await stub.importBalances(owner, 10, 2);
    await stub.importBalances(other, 1, 5);
    await stub.addPurchasedCredits(owner, 3, 'pi_owner', 'Account delete fixture');
    await stub.flush();
    await db
      .prepare(
        `INSERT INTO verification(id,identifier,value,expiresAt,createdAt,updatedAt)
      VALUES ('delete-reset','reset-password:one',?,?,?,?)`
      )
      .bind(owner, date, date, date)
      .run();
    let providerDeletes = 0;
    stripe.customers.retrieve = async () => ({ id: 'cus_other' }) as Stripe.Customer as never;
    stripe.customers.del = async id => {
      providerDeletes++;
      assert.equal(id, 'cus_delete_fixture');
      return { id, deleted: true, object: 'customer' } as never;
    };
    await assert.rejects(deleteD1Account(db, owner), /identity changed/);
    assert.equal(providerDeletes, 0);
    assert.equal(await stub.readTotalBalance(owner), 15);
    stripe.customers.retrieve = async id => ({ id }) as Stripe.Customer as never;
    const removed = await deleteD1Account(db, owner);
    assert.equal(removed?.hadCreditsRemaining, true);
    assert.equal(removed?.hadStripeCustomer, true);
    assert.equal(providerDeletes, 1);
    assert.equal(await deleteD1Account(db, owner), null);
    await assert.rejects(stub.readTotalBalance(owner));
    await assert.rejects(stub.importBalances(owner, 0, 0));
    assert.equal(await stub.readTotalBalance(other), 6);
    await db.batch([
      db
        .prepare(
          "INSERT INTO credit_transactions VALUES ('late',?,1,'purchase','pi_late','Late projection',?)"
        )
        .bind(owner, date),
      db.prepare('INSERT INTO credit_balance_projection VALUES (?,100,10,10)').bind(owner),
    ]);
    assert.deepEqual((await db.prepare('SELECT id FROM "user" ORDER BY id').all()).results, [
      { id: other },
    ]);
    assert.deepEqual((await db.prepare('SELECT userId FROM session').all()).results, [
      { userId: other },
    ]);
    assert.deepEqual(
      (await db.prepare('SELECT user_id FROM credit_balance_projection').all()).results,
      [{ user_id: other }]
    );
    assert.equal(
      (await db.prepare('SELECT count(*) AS count FROM credit_transactions').first())?.count,
      0
    );
    assert.equal(
      (await db.prepare('SELECT count(*) AS count FROM verification').first())?.count,
      0
    );
    assert.deepEqual(
      await db.prepare('SELECT user_id,deleted FROM legacy_identity_blocks').first(),
      { user_id: owner, deleted: 1 }
    );
  } finally {
    bindings[ctx] = previous;
    stripe.customers.retrieve = retrieve;
    stripe.customers.del = del;
    await runtime.dispose();
  }
});
