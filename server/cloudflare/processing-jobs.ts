import { getCloudflareContext } from '@opennextjs/cloudflare';
import { supabaseAdmin } from '@server/supabase/supabaseAdmin';

interface IProcessingJobWrite {
  user_id: string;
  status: 'completed' | 'failed';
  input_image_path: string;
  output_image_path: string | null;
  credits_used: number;
  processing_mode: 'standard';
  settings: Record<string, unknown>;
  error_message: string | null;
  completed_at?: string | null;
  model_id: string | null;
  quality_tier: string | null;
  scale: number | null;
  effective_resolution?: string | null;
  provider_cost_usd?: number;
  credits_charged: number;
}

interface IProcessingStatement {
  bind(...values: (string | number | null)[]): IProcessingStatement;
}

interface IProcessingDatabase {
  prepare(sql: string): IProcessingStatement;
  batch(statements: IProcessingStatement[]): Promise<{ results: unknown[] }[]>;
}

function configuredProcessingDatabase(): IProcessingDatabase | undefined {
  let env;
  try {
    env = getCloudflareContext()?.env as
      | { PROCESSING_JOBS_ON_D1?: string; APP_DB?: IProcessingDatabase }
      | undefined;
  } catch {
    return;
  }
  if (env?.PROCESSING_JOBS_ON_D1 !== '1') return;
  if (!env.APP_DB) throw new Error('D1 processing jobs binding is unavailable');
  return env.APP_DB;
}

export async function writeProcessingJob(row: IProcessingJobWrite): Promise<void> {
  const db = configuredProcessingDatabase();
  if (!db) {
    const { error } = await supabaseAdmin.from('processing_jobs').insert(row);
    if (error) throw new Error(error.message, { cause: error });
    return;
  }
  const now = new Date().toISOString().replace('Z', '000Z');
  await db.batch([
    db
      .prepare(
        `INSERT INTO processing_jobs
        (id, user_id, status, input_image_path, output_image_path, credits_used,
         processing_mode, settings, error_message, created_at, completed_at, updated_at,
         model_id, quality_tier, scale, effective_resolution, provider_cost_usd, credits_charged)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ROUND(?, 6), ?)`
      )
      .bind(
        crypto.randomUUID(),
        row.user_id,
        row.status,
        row.input_image_path,
        row.output_image_path,
        row.credits_used,
        row.processing_mode,
        JSON.stringify(row.settings),
        row.error_message,
        now,
        row.completed_at?.replace('Z', '000Z') ?? null,
        now,
        row.model_id,
        row.quality_tier,
        row.scale,
        row.effective_resolution ?? null,
        row.provider_cost_usd ?? null,
        row.credits_charged
      ),
  ]);
}

export async function readLatestConfiguredProcessingJobs(
  userIds: string[]
): Promise<Record<string, unknown>[] | undefined> {
  const db = configuredProcessingDatabase();
  if (!db) return;
  const [jobs] = await db.batch([
    db
      .prepare(
        `SELECT j.user_id, j.completed_at, j.created_at, j.processing_mode
       FROM json_each(?) AS owners
       JOIN processing_jobs j ON j.id = (
         SELECT id FROM processing_jobs WHERE user_id = owners.value AND status = 'completed'
         ORDER BY completed_at DESC NULLS FIRST, id LIMIT 1
       )`
      )
      .bind(JSON.stringify(userIds)),
  ]);
  return jobs.results as Record<string, unknown>[];
}
