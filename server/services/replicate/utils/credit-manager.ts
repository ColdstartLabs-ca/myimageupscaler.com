import { configuredCreditAuthority } from '@server/cloudflare/credit-authority-binding';
import { createHash, randomUUID } from 'node:crypto';
import { InsufficientCreditsError } from '../../image-generation.service';
import type { ICreditDeduction } from '../../image-processor.interface';
import { getEmailLifecycleService } from '@server/services/email-lifecycle.service';

/**
 * Result of a credit operation
 */
export interface ICreditOperationResult {
  success: boolean;
  newBalance: number;
  jobId: string;
}

export interface IDeliverableReservationOutput {
  imageUrl: string;
  mimeType: string;
  expiresAt: string | null;
  /** Server-only lease identity; never serialize this to the browser. */
  leaseToken?: string;
}

export class AsyncDeliveryBusyError extends Error {
  constructor(public readonly retryAfter: number) {
    super('Generated output is being delivered in another request. Please retry shortly.');
    this.name = 'AsyncDeliveryBusyError';
  }
}

interface IAsyncDeliveryClaim {
  outcome: string;
  retry_at?: string;
  output_url?: string;
  output_mime_type?: string;
  output_expires_at?: string | null;
  lease_token?: string;
}

interface IAsyncDeliveryAuthority {
  claimAsyncDelivery(userId: string, jobId: string, hash: string): Promise<IAsyncDeliveryClaim>;
  acknowledgeAsyncDelivery(
    userId: string,
    jobId: string,
    hash: string,
    lease: string,
    output: { url: string; mimeType: string; expiresAt: string | null }
  ): Promise<{ outcome: string }>;
  releaseAsyncDelivery(
    userId: string,
    jobId: string,
    hash: string,
    lease: string
  ): Promise<boolean>;
}

interface ICreditDeductionBalances {
  new_total_balance?: number;
  consumed_subscription?: number;
  consumed_purchased?: number;
}

interface ISynchronousCreditAuthority {
  consumeCredits(
    userId: string,
    amount: number,
    jobId: string,
    description: string
  ): Promise<ICreditDeductionBalances>;
  refundReservation(userId: string, jobId: string, reason: string): Promise<boolean>;
}

/**
 * Credit Manager for Replicate Service
 *
 * Handles credit deduction and refund operations atomically
 */
export class CreditManager {
  /**
   * Deduct credits before processing
   *
   * @param userId - The user ID
   * @param amount - The amount of credits to deduct
   * @param provider - The provider name for description
   * @returns The new balance and job ID
   * @throws InsufficientCreditsError if user has insufficient credits
   * @throws Error if the credit authority call fails
   */
  async deductCredits(
    userId: string,
    amount: number,
    provider: string = 'Replicate',
    requestedJobId?: string
  ): Promise<ICreditDeduction> {
    const jobId = requestedJobId ?? randomUUID();

    const description = `Image processing via ${provider} (${amount} credits)`;
    const { authority } = configuredCreditAuthority<ISynchronousCreditAuthority>();
    let result: ICreditDeductionBalances;
    try {
      result = await authority.consumeCredits(userId, amount, jobId, description);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('Insufficient credits')) {
        const available = this.getAvailableCreditsFromError(message);
        await this.queueInsufficientCreditAlert(userId, amount, available);
        throw new InsufficientCreditsError(message, available);
      }
      throw new Error(`Failed to deduct credits: ${message}`);
    }

    const newBalance = result.new_total_balance ?? 0;
    const subscriptionAmount = result.consumed_subscription ?? amount;
    const purchasedAmount = result.consumed_purchased ?? 0;
    await this.queueLowBalanceAlert(userId, newBalance);

