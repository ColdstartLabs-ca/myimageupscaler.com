import { expect, test } from '../test-fixtures';
import { getCdnImageUrl } from '@client/utils/image-loader';

// Exact navbar <picture> URLs: the lazy footer <Image> also uses the full logo, and under
// load it can come into lazy-load range, so matching on the filename alone is flaky.
const NAVBAR_FULL_LOGO = getCdnImageUrl('/logo/horizontal-logo-full.png', 200);
const NAVBAR_COMPACT_LOGO = getCdnImageUrl('/logo/horizontal-logo-compact.png', 100);
const NAVBAR_FULL_LOGO_2X = getCdnImageUrl('/logo/horizontal-logo-full.png', 400);
const NAVBAR_COMPACT_LOGO_2X = getCdnImageUrl('/logo/horizontal-logo-compact.png', 200);

test.describe('Homepage loading contracts', () => {
  test('keeps the mobile language selector in place when signup appears', async ({ page }) => {
    await page.setViewportSize({ width: 412, height: 823 });
    let allowScripts = () => {};
    const scriptsAllowed = new Promise<void>(resolve => {
      allowScripts = resolve;
    });
    await page.route('**/_next/static/chunks/**', async route => {
      await scriptsAllowed;
      await route.continue();
    });

    try {
      await page.goto('/', { waitUntil: 'commit' });
      const locale = page.locator('header').getByRole('button', { name: 'Switch language' });
      await expect(locale).toBeVisible();
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      const before = await locale.evaluate(button => button.getBoundingClientRect().x);

      allowScripts();
      await expect(page.getByRole('button', { name: 'Get Started', exact: true })).toBeVisible();
      await expect
        .poll(() => locale.evaluate(button => button.getBoundingClientRect().x))
        .toBeCloseTo(before, 0);
    } finally {
      allowScripts();
    }
  });

  test('keeps the hero glow static on phones and animated on desktop', async ({ page }) => {
    await page.setViewportSize({ width: 412, height: 823 });
    await page.goto('/');

    const orb = page.locator('.landing-hero-shell .ambient-orb').first();
    await expect(orb).toHaveCSS('animation-name', 'none');
    await expect(orb).toHaveCSS('will-change', 'auto');

    await page.setViewportSize({ width: 1280, height: 823 });
    await expect(orb).toHaveCSS('animation-name', 'float-orb-1');
  });

  test('loads both visible hero images eagerly without loading Stripe', async ({ page }) => {
    const htmlResponse = await page.request.get('/');
    expect(htmlResponse.ok()).toBe(true);
    const initialHtml = await htmlResponse.text();
    const eagerAfterImage = initialHtml.match(
      /<img[^>]+alt="AI-enhanced mountain photo after upscaling"[^>]*>/
    )?.[0];
    const eagerBeforeImage = initialHtml.match(/<img[^>]+alt="Before"[^>]*>/)?.[0];

    expect(eagerAfterImage).toBeDefined();
    expect(eagerBeforeImage).toBeDefined();
    expect(eagerAfterImage).not.toContain('loading="lazy"');
    expect(eagerBeforeImage).not.toContain('loading="lazy"');
    expect(eagerAfterImage).toContain('/cdn-cgi/image/');
    expect(eagerBeforeImage).toContain('/cdn-cgi/image/');
    expect(initialHtml).toMatch(
      /<link[^>]+rel="preload"[^>]+as="image"[^>]+imageSrcSet="[^"]*hero-image-regular\.webp/
    );
    expect(initialHtml).toMatch(
      /<link[^>]+rel="preload"[^>]+as="image"[^>]+imageSrcSet="[^"]*hero-image-blurred\.webp/
    );
    // PSI lcp-discovery: Next 16 `priority` no longer implies fetchpriority="high".
    expect(eagerAfterImage).toMatch(/fetchPriority="high"/i);
    expect(eagerBeforeImage).not.toMatch(/fetchPriority="high"/i);
    expect(initialHtml).toMatch(
      /<link[^>]+rel="preload"[^>]+imageSrcSet="[^"]*hero-image-regular\.webp[^>]+fetchPriority="high"/i
    );
    expect(initialHtml).not.toMatch(
      /<link[^>]+rel="preload"[^>]+as="image"[^>]+[^>]*horizontal-logo-(compact|full)\.png/
    );
    expect(initialHtml).not.toMatch(/<script[^>]+src="[^"]*js\.stripe\.com/);

    const requests: string[] = [];
    page.on('request', request => requests.push(request.url()));

    await page.setViewportSize({ width: 412, height: 823 });
    await page.goto('/');

    const hero = page.locator('section.hero-section').first();
    await expect(hero).toBeVisible();

    const imageState = await hero.evaluate(section => {
      const after = section.querySelector<HTMLImageElement>(
        'img[alt="AI-enhanced mountain photo after upscaling"]'
      );
      const before = section.querySelector<HTMLImageElement>('img[alt="Before"]');

      return {
        afterLoading: after?.getAttribute('loading'),
        beforeLoading: before?.getAttribute('loading'),
        afterSrc: after?.currentSrc || after?.src,
        beforeSrc: before?.currentSrc || before?.src,
        afterCount: section.querySelectorAll(
          'img[alt="AI-enhanced mountain photo after upscaling"]'
        ).length,
        duplicateAfterCount: section.querySelectorAll('img[alt="After"]').length,
      };
    });

    expect(imageState.afterLoading).not.toBe('lazy');
    expect(imageState.beforeLoading).not.toBe('lazy');
    expect(imageState.afterSrc).toContain('/cdn-cgi/image/');
    expect(imageState.beforeSrc).toContain('/cdn-cgi/image/');
    expect(imageState.afterCount).toBe(1);
    expect(imageState.duplicateAfterCount).toBe(0);
    expect(requests.some(url => url.includes('js.stripe.com'))).toBe(false);
  });

  test('requests only the responsive navbar logo selected by the viewport', async ({ page }) => {
    const logoRequests: string[] = [];
    page.on('request', request => {
      if (request.url().includes('/logo/horizontal-logo-')) {
        logoRequests.push(request.url());
      }
    });

    for (const width of [375, 412]) {
      await page.setViewportSize({ width, height: 823 });
      logoRequests.length = 0;
      await page.goto('/');

      const mobileLogo = await page
        .locator('header picture img')
        .evaluate(image => image.currentSrc);
      expect(mobileLogo).toContain('horizontal-logo-compact.png');
      expect(mobileLogo).toContain('/cdn-cgi/image/');
      expect(
        logoRequests.filter(url => url.includes('horizontal-logo-compact.png')).length
      ).toBeGreaterThan(0);
      expect(logoRequests.some(url => url.endsWith(NAVBAR_FULL_LOGO))).toBe(false);
    }

    await page.setViewportSize({ width: 800, height: 823 });
    logoRequests.length = 0;
    await page.goto('/');

    const desktopLogo = await page
      .locator('header picture img')
      .evaluate(image => image.currentSrc);
    expect(desktopLogo).toContain('horizontal-logo-full.png');
    expect(desktopLogo).toContain('/cdn-cgi/image/');
    expect(
      logoRequests.filter(url => url.includes('horizontal-logo-full.png')).length
    ).toBeGreaterThan(0);
    expect(logoRequests.some(url => url.endsWith(NAVBAR_COMPACT_LOGO))).toBe(false);
  });
});

// PSI mobile (DPR 1.75) flagged image-size-responsive: the logo only had a 1x candidate.
test.describe('Homepage navbar logo at high device pixel ratio', () => {
  test.use({ deviceScaleFactor: 2 });

  test('serves the 2x CDN candidate for the visible logo variant', async ({ page }) => {
    await page.setViewportSize({ width: 412, height: 823 });
    await page.goto('/');

    const mobileLogo = await page.locator('header picture img').evaluate(image => image.currentSrc);
    expect(mobileLogo).toContain(NAVBAR_COMPACT_LOGO_2X);

    await page.setViewportSize({ width: 800, height: 823 });
    await page.goto('/');

    const desktopLogo = await page
      .locator('header picture img')
      .evaluate(image => image.currentSrc);
    expect(desktopLogo).toContain(NAVBAR_FULL_LOGO_2X);
  });
});
