import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createLogger } from '@server/monitoring/logger';
import { trackServerEvent } from '@server/analytics';
import { serverEnv } from '@shared/config/env';
import { verifyApiAuth } from '@lib/middleware/auth';
import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import { supabaseAdmin } from '@server/supabase/supabaseAdmin';
import { serializeError } from '@shared/utils/errors';
import { getRevenueRecoveryService } from '@server/services/revenue-recovery.service';
import { FUNNEL_SCHEMA_VERSION } from '@server/analytics/types';

// Allowed event names for security - matches IAnalyticsEventName type
// Note: $identify is excluded because it's a server-side only event
// that should only be called from webhook handlers, not from client API
const ALLOWED_EVENTS = [
  // Page and session events
  'page_view',
  'return_visit',

  // Authentication events
  'signup_started',
  'signup_completed',
  'login',
  'logout',

  // Subscription events
  'subscription_created',
  'subscription_canceled',
  'subscription_renewed',
  'upgrade_started',

  // Credit events
  'credit_pack_purchased',
  'credits_deducted',
  'credits_refunded',
  'credit_wall_shown',

  // Image processing events
  'image_uploaded',
  'image_upscale_started',
  'image_upscaled',
  'upscale_completed',
  'image_download',
  'image_preview_viewed',

  // Pricing page events
  'pricing_page_viewed',
  'pricing_page_abandoned',

  // Upgrade prompt events
  'upgrade_prompt_shown',
  'upgrade_prompt_clicked',
  'upgrade_prompt_dismissed',
  'upgrade_prompt_tab_toggled',
  'upgrade_plans_viewed',
  'free_credits_reduced',
  'free_limit_gate_shown',
  'free_limit_gate_upgrade_clicked',
  'monetization_surface_shown',
  'monetization_surface_clicked',

  // Checkout events
  'checkout_started',
  'checkout_completed',
  'checkout_abandoned',
  'purchase_modal_abandoned',
  'success_page_viewed', // Client-side: user reached the success page (purchase_confirmed is server-side only)

  // Error/limit events (server-side only)
  'rate_limit_exceeded',
  'processing_failed',

  // Error tracking events (client and server-side)
  'error_occurred',

  // Guest upscaler events (server-side only)
  'guest_limit_reached',
  'guest_upscale_completed',

  // Batch limit events
  'batch_limit_modal_shown',
  'batch_limit_upgrade_clicked',
  'batch_limit_quick_buy_clicked',
  'batch_limit_see_plans_clicked',
  'batch_limit_partial_add_clicked',
  'batch_limit_modal_closed',

  // Model selection events
  'model_gallery_opened',
  'model_selection_changed',
  'model_gallery_closed',
  // Upscale quality selection events
  'upscale_quality_selected',

  // pSEO-specific events
  'pseo_page_view',
  'pseo_cta_clicked',
  'pseo_scroll_depth',
  'pseo_faq_expanded',
  'pseo_internal_link_clicked',
  // Print-readiness checker (browser-side math, event only)
  'print_readiness_checked',
  // Free interactive pSEO tools → AI upscaler handoff
  'interactive_tool_processed',
  'interactive_tool_downloaded',
  'post_tool_upsell_shown',
  'post_tool_upsell_clicked',
  // Homepage activation events
  'hero_upload_cta_clicked',
  // Checkout funnel events (Phase 1 - Checkout Friction Investigation)
  'purchase_modal_opened',
  'purchase_cta_clicked',
  'checkout_direct_started',
  'checkout_direct_unavailable',
  'checkout_modal_mounted',
  'checkout_opened', // Fires when CheckoutModal renders (bridges upgrade_prompt_clicked → checkout_step_viewed gap)
  'checkout_auth_required', // Fires when unauthenticated user tries to checkout
  'checkout_session_requested',
  'checkout_session_created',
  'checkout_step_viewed',
  'checkout_step_time',
  'checkout_error',
  'checkout_exit_intent',
  'checkout_exit_survey_response',
  // Revenue leak detection events (PRD: analytics-tracking-enhancement - Phase 1)
  'plan_selected',
  'payment_recovery_started',
  // User lifecycle events (PRD: analytics-tracking-enhancement - Phase 2)
  'account_created',
  'email_captured',
  // Feature depth events (PRD: analytics-tracking-enhancement - Phase 3)
  'comparison_viewed',
  // Country paywall events
  'paywall_shown',
  'paywall_hit',
  // Shared experiment platform events
  'experiment_arm_assigned',
  'experiment_reward_recorded',
] as const;

