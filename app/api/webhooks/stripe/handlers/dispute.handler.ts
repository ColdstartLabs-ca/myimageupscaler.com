import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import { applyD1Dispute } from '@server/cloudflare/dispute-events';
import Stripe from 'stripe';

/**
 * Dispute Handler
 * Handles Stripe charge disputes with credit holds and account flagging
 */
export class DisputeHandler {
  /**
   * Handle charge dispute created - immediate credit hold and account flagging
   */
  static async handleChargeDisputeCreated(dispute: Stripe.Dispute): Promise<void> {
    return applyD1Dispute(configuredApplicationDatabase(), dispute, 'created');
  }

  /**
   * Handle dispute updated - track status changes
   */
  static async handleChargeDisputeUpdated(dispute: Stripe.Dispute): Promise<void> {
    return applyD1Dispute(configuredApplicationDatabase(), dispute, 'updated');
  }

  /**
   * Handle dispute closed - final resolution
   */
  static async handleChargeDisputeClosed(dispute: Stripe.Dispute): Promise<void> {
    return applyD1Dispute(configuredApplicationDatabase(), dispute, 'closed');
  }
}
