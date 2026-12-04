import { configuredCreditAuthority } from './credit-authority-binding';

interface IAsyncCreditAuthority {
  readAsyncJob(userId: unknown, jobId: unknown, fingerprint: unknown): Promise<unknown>;
  admitAsyncJob(input: Record<string, unknown>): Promise<unknown>;
  recordAsyncPrediction(
    userId: unknown,
    jobId: unknown,
    attemptId: unknown,
    predictionId: unknown
  ): Promise<unknown>;
  claimAsyncObservation(userId: unknown, jobId: unknown): Promise<unknown>;
  applyAsyncObservation(
    userId: unknown,
    jobId: unknown,
    attemptId: unknown,
    lease: unknown,
    observation: Record<string, unknown>
  ): Promise<unknown>;
  claimAsyncTerminalEffects(userId: unknown, jobId: unknown): Promise<unknown>;
  prepareAsyncRecovery(
    userId: unknown,
    jobId: unknown,
    attemptId: unknown,
    lease: unknown
  ): Promise<unknown>;
  claimAsyncRecovery(userId: unknown, jobId: unknown): Promise<unknown>;
}

interface IAsyncDatabaseStatement {
  bind(...values: unknown[]): IAsyncDatabaseStatement;
  all<T>(): Promise<{ results: T[] }>;
}

interface IAsyncDatabase {
  prepare(query: string): IAsyncDatabaseStatement;
}

const activeQuery = `
  SELECT job_id, status, provider_phase, created_at, execution_deadline_at, delivery_deadline_at,
         json_extract(result_context, '$.response.modelDisplayName') AS model_display_name,
         json_extract(result_context, '$.response.dimensionPreservingFallback') AS dimension_fallback,
         json_extract(result_context, '$.response.mimeType') AS mime_type,
         json_extract(result_context, '$.response.dimensions') AS dimensions_json
  FROM processing_credit_reservations
  WHERE user_id = ? AND execution_mode = 'replicate_async_v1'
    AND status IN ('processing', 'completed')
    AND CASE WHEN provider_phase = 'succeeded' THEN delivery_deadline_at ELSE execution_deadline_at END > ?
  ORDER BY created_at DESC, job_id DESC LIMIT ?
`;

const dueQuery = `
  WITH due AS (
    SELECT job_id, user_id, next_observation_at FROM processing_credit_reservations
    WHERE execution_mode = 'replicate_async_v1' AND status = 'processing' AND next_observation_at <= ?1
      AND (observation_lease_expires_at IS NULL OR observation_lease_expires_at <= ?1)
  )
  SELECT due.*, (SELECT count(*) FROM due) AS due_count
  FROM due ORDER BY next_observation_at, job_id LIMIT ?
`;

async function listActive(db: IAsyncDatabase, userId: unknown, limit: unknown) {
  const { results } = await db
    .prepare(activeQuery)
    .bind(userId, new Date().toISOString(), limit)
    .all<{
      job_id: string;
      status: string;
      provider_phase: string;
      created_at: string;
      execution_deadline_at: string;
      delivery_deadline_at: string | null;
      model_display_name: string | null;
      dimension_fallback: 0 | 1 | null;
      mime_type: string | null;
      dimensions_json: string | null;
    }>();
  return results.map(
    ({ model_display_name, dimension_fallback, mime_type, dimensions_json, ...row }) => ({
      ...row,
      display: {
        modelDisplayName: model_display_name ?? undefined,
        dimensionPreservingFallback:
          dimension_fallback === null ? undefined : Boolean(dimension_fallback),
        mimeType: mime_type ?? undefined,
        dimensions: dimensions_json ? JSON.parse(dimensions_json) : undefined,
      },
    })
  );
}

export function cloudflareUpscaleStore():
  | ((name: string, args: Record<string, unknown>) => Promise<unknown>)
  | undefined {
  const bindings = configuredCreditAuthority<IAsyncCreditAuthority>();
  if (!bindings) return;
  const { authority, env } = bindings;
  const db = env.APP_DB as IAsyncDatabase | undefined;
  if (!db) throw new Error('D1 async upscale binding is unavailable');

  return async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    const {
      p_user_id: user,
      p_job_id: job,
      p_attempt_id: attempt,
      p_observation_token: lease,
    } = args;
    switch (name) {
      case 'read_async_upscale_job':
        return authority.readAsyncJob(user, job, args.p_request_fingerprint);
      case 'admit_async_upscale_job':
        return authority.admitAsyncJob({
          userId: user,
          jobId: job,
          fingerprint: args.p_request_fingerprint,
          storagePath: args.p_input_storage_path,
          model: args.p_resolved_model,
          tier: args.p_quality_tier,
          resultContext: args.p_result_context,
          amount: args.p_amount,
          batchLimit: args.p_batch_limit,
          deliveryToken: args.p_delivery_token,
          deliveryHash: args.p_delivery_token_hash,
          description: args.p_description,
          workerRay: args.p_worker_ray_id,
        });
      case 'record_async_upscale_prediction':
        return authority.recordAsyncPrediction(user, job, attempt, args.p_prediction_id);
      case 'claim_async_upscale_observation':
        return authority.claimAsyncObservation(user, job);
      case 'apply_async_upscale_observation':
        return authority.applyAsyncObservation(user, job, attempt, lease, {
          status: args.p_provider_status,
          outputUrl: args.p_output_url,
          outputMimeType: args.p_output_mime_type,
          providerCompletedAt: args.p_provider_completed_at,
          providerExpiresAt: args.p_provider_expires_at,
          failureKind: args.p_failure_kind,
          failureCode: args.p_failure_code,
          failureMessage: args.p_failure_message,
        });
      case 'claim_async_upscale_terminal_effects':
        return authority.claimAsyncTerminalEffects(user, job);
      case 'prepare_async_upscale_recovery':
        return authority.prepareAsyncRecovery(user, job, attempt, lease);
      case 'claim_async_upscale_recovery':
        return authority.claimAsyncRecovery(user, job);
      case 'list_active_async_upscale_jobs':
        return listActive(db, user, args.p_limit);
      case 'list_due_async_upscale_jobs':
        return (await db.prepare(dueQuery).bind(new Date().toISOString(), args.p_limit).all())
          .results;
      default:
        throw new Error('Unsupported async upscale operation: ' + name);
    }
  };
}