// Type for allowed events (excludes $identify which is server-side only)
type IAllowedEventName = (typeof ALLOWED_EVENTS)[number];

// Enhanced security validation for event names
const validateEventNameSecurity = (eventName: string): { valid: boolean; reason?: string } => {
  // Check for null bytes first
  if (eventName.includes('\x00')) {
    return {
      valid: false,
      reason: 'Null byte detected',
    };
  }

  // Check for directory traversal
  if (eventName.includes('../') || eventName.includes('..\\')) {
    return {
      valid: false,
      reason: 'Directory traversal detected',
    };
  }

  // Check for script tags
  if (
    eventName.includes('<script>') ||
    eventName.includes('</script>') ||
    eventName.toLowerCase().includes('<script')
  ) {
    return {
      valid: false,
      reason: 'Script tag detected',
    };
  }

  // Check for SQL keywords
  const sqlKeywords = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'DROP', 'UNION', 'CREATE', 'ALTER'];
  const upperEventName = eventName.toUpperCase();
  for (const keyword of sqlKeywords) {
    if (upperEventName.includes(keyword)) {
      return {
        valid: false,
        reason: `SQL keyword detected: ${keyword}`,
      };
    }
  }

  // Check for template injection
  if (eventName.includes('${') || eventName.includes('}}')) {
    return {
      valid: false,
      reason: 'Template injection detected',
    };
  }

  // Check for prototype pollution
  if (
    eventName.includes('__proto__') ||
    eventName.includes('constructor') ||
    eventName.includes('prototype')
  ) {
    return {
      valid: false,
      reason: 'Prototype pollution detected',
    };
  }

  // Check for quotes (malicious usage)
  if (
    (eventName.includes("'") || eventName.includes('"')) &&
    !ALLOWED_EVENTS.includes(eventName as IAllowedEventName)
  ) {
    return {
      valid: false,
      reason: 'Suspicious quote characters detected',
    };
  }

  return { valid: true };
};

const eventSchema = z.object({
  eventName: z.enum(ALLOWED_EVENTS),
  properties: z.record(z.unknown()).optional(),
  sessionId: z.string().optional(),
});

