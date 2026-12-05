const leaseDurationMs = 60_000;

export class CutoverWebhookInbox {
  constructor(db) {
    this.db = db;
  }

  async enqueue(event, epoch) {
    if (typeof event?.id !== 'string' || !event.id.trim())
      throw new Error('Stripe event ID is required');
    await this.db
      .prepare(
        `INSERT INTO cutover_webhook_inbox (event_id, payload, epoch, received_at)
         VALUES (?, ?, ?, ?) ON CONFLICT(event_id) DO NOTHING`
      )
      .bind(event.id, JSON.stringify(event), epoch, Date.now())
      .run();
  }

  async claim(now = Date.now(), eventId) {
    const leaseId = crypto.randomUUID();
    const expiresAt = now + leaseDurationMs;
    const row = await this.db
      .prepare(
        `UPDATE cutover_webhook_inbox SET lease_id = ?, lease_expires_at = ?
         WHERE event_id = (
           SELECT event_id FROM cutover_webhook_inbox
           WHERE delivered_at IS NULL AND (lease_expires_at IS NULL OR lease_expires_at <= ?)
           ${eventId ? 'AND event_id = ?' : ''}
           ORDER BY received_at, event_id LIMIT 1
         ) RETURNING payload, epoch`
      )
      .bind(leaseId, expiresAt, now, ...(eventId ? [eventId] : []))
      .first();

    if (!row) return null;
    return { event: JSON.parse(row.payload), receivedEpoch: row.epoch, leaseId, expiresAt };
  }

  async acknowledge(eventId, leaseId, proof) {
    if (typeof proof !== 'string' || !proof.trim()) throw new Error('Delivery proof is required');
    const result = await this.db
      .prepare(
        `UPDATE cutover_webhook_inbox SET delivered_at = COALESCE(delivered_at, ?), delivery_proof = ?
         WHERE event_id = ? AND lease_id = ? AND (delivered_at IS NULL OR delivery_proof = ?)`
      )
      .bind(Date.now(), proof, eventId, leaseId, proof)
      .run();
    return result.meta.changes === 1;
  }

  /**
   * @param {(event: import('stripe').Stripe.Event, receivedEpoch: number) => Promise<string>} deliver
   * @param {{now?: number, eventId?: string}} [options]
   */
  async replayOne(deliver, { now = Date.now(), eventId } = {}) {
    const lease = await this.claim(now, eventId);
    if (!lease) return null;

    const proof = await deliver(lease.event, lease.receivedEpoch);
    if (!(await this.acknowledge(lease.event.id, lease.leaseId, proof))) {
      throw new Error('Webhook delivery lease changed before it could be acknowledged');
    }
    return { eventId: lease.event.id, receivedEpoch: lease.receivedEpoch };
  }
}
