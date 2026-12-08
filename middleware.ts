import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { PUBLIC_API_ROUTES } from '@shared/config/security';
import { serverEnv } from '@shared/config/env';
import {
  applySecurityHeaders,
  applyCorsHeaders,
  handleOptionsRequest,
  applyPublicRateLimit,
  applyUserRateLimit,
  verifyApiAuth,
  addUserContextHeaders,
  handlePageAuth,
  legacyExchangePending,
} from '@lib/middleware';
import { isValidLocale, LOCALE_COOKIE, type Locale } from '@/i18n/config';
import { ENGLISH_ONLY_CATEGORIES } from '@/lib/seo/localization-config';
import { getOwnerPath, isClusterMember } from '@/lib/seo/intent-ownership';

// Debug: log when middleware is loaded
if (serverEnv.ENV === 'test') {
  console.log('[middleware.ts] Module loaded with handleTrailingSlash');
}

/**
 * Tracking and analytics query parameters that should be stripped from canonical URLs
 * These params don't affect page content and should be removed for SEO
 */
const TRACKING_QUERY_PARAMS = [
  'ref',
  // 'source' intentionally excluded — it's an internal app parameter (e.g. ?source=batch_limit)
  // used by PricingPageClient to determine entry point; stripping it would break analytics
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'gclid',
  'msclkid',
];

/**
 * First-touch attribution cookie.
 * Set from middleware before redirect strips tracking params so client analytics
 * can persist the original UTM values.
 */
const FIRST_TOUCH_UTM_COOKIE = 'miu_first_touch_utm';

/**
 * Check if pathname is a dashboard route (with or without locale prefix)
 * Matches: /dashboard, /dashboard/*, /en/dashboard, /pt/dashboard/settings, etc.
 */
function isDashboardPath(pathname: string): boolean {
  const segments = pathname.split('/').filter(Boolean);

  // /dashboard or /dashboard/*
  if (segments[0] === 'dashboard') {
    return true;
  }

  // /{locale}/dashboard or /{locale}/dashboard/*
  if (segments.length >= 2 && isValidLocale(segments[0]) && segments[1] === 'dashboard') {
    return true;
  }

  return false;
}

function applyDashboardNoindex(response: NextResponse, pathname: string): NextResponse {
  if (isDashboardPath(pathname)) {
    response.headers.set('X-Robots-Tag', 'noindex, follow');
  }

  return response;
}

/**
 * Extract the path without locale prefix for consistent handling
 * /pt/dashboard -> /dashboard, /dashboard -> /dashboard
 */
function getPathWithoutLocale(pathname: string): string {
  const segments = pathname.split('/').filter(Boolean);
  if (segments.length > 0 && isValidLocale(segments[0])) {
    return '/' + segments.slice(1).join('/');
  }
  return pathname;
}

/**
 * Extract locale from pathname if present
 */
function getLocaleFromPath(pathname: string): Locale | null {
  const segments = pathname.split('/').filter(Boolean);
  if (segments.length > 0 && isValidLocale(segments[0])) {
    return segments[0] as Locale;
  }
  return null;
}

/**
 * Strip tracking query parameters from URL for canonical URL generation
 * Returns a clean URL without tracking parameters for SEO purposes
 *
 * @param url - The Next.js URL object
 * @returns Cleaned URL without tracking parameters
 *
 * @example
 * // Input: https://example.com/tools/upscaler?signup=1&utm_source=google
 * // Output: https://example.com/tools/upscaler/
 */
function stripTrackingParams(url: URL): URL {
  const cleanUrl = new URL(url.toString());

  // Remove all tracking query parameters
  for (const param of TRACKING_QUERY_PARAMS) {
    cleanUrl.searchParams.delete(param);
  }

  return cleanUrl;
}

/**
 * Handle WWW to non-WWW redirect for SEO consistency
 * Redirects www.myimageupscaler.com to myimageupscaler.com
 */
