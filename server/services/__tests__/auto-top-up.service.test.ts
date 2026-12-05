import { describe, expect, test } from 'vitest';
import {
  isAutoTopUpEligibleBalance,
  isAutoTopUpPayableStatus,
  isStaleAutoTopUpLease,
  parseAutoTopUpBalance,
} from '../auto-top-up.service';

describe('auto top-up helpers', () => {
  test('matches below-threshold disclosure and accepts only payable Stripe states', () => {
    expect(isAutoTopUpEligibleBalance(24, 25)).toBe(true);
    expect(isAutoTopUpEligibleBalance(25, 25)).toBe(false);
    expect(isAutoTopUpPayableStatus('succeeded')).toBe(true);
    expect(isAutoTopUpPayableStatus('processing')).toBe(true);
    for (const status of ['requires_action', 'requires_payment_method', 'canceled']) {
      expect(isAutoTopUpPayableStatus(status)).toBe(false);
    }
    const now = new Date('2026-07-11T12:10:00.000Z');
    expect(isStaleAutoTopUpLease('2026-07-11T12:04:59.000Z', now)).toBe(true);
    expect(isStaleAutoTopUpLease('2026-07-11T12:05:01.000Z', now)).toBe(false);
    expect(parseAutoTopUpBalance(0)).toBe(0);
    expect(() => parseAutoTopUpBalance(null)).toThrow('missing credit balance');
    expect(() => parseAutoTopUpBalance('not-a-number')).toThrow('invalid credit balance');
  });
});
