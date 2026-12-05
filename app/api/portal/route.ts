import { verifyApiAuth } from '@/lib/middleware/auth';
import { configuredAccountDatabase } from '@server/cloudflare/account-database';
import { NextRequest, NextResponse } from 'next/server';
import { stripe } from '@server/stripe';
import { clientEnv, serverEnv } from '@shared/config/env';

export async function POST(request: NextRequest) {
  try {
    const database = configuredAccountDatabase();
    const auth = await verifyApiAuth(request);
    if ('error' in auth) return auth.error;
    const user = auth.user;

    // 2. Parse and validate request body
    let body: { returnUrl?: string } = {};
    try {
      const text = await request.text();
      if (text) {
        body = JSON.parse(text);
      }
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

    // 3. Validate return URL if provided
    let returnUrl: string;
    if (body.returnUrl) {
      // Basic URL validation and XSS prevention
      try {
        const url = new URL(body.returnUrl);

        // Only allow http and https protocols
        if (!['http:', 'https:'].includes(url.protocol)) {
          return NextResponse.json(
            {
              success: false,
              error: {
                code: 'INVALID_RETURN_URL',
                message: 'Invalid return URL protocol',
              },
            },
            { status: 400 }
          );
        }

        // MEDIUM-16 FIX: Domain allowlist to prevent open redirect
        const baseUrlHostname = new URL(clientEnv.BASE_URL).hostname;
        const allowedDomains = [baseUrlHostname, 'localhost', '127.0.0.1'];

        // Check if the hostname matches any allowed domain
        const isAllowedDomain = allowedDomains.some(domain => {
          // Exact match or subdomain match
          return url.hostname === domain || url.hostname.endsWith(`.${domain}`);
        });

        if (!isAllowedDomain) {
          console.warn(
            `[PORTAL] Blocked redirect to unauthorized domain: ${url.hostname} (allowed: ${allowedDomains.join(', ')})`
          );
          return NextResponse.json(
            {
              success: false,
              error: {
                code: 'INVALID_RETURN_URL',
                message: 'Return URL domain not allowed',
              },
            },
            { status: 400 }
          );
        }

        // Additional XSS prevention - check for dangerous patterns
        const dangerousPatterns = [
          /javascript:/i,
          /data:/i,
          /vbscript:/i,
          /<script/i,
          /onload=/i,
          /onerror=/i,
        ];

        for (const pattern of dangerousPatterns) {
          if (pattern.test(body.returnUrl)) {
            return NextResponse.json(
              {
                success: false,
                error: {
                  code: 'INVALID_RETURN_URL',
                  message: 'Invalid return URL format',
                },
              },
              { status: 400 }
            );
          }
        }

        returnUrl = body.returnUrl;
      } catch {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: 'INVALID_RETURN_URL',
              message: 'Invalid return URL format',
            },
          },
          { status: 400 }
        );
      }
    } else {
      // Default return URL if not provided
      const baseUrl = new URL(clientEnv.BASE_URL).origin;
      returnUrl = `${baseUrl}/dashboard/billing`;
    }

    // 4. Get Stripe Customer ID from profile
    let stripeCustomerId: string | null = null;

    if (serverEnv.ENV === 'test' && user.id.startsWith('mock_user_')) {
      // Mock Stripe customer ID for test environment
      stripeCustomerId = `cus_test_${user.id}`;
      console.log('Using mock Stripe customer ID for test environment');
    } else {
      const profile = (
        await database.batch([
          database.prepare('SELECT stripe_customer_id FROM profiles WHERE id = ?').bind(user.id),
        ])
      )[0].results[0] as { stripe_customer_id: string | null } | undefined;

      if (!profile?.stripe_customer_id) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: 'STRIPE_CUSTOMER_NOT_FOUND',
              message: 'Activate a subscription to manage billing.',
            },
          },
          { status: 400 }
        );
      }

      stripeCustomerId = profile.stripe_customer_id;
    }

    // 5. Create Stripe Customer Portal session

    // Check if we're in test mode with dummy Stripe key
    if (serverEnv.STRIPE_SECRET_KEY?.includes('dummy_key') || serverEnv.ENV === 'test') {
      // Return mock response for testing
      return NextResponse.json({
        success: true,
        data: {
          url: `${returnUrl}?mock=true`,
          mock: true,
        },
      });
    }

    const portalSession = await stripe.billingPortal.sessions.create({
      customer: stripeCustomerId!, // We've validated this above
      return_url: returnUrl,
    });

    // 6. Return the portal URL
    return NextResponse.json({
      success: true,
      data: {
        url: portalSession.url,
      },
    });
  } catch (error: unknown) {
    console.error('Portal session error:', error);
    const errorMessage =
      error instanceof Error ? error.message : 'An error occurred creating portal session';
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
