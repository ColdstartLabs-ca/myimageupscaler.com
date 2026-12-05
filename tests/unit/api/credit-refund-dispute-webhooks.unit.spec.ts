import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { PaymentHandler } from '../../../app/api/webhooks/stripe/handlers/payment.handler';
import { DisputeHandler } from '../../../app/api/webhooks/stripe/handlers/dispute.handler';
import Stripe from 'stripe';

import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import { configuredCreditAuthority } from '@server/cloudflare/credit-authority-binding';
import { applyD1Dispute } from '@server/cloudflare/dispute-events';

vi.mock('@server/cloudflare/account-database', () => ({ configuredApplicationDatabase: vi.fn() }));
vi.mock('@server/cloudflare/credit-authority-binding', () => ({
  configuredCreditAuthority: vi.fn(),
}));
vi.mock('@server/cloudflare/dispute-events', () => ({ applyD1Dispute: vi.fn() }));
vi.mock('@server/cloudflare/subscription-invoice', () => ({
  applyD1SubscriptionInvoice: vi.fn(),
  recordD1RetentionRefund: vi.fn(),
}));

vi.mock('@server/stripe', () => ({
  stripe: {
    charges: {
      retrieve: vi.fn(),
    },
    // Credit packs and auto top-ups have no invoice, so the refund path finds none.
    invoicePayments: { list: vi.fn().mockResolvedValue({ data: [], has_more: false }) },
    paymentIntents: { retrieve: vi.fn().mockResolvedValue({ metadata: {} }) },
  },
}));

// Type for charge with invoice property
interface IStripeChargeExtended extends Stripe.Charge {
  invoice?: string | null;
}

