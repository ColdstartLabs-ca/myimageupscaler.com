import { verifyApiAuth } from '@/lib/middleware/auth';
import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import {
  disableD1AutoTopUp,
  readD1AutoTopUpSettings,
} from '@server/cloudflare/auto-top-up-settings';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { isRevenueFeatureEligible } from '@server/services/revenue-feature-rollout.service';
import { trackServerEvent } from '@server/analytics';
import { serverEnv } from '@shared/config/env';

export async function GET(request: NextRequest) {
  const database = configuredApplicationDatabase();
  const auth = await verifyApiAuth(request);
  if ('error' in auth) return auth.error;
  const { user } = auth;
  try {
    const [settings, autoTopUpEligible, repeatPurchaseEligible] = await Promise.all([
      readD1AutoTopUpSettings(database, user.id),
      isRevenueFeatureEligible(user.id, 'auto_top_up', database),
      isRevenueFeatureEligible(user.id, 'repeat_purchase', database),
    ]);
    return NextResponse.json({
      ...settings,
      autoTopUpEligible,
      repeatPurchaseEligible,
      repeatPackKey: repeatPurchaseEligible ? settings.repeatPackKey : null,
    });
  } catch {
    return NextResponse.json({ error: 'Unable to load settings' }, { status: 500 });
  }
}

const disableSchema = z.object({ enabled: z.literal(false) }).strict();

export async function PUT(request: NextRequest) {
  const database = configuredApplicationDatabase();
  const auth = await verifyApiAuth(request);
  if ('error' in auth) return auth.error;
  const { user } = auth;
  const parsed = disableSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: 'Invalid settings update' }, { status: 400 });
  try {
    const status = await disableD1AutoTopUp(database, user.id);
    if (status === 'charge_pending') {
      return NextResponse.json(
        { error: 'Unable to safely cancel the active auto top-up charge' },
        { status: 503 }
      );
    }
    if (status === 'setting_changed') {
      return NextResponse.json(
        { error: 'Auto top-up settings changed. Refresh and retry.' },
        { status: 409 }
      );
    }
    await trackServerEvent(
      'auto_top_up_disabled',
      { cancelledAttempt: status === 'cancelled' },
      {
        apiKey: serverEnv.AMPLITUDE_API_KEY,
        userId: user.id,
      }
    );
    return NextResponse.json({ data: { enabled: false, pending_enabled: false } });
  } catch {
    return NextResponse.json({ error: 'Unable to disable auto top-up' }, { status: 500 });
  }
}
