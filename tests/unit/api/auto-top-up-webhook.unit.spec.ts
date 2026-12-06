import { beforeEach, describe, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';

const {
  sendMock,
  retrieveMock,
  trackServerEventMock,
  configuredApplicationDatabase,
  activateD1AutoTopUpConsent,
  expireD1AutoTopUpConsent,
  settleSuccess,
  settleFailure,
  readBillingEmail,
  notifyFailure,
  clawbackCreditGrant,
  flush,
  recordD1RetentionRefund,
} = vi.hoisted(() => ({
  sendMock: vi.fn(),
  retrieveMock: vi.fn(),
  trackServerEventMock: vi.fn(),
  configuredApplicationDatabase: vi.fn(),
  activateD1AutoTopUpConsent: vi.fn(),
  expireD1AutoTopUpConsent: vi.fn(),
  settleSuccess: vi.fn(),
  settleFailure: vi.fn(),
  readBillingEmail: vi.fn(),
  notifyFailure: vi.fn(),
  clawbackCreditGrant: vi.fn(),
  flush: vi.fn(),
  recordD1RetentionRefund: vi.fn(),
}));

vi.mock('@server/cloudflare/account-database', () => ({ configuredApplicationDatabase }));
vi.mock('@server/cloudflare/auto-top-up-settings', () => ({
  activateD1AutoTopUpConsent,
  expireD1AutoTopUpConsent,
}));
vi.mock('@server/cloudflare/auto-top-up-settlement', () => ({
  settleD1AutoTopUpSuccess: settleSuccess,
  settleD1AutoTopUpFailure: settleFailure,
  readD1BillingEmail: readBillingEmail,
}));
vi.mock('@server/services/auto-top-up-notification.service', () => ({
  notifyAutoTopUpFailure: notifyFailure,
}));
vi.mock('@server/cloudflare/credit-authority-binding', () => ({
  configuredCreditAuthority: () => ({ authority: { clawbackCreditGrant, flush }, env: {} }),
}));
vi.mock('@server/cloudflare/subscription-invoice', () => ({
  applyD1SubscriptionInvoice: vi.fn(),
  recordD1RetentionRefund,
}));
vi.mock('@server/services/email.service', () => ({ getEmailService: () => ({ send: sendMock }) }));
vi.mock('@server/stripe', () => ({
  stripe: { paymentIntents: { retrieve: retrieveMock }, subscriptions: { retrieve: vi.fn() } },
}));
vi.mock('@server/analytics', () => ({
  trackServerEvent: trackServerEventMock,
  trackRevenue: vi.fn(),
}));
vi.mock('@server/analytics/paymentRecovery', () => ({
  recordPaymentFailure: vi.fn(),
  trackPaymentRecovered: vi.fn(),
}));
vi.mock('@shared/config/stripe', () => ({
  assertKnownPriceId: vi.fn(),
  getPlanForPriceId: vi.fn(),
  resolvePlanOrPack: vi.fn(),
}));
vi.mock('@shared/config/pricing-regions', () => ({ getBasePriceIdByPlanKey: vi.fn() }));
vi.mock('@server/services/email-lifecycle.service', () => ({
  getEmailLifecycleService: () => ({ queueLifecycleEmail: vi.fn() }),
}));
vi.mock('@server/services/revenue-recovery.service', () => ({
  getRevenueRecoveryService: vi.fn(),
}));
vi.mock('@server/services/engagement-discount.service', () => ({ redeemDiscount: vi.fn() }));
vi.mock('@/lib/pricing-bandit', () => ({ recordBanditConversion: vi.fn() }));
vi.mock('@lib/experiments', () => ({ recordExperimentReward: vi.fn() }));

import { PaymentHandler } from '@app/api/webhooks/stripe/handlers/payment.handler';

function autoTopUpIntent(status: Stripe.PaymentIntent.Status = 'succeeded') {
  return {
    id: 'pi_old',
    status,
    amount_received: 1499,
    amount: 1499,
    currency: 'usd',
    customer: 'cus_1',
    metadata: {
      auto_top_up: 'true',
      auto_top_up_attempt_id: 'attempt-old',
      auto_top_up_user_id: 'user-1',
      auto_top_up_pack_key: 'medium',
    },
    last_payment_error: { decline_code: 'insufficient_funds' },
  } as unknown as Stripe.PaymentIntent;
}

describe('auto top-up webhook convergence', () => {
  const d1 = {
    prepare: vi.fn(() => ({ bind: vi.fn() })),
    batch: vi.fn().mockResolvedValue([{ results: [{ id: 'user-1' }] }]),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    configuredApplicationDatabase.mockReturnValue(d1);
    sendMock.mockResolvedValue({ success: true });
    trackServerEventMock.mockResolvedValue(true);
    readBillingEmail.mockResolvedValue('buyer@example.com');
    notifyFailure.mockResolvedValue(undefined);
    clawbackCreditGrant.mockResolvedValue({ outcome: 'clawed_back' });
    flush.mockResolvedValue(undefined);
    d1.batch.mockResolvedValue([{ results: [{ id: 'user-1' }] }]);
  });

  it('settles a delayed success from the immutable attempt and sends the receipt', async () => {
    settleSuccess.mockResolvedValue({
      attempt: { pack_key: 'medium', credits: 200 },
      fresh: true,
    });
    await PaymentHandler.handlePaymentIntentSucceeded(autoTopUpIntent());
    expect(settleSuccess).toHaveBeenCalledWith(d1, expect.anything(), 'user-1', 'attempt-old');
    expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({ template: 'payment-success' }));
    expect(trackServerEventMock).toHaveBeenCalledWith(
      'auto_top_up_succeeded',
      expect.objectContaining({ attemptId: 'attempt-old', packKey: 'medium' }),
      expect.objectContaining({ userId: 'user-1' })
    );
  });

  it('requires the paid intent to match the D1 consent and saved payment method', async () => {
    activateD1AutoTopUpConsent.mockResolvedValue(true);
    const activate = (
      PaymentHandler as unknown as {
        activateAutoTopUpConsent(session: Stripe.Checkout.Session, userId: string): Promise<void>;
      }
    ).activateAutoTopUpConsent.bind(PaymentHandler);
    const session = {
      id: 'cs_paid',
      mode: 'payment',
      payment_status: 'paid',
      payment_intent: 'pi_checkout',
      customer: 'cus_1',
      metadata: { auto_top_up_consent_version: 'consent-v1' },
    } as unknown as Stripe.Checkout.Session;
    const intent = {
      id: 'pi_checkout',
      status: 'succeeded',
      customer: 'cus_1',
      setup_future_usage: 'off_session',
      payment_method: 'pm_saved',
      metadata: { user_id: 'user-1', auto_top_up_consent_version: 'consent-v1' },
    };
    retrieveMock.mockResolvedValue({ ...intent, customer: 'cus_other' });
    await expect(activate(session, 'user-1')).rejects.toThrow('Auto top-up payment did not match');
    expect(activateD1AutoTopUpConsent).not.toHaveBeenCalled();
    retrieveMock.mockResolvedValue(intent);
    await activate(session, 'user-1');
    expect(activateD1AutoTopUpConsent).toHaveBeenCalledWith(
      d1,
      {
        userId: 'user-1',
        sessionId: 'cs_paid',
        customerId: 'cus_1',
        consentVersion: 'consent-v1',
      },
      'pm_saved'
    );
    expect(trackServerEventMock).toHaveBeenCalledWith(
      'auto_top_up_opted_in',
      { checkoutSessionId: 'cs_paid' },
      expect.objectContaining({ userId: 'user-1' })
    );
  });

  it('does not send a second receipt when the attempt was already finalized', async () => {
    settleSuccess.mockResolvedValue({
      attempt: { pack_key: 'medium', credits: 200 },
      fresh: false,
    });
    await PaymentHandler.handlePaymentIntentSucceeded(autoTopUpIntent());
    expect(sendMock).not.toHaveBeenCalled();
    expect(trackServerEventMock).not.toHaveBeenCalledWith(
      'auto_top_up_succeeded',
      expect.anything(),
      expect.anything()
    );
  });

  it('propagates failed-attempt storage errors and never grants credits', async () => {
    settleFailure.mockRejectedValue(new Error('database unavailable'));
    await expect(
      PaymentHandler.handlePaymentIntentFailed(autoTopUpIntent('requires_payment_method'))
    ).rejects.toThrow('database unavailable');
    expect(settleSuccess).not.toHaveBeenCalled();
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('marks a decline, releases its lease, and sends a notice without granting credits', async () => {
    settleFailure.mockResolvedValue(3);
    await PaymentHandler.handlePaymentIntentFailed(autoTopUpIntent('requires_payment_method'));
    expect(settleSuccess).not.toHaveBeenCalled();
    expect(notifyFailure).toHaveBeenCalledWith('user-1', 3, 'attempt-old', d1);
    expect(trackServerEventMock).toHaveBeenCalledWith(
      'auto_top_up_declined',
      expect.objectContaining({ attemptId: 'attempt-old', consecutiveFailures: 3 }),
      expect.objectContaining({ userId: 'user-1' })
    );
    expect(trackServerEventMock).not.toHaveBeenCalledWith(
      'payment_failed',
      expect.anything(),
      expect.anything()
    );
  });

  it('does not emit duplicate decline analytics or email after finalization was already claimed', async () => {
    settleFailure.mockResolvedValue(null);

    await PaymentHandler.handlePaymentIntentFailed(autoTopUpIntent('requires_payment_method'));

    expect(notifyFailure).not.toHaveBeenCalled();
    expect(trackServerEventMock).not.toHaveBeenCalledWith(
      'auto_top_up_declined',
      expect.anything(),
      expect.anything()
    );
    expect(trackServerEventMock).not.toHaveBeenCalledWith(
      'payment_failed',
      expect.anything(),
      expect.anything()
    );
  });

  it('attributes an auto top-up refund to the rollout cohort', async () => {
    retrieveMock.mockResolvedValue({
      id: 'pi_auto_refund',
      metadata: { auto_top_up: 'true', auto_top_up_user_id: 'user-1' },
    });

    await PaymentHandler.handleChargeRefunded({
      id: 'ch_refund',
      customer: 'cus_1',
      amount_refunded: 1499,
      currency: 'usd',
      invoice: 'in_1',
      payment_intent: 'pi_auto_refund',
    } as unknown as Stripe.Charge);

    expect(trackServerEventMock).toHaveBeenCalledWith(
      'auto_top_up_refunded',
      expect.objectContaining({ refundAmount: 1499, paymentIntentId: 'pi_auto_refund' }),
      expect.objectContaining({ userId: 'user-1' })
    );
    expect(clawbackCreditGrant).toHaveBeenCalled();
  });

  it('attributes a prompted repeat-purchase refund to the rollout cohort', async () => {
    retrieveMock.mockResolvedValue({
      id: 'pi_repeat_refund',
      metadata: { checkout_trigger: 'repeat_purchase_prompt', user_id: 'user-1' },
    });

    await PaymentHandler.handleChargeRefunded({
      id: 'ch_repeat_refund',
      customer: 'cus_1',
      amount_refunded: 1499,
      currency: 'usd',
      invoice: 'in_2',
      payment_intent: 'pi_repeat_refund',
    } as unknown as Stripe.Charge);

    expect(trackServerEventMock).toHaveBeenCalledWith(
      'repeat_purchase_refunded',
      expect.objectContaining({ paymentIntentId: 'pi_repeat_refund' }),
      expect.objectContaining({ userId: 'user-1' })
    );
  });
});
