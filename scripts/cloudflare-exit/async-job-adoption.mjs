// Cutover step: after the final delta lands in D1, hand every in-flight async upscale from the
// fenced PostgreSQL source to the CreditAuthority, then prove the authority owns each one.
// `authority(method, ...args)` calls the CreditAuthority and throws on failure.
export async function adoptInFlightAsyncJobs(database, authority) {
  // The drained fence leaves no live sync request, so a processing sync reservation is a crashed
  // one with no refund path in the CreditAuthority. Refund it at the source before the final delta.
  const stranded = await database.query(
    `SELECT job_id FROM public.processing_credit_reservations
     WHERE status = 'processing' AND refund_transaction_id IS NULL AND execution_mode IS NULL
     ORDER BY job_id`
  );
  if (stranded.rows.length)
    throw new Error(
      'Refund stranded sync reservations first: ' + stranded.rows.map(row => row.job_id).join(', ')
    );
  const { rows } = await database.query(
    `SELECT r.job_id, r.user_id, r.request_fingerprint,
            r.observation_lease_token, r.observation_lease_expires_at,
            r.delivery_lease_token, r.delivery_lease_expires_at,
            r.batch_window_start, b.count AS batch_count
     FROM public.processing_credit_reservations r
     LEFT JOIN public.batch_usage b
       ON b.user_id = r.user_id AND b.window_start = r.batch_window_start
     WHERE r.status = 'processing' AND r.refund_transaction_id IS NULL
       AND r.execution_mode = 'replicate_async_v1'
     ORDER BY r.job_id`
  );
  const result = { imported: [], replayed: [] };
  for (const job of rows) {
    if (job.batch_count > 0)
      await authority(
        'importBatchUsage',
        job.user_id,
        job.batch_window_start.getTime(),
        job.batch_count
      );
    const delivery = job.delivery_lease_expires_at ? job.delivery_lease_token : null;
    const outcome = await authority('importLegacyAsyncJob', job.job_id, {
      observationToken: job.observation_lease_expires_at ? job.observation_lease_token : null,
      deliveryToken: delivery,
      deliveryExpiresAt: delivery ? job.delivery_lease_expires_at.toISOString() : null,
    });
    result[outcome].push(job.job_id);
    const owned = await authority('readAsyncJob', job.user_id, job.job_id, job.request_fingerprint);
    if (owned.outcome !== 'found')
      throw new Error('CreditAuthority does not own job ' + job.job_id);
  }
  return result;
}
