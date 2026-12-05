import { configuredCreditAuthority } from '@server/cloudflare/credit-authority-binding';
import { serverEnv } from '@shared/config/env';
import { UUID_V4_PATTERN } from '@shared/validation/uuid';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { workerRayBinding } from '@server/services/reservation-worker-binding';

const hardWorkerOutcomes = z.enum(['exception', 'exceededCpu', 'exceededMemory']);
const tailRefundSchema = z
  .object({
    jobId: z.string().regex(UUID_V4_PATTERN, 'Job ID must be a UUIDv4'),
    outcome: hardWorkerOutcomes,
    rayId: z.string().trim().min(1).max(128),
  })
  .strict();

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (
    serverEnv.CRON_SECRET === '' ||
    request.headers.get('x-cron-secret') !== serverEnv.CRON_SECRET
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const rawBody = await request.text();
  if (rawBody.length > 1_024) {
    return NextResponse.json({ error: 'Invalid tail refund payload' }, { status: 400 });
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: 'Invalid tail refund payload' }, { status: 400 });
  }

  const parsed = tailRefundSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid tail refund payload' }, { status: 400 });
  }

  const { jobId, outcome, rayId } = parsed.data;
  const rayBinding = workerRayBinding(rayId);
  try {
    const cloudflare = configuredCreditAuthority<{
      observeTail(
        jobId: string,
        outcome: z.infer<typeof hardWorkerOutcomes>,
        rayBinding: string
      ): Promise<'legacy' | 'handled'>;
    }>();
    await cloudflare.authority.observeTail(jobId, outcome, rayBinding);
    return NextResponse.json({ success: true, refunded: false });
  } catch (error) {
    console.error('Tail observation credit authority unavailable', { jobId, outcome, error });
    return NextResponse.json({ success: false, refunded: false }, { status: 503 });
  }
}
