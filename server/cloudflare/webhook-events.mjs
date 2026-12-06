const retryLimit = 3;
const leaseMs = 5 * 60 * 1000;

export class D1WebhookEvents {
  constructor(db) {
    this.db = db;
  }

  async checkAndClaimEvent(eventId, eventType, payload) {
    const serialized = JSON.stringify(payload);
    if (serialized === undefined) throw new TypeError('Stripe event payload is required');

    const [claim, existing] = await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO webhook_events (id, event_id, event_type, payload)
           VALUES (?, ?, ?, ?) ON CONFLICT(event_id) DO NOTHING`
        )
        .bind(crypto.randomUUID(), eventId, eventType, serialized),
      this.db.prepare('SELECT status FROM webhook_events WHERE event_id = ?').bind(eventId),
    ]);

    if (claim.meta.changes === 1) return { isNew: true };
    return { isNew: false, existingStatus: existing.results[0].status };
  }

  async deliveryProof(eventId, eventType) {
    const row = await this.db
      .prepare(
        `SELECT id FROM webhook_events
       WHERE event_id=? AND event_type=? AND status IN ('completed','unrecoverable')`
      )
      .bind(eventId, eventType)
      .first();
    return row ? 'Stripe receipt ' + row.id : null;
  }

  markEventCompleted(eventId) {
    return this.#finish(eventId, 'completed', null, 0);
  }

  markEventFailed(eventId, errorMessage) {
    return this.#finish(eventId, 'failed', errorMessage, 1);
  }

  markEventUnrecoverable(eventId, eventType) {
    return this.#finish(eventId, 'unrecoverable', `Unhandled event type: ${eventType}`, 0);
  }

  async claimRecovery(now = new Date()) {
    const at = now.toISOString();
    const cutoff = new Date(now.getTime() - leaseMs).toISOString();
    return this.db
      .prepare(
        `UPDATE webhook_events SET status = 'processing', last_retry_at = ?, updated_at = ?
         WHERE id = (
           SELECT id FROM webhook_events
           WHERE recoverable = 1 AND coalesce(retry_count, 0) < ?
             AND (status = 'failed' OR (status = 'processing'
               AND julianday(coalesce(updated_at, created_at)) < julianday(?)))
             AND (last_retry_at IS NULL OR julianday(last_retry_at) < julianday(?))
           ORDER BY created_at, id LIMIT 1
         ) RETURNING id, event_id, event_type, coalesce(retry_count, 0) AS retry_count, last_retry_at`
      )
      .bind(at, at, retryLimit, cutoff, cutoff)
      .first();
  }

  async finishRecovery(claim, status, errorMessage, now = new Date()) {
    const at = now.toISOString();
    const count = claim.retry_count + 1;
    const next = status === 'failed' && count >= retryLimit ? 'unrecoverable' : status;
    const row = await this.db
      .prepare(
        `UPDATE webhook_events
         SET status = ?, retry_count = ?, error_message = ?, recoverable = ?,
           updated_at = ?, completed_at = ?
         WHERE id = ? AND status = 'processing' AND last_retry_at = ? RETURNING status`
      )
      .bind(
        next,
        count,
        errorMessage,
        Number(next === 'failed'),
        at,
        next === 'failed' ? null : at,
        claim.id,
        claim.last_retry_at
      )
      .first();
    return row?.status ?? false;
  }

  async #finish(eventId, status, errorMessage, recoverable) {
    const now = new Date().toISOString();
    await this.db
      .prepare(
        `UPDATE webhook_events SET status = ?, error_message = ?, recoverable = ?,
           completed_at = ?, updated_at = ?, last_retry_at = NULL
         WHERE event_id = ? AND status = 'processing' AND last_retry_at IS NULL`
      )
      .bind(status, errorMessage, recoverable, now, now, eventId)
      .run();
  }
}
