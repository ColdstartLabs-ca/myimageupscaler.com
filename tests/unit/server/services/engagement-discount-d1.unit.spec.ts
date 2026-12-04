import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { expect, it, vi } from 'vitest';
import {
  checkEligibility,
  isDiscountValid,
  offerDiscount,
  redeemDiscount,
} from '@server/services/engagement-discount.service';

const { context } = vi.hoisted(() => ({ context: vi.fn() }));
vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: context }));
vi.mock('@server/supabase/supabaseAdmin', () => ({
  supabaseAdmin: {
    from() {
      throw new Error('D1 promotion must use only the target profile');
    },
  },
}));

it('qualifies a D1 owner, commits one offer under contention and redeems it once', async () => {
  const { DatabaseSync } = createRequire(import.meta.url)(
    'node:sqlite'
  ) as typeof import('node:sqlite');
  const sqlite = new DatabaseSync(':memory:');
  const db = {
    prepare: (query: string) => ({
      bind:
        (...args: (string | number | null)[]) =>
        () =>
          sqlite.prepare(query).all(...args),
    }),
    batch: async (statements: Array<() => unknown[]>) =>
      statements.map(statement => ({ results: statement() })),
  };
  try {
    sqlite.exec(await readFile('d1/migrations/0005_account_reads.sql', 'utf8'));
    const now = new Date().toISOString();
    const free = crypto.randomUUID();
    const paid = crypto.randomUUID();
    await db.batch([
      db
        .prepare('INSERT INTO profiles(id, created_at, updated_at) VALUES (?, ?, ?)')
        .bind(free, now, now),
      db
        .prepare(
          "INSERT INTO profiles(id, created_at, updated_at, subscription_status) VALUES (?, ?, ?, 'active')"
        )
        .bind(paid, now, now),
    ]);
    context.mockReturnValue({ env: { APP_DB: db, ENGAGEMENT_DISCOUNT_ON_D1: '1' } });
    await expect(checkEligibility(paid)).resolves.toMatchObject({
      eligible: false,
      reason: 'not_free_user',
    });
    await expect(offerDiscount(paid)).resolves.toBeNull();
    await expect(isDiscountValid(paid)).resolves.toMatchObject({
      valid: false,
      reason: 'not_offered',
    });
    await expect(checkEligibility(free)).resolves.toMatchObject({ eligible: true });
    const offers = await Promise.all(Array.from({ length: 8 }, () => offerDiscount(free)));
    const winner = offers.find(Boolean);
    expect(offers.filter(Boolean)).toHaveLength(1);
    await expect(isDiscountValid(free)).resolves.toEqual({
      valid: true,
      expiresAt: winner!.expiresAt,
    });
    await expect(checkEligibility(free)).resolves.toMatchObject({
      eligible: false,
      reason: 'already_offered',
    });
    const redemptions = await Promise.all(Array.from({ length: 8 }, () => redeemDiscount(free)));
    expect(redemptions.filter(result => result.success)).toHaveLength(1);
    await expect(isDiscountValid(free)).resolves.toMatchObject({
      valid: false,
      reason: 'redeemed',
    });
  } finally {
    sqlite.close();
  }
});