/**
 * POST /api/analytics/event
 *
 * Relay analytics events to Amplitude via server-side HTTP API.
 * Supports both authenticated and anonymous (marketing funnel) events.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const logger = createLogger(req, 'analytics-event');

  try {
    // 1. Check for empty request body
    const contentLength = req.headers.get('content-length');
    if (!contentLength || parseInt(contentLength, 10) === 0) {
      logger.warn('Empty request body received');
      return NextResponse.json(
        { error: 'Invalid event payload', details: ['Request body is required'] },
        { status: 400 }
      );
    }

    // 2. Parse and validate request body
    let body;
    try {
      body = await req.json();
    } catch (parseError) {
      logger.warn('Invalid JSON in request body', {
        error: parseError instanceof Error ? parseError.message : String(parseError),
      });
      return NextResponse.json(
        { error: 'Invalid event payload', details: ['Invalid JSON format'] },
        { status: 400 }
      );
    }

    // 3. Security validation before schema validation
    if (body.eventName) {
      const securityCheck = validateEventNameSecurity(body.eventName);
      if (!securityCheck.valid) {
        logger.warn('Security violation detected', {
          eventName: body.eventName,
          reason: securityCheck.reason,
          userAgent: req.headers.get('user-agent'),
          ip: req.headers.get('x-forwarded-for') || req.headers.get('x-real-ip'),
        });
        return NextResponse.json(
          { error: 'Invalid event payload', details: ['Invalid event name'] },
          { status: 400 }
        );
      }
    }

    // 4. Schema validation
    const validated = eventSchema.safeParse(body);

    if (!validated.success) {
      logger.warn('Invalid event payload', { errors: validated.error.errors });
      return NextResponse.json(
        { error: 'Invalid event payload', details: validated.error.errors },
        { status: 400 }
      );
    }

    const { eventName, properties = {}, sessionId } = validated.data;

    if (
      properties.funnelSchemaVersion !== undefined &&
      properties.funnelSchemaVersion !== FUNNEL_SCHEMA_VERSION
    ) {
      return NextResponse.json(
        { error: 'Invalid event payload', details: ['Invalid funnel schema version'] },
        { status: 400 }
      );
    }

    // Resolve identity from verified credentials, independent of event properties.
    delete properties.userId;
    delete properties.user_id;

    // 4.5. Validate pricingRegion for pricing-related events
    const PRICING_EVENTS_REQUIRING_REGION = [
      'pricing_page_viewed',
      'pricing_page_abandoned',
      'upgrade_prompt_shown',
      'upgrade_prompt_clicked',
      'upgrade_prompt_dismissed',
      'upgrade_prompt_tab_toggled',
      'purchase_modal_opened',
      'purchase_cta_clicked',
      'checkout_direct_started',
      'checkout_auth_required',
      'checkout_started',
      'checkout_completed',
      'checkout_abandoned',
      'purchase_modal_abandoned',
      'checkout_direct_unavailable',
      'checkout_modal_mounted',
    ] as const;

    if (
      PRICING_EVENTS_REQUIRING_REGION.includes(
        eventName as (typeof PRICING_EVENTS_REQUIRING_REGION)[number]
      )
    ) {
      if (!properties.pricingRegion) {
        logger.warn('pricingRegion missing on pricing event', {
          eventName,
          sessionId,
        });
        // Set default but don't reject - we still want to track the event
        properties.pricingRegion = 'standard';
      }
    }

    // 4.6. Note: copyVariant is optional for A/B testing on upgrade prompt events
    // No validation needed - it's a purely optional field for experiment tracking

    // 5. Check for authenticated user (optional)
    let userId: string | undefined;
    const authHeader = req.headers.get('authorization');

    if (authHeader) {
      const token = authHeader.replace('Bearer ', '');

      // Handle mock authentication in test environment
      // Token format: test_token_{userId} where userId is 'mock_user_{uniquePart}'
      if (serverEnv.ENV === 'test' && token.startsWith('test_token_')) {
        const mockUserId = token.replace('test_token_', '');
        userId = mockUserId;
        logger.info('Using mock authentication for analytics in test environment');
      } else {
        const {
          data: { user },
        } = await supabaseAdmin.auth.getUser(token);
        userId = user?.id;
      }
    } else if (
      req.headers.get('cookie') &&
      configuredApplicationDatabase('REVENUE_RECOVERY_ON_D1')
    ) {
      const authentication = await verifyApiAuth(req);
      if ('error' in authentication) {
        if (authentication.error.status === 403) return authentication.error;
      } else {
        userId = authentication.user.id;
      }
    }

    await getRevenueRecoveryService()
      .captureAnalyticsIntent({
        userId,
        eventName,
        properties,
        sessionId,
      })
      .catch(error => {
        logger.warn('Failed to capture recovery intent', {
          eventName,
          userId: userId || 'anonymous',
          error: serializeError(error),
        });
      });

    // 5.5. Enrich with the edge-resolved country. The browser cannot be trusted
    // for this dimension and the funnel report joins on it.
    const country = req.headers.get('cf-ipcountry') || undefined;

    // 6. Track the event
    const success = await trackServerEvent(
      eventName,
      {
        ...properties,
        country: country && country !== 'XX' ? country.toUpperCase() : undefined,
        sessionId,
        source: 'api',
      },
      {
        apiKey: serverEnv.AMPLITUDE_API_KEY,
        userId,
        deviceId: sessionId,
      }
    );

    if (!success) {
      logger.warn('Failed to track event', { eventName });
      // Still return success - don't fail user actions due to analytics
    }

    logger.info('Event tracked', { eventName, userId: userId || 'anonymous' });

    return NextResponse.json({ success: true });
  } catch (error) {
    logger.error('Analytics event error', {
      error: serializeError(error),
    });
    // Return success even on error - don't block user actions
    return NextResponse.json({ success: true });
  } finally {
    await logger.flush();
  }
}
