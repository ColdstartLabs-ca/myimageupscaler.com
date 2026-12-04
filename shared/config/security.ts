/**
 * Security configuration for the application
 * Contains CSP policies and other security-related settings
 */

import { isDevelopment } from './env';

/**
 * Content Security Policy configuration
 * This policy defines what resources the application can load
 */
export const CSP_POLICY = {
  'default-src': ["'self'"],
  'script-src': [
    "'self'",
    "'unsafe-inline'",
    "'unsafe-eval'",
    "'wasm-unsafe-eval'",
    'blob:',
    'https://*.googletagmanager.com',
    'https://js.stripe.com',
    'https://accounts.google.com',
    'https://analytics.ahrefs.com',
    'https://static.cloudflareinsights.com',
  ],
  'style-src': ["'self'", "'unsafe-inline'", 'https://accounts.google.com'],
  'img-src': ["'self'", 'blob:', 'data:', 'https:'],
  'font-src': ["'self'"],
  'connect-src': [
    "'self'",
    'blob:',
    'https://*.supabase.co',
    'wss://*.supabase.co',
    'https://*.amplitude.com',
    'https://*.google-analytics.com',
    'https://*.googletagmanager.com',
    'https://rum.baselime.io',
    'https://api.stripe.com',
    'https://accounts.google.com',
    'https://staticimgly.com', // @imgly/background-removal WASM model
    'https://analytics.ahrefs.com', // Ahrefs analytics API events
    'https://replicate.delivery',
    'https://*.replicate.delivery',
    'https://replicate.com',
    'https://*.replicate.com',
    'https://c5dbf25d94692c78b79a8403959f8e54.r2.cloudflarestorage.com', // R2 input PUT
    'https://assets.myimageupscaler.com', // R2 public blog images
  ],
  'frame-src': [
    'https://js.stripe.com',
    'https://accounts.google.com',
    'https://www.youtube.com',
    'https://www.youtube-nocookie.com',
  ],
  'worker-src': ["'self'", 'blob:'], // Web Workers for @imgly/background-removal
  'object-src': ["'none'"],
  'base-uri': ["'self'"],
  'form-action': ["'self'"],
  'frame-ancestors': ["'none'"],
  'upgrade-insecure-requests': [],
} as const;

/**
 * Build CSP header string from policy object
 * Note: upgrade-insecure-requests is skipped in development to allow HTTP localhost
 */
export function buildCspHeader(): string {
  return Object.entries(CSP_POLICY)
    .filter(([directive]) => {
      // Skip upgrade-insecure-requests in development (breaks HTTP localhost)
      if (isDevelopment() && directive === 'upgrade-insecure-requests') {
        return false;
      }
      return true;
    })
    .map(([directive, values]) => {
      if (values.length === 0) {
        return directive;
      }
      return `${directive} ${values.join(' ')}`;
    })
    .join('; ');
}

/**
 * Standard security headers for all responses
 * Note: Referrer-Policy differs by environment for Google Identity Services compatibility
 * - Development (HTTP localhost): 'no-referrer-when-downgrade' required for GIS
 * - Production (HTTPS): 'strict-origin-when-cross-origin' for security
 */
export const getSecurityHeaders = (): Record<string, string> => ({
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'X-XSS-Protection': '1; mode=block',
  'Referrer-Policy': isDevelopment()
    ? 'no-referrer-when-downgrade'
    : 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  // HSTS header for HTTPS enforcement (only in production with HTTPS)
  ...(isDevelopment()
    ? {}
    : {
        'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
      }),
});

/**
 * @deprecated Use getSecurityHeaders() instead for environment-aware headers
 */
export const SECURITY_HEADERS = {
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'X-XSS-Protection': '1; mode=block',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
} as const;

/**
 * Public API routes that don't require authentication
 * Supports wildcard patterns with * suffix
 */
export const PUBLIC_API_ROUTES = [
  '/api/health',
  '/api/email/click', // Links authenticate through a signed destination.
  '/api/auth/sign-in/email',
  '/api/auth/sign-in/social',
  '/api/auth/callback/google',
  '/api/auth/callback/facebook',
  '/api/auth/callback/microsoft',
  '/api/auth/get-session',
  '/api/auth/sign-out',
  '/api/auth/request-password-reset',
  '/api/auth/reset-password',
  '/api/auth/password/change',
  '/api/auth/email/change',
  '/api/auth/email/confirm-change',
  '/api/auth/sign-up/email',
  '/api/auth/verify-email',
  '/api/auth/legacy-exchange', // The refresh token in the body is the credential; the route rejects any other origin.
  '/api/webhooks/*', // All webhook routes are public (they use their own auth mechanisms)
  '/api/analytics/*', // Analytics events support both anonymous and authenticated tracking
  '/api/experiments/*', // Experiment assignments are server-mediated and safe for anonymous sessions
  '/api/cron/*', // Cron routes use x-cron-secret header auth, not JWT
  '/api/proxy-image', // Download proxy for CORS bypass (validates allowed domains internally)
  '/api/support/*', // Support contact form (public, uses validation and rate limiting)
  '/api/blog/*', // Blog API routes use x-api-key header auth, not JWT
  '/api/migrate-blog', // Temporary migration endpoint (uses x-migration-token header auth)
  '/api/seo/*', // SEO routes use x-cron-secret header auth, not JWT
  '/api/geo', // Geo-location endpoint for region classification (anti-freeloader)
] as const;