function handleWWWRedirect(req: NextRequest): NextResponse | null {
  const hostname = req.nextUrl.hostname;

  // If hostname starts with www., redirect to non-www version
  if (hostname.startsWith('www.')) {
    const url = req.nextUrl.clone();
    url.protocol = req.nextUrl.protocol;
    url.hostname = hostname.slice(4); // Remove 'www.' prefix
    const response = NextResponse.redirect(url, 301); // Permanent redirect for SEO
    applySecurityHeaders(response);
    return response;
  }

  return null;
}

/**
 * Handle trailing slash normalization for SEO
 * Redirects URLs with trailing slashes (except root /) to no-slash versions
 * Prevents duplicate content issues from /path/ vs /path
 *
 * @param req - The Next.js request object
 * @returns NextResponse with 301 redirect to no-slash version, or null if no redirect needed
 */
function handleTrailingSlash(req: NextRequest): NextResponse | null {
  const pathname = req.nextUrl.pathname;

  // Always log for debugging in test environment
  if (serverEnv.ENV === 'test') {
    console.log(`[handleTrailingSlash] Checking pathname: ${pathname}`);
  }

  // Skip root path - it should keep its trailing slash
  if (pathname === '/') {
    return null;
  }

  // Skip API routes - they don't need trailing slash handling
  if (pathname.startsWith('/api/')) {
    return null;
  }

  // Skip static files and Next.js internals
  if (
    pathname.startsWith('/_next/') ||
    pathname.startsWith('/static/') ||
    pathname.includes('.') // Files with extensions like .jpg, .png, .svg, etc.
  ) {
    return null;
  }

  // If pathname ends with trailing slash, redirect to no-slash version
  if (pathname.endsWith('/')) {
    const newPathname = pathname.slice(0, -1); // Remove trailing slash

    // Build the redirect URL as a string to ensure pathname is used correctly
    // Include hash (if present) for anchor links
    const hash = req.nextUrl.hash || '';
    const redirectUrl = `${req.nextUrl.origin}${newPathname}${req.nextUrl.search}${hash}`;

    if (serverEnv.ENV === 'test') {
      console.log(
        `[handleTrailingSlash] Redirecting ${pathname} -> ${newPathname} (${redirectUrl})`
      );
    }

    const response = NextResponse.redirect(redirectUrl, 301); // Permanent redirect for SEO
    applySecurityHeaders(response);
    return response;
  }

  return null;
}

/**
 * Handle query parameter cleanup for SEO
 * Strips tracking and analytics query parameters to ensure clean canonical URLs
 *
 * This function redirects to a clean URL without tracking parameters for SEO purposes.
 * The original tracking params are preserved in headers for application use if needed.
 *
 * NOTE: Functional parameters like 'signup', 'login', 'next' are NOT stripped.
 * Only tracking parameters (ref, source, utm_*, fbclid, gclid, msclkid) are removed.
 *
 * Tracking params removed: ref, source, utm_*, fbclid, gclid, msclkid
 *
 * @param req - The Next.js request object
 * @returns NextResponse with cleaned URL, or null if no tracking params present
 *
 * @example
 * // Request: /?signup=1&utm_source=google
 * // Response: Redirects to /?signup=1 (only tracking params stripped, signup preserved)
 */