describe('Credit Refund Webhook Handlers', () => {
  let consoleSpy: {
    log: ReturnType<typeof vi.spyOn>;
    error: ReturnType<typeof vi.spyOn>;
    warn: ReturnType<typeof vi.spyOn>;
  };

  const mockCustomerId = 'cus_test_123';
  const mockUserId = 'user_test_123';
  const mockChargeId = 'ch_test_123';
  const mockInvoiceId = 'in_test_123';
  const mockPaymentIntentId = 'pi_test_123';

  const clawbackCreditGrant = vi.fn();
  const flush = vi.fn();
  const bind = vi.fn();
  const batch = vi.fn();

  function ownerFound() {
    batch.mockResolvedValue([{ results: [{ id: mockUserId }] }]);
  }

  function ownerMissing() {
    batch.mockResolvedValue([{ results: [] }]);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    clawbackCreditGrant.mockResolvedValue({ outcome: 'clawed_back' });
    flush.mockResolvedValue(undefined);
    vi.mocked(configuredCreditAuthority).mockReturnValue({
      authority: { clawbackCreditGrant, flush },
      env: {},
    });
    vi.mocked(configuredApplicationDatabase).mockReturnValue({
      prepare: () => ({ bind }),
      batch,
    } as never);
    ownerFound();
    consoleSpy = {
      log: vi.spyOn(console, 'log').mockImplementation(() => {}),
      error: vi.spyOn(console, 'error').mockImplementation(() => {}),
      warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
    };
  });

  afterEach(() => {
    Object.values(consoleSpy).forEach(spy => spy.mockRestore());
  });

  describe('PaymentHandler.handleChargeRefunded', () => {
    test('uses the verified D1 owner and durable original reference for an expanded PaymentIntent', async () => {
      clawbackCreditGrant.mockResolvedValue({ outcome: 'replayed' });
      const charge = {
        id: mockChargeId,
        customer: { id: mockCustomerId },
        amount_refunded: 499,
        payment_intent: { id: mockPaymentIntentId, metadata: { auto_top_up: 'true' } },
      } as unknown as Stripe.Charge;
      await PaymentHandler.handleChargeRefunded(charge);
      expect(bind).toHaveBeenCalledWith(mockCustomerId);
      expect(clawbackCreditGrant).toHaveBeenCalledWith(
        mockUserId,
        `auto_top_up:${mockPaymentIntentId}`,
        expect.stringContaining(mockChargeId)
      );
      expect(flush).toHaveBeenCalledOnce();
    });

    test('should clawback credits for invoice-based refunds using the invoice reference first', async () => {
      const charge: IStripeChargeExtended = {
        id: mockChargeId,
        customer: mockCustomerId as string,
        amount_refunded: 1000,
        invoice: mockInvoiceId,
        payment_intent: mockPaymentIntentId as string | Stripe.PaymentIntent,
      } as IStripeChargeExtended;

      await PaymentHandler.handleChargeRefunded(charge);

      expect(clawbackCreditGrant).toHaveBeenCalledTimes(1);
      expect(clawbackCreditGrant).toHaveBeenCalledWith(
        mockUserId,
        `invoice_${mockInvoiceId}`,
        `Refund for charge ${mockChargeId} (1000 cents)`
      );
      expect(flush).toHaveBeenCalledOnce();
      expect(consoleSpy.log).toHaveBeenCalledWith(
        '[CHARGE_REFUND] Processing refund for charge ch_test_123:',
        expect.any(Object)
      );
    });

    test('should clawback credit pack refunds through the payment intent reference', async () => {
      const charge: IStripeChargeExtended = {
        id: mockChargeId,
        customer: mockCustomerId as string,
        amount_refunded: 2000,
        invoice: null, // No invoice = credit pack
        payment_intent: mockPaymentIntentId as string | Stripe.PaymentIntent,
      } as IStripeChargeExtended;
      clawbackCreditGrant.mockImplementation(async (_user: string, reference: string) => ({
        outcome: reference === `pi_${mockPaymentIntentId}` ? 'clawed_back' : 'missing',
      }));

      await PaymentHandler.handleChargeRefunded(charge);

      expect(clawbackCreditGrant).toHaveBeenCalledWith(
        mockUserId,
        `pi_${mockPaymentIntentId}`,
        `Refund for charge ${mockChargeId} (2000 cents)`
      );
      expect(flush).toHaveBeenCalledOnce();
    });

    test('should skip when no refund amount', async () => {
      const charge: IStripeChargeExtended = {
        id: mockChargeId,
        customer: mockCustomerId as string,
        amount_refunded: 0,
        invoice: mockInvoiceId,
      } as IStripeChargeExtended;

      await PaymentHandler.handleChargeRefunded(charge);

      expect(clawbackCreditGrant).not.toHaveBeenCalled();
      expect(consoleSpy.log).toHaveBeenCalledWith(
        expect.stringContaining('has no refund amount, skipping')
      );
    });

    test('should throw when the profile is not found so Stripe retries', async () => {
      ownerMissing();
      const charge: IStripeChargeExtended = {
        id: mockChargeId,
        customer: mockCustomerId as string,
        amount_refunded: 1000,
        invoice: mockInvoiceId,
      } as IStripeChargeExtended;

      await expect(PaymentHandler.handleChargeRefunded(charge)).rejects.toThrow(
        'Profile not found for customer'
      );
      expect(clawbackCreditGrant).not.toHaveBeenCalled();
      expect(consoleSpy.error).toHaveBeenCalledWith(
        '[WEBHOOK_RETRY] No profile found for customer cus_test_123',
        expect.any(Object)
      );
    });

    test('should throw when no original credit grant matches any reference', async () => {
      clawbackCreditGrant.mockResolvedValue({ outcome: 'missing' });
      const charge: IStripeChargeExtended = {
        id: mockChargeId,
        customer: mockCustomerId as string,
        amount_refunded: 1000,
        invoice: mockInvoiceId,
        payment_intent: mockPaymentIntentId as string | Stripe.PaymentIntent,
      } as IStripeChargeExtended;

      await expect(PaymentHandler.handleChargeRefunded(charge)).rejects.toThrow(
        'Original Stripe credit grant not found for refund'
      );
      expect(clawbackCreditGrant.mock.calls.map(call => call[1])).toEqual([
        `invoice_${mockInvoiceId}`,
        `pi_${mockPaymentIntentId}`,
        `session_${mockChargeId}`,
        `auto_top_up:${mockPaymentIntentId}`,
      ]);
      expect(flush).not.toHaveBeenCalled();
    });

    test('falls back to the session reference when the charge has no invoice and no payment intent', async () => {
      const charge: IStripeChargeExtended = {
        id: mockChargeId,
        customer: mockCustomerId as string,
        amount_refunded: 1000,
        invoice: null,
        payment_intent: null,
      } as IStripeChargeExtended;

      await PaymentHandler.handleChargeRefunded(charge);

      expect(clawbackCreditGrant).toHaveBeenCalledWith(
        mockUserId,
        `session_${mockChargeId}`,
        `Refund for charge ${mockChargeId} (1000 cents)`
      );
    });
  });

  describe('PaymentHandler.handleInvoicePaymentRefunded', () => {
    test('should clawback credits using invoice reference', async () => {
      const invoice = {
        id: mockInvoiceId,
        customer: mockCustomerId as string,
      } as Stripe.Invoice;

      await PaymentHandler.handleInvoicePaymentRefunded(invoice);

      expect(clawbackCreditGrant).toHaveBeenCalledWith(
        mockUserId,
        `invoice_${mockInvoiceId}`,
        `Invoice refund: ${mockInvoiceId}`
      );
      expect(consoleSpy.log).toHaveBeenCalledWith(
        '[INVOICE_REFUND] Invoice in_test_123 payment refunded'
      );
    });

    test('should throw when the profile is not found so Stripe retries', async () => {
      ownerMissing();
      const invoice = {
        id: mockInvoiceId,
        customer: mockCustomerId as string,
      } as Stripe.Invoice;

      await expect(PaymentHandler.handleInvoicePaymentRefunded(invoice)).rejects.toThrow(
        'Profile not found for customer'
      );
      expect(clawbackCreditGrant).not.toHaveBeenCalled();
      expect(consoleSpy.error).toHaveBeenCalledWith(
        '[WEBHOOK_RETRY] No profile found for customer cus_test_123',
        expect.any(Object)
      );
    });

    test('should throw when the original grant is missing', async () => {
      clawbackCreditGrant.mockResolvedValue({ outcome: 'missing' });
      const invoice = {
        id: mockInvoiceId,
        customer: mockCustomerId as string,
      } as Stripe.Invoice;

      await expect(PaymentHandler.handleInvoicePaymentRefunded(invoice)).rejects.toThrow(
        'Original Stripe credit grant not found for refund'
      );
    });
  });
});

describe('Dispute Webhook Handlers', () => {
  const database = { prepare: vi.fn(), batch: vi.fn() };
  const dispute = { id: 'dp_test_123', charge: 'ch_test_123', status: 'needs_response' };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(configuredApplicationDatabase).mockReturnValue(database as never);
    vi.mocked(applyD1Dispute).mockResolvedValue(undefined);
  });

  test.each([
    ['handleChargeDisputeCreated', 'created'],
    ['handleChargeDisputeUpdated', 'updated'],
    ['handleChargeDisputeClosed', 'closed'],
  ] as const)('%s applies the dispute to D1 as "%s"', async (method, kind) => {
    await DisputeHandler[method](dispute as unknown as Stripe.Dispute);

    expect(applyD1Dispute).toHaveBeenCalledWith(database, dispute, kind);
  });

  test('propagates a D1 failure so Stripe retries the delivery', async () => {
    vi.mocked(applyD1Dispute).mockRejectedValue(new Error('Invalid Stripe dispute'));

    await expect(
      DisputeHandler.handleChargeDisputeCreated(dispute as unknown as Stripe.Dispute)
    ).rejects.toThrow('Invalid Stripe dispute');
  });
});
