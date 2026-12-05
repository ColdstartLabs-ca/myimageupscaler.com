/**
 * Unit Tests: Webhook receipt state machine (D1WebhookEvents)
 *
 * States: processing -> completed | failed | unrecoverable.
 * A failed event is recoverable until the retry limit; a stale processing event is reclaimed
 * after the 5 minute lease.
 */

import { beforeEach, describe, expect, test, vi } from 'vitest';
import { D1WebhookEvents } from '@server/cloudflare/webhook-events.mjs';

interface IStatement {
  sql: string;
  values: unknown[];
}

function createDatabase() {
  const run = vi.fn().mockResolvedValue({});
  const first = vi.fn().mockResolvedValue(null);
  const batch = vi.fn();
  const statements: IStatement[] = [];
  const prepare = vi.fn((sql: string) => ({
    bind: (...values: unknown[]) => {
      const statement = { sql, values, run, first };
      statements.push({ sql, values });
      return statement;
    },
  }));
  return { db: { prepare, batch }, run, first, batch, statements };
}

describe('D1WebhookEvents state machine', () => {
  let fixture: ReturnType<typeof createDatabase>;
  let receipts: D1WebhookEvents;

  beforeEach(() => {
    fixture = createDatabase();
    receipts = new D1WebhookEvents(fixture.db);
  });

  describe('checkAndClaimEvent', () => {
    test('a new event is claimed in the processing state', async () => {
      fixture.batch.mockResolvedValue([{ meta: { changes: 1 } }, { results: [] }]);

      const result = await receipts.checkAndClaimEvent('evt_1', 'invoice.paid', { id: 'evt_1' });

      expect(result).toEqual({ isNew: true });
      expect(fixture.statements[0].sql).toContain('ON CONFLICT(event_id) DO NOTHING');
      expect(fixture.statements[0].values.slice(1)).toEqual([
        'evt_1',
        'invoice.paid',
        JSON.stringify({ id: 'evt_1' }),
      ]);
    });

    test.each(['completed', 'processing', 'failed', 'unrecoverable'])(
      'a duplicate in the %s state is not claimed again and reports its status',
      async status => {
        fixture.batch.mockResolvedValue([{ meta: { changes: 0 } }, { results: [{ status }] }]);

        const result = await receipts.checkAndClaimEvent('evt_1', 'invoice.paid', {});

        expect(result).toEqual({ isNew: false, existingStatus: status });
      }
    );

    test('a storage error is thrown so Stripe retries the delivery', async () => {
      fixture.batch.mockRejectedValue(new Error('D1 unavailable'));

      await expect(receipts.checkAndClaimEvent('evt_1', 'invoice.paid', {})).rejects.toThrow(
        'D1 unavailable'
      );
    });

    test('rejects a payload that cannot be serialized', async () => {
      await expect(receipts.checkAndClaimEvent('evt_1', 'invoice.paid', undefined)).rejects.toThrow(
        'Stripe event payload is required'
      );
      expect(fixture.batch).not.toHaveBeenCalled();
    });
  });

  describe('terminal transitions', () => {
    test('processing -> completed is not recoverable', async () => {
      await receipts.markEventCompleted('evt_1');

      const [status, message, recoverable] = fixture.statements[0].values;
      expect([status, message, recoverable]).toEqual(['completed', null, 0]);
      expect(fixture.statements[0].sql).toContain("status = 'processing'");
    });

    test('processing -> failed stores the error and stays recoverable', async () => {
      await receipts.markEventFailed('evt_1', 'handler failed');

      const [status, message, recoverable] = fixture.statements[0].values;
      expect([status, message, recoverable]).toEqual(['failed', 'handler failed', 1]);
    });

    test('processing -> unrecoverable records the unhandled type and is excluded from recovery', async () => {
      await receipts.markEventUnrecoverable('evt_1', 'foo.bar');

      const [status, message, recoverable] = fixture.statements[0].values;
      expect([status, message, recoverable]).toEqual([
        'unrecoverable',
        'Unhandled event type: foo.bar',
        0,
      ]);
    });
  });

  describe('deliveryProof', () => {
    test('returns a receipt only for a terminal event with the same type', async () => {
      fixture.first.mockResolvedValueOnce({ id: 'row-1' });
      expect(await receipts.deliveryProof('evt_1', 'invoice.paid')).toBe('Stripe receipt row-1');
      expect(fixture.statements[0].sql).toContain("status IN ('completed','unrecoverable')");
      expect(fixture.statements[0].values).toEqual(['evt_1', 'invoice.paid']);

      fixture.first.mockResolvedValueOnce(null);
      expect(await receipts.deliveryProof('evt_2', 'invoice.paid')).toBeNull();
    });
  });

  describe('recovery', () => {
    test('claims only recoverable failed events or processing events past the 5 minute lease', async () => {
      const now = new Date('2026-12-05T12:00:00.000Z');

      await receipts.claimRecovery(now);

      const [at, , limit, cutoff] = fixture.statements[0].values;
      expect(at).toBe('2026-12-05T12:00:00.000Z');
      expect(limit).toBe(3);
      expect(cutoff).toBe('2026-12-05T11:55:00.000Z');
      expect(fixture.statements[0].sql).toContain('recoverable = 1');
      expect(fixture.statements[0].sql).toContain("status = 'failed'");
    });

    test('a failed replay below the retry limit stays failed and recoverable', async () => {
      fixture.first.mockResolvedValue({ status: 'failed' });

      const outcome = await receipts.finishRecovery(
        { id: 'row-1', retry_count: 0, last_retry_at: 'x' },
        'failed',
        'boom'
      );

      expect(outcome).toBe('failed');
      const [status, count, , recoverable] = fixture.statements[0].values;
      expect([status, count, recoverable]).toEqual(['failed', 1, 1]);
    });

    test('a failed replay at the retry limit becomes unrecoverable', async () => {
      fixture.first.mockResolvedValue({ status: 'unrecoverable' });

      await receipts.finishRecovery(
        { id: 'row-1', retry_count: 2, last_retry_at: 'x' },
        'failed',
        'boom'
      );

      const [status, count, , recoverable] = fixture.statements[0].values;
      expect([status, count, recoverable]).toEqual(['unrecoverable', 3, 0]);
    });

    test('a lost claim reports false so the result is not counted', async () => {
      fixture.first.mockResolvedValue(null);

      expect(
        await receipts.finishRecovery(
          { id: 'row-1', retry_count: 0, last_retry_at: 'x' },
          'completed',
          null
        )
      ).toBe(false);
    });
  });
});