function handleTrackingParams(req: NextRequest): NextResponse | null {
  const originalSearchParams = req.nextUrl.searchParams;
  const hasTrackingParams = TRACKING_QUERY_PARAMS.some(param => originalSearchParams.has(param));

  if (!hasTrackingParams) {
    return null;
  }

  // Create a clean URL without tracking parameters
  const cleanUrl = stripTrackingParams(req.nextUrl);

  // Always redirect to clean URL for SEO
  // This ensures the canonical URL is always clean in the browser
  const url = req.nextUrl.clone();
  url.search = cleanUrl.search;

  const response = NextResponse.redirect(url, 301); // Permanent redirect for SEO

  // Apply security headers
  applySecurityHeaders(response);

  // Preserve first-touch UTM attribution in a cookie before redirect removes query params
  const hasFirstTouchCookie = !!req.cookies.get(FIRST_TOUCH_UTM_COOKIE)?.value;
  if (!hasFirstTouchCookie) {
    const firstTouchData = {
      utmSource: originalSearchParams.get('utm_source') || undefined,
      utmMedium: originalSearchParams.get('utm_medium') || undefined,
      utmCampaign: originalSearchParams.get('utm_campaign') || undefined,
      utmTerm: originalSearchParams.get('utm_term') || undefined,
      utmContent: originalSearchParams.get('utm_content') || undefined,
      landingPage: req.nextUrl.pathname,
      timestamp: Date.now(),
    };

    const hasAnyUtm =
      !!firstTouchData.utmSource ||
      !!firstTouchData.utmMedium ||
      !!firstTouchData.utmCampaign ||
      !!firstTouchData.utmTerm ||
      !!firstTouchData.utmContent;

    if (hasAnyUtm) {
      // cookies.set() URI-encodes the value itself; pre-encoding here double-encoded it and
      // the client readers (one decodeURIComponent) silently dropped all UTM attribution.
      response.cookies.set(FIRST_TOUCH_UTM_COOKIE, JSON.stringify(firstTouchData), {
        path: '/',
        sameSite: 'lax',
        maxAge: 60 * 60 * 24 * 365, // 1 year
      });
    }
  }

  // Preserve original tracking params in headers for app logic if needed
  for (const param of TRACKING_QUERY_PARAMS) {
    const value = originalSearchParams.get(param);
    if (value) {
      response.headers.set(`x-original-${param}`, value);
    }
  }

  return response;
}

/**
 * Handle locale routing
 * - Redirects root to locale-prefixed path if needed
 * - Skips API routes, static files, and other special routes
 * - For root path, checks auth and redirects authenticated users to dashboard
 */
