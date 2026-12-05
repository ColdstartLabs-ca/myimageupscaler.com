import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getPlanForPriceId, assertKnownPriceId } from '@shared/config/stripe';
import { verifyApiAuth } from '@/lib/middleware/auth';
import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import {
  changeD1Subscription,
  D1PlanChangeConflict,
} from '@server/cloudflare/subscription-plan-change';

// SECURITY FIX: Zod schema for request body validation
const subscriptionChangeSchema = z.object({
  targetPriceId: z.string().min(1, 'targetPriceId is required'),
});

type ISubscriptionChangeRequest = z.infer<typeof subscriptionChangeSchema>;

export async function POST(request: NextRequest) {
  return handleSubscriptionChange(request);
}

async function handleSubscriptionChange(request: NextRequest) {
  try {
    // 1. Authenticate user
    const database = configuredApplicationDatabase();
    const auth = await verifyApiAuth(request);
    if ('error' in auth) return auth.error;
    const { user } = auth;

    // 2. Parse and validate request body with Zod schema
    let body: ISubscriptionChangeRequest;
    try {
      const text = await request.text();
      const parsed = JSON.parse(text);
      // SECURITY FIX: Validate with Zod schema
      const validationResult = subscriptionChangeSchema.safeParse(parsed);
      if (!validationResult.success) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Invalid request body',
              details: validationResult.error.errors,
            },
          },
          { status: 400 }
        );
      }
      body = validationResult.data;
    } catch {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: 'INVALID_JSON',
            message: 'Invalid JSON in request body',
          },
        },
        { status: 400 }
      );
    }

    // 3. Validate target price ID using unified resolver
    let targetPlan = null;
    let resolvedTarget = null;

    try {
      resolvedTarget = assertKnownPriceId(body.targetPriceId);
      if (resolvedTarget.type !== 'plan') {
        throw new Error(`Price ID ${body.targetPriceId} is not a subscription plan`);
      }
      // Still get legacy plan format for compatibility with existing code
      targetPlan = getPlanForPriceId(body.targetPriceId);
    } catch (error) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: 'INVALID_PRICE_ID',
            message: error instanceof Error ? error.message : 'Invalid or unsupported price ID',
          },
        },
        { status: 400 }
      );
    }

    // At this point, targetPlan is guaranteed to be non-null due to validation above
    if (!targetPlan) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: 'INTERNAL_ERROR',
            message: 'Failed to resolve target plan after validation',
          },
        },
        { status: 500 }
      );
    }

    try {
      const data = await changeD1Subscription(database, user.id, targetPlan, body.targetPriceId);
      return NextResponse.json({ success: true, data });
    } catch (error) {
      if (!(error instanceof D1PlanChangeConflict)) throw error;
      return NextResponse.json(
        { success: false, error: { code: error.code, message: error.message } },
        { status: error.status }
      );
    }
  } catch (error: unknown) {
    console.error('Subscription change error:', error);
    const errorMessage = error instanceof Error ? error.message : 'An error occurred';

    return NextResponse.json(
      {
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: errorMessage,
        },
      },
      { status: 500 }
    );
  }
}