    return { amount, newBalance, jobId, subscriptionAmount, purchasedAmount };
  }

  async refundReservation(
    userId: string,
    deduction: Pick<
      ICreditDeduction,
      'amount' | 'jobId' | 'subscriptionAmount' | 'purchasedAmount'
    >,
    description = 'Credit refund for failed processing'
  ): Promise<boolean> {
    try {
      const { authority } = configuredCreditAuthority<ISynchronousCreditAuthority>();
      return await authority.refundReservation(userId, deduction.jobId, description);
    } catch (error) {
      console.error('Failed to refund credit reservation:', error);
      return false;
    }
  }

  // Synchronous reservations keep no durable output: only async jobs record deliverable output.
  async recordDeliverableOutput(
    _userId: string,
    _jobId: string,
    _output: {
      imageUrl?: string;
      mimeType?: string;
      expiresAt?: string | number;
      deliveryTokenHash: string;
    }
  ): Promise<boolean> {
    return false;
  }

  async retrieveDeliverableOutput(
    userId: string,
    jobId: string,
    deliveryToken: string
  ): Promise<IDeliverableReservationOutput | null> {
    const deliveryTokenHash = createHash('sha256').update(deliveryToken).digest('hex');
    const { authority } = configuredCreditAuthority<IAsyncDeliveryAuthority>();
    const asyncResult = await authority.claimAsyncDelivery(userId, jobId, deliveryTokenHash);
    if (asyncResult.outcome === 'busy') {
      const retryAt = asyncResult.retry_at ? Date.parse(asyncResult.retry_at) : NaN;
      throw new AsyncDeliveryBusyError(
        Number.isFinite(retryAt) ? Math.max(1, Math.ceil((retryAt - Date.now()) / 1000)) : 5
      );
    }
    if (asyncResult.outcome !== 'available') return null;
    if (!asyncResult.output_url || !asyncResult.lease_token) return null;
    return {
      imageUrl: asyncResult.output_url,
      mimeType: asyncResult.output_mime_type ?? 'image/png',
      expiresAt: asyncResult.output_expires_at ?? null,
      leaseToken: asyncResult.lease_token,
    };
  }

  async acknowledgeReceipt(
    userId: string,
    jobId: string,
    output: {
      imageUrl: string;
      mimeType?: string;
      expiresAt?: string | number | null;
      deliveryToken: string;
      leaseToken?: string;
    }
  ): Promise<boolean> {
    const expiresAt =
      typeof output.expiresAt === 'number'
        ? new Date(output.expiresAt).toISOString()
        : (output.expiresAt ?? null);
    const deliveryTokenHash = createHash('sha256').update(output.deliveryToken).digest('hex');
    // Synchronous reservations keep no durable output, so only leased async deliveries acknowledge.
    if (!output.leaseToken) return false;
    const { authority } = configuredCreditAuthority<IAsyncDeliveryAuthority>();
    const result = await authority.acknowledgeAsyncDelivery(
      userId,
      jobId,
      deliveryTokenHash,
      output.leaseToken,
      { url: output.imageUrl, mimeType: output.mimeType ?? 'image/png', expiresAt }
    );
    return result.outcome === 'acknowledged' || result.outcome === 'already_acknowledged';
  }

  async releaseDeliverableOutput(
    userId: string,
    jobId: string,
    deliveryToken: string,
    leaseToken?: string
  ): Promise<boolean> {
    if (!leaseToken) return true;
    const deliveryTokenHash = createHash('sha256').update(deliveryToken).digest('hex');
    const { authority } = configuredCreditAuthority<IAsyncDeliveryAuthority>();
    return authority.releaseAsyncDelivery(userId, jobId, deliveryTokenHash, leaseToken);
  }

  async reconcileStaleReservations(
    _staleAfterSeconds: number,
    _limit = 100
  ): Promise<{ refundedCount: number; quarantinedCount: number }> {
    // The credit authority admits async rows only, and asyncUpscaleService.reconcileDue recovers those.
    return { refundedCount: 0, quarantinedCount: 0 };
  }

  private async queueLowBalanceAlert(userId: string, newBalance: number): Promise<void> {
    if (newBalance > 3) return;
    try {
      await getEmailLifecycleService().queueLowCreditAlert({
        userId,
        creditsRemaining: newBalance,
        reason: newBalance <= 0 ? 'zero' : 'low',
      });
    } catch (error) {
      console.error('Failed to queue low credit lifecycle email:', error);
    }
  }

  private async queueInsufficientCreditAlert(
    userId: string,
    requiredCredits: number,
    creditsRemaining?: number
  ): Promise<void> {
    try {
      if (creditsRemaining === undefined) return;
      await getEmailLifecycleService().queueLowCreditAlert({
        userId,
        creditsRemaining,
        requiredCredits,
        reason: 'insufficient',
      });
    } catch (error) {
      console.error('Failed to queue insufficient credit lifecycle email:', error);
    }
  }

  private getAvailableCreditsFromError(message: string): number | undefined {
    const match = /Available:\s*(\d+)/i.exec(message);
    return match ? Number(match[1]) : undefined;
  }
}

/**
 * Singleton instance for convenience
 */
export const creditManager = new CreditManager();