async function handleLocaleRouting(req: NextRequest): Promise<NextResponse | null> {
  const pathname = req.nextUrl.pathname;

  // Skip API routes
  if (pathname.startsWith('/api/')) {
    return null;
  }

  // Skip static files and Next.js internals
  if (
    pathname.startsWith('/_next/') ||
    pathname.startsWith('/static/') ||
    pathname.includes('.') // Files with extensions
  ) {
    return null;
  }

  // Skip sitemap, robots.txt, etc.
  if (
    pathname === '/sitemap.xml' ||
    pathname === '/robots.txt' ||
    pathname.startsWith('/sitemap-')
  ) {
    return null;
  }

  // Extract path segments to check for locale prefix
  const segments = pathname.split('/').filter(Boolean);

  // Blog content is English-only and canonicalized without a locale prefix.
  // Always serve the internal /en route for canonical blog URLs, regardless of
  // geolocation or browser language, and collapse legacy localized URLs.
  if (segments[0] === 'blog') {
    const url = req.nextUrl.clone();
    url.pathname = `/en${pathname}`;
    const response = NextResponse.rewrite(url);
    applySecurityHeaders(response);
    return response;
  }

  if (segments.length > 1 && isValidLocale(segments[0]) && segments[1] === 'blog') {
    const url = req.nextUrl.clone();
    url.pathname = `/${segments.slice(1).join('/')}`;
    const response = NextResponse.redirect(url, 301);
    applySecurityHeaders(response);
    return response;
  }

  // Locale-prefixed dashboard routes need page auth handling before generic
  // locale responses; unprefixed /dashboard still uses the existing /en rewrite.
  const hasLocalePrefix = segments.length > 0 && isValidLocale(segments[0]);
  if (hasLocalePrefix && isDashboardPath(pathname)) {
    return null;
  }

  // Skip pSEO (programmatic SEO) paths WITHOUT locale prefix
  // These serve default English content from app/(pseo)/ without locale prefix for SEO purposes
  // Localized versions (e.g., /es/tools/) are handled by app/[locale]/(pseo)/
  const isPSEOPath =
    pathname.startsWith('/tools/') ||
    pathname.startsWith('/formats/') ||
    pathname.startsWith('/scale/') ||
    pathname.startsWith('/guides/') ||
    pathname.startsWith('/free/') ||
    pathname.startsWith('/alternatives/') ||
    pathname.startsWith('/compare/') ||
    pathname.startsWith('/platforms/') ||
    pathname.startsWith('/use-cases/') ||
    pathname.startsWith('/device-use/') ||
    pathname.startsWith('/format-scale/') ||
    pathname.startsWith('/platform-format/') ||
    // New category hub pages
    pathname.startsWith('/photo-restoration') ||
    pathname.startsWith('/camera-raw') ||
    pathname.startsWith('/industry-insights') ||
    pathname.startsWith('/device-optimization') ||
    pathname.startsWith('/bulk-tools') ||
    pathname.startsWith('/content') ||
    pathname.startsWith('/ai-features') ||
    // Expanded categories
    pathname === '/comparisons-expanded' ||
    pathname.startsWith('/comparisons-expanded/') ||
    pathname.startsWith('/personas-expanded/') ||
    pathname.startsWith('/technical-guides/') ||
    pathname.startsWith('/use-cases-expanded/') ||
    pathname.startsWith('/ai-photo-editor');

  // Only skip locale routing for pSEO paths that DON'T have a locale prefix
  if (isPSEOPath && !hasLocalePrefix) {
    return null;
  }

  // For root path, check if user is authenticated and redirect to dashboard
  // This is done here because returning early from handleLocaleRouting would skip handlePageRoute
  const isRootPath = pathname === '/';
  if (isRootPath) {
    // Check test environment and test headers
    const isTestEnv = serverEnv.ENV === 'test';
    const hasTestHeader =
      req.headers.get('x-test-env') === 'true' || req.headers.get('x-playwright-test') === 'true';

    // Only check auth and redirect if not in test environment
    if (!isTestEnv && !hasTestHeader) {
      const { user, response: authResponse } = await handlePageAuth(req);
      if (user) {
        // Check if there's a login prompt query param
        const loginRequired = req.nextUrl.searchParams.get('login');
        if (!loginRequired) {
          const url = req.nextUrl.clone();
          // Redirect to dashboard (handlePageRoute will handle locale-prefixed root paths)
          url.pathname = '/dashboard';
          // Clear any existing search params for clean redirect
          url.searchParams.delete('login');
          url.searchParams.delete('next');
          return carrySessionCookies(NextResponse.redirect(url), authResponse);
        }
      }
    }
  }

  // A locale-less URL is an explicit request for the canonical English surface.
  // Browser-language suggestions are client-side so the response remains cacheable.
  if (segments.length === 0 || !isValidLocale(segments[0])) {
    const url = req.nextUrl.clone();
    url.pathname = `/en${pathname === '/' ? '' : pathname}`;
    const response = NextResponse.rewrite(url);
    applySecurityHeaders(response);
    applyDashboardNoindex(response, pathname);

    return response;
  }

  // Path has locale prefix, ensure cookie is set
  const pathLocale = segments[0] as Locale;
  if (isValidLocale(pathLocale)) {
    // For dashboard paths, DON'T return early - let handlePageRoute handle auth
    // This ensures locale-prefixed dashboard routes get proper auth checks
    if (isDashboardPath(pathname)) {
      // Just update the locale cookie if needed, but don't return response
      // The main middleware will call handlePageRoute next
      return null;
    }

    const response = NextResponse.next();

    // Apply security headers
    applySecurityHeaders(response);

    return response;
  }

  return null;
}

/**
 * Legacy URL redirects for SEO
 * Maps old/incorrect URLs to their new canonical locations
 *
 * Handles paths both with and without locale prefix:
 * - /tools/bulk-image-resizer → /tools/resize/bulk-image-resizer
 * - /en/tools/bulk-image-resizer → /en/tools/resize/bulk-image-resizer
 */
