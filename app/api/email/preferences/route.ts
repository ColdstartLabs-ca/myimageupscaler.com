import { NextRequest, NextResponse } from 'next/server';
import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import { patchEmailPreferences, readEmailPreferences } from '@server/cloudflare/email-preferences';
import { updatePreferencesSchema } from '@shared/validation/email.schema';
import { trackServerEvent } from '@server/analytics';
import { serverEnv } from '@shared/config/env';

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const database = configuredApplicationDatabase();
    const userId = request.headers.get('x-user-id');
    if (!userId) {
      return NextResponse.json(
        { success: false, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } },
        { status: 401 }
      );
    }

    const data = await readEmailPreferences(database, userId);

    // Return defaults if no preferences exist
    return NextResponse.json({
      success: true,
      data: data || {
        marketing_emails: true,
        product_updates: true,
        low_credit_alerts: true,
      },
    });
  } catch (error) {
    console.error('Get preferences error:', error);
    return NextResponse.json(
      { success: false, error: { code: 'FETCH_FAILED', message: 'Failed to get preferences' } },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest): Promise<NextResponse> {
  try {
    const database = configuredApplicationDatabase();
    const userId = request.headers.get('x-user-id');
    if (!userId) {
      return NextResponse.json(
        { success: false, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } },
        { status: 401 }
      );
    }

    const body = await request.json();
    const validated = updatePreferencesSchema.safeParse(body);

    if (!validated.success) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Validation failed',
            details: validated.error.flatten(),
          },
        },
        { status: 400 }
      );
    }

    const data = await patchEmailPreferences(database, userId, validated.data);

    if (
      validated.data.marketing_emails === false ||
      validated.data.product_updates === false ||
      validated.data.low_credit_alerts === false
    ) {
      await trackServerEvent(
        'email_lifecycle_unsubscribed',
        {
          marketing_emails: validated.data.marketing_emails,
          product_updates: validated.data.product_updates,
          low_credit_alerts: validated.data.low_credit_alerts,
        },
        { apiKey: serverEnv.AMPLITUDE_API_KEY, userId }
      );
    }

    return NextResponse.json({ success: true, data });
  } catch (error) {
    console.error('Update preferences error:', error);
    return NextResponse.json(
      { success: false, error: { code: 'UPDATE_FAILED', message: 'Failed to update preferences' } },
      { status: 500 }
    );
  }
}
