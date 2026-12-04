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

  markEventCompleted(eventId) {
    return this.#finish(eventId, 'completed', null, 0);
  }

  markEventFailed(eventId, errorMessage) {
    return this.#finish(eventId, 'failed', errorMessage, 1);
  }

  markEventUnrecoverable(eventId, eventType) {
    return this.#finish(eventId, 'unrecoverable', `Unhandled event type: ${eventType}`, 0);
  }

  async #finish(eventId, status, errorMessage, recoverable) {
    const now = new Date().toISOString();
    await this.db
      .prepare(
        `UPDATE webhook_events SET status = ?, error_message = ?, recoverable = ?,
           completed_at = ?, updated_at = ?, last_retry_at = NULL
         WHERE event_id = ? AND status = 'processing'`
      )
      .bind(status, errorMessage, recoverable, now, now, eventId)
      .run();
  }
}