function handleLegacyRedirects(req: NextRequest): NextResponse | null {
  let pathname = req.nextUrl.pathname;
  const trailingSlashRemoved =
    pathname.endsWith('/') && pathname.length > 1 ? pathname.slice(0, -1) : pathname;

  // Extract locale prefix if present
  const segments = trailingSlashRemoved.split('/').filter(Boolean);
  let localePrefix = '';
  let pathWithoutLocale = trailingSlashRemoved;

  if (segments.length > 0 && isValidLocale(segments[0])) {
    localePrefix = `/${segments[0]}`;
    pathWithoutLocale = '/' + segments.slice(1).join('/');
  }

  // English is canonical without a locale prefix. Do this before all other
  // legacy rules so /en/* collapses in one query-preserving 301.
  if (localePrefix === '/en') {
    const url = req.nextUrl.clone();
    url.pathname = pathWithoutLocale || '/';
    return NextResponse.redirect(url, 301);
  }

  // Handle /undefined/ prefix (bug: locale resolved to "undefined" string)
  // This happens when locale detection fails and returns the string "undefined"
  if (pathWithoutLocale.startsWith('/undefined/') || pathname.startsWith('/undefined/')) {
    const url = req.nextUrl.clone();
    const platformSlug = pathWithoutLocale.slice('/undefined/'.length);
    const knownPlatformSlugs = new Set([
      'midjourney-upscaler',
      'canva-upscaler',
      'dalle-upscaler',
      'stable-diffusion-upscaler',
      'photoshop-upscaler',
    ]);
    url.pathname = knownPlatformSlugs.has(platformSlug) ? `/platforms/${platformSlug}` : '/';
    return NextResponse.redirect(url, 301);
  }

  // Normalize casing for tool paths before Next's route matcher runs.
  if (pathWithoutLocale.startsWith('/tools/')) {
    const normalizedToolsPath = pathWithoutLocale
      .toLowerCase()
      .replace(/^\/tools\/converter\//, '/tools/convert/');
    if (normalizedToolsPath !== pathWithoutLocale) {
      const url = req.nextUrl.clone();
      url.pathname = `${localePrefix}${normalizedToolsPath}`;
      return NextResponse.redirect(url, 301);
    }
  }

  // Redirect translated-slug guesses to the canonical English tool slug while preserving locale.
  const translatedResizeMatch = pathWithoutLocale.match(
    /^\/tools\/resize\/(redimensionneur-image|redimensionner-image|redimensionneur-image-lot|ridimensionare-immagine-in-blocco|ridimensiona-immagine-in-blocco)$/
  );
  const translatedResizeSlug = translatedResizeMatch?.[1];
  if (translatedResizeSlug) {
    const destination =
      translatedResizeSlug.includes('lot') || translatedResizeSlug.includes('blocco')
        ? '/tools/resize/bulk-image-resizer'
        : '/tools/resize/image-resizer';
    const url = req.nextUrl.clone();
    url.pathname = `${localePrefix}${destination}`;
    return NextResponse.redirect(url, 301);
  }

  const translatedSocialMatch =
    pathWithoutLocale.match(
      /^\/tools\/resize\/(?:redimensionneur|redimensionner)-image-pour-(youtube|instagram|facebook|twitter|linkedin)$/
    ) ??
    pathWithoutLocale.match(
      /^\/tools\/resize\/(?:ridimensionare|ridimensiona)-immagine-per-(youtube|instagram|facebook|twitter|linkedin)$/
    ) ??
    pathWithoutLocale.match(/^\/tools\/resize\/redimensionar-imagem-para-(instagram|facebook)$/);
  if (translatedSocialMatch?.[1]) {
    const url = req.nextUrl.clone();
    url.pathname = `${localePrefix}/tools/resize/resize-image-for-${translatedSocialMatch[1]}`;
    return NextResponse.redirect(url, 301);
  }

  const translatedCompressMatch = pathWithoutLocale.match(
    /^\/tools\/compress\/(compresseur-image|compresseur-image-lot|compressore-immagini|compressore-immagini-in-blocco|compressor-de-imagem|bulk-imagem-compressor)$/
  );
  if (translatedCompressMatch?.[1]) {
    const isBulk =
      translatedCompressMatch[1].includes('lot') ||
      translatedCompressMatch[1].includes('blocco') ||
      translatedCompressMatch[1].startsWith('bulk-');
    const url = req.nextUrl.clone();
    url.pathname = `${localePrefix}/tools/compress/${isBulk ? 'bulk-image-compressor' : 'image-compressor'}`;
    return NextResponse.redirect(url, 301);
  }

  // Known junk paths from the GSC export have no page owner.
  if (pathWithoutLocale === '/&' || pathWithoutLocale === '/$' || pathWithoutLocale === '/5') {
    const url = req.nextUrl.clone();
    url.pathname = '/';
    return NextResponse.redirect(url, 301);
  }

  const clusterPath = localePrefix ? pathname : pathWithoutLocale;
  const ownerPath = getOwnerPath(clusterPath);
  if (ownerPath && isClusterMember(clusterPath)) {
    const url = req.nextUrl.clone();
    url.pathname = ownerPath;
    return NextResponse.redirect(url, 301);
  }

  // Redirect English-only pSEO categories accessed with a non-English locale prefix
  // e.g., /fr/photo-restoration → /photo-restoration (no localized route exists)
  if (localePrefix && localePrefix !== '/en') {
    const isEnglishOnlyPath = ENGLISH_ONLY_CATEGORIES.some(
      cat => pathWithoutLocale === `/${cat}` || pathWithoutLocale.startsWith(`/${cat}/`)
    );

    if (isEnglishOnlyPath) {
      const url = req.nextUrl.clone();
      url.pathname = pathWithoutLocale;
      return NextResponse.redirect(url, 301);
    }
  }

  return null;
}

/**
 * Check if a route matches any public API route pattern
 * Handles both with and without trailing slashes
 */
function isPublicApiRoute(pathname: string): boolean {
  // Normalize pathname by removing trailing slash for comparison
  const normalizedName =
    pathname.endsWith('/') && pathname.length > 1 ? pathname.slice(0, -1) : pathname;

  const result = PUBLIC_API_ROUTES.some(route => {
    if (route.endsWith('/*')) {
      const prefix = route.slice(0, -2);
      return pathname.startsWith(prefix);
    }
    // Check both exact match and match with trailing slash
    return pathname === route || normalizedName === route;
  });

  return result;
}

/**
 * Handle API route authentication and rate limiting
 */
async function handleApiRoute(req: NextRequest, pathname: string): Promise<NextResponse> {
  // Handle OPTIONS preflight requests
  const optionsResponse = handleOptionsRequest(req);
  if (optionsResponse) {
    applySecurityHeaders(optionsResponse);
    return optionsResponse;
  }

  // Check if route is public
  const isPublic = isPublicApiRoute(pathname);

  // Debug logging for test environment
  if (serverEnv.ENV === 'test' && pathname === '/api/health') {
    console.log(`[middleware] /api/health - isPublic: ${isPublic}, pathname: ${pathname}`);
  }

  // Handle public routes - they don't require authentication
  // But optionally add user context if user is authenticated
  if (isPublic) {
    // SECURITY: Strip any client-supplied X-User-Id header to prevent forgery
    // on public routes (where we don't always set it ourselves)
    const strippedHeaders = new Headers(req.headers);
    strippedHeaders.delete('X-User-Id');
    let res = NextResponse.next({ request: { headers: strippedHeaders } });
    applySecurityHeaders(res);
    applyCorsHeaders(res, req.headers.get('origin') || undefined);

    // Optionally add user context if authenticated (for routes like /api/support/*)
    // This allows public routes to still know who the user is when available
    if (req.headers.get('Authorization')) {
      const authResult = await verifyApiAuth(req);
      if (!('error' in authResult)) {
        // Auth succeeded - add user context headers
        res = addUserContextHeaders(req, authResult.user);
        applySecurityHeaders(res);
        applyCorsHeaders(res, req.headers.get('origin') || undefined);
      }
      // If auth fails, still allow the request (public route)
    }

    // Apply public rate limiting
    const rateLimitResponse = await applyPublicRateLimit(req, res);
    if (rateLimitResponse) {
      return rateLimitResponse;
    }

    return res;
  }

  // Image elements send session cookies, so this read-only route verifies them.
  let sessionResponse: NextResponse | undefined;
  const cookieThumbnail =
    req.method === 'GET' &&
    /^\/api\/gallery\/thumb\/[^/]+\/?$/.test(pathname) &&
    !req.headers.has('Authorization');
  const authResult = cookieThumbnail
    ? await (async () => {
        const { user, response } = await handlePageAuth(req);
        sessionResponse = response;
        return user
          ? { user }
          : { error: NextResponse.json({ error: 'Authentication required' }, { status: 401 }) };
      })()
    : await verifyApiAuth(req);
  const copySessionCookies = (target: NextResponse): NextResponse => {
    for (const cookie of sessionResponse?.cookies.getAll() ?? []) target.cookies.set(cookie);
    return target;
  };

  if ('error' in authResult) {
    return copySessionCookies(authResult.error);
  }

  // Create response with user context headers
  const res = addUserContextHeaders(req, authResult.user);
  copySessionCookies(res);
  applySecurityHeaders(res);
  applyCorsHeaders(res, req.headers.get('origin') || undefined);

  // Apply user-based rate limiting
  const rateLimitResponse = await applyUserRateLimit(authResult.user.id, res, req);
  if (rateLimitResponse) {
    return copySessionCookies(rateLimitResponse);
  }

  return res;
}

// A redirect is a new response, so a session cookie minted while authenticating must be copied.
function carrySessionCookies(target: NextResponse, source: NextResponse): NextResponse {
  for (const cookie of source.headers.getSetCookie()) target.headers.append('set-cookie', cookie);
  return target;
}

/**
 * Handle page route authentication redirects
 */
async function handlePageRoute(req: NextRequest, pathname: string): Promise<NextResponse> {
  const pathLocale = getLocaleFromPath(pathname);
  const pathWithoutLocale = getPathWithoutLocale(pathname);
  const shouldCheckAuth = isDashboardPath(pathname) || pathname === '/' || !!pathLocale;

  if (!shouldCheckAuth) {
    const response = NextResponse.next();
    applySecurityHeaders(response);
    return response;
  }

  const { user, response } = await handlePageAuth(req);

  // Apply security headers
  applySecurityHeaders(response);

  // In test environment, skip auth redirects for dashboard access
  // This allows E2E tests to navigate directly to /dashboard without authentication
  const isTestEnv = serverEnv.ENV === 'test';

  // Check for test headers sent by Playwright tests
  const hasTestHeader =
    req.headers.get('x-test-env') === 'true' || req.headers.get('x-playwright-test') === 'true';

  // For locale-prefixed dashboard paths, ensure locale cookie is set
  // (handleLocaleRouting skips early return for dashboard to allow auth checks)
  if (pathLocale && isDashboardPath(pathname)) {
    if (req.cookies.get(LOCALE_COOKIE)?.value !== pathLocale) {
      response.cookies.set(LOCALE_COOKIE, pathLocale, {
        maxAge: 60 * 60 * 24 * 365, // 1 year
        sameSite: 'lax',
      });
    }
  }

  // Authenticated user on root domain -> redirect to dashboard
  // Check for both / and /{locale} (e.g., /pt)
  const isRootPath = pathname === '/' || (pathLocale && pathWithoutLocale === '/');
  if (user && isRootPath && !isTestEnv && !hasTestHeader) {
    // Check if there are any query parameters that suggest other intent (like login prompts)
    const loginRequired = req.nextUrl.searchParams.get('login');

    // Only redirect if there's no login prompt to avoid conflicts with existing flow
    if (!loginRequired) {
      const url = req.nextUrl.clone();
      // Preserve locale in redirect: / -> /dashboard, /pt -> /pt/dashboard
      url.pathname = pathLocale ? `/${pathLocale}/dashboard` : '/dashboard';
      // Clear any existing search params for clean redirect
      url.searchParams.delete('login');
      url.searchParams.delete('next');
      return applyDashboardNoindex(
        carrySessionCookies(NextResponse.redirect(url), response),
        pathname
      );
    }
  }

  // Unauthenticated user on protected dashboard routes -> redirect to landing with login prompt
  // Skip this check in test environment or when test headers are present
  // Use isDashboardPath to match both /dashboard and /{locale}/dashboard
  if (!user && isDashboardPath(pathname) && !isTestEnv && !hasTestHeader) {
    const url = req.nextUrl.clone();
    // Preserve locale in redirect: /dashboard -> /, /pt/dashboard -> /pt
    url.pathname = pathLocale ? `/${pathLocale}` : '/';

    // Add query parameters to indicate login is needed and where to return after
    url.searchParams.set('login', '1');
    url.searchParams.set('next', pathname);

    return applyDashboardNoindex(NextResponse.redirect(url), pathname);
  }

  return applyDashboardNoindex(response, pathname);
}

/**
 * Next.js Middleware
 *
 * Responsibilities:
 * 1. Locale detection and routing (must be first for page routes)
 * 2. WWW to non-WWW redirect for SEO
 * 3. Legacy URL redirects for SEO (must come before locale routing to catch old URLs)
 * 4. Tracking parameter cleanup for SEO (strip UTM and other tracking params)
 *    NOTE: Functional params like 'signup', 'login', 'next' are preserved
 * 5. Page routes: Session refresh via cookies, auth-based redirects
 * 6. API routes: JWT verification via Authorization header, rate limiting
 * 7. Security headers on all responses
 * 8. Referral source attribution runs client-side so anonymous HTML remains cacheable
 */
export async function middleware(req: NextRequest): Promise<NextResponse> {
  const pathname = req.nextUrl.pathname;

  // Handle WWW to non-WWW redirect for SEO (must be first)
  const wwwRedirect = handleWWWRedirect(req);
  if (wwwRedirect) {
    return wwwRedirect;
  }

  // Handle trailing slash normalization for SEO (before legacy redirects)
  // This prevents legacy redirects from needing to handle both slash variants
  const trailingSlashRedirect = handleTrailingSlash(req);
  if (trailingSlashRedirect) {
    return trailingSlashRedirect;
  }

  // Handle legacy redirects for SEO (before locale routing to catch old URLs)
  const legacyRedirect = handleLegacyRedirects(req);
  if (legacyRedirect) {
    return legacyRedirect;
  }

  // Handle tracking parameter cleanup for SEO (before locale routing)
  const trackingParamsCleanup = handleTrackingParams(req);
  if (trackingParamsCleanup) {
    return trackingParamsCleanup;
  }

  // After cutover an expired legacy session is exchanged here, before any early page response
  // (rewrite, redirect or pass-through) can skip it. Anonymous requests never reach this.
  const isPageNavigation =
    req.method === 'GET' &&
    !pathname.startsWith('/api/') &&
    !pathname.startsWith('/_next/') &&
    !pathname.includes('.');
  const exchanged =
    isPageNavigation && legacyExchangePending(req) ? (await handlePageAuth(req)).response : null;
  const response = await routeRequest(req, pathname);
  return exchanged ? carrySessionCookies(response, exchanged) : response;
}

async function routeRequest(req: NextRequest, pathname: string): Promise<NextResponse> {
  // Handle locale routing for page routes
  const localeRouting = await handleLocaleRouting(req);
  if (localeRouting) {
    return localeRouting;
  }

  // Route to appropriate handler
  if (pathname.startsWith('/api/')) {
    return handleApiRoute(req, pathname);
  }

  // Handle page routes
  return handlePageRoute(req, pathname);
}

/**
 * Middleware configuration
 *
 * Match all routes except:
 * - Static files (_next/static, _next/image, favicon, sitemap, robots)
 * - API routes that don't need auth (handled in middleware logic)
 */
export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|sitemap.xml|robots.txt).*)'],
};
