import { test as base } from '@playwright/test';

/**
 * Extended Playwright test with global fixtures
 *
 * This adds the test environment marker and test headers to prevent
 * unwanted redirects during E2E tests.
 *
 * IMPORTANT: Does NOT inject authenticated user state by default.
 * Tests that require authentication should explicitly call
 * setupAuthenticatedState() from auth-helpers.ts.
 */
export const test = base.extend({
  page: async ({ page }, use) => {
    // Import auth helpers
    const { getTestHeaders } = await import('./helpers/auth-helpers');

    // Mute dev HMR: when another worker opens a cold route, Next's rebuild message
    // fully reloads every open page, restarting in-flight polls and assertions.
    // A mocked (never-connected) socket stays open, so Next never reconnects or reloads.
    await page.routeWebSocket(/\/_next\/webpack-hmr/, () => {});

    // Inject test environment markers ONLY (no authenticated user by default)
    await page.addInitScript(`
      // Inject test environment markers
      window.__TEST_ENV__ = true;
      window.playwrightTest = true;

      // Store test marker for middleware to check
      localStorage.setItem('__test_mode__', 'true');

      // Disable onboarding tour so it never overlays elements during E2E tests
      localStorage.setItem('miu_onboarding_tour_phase1_done', 'true');
      localStorage.setItem('miu_onboarding_tour_phase3_done', 'true');
      localStorage.setItem('miu_onboarding_tour_completed', 'true');

      // Hide Next.js dev overlay portal which blocks clicks during tests
      // This is the React Error Overlay / DevTools that creates <nextjs-portal>
      (function() {
        const style = document.createElement('style');
        style.textContent = 'nextjs-portal { display: none !important; pointer-events: none !important; }';
        // Add to document as soon as it's available
        if (document.head) {
          document.head.appendChild(style);
        } else {
          document.addEventListener('DOMContentLoaded', () => {
            document.head.appendChild(style);
          });
        }
      })();
    `);

    // Add test headers to all requests to bypass auth redirects in middleware
    // Using setExtraHTTPHeaders instead of page.route to avoid interfering
    // with test-specific route mocks (Playwright routes match in LIFO order)
    await page.setExtraHTTPHeaders(getTestHeaders());

    await use(page);
  },
});

export { expect } from '@playwright/test';
