/**
 * Homepage Performance Tests
 *
 * Verifies that the hero section is server-rendered and image preloads
 * reference the correct v2 filenames. These checks guard against regressions
 * that would cause the LCP element to shift back to client-rendered JS.
 */

import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

const ROOT = join(process.cwd());

describe('Homepage Performance — Phase 1', () => {
  describe('Image preloads', () => {
    it('should not preload raw logo URLs from the global layout', () => {
      const layoutPath = join(ROOT, 'app/[locale]/layout.tsx');
      const source = readFileSync(layoutPath, 'utf-8');

      expect(source).not.toMatch(/rel="preload"[\s\S]*?horizontal-logo-compact\.png/);
      expect(source).not.toMatch(/rel="preload"[\s\S]*?horizontal-logo-full\.png/);
    });

    it('should select one transformed navbar logo through a responsive picture', () => {
      const navPath = join(ROOT, 'client/components/navigation/NavBar.tsx');
      const source = readFileSync(navPath, 'utf-8');

      expect(source).toContain('<picture>');
      expect(source).toContain('<source');
      expect(source).toContain('max-width: 474px');
      expect(source).toContain('getCdnImageUrl');
      expect(source).not.toContain("import Image from 'next/image'");
      expect(source).not.toMatch(/horizontal-logo-(compact|full)\.png[\s\S]*?priority/);
    });

    it('should transform the navbar logo URLs at their displayed widths', () => {
      const loaderPath = join(ROOT, 'client/utils/image-loader.ts');
      const source = readFileSync(loaderPath, 'utf-8');

      expect(source).toContain('export function getCdnImageUrl');
      expect(source).toContain('width=${width}');
      expect(source).toContain('format=auto');
    });

    it('should keep the logo breakpoint at the xs: 475px boundary', () => {
      const navPath = join(ROOT, 'client/components/navigation/NavBar.tsx');
      const navSource = readFileSync(navPath, 'utf-8');

      expect(navSource).toContain('max-width: 474px');
      expect(navSource).toContain('horizontal-logo-compact.png');
      expect(navSource).toContain('horizontal-logo-full.png');

      const layoutPath = join(ROOT, 'app/[locale]/layout.tsx');
      const layoutSource = readFileSync(layoutPath, 'utf-8');
      expect(layoutSource).not.toMatch(/rel="preload"[\s\S]*?horizontal-logo-(compact|full)\.png/);
    });

    it('should NOT preload bird images in global layout (they are below the fold on mobile and compete with LCP)', () => {
      const layoutPath = join(ROOT, 'app/[locale]/layout.tsx');
      const source = readFileSync(layoutPath, 'utf-8');

      // Bird images were previously preloaded here but this hurt LCP by stealing
      // fetchPriority="high" bandwidth from the actual LCP element (the logo).
      // The HeroSection already server-renders <img fetchpriority="high"> for LCP.
      expect(source).not.toMatch(/rel="preload"[^>]*bird-after-v2\.webp/);
      expect(source).not.toMatch(/rel="preload"[^>]*bird-before-v2\.webp/);
    });
  });

  describe('Server-rendered hero content', () => {
    it('should have HeroSection imported in page.tsx (server component)', () => {
      const pagePath = join(ROOT, 'app/[locale]/page.tsx');
      const source = readFileSync(pagePath, 'utf-8');

      expect(source).toContain('import { HeroSection }');
      expect(source).toContain('<HeroSection />');
    });

    it('HeroSection component should NOT have "use client" directive', () => {
      const heroPath = join(ROOT, 'client/components/landing/HeroSection.tsx');
      const source = readFileSync(heroPath, 'utf-8');

      // Must NOT be a client component — it is the server-rendered hero
      expect(source).not.toMatch(/^['"]use client['"]/m);
    });

    it('HeroSection should render an h1 element with hero title translation', () => {
      const heroPath = join(ROOT, 'client/components/landing/HeroSection.tsx');
      const source = readFileSync(heroPath, 'utf-8');

      expect(source).toContain('<h1');
      expect(source).toContain("t('heroTitle')");
    });

    it('HeroSection should use getTranslations from next-intl/server', () => {
      const heroPath = join(ROOT, 'client/components/landing/HeroSection.tsx');
      const source = readFileSync(heroPath, 'utf-8');

      expect(source).toContain("from 'next-intl/server'");
      expect(source).toContain('getTranslations');
    });

    it('HeroActions should be a client component', () => {
      const actionsPath = join(ROOT, 'client/components/landing/HeroActions.tsx');
      const source = readFileSync(actionsPath, 'utf-8');

      expect(source).toMatch(/^['"]use client['"]/m);
    });

    it('HomePageClient should not contain the hero h1 anymore', () => {
      const clientPath = join(ROOT, 'client/components/pages/HomePageClient.tsx');
      const source = readFileSync(clientPath, 'utf-8');

      // The hero h1 should have been removed from the client component
      expect(source).not.toContain("t('heroTitle')");
      expect(source).not.toContain("t('heroSubtitle')");
    });

    it('page.tsx should not statically import CreatorsSection', () => {
      const pagePath = join(ROOT, 'app/[locale]/page.tsx');
      const source = readFileSync(pagePath, 'utf-8');

      expect(source).not.toMatch(/^import\s+CreatorsSection\s+from/m);
      expect(source).not.toContain("from '@client/components/features/landing/CreatorsSection'");
    });

    it('page.tsx should render CreatorsSection through the deferred lazy path', () => {
      const pagePath = join(ROOT, 'app/[locale]/page.tsx');
      const source = readFileSync(pagePath, 'utf-8');
      const wrapperPath = join(ROOT, 'client/components/landing/DeferredCreatorsSection.tsx');
      const wrapper = readFileSync(wrapperPath, 'utf-8');

      expect(source).toContain('<DeferredCreatorsSection />');
      expect(wrapper).toMatch(/^['"]use client['"]/m);
      expect(wrapper).toContain('DeferredSection');
      expect(wrapper).toContain('lazy(');
      expect(wrapper).toMatch(
        /import\(\s*['"]@client\/components\/features\/landing\/CreatorsSection['"]\s*\)/
      );
      expect(wrapper).toMatch(/fallback=\{<CreatorsFallback\s*\/>\}/);
    });

    it('page.tsx should render HeroSection outside of Suspense (immediately visible)', () => {
      const pagePath = join(ROOT, 'app/[locale]/page.tsx');
      const source = readFileSync(pagePath, 'utf-8');

      // HeroSection must appear before any Suspense wrapping HomePageClient
      const heroPos = source.indexOf('<HeroSection />');
      const suspensePos = source.indexOf('<Suspense');

      expect(heroPos).toBeGreaterThan(-1);
      expect(suspensePos).toBeGreaterThan(-1);
      // HeroSection comes before the Suspense boundary
      expect(heroPos).toBeLessThan(suspensePos);
    });
  });

  describe('CSS animation', () => {
    it('should not animate the critical hero ancestor before first paint', () => {
      const cssPath = join(ROOT, 'client/styles/index.css');
      const heroPath = join(ROOT, 'client/components/landing/HeroSection.tsx');
      const source = readFileSync(cssPath, 'utf-8');
      const heroSource = readFileSync(heroPath, 'utf-8');

      expect(source).not.toContain('@keyframes heroFadeIn');
      expect(source).not.toContain('.animate-hero-fade-in');
      expect(heroSource).toContain('hero-section');
      expect(heroSource).not.toContain('animate-hero-fade-in');
    });

    it('HeroSection should place the slider between headline and details on mobile only', () => {
      const heroPath = join(ROOT, 'client/components/landing/HeroSection.tsx');
      const source = readFileSync(heroPath, 'utf-8');

      expect(source).toContain('contents lg:col-start-1 lg:row-start-1 lg:block');
      expect(source).toContain('order-1 text-left lg:order-none');
      expect(source).toContain('order-2 lg:order-none');
      expect(source).toContain('order-3 text-left lg:order-none');
      expect(source).toContain('aspect-[3/2]');
      expect(source).toContain('lg:aspect-[4/3]');
    });

    it('HeroSection should place the slider between headline and details on mobile only', () => {
      const heroPath = join(ROOT, 'client/components/landing/HeroSection.tsx');
      const source = readFileSync(heroPath, 'utf-8');

      expect(source).toContain('contents lg:col-start-1 lg:row-start-1 lg:block');
      expect(source).toContain('order-1 text-left lg:order-none');
      expect(source).toContain('order-2 lg:order-none');
      expect(source).toContain('order-3 text-left lg:order-none');
      expect(source).toContain('aspect-[3/2]');
      expect(source).toContain('lg:aspect-[4/3]');
    });

    it('HeroSection should render HeroTrustBar below the hero grid on all viewports', () => {
      const heroPath = join(ROOT, 'client/components/landing/HeroSection.tsx');
      const source = readFileSync(heroPath, 'utf-8');

      expect(source).toContain('HeroTrustBar');
      // Trust bar must render after the hero grid (slider column), not inside it
      expect(source).toMatch(
        /order-2 lg:order-none">[\s\S]*?<\/div>\s*<\/div>\s*<HeroTrustBar \/>/
      );
    });

    it('HeroTrustBar should be a server component without a section divider', () => {
      const trustBarPath = join(ROOT, 'client/components/landing/HeroTrustBar.tsx');
      const source = readFileSync(trustBarPath, 'utf-8');

      expect(source).not.toMatch(/^['"]use client['"]/m);
      expect(source).toContain("getTranslations('homepage.trustBar')");
      expect(source).not.toContain('border-t');
      expect(source).toContain('fill-warning');
    });
  });
});

describe('Homepage Performance — Phase 3', () => {
  describe('Color contrast (WCAG AA)', () => {
    it('should have WCAG AA compliant muted text color', () => {
      const cssPath = join(ROOT, 'client/styles/index.css');
      const source = readFileSync(cssPath, 'utf-8');

      // Extract --color-text-muted value (format: "R G B")
      const match = source.match(/--color-text-muted:\s*([\d]+)\s+([\d]+)\s+([\d]+)\s*;/);
      expect(match).not.toBeNull();

      const [, rStr, gStr, bStr] = match!;
      const r = parseInt(rStr, 10);
      const g = parseInt(gStr, 10);
      const b = parseInt(bStr, 10);

      // Background is --color-bg-base: 10 10 31
      const bgR = 10;
      const bgG = 10;
      const bgB = 31;

      // WCAG relative luminance formula
      const linearize = (c: number): number => {
        const sRGB = c / 255;
        return sRGB <= 0.03928 ? sRGB / 12.92 : Math.pow((sRGB + 0.055) / 1.055, 2.4);
      };

      const luminance = (lr: number, lg: number, lb: number): number =>
        0.2126 * linearize(lr) + 0.7152 * linearize(lg) + 0.0722 * linearize(lb);

      const L_text = luminance(r, g, b);
      const L_bg = luminance(bgR, bgG, bgB);

      const lighter = Math.max(L_text, L_bg);
      const darker = Math.min(L_text, L_bg);
      const contrastRatio = (lighter + 0.05) / (darker + 0.05);

      // WCAG AA requires 4.5:1 for normal text
      expect(contrastRatio).toBeGreaterThanOrEqual(4.5);
    });
  });
});

describe('Homepage Performance — Phase 4', () => {
  describe('Stripe resource hints', () => {
    it('should not have preconnect to stripe on layout (only dns-prefetch)', () => {
      const layoutPath = join(ROOT, 'app/[locale]/layout.tsx');
      const source = readFileSync(layoutPath, 'utf-8');

      // Must NOT have preconnect to stripe — preconnect opens a TCP socket immediately
      // on every page load even if the user never visits checkout, wasting resources
      // and blocking bfcache restoration.
      expect(source).not.toMatch(/rel="preconnect"[^>]*stripe/);
      expect(source).not.toMatch(/href="https:\/\/js\.stripe\.com"[^>]*rel="preconnect"/);

      // dns-prefetch is acceptable — it resolves DNS lazily without opening a socket
      expect(source).toContain('rel="dns-prefetch"');
      expect(source).toContain('https://js.stripe.com');
    });
  });
});

describe('Homepage Performance — Phase 5', () => {
  describe('Tailwind content paths', () => {
    it('should not include legacy src paths in tailwind content', () => {
      const configPath = join(ROOT, 'tailwind.config.js');
      const source = readFileSync(configPath, 'utf-8');

      // These are vestiges from a Vite template and must be removed.
      // The project is Next.js — keeping them causes Tailwind to scan a
      // non-existent directory on every build.
      expect(source).not.toContain("'./index.html'");
      expect(source).not.toContain('"./index.html"');
      expect(source).not.toContain("'./src/");
      expect(source).not.toContain('"./src/');
    });
  });

  describe('Google Fonts preconnects', () => {
    it('should not have preconnect to fonts.googleapis.com (fonts are self-hosted via next/font)', () => {
      const layoutPath = join(ROOT, 'app/[locale]/layout.tsx');
      const source = readFileSync(layoutPath, 'utf-8');

      // next/font self-hosts Inter and DM_Sans — preconnecting to Google Fonts
      // opens an unnecessary TCP connection on every page load.
      expect(source).not.toMatch(/preconnect[^>]*fonts\.googleapis\.com/);
      expect(source).not.toMatch(/fonts\.googleapis\.com[^>]*preconnect/);
    });

    it('should not have preconnect to fonts.gstatic.com (fonts are self-hosted via next/font)', () => {
      const layoutPath = join(ROOT, 'app/[locale]/layout.tsx');
      const source = readFileSync(layoutPath, 'utf-8');

      expect(source).not.toMatch(/preconnect[^>]*fonts\.gstatic\.com/);
      expect(source).not.toMatch(/fonts\.gstatic\.com[^>]*preconnect/);
    });

    it('should use the local Inter font only (no build-time Google fetch)', () => {
      const layoutPath = join(ROOT, 'app/[locale]/layout.tsx');
      const source = readFileSync(layoutPath, 'utf-8');

      expect(source).not.toContain('next/font/google');
      expect(source).toContain("import { inter } from '@client/styles/fonts'");
    });
  });
});

describe('Homepage Performance — CWV remediation', () => {
  it('lazy-loads the Stripe purchase modal instead of shipping it on every public page', () => {
    const navPath = join(ROOT, 'client/components/navigation/NavBar.tsx');
    const source = readFileSync(navPath, 'utf-8');

    expect(source).not.toContain(
      "import { PurchaseModal } from '@client/components/stripe/PurchaseModal'"
    );
    expect(source).toContain("import dynamic from 'next/dynamic'");
    expect(source).toMatch(/dynamic\([\s\S]*?PurchaseModal[\s\S]*?\{\s*ssr:\s*false\s*\}/);
    expect(source).toMatch(/\{showUpgradeModal && \(\s*<PurchaseModal/);
  });

  it('uses the server-rendered after image as the slider underlay without loading a duplicate', () => {
    const heroSliderPath = join(ROOT, 'client/components/landing/HeroBeforeAfter.tsx');
    const sliderPath = join(ROOT, 'client/components/ui/BeforeAfterSlider.tsx');
    const heroSliderSource = readFileSync(heroSliderPath, 'utf-8');
    const sliderSource = readFileSync(sliderPath, 'utf-8');

    expect(heroSliderSource).toContain('renderAfterImage={false}');
    expect(heroSliderSource).toContain('imagePriority={true}');
    expect(sliderSource).toContain('renderAfterImage?: boolean');
    expect(sliderSource).toContain('imagePriority?: boolean');
    expect(sliderSource).toMatch(/\{renderAfterImage && \(\s*<Image/);
  });
});

describe('Homepage Performance — hero credit subtext CLS', () => {
  it('reserves two lines for the credit subtext on phones so the geo swap does not shift the hero', () => {
    // Pre-geo "Free credits on signup • …" wraps to two lines at 412px; "5 free credits • …" fits one.
    const source = readFileSync(join(ROOT, 'client/components/landing/HeroSection.tsx'), 'utf-8');
    expect(source).toMatch(/<p className="[^"]*\bmin-h-8\b[^"]*\blg:min-h-0\b[^"]*">\s*<Check/);
  });
});

describe('Homepage Performance — Mobile LCP fix plan', () => {
  it('uses the CDN image loader for the server-rendered responsive after image', () => {
    const heroPath = join(ROOT, 'client/components/landing/HeroSection.tsx');
    const source = readFileSync(heroPath, 'utf-8');

    expect(source).toContain("import Image from 'next/image'");
    expect(source).toMatch(/<Image[\s\S]*src=\{HERO_COMPARISON_IMAGES\.after\}/);
    expect(source).toMatch(/<Image[\s\S]*fill[\s\S]*priority/);
    expect(source).toContain('sizes="(max-width: 1023px) 100vw, 50vw"');
    expect(source).not.toMatch(/<img[\s\S]*src=\{HERO_COMPARISON_IMAGES\.after\}/);
  });

  it('renders below-fold lazy components behind visibility gates', () => {
    const homePath = join(ROOT, 'client/components/pages/HomePageClient.tsx');
    const source = readFileSync(homePath, 'utf-8');

    expect(source).toContain('DeferredSection');
    expect(source).toContain('<Features />');
    expect(source).toContain('<HowItWorks />');
    expect(source).toContain('<FAQ');
    expect(source).toContain('<Pricing />');
  });

  it('conditionally mounts auth modals after the first modal intent', () => {
    const providersPath = join(ROOT, 'client/components/ClientProviders.tsx');
    const source = readFileSync(providersPath, 'utf-8');

    expect(source).toContain('useModalStore');
    expect(source).toContain('modalId');
    expect(source).toContain('hasOpenedAuthModal');
    expect(source).toContain('hasOpenedAuthRequiredModal');
    expect(source).toMatch(
      /hasOpenedAuthModal\s*\|\|\s*modalId\s*===\s*'authenticationModal'.*<AuthenticationModal \/>/s
    );
    expect(source).toMatch(
      /hasOpenedAuthRequiredModal\s*\|\|\s*modalId\s*===\s*'authRequiredModal'.*<AuthRequiredModal \/>/s
    );
  });

  it('does not initialize Stripe at checkout hook module evaluation', () => {
    const hookPath = join(ROOT, 'client/hooks/useCheckoutSession.ts');
    const source = readFileSync(hookPath, 'utf-8');

    expect(source).toContain("import('@stripe/stripe-js')");
    expect(source).not.toContain('export const stripePromise = getStripePromise()');
  });

  it('loads analytics through a deferred client module', () => {
    const analyticsPath = join(ROOT, 'client/components/analytics/AnalyticsProvider.tsx');
    const source = readFileSync(analyticsPath, 'utf-8');

    expect(source).toContain('loadAnalytics');
    expect(source).not.toContain("import { analytics } from '@client/analytics'");
  });
});

describe('Homepage Performance — Phase 6 (Render-Blocking CSS)', () => {
  describe('pSEO layout — Google Fonts preconnects', () => {
    it('should not have preconnect to fonts.googleapis.com (fonts are self-hosted via next/font)', () => {
      const layoutPath = join(ROOT, 'app/(pseo)/layout.tsx');
      const source = readFileSync(layoutPath, 'utf-8');

      // next/font self-hosts Inter and DM_Sans — preconnecting to Google Fonts
      // opens an unnecessary TCP connection and signals to the browser that fonts
      // will come from Google, causing render-blocking behaviour.
      expect(source).not.toMatch(/preconnect[^>]*fonts\.googleapis\.com/);
      expect(source).not.toMatch(/fonts\.googleapis\.com[^>]*preconnect/);
    });

    it('should not have preconnect to fonts.gstatic.com (fonts are self-hosted via next/font)', () => {
      const layoutPath = join(ROOT, 'app/(pseo)/layout.tsx');
      const source = readFileSync(layoutPath, 'utf-8');

      expect(source).not.toMatch(/preconnect[^>]*fonts\.gstatic\.com/);
      expect(source).not.toMatch(/fonts\.gstatic\.com[^>]*preconnect/);
    });

    it('should use the local Inter font only (no build-time Google fetch)', () => {
      const layoutPath = join(ROOT, 'app/(pseo)/layout.tsx');
      const source = readFileSync(layoutPath, 'utf-8');

      expect(source).not.toContain('next/font/google');
      expect(source).toContain("import { inter } from '@client/styles/fonts'");
    });
  });

  describe('pSEO layout — Stripe resource hints', () => {
    it('should not have preconnect to stripe on pSEO layout (only dns-prefetch)', () => {
      const layoutPath = join(ROOT, 'app/(pseo)/layout.tsx');
      const source = readFileSync(layoutPath, 'utf-8');

      // Must NOT have preconnect to stripe — preconnect opens a TCP socket immediately
      // on every page load even if the user never visits checkout, wasting resources.
      expect(source).not.toMatch(/rel="preconnect"[^>]*stripe/);
      expect(source).not.toMatch(/href="https:\/\/js\.stripe\.com"[^>]*rel="preconnect"/);

      // dns-prefetch is acceptable — it resolves DNS lazily without opening a socket
      expect(source).toContain('rel="dns-prefetch"');
      expect(source).toContain('https://js.stripe.com');
    });
  });
});

describe('Homepage Performance — Post-Audit Fixes', () => {
  describe('CSP allows analytics scripts', () => {
    it('should allow analytics.ahrefs.com in script-src', () => {
      const cspPath = join(ROOT, 'shared/config/security.ts');
      const source = readFileSync(cspPath, 'utf-8');

      expect(source).toContain('analytics.ahrefs.com');
      // Must be in the script-src section
      const scriptSrcMatch = source.match(/'script-src':\s*\[[\s\S]*?\]/);
      expect(scriptSrcMatch).not.toBeNull();
      expect(scriptSrcMatch![0]).toContain('analytics.ahrefs.com');
    });

    it('should allow analytics.ahrefs.com in connect-src (for API event calls)', () => {
      const cspPath = join(ROOT, 'shared/config/security.ts');
      const source = readFileSync(cspPath, 'utf-8');

      // Ahrefs analytics sends POST requests to analytics.ahrefs.com/api/event
      // which requires connect-src permission in addition to script-src
      const connectSrcMatch = source.match(/'connect-src':\s*\[[\s\S]*?\]/);
      expect(connectSrcMatch).not.toBeNull();
      expect(connectSrcMatch![0]).toContain('analytics.ahrefs.com');
    });

    it('should allow static.cloudflareinsights.com in script-src', () => {
      const cspPath = join(ROOT, 'shared/config/security.ts');
      const source = readFileSync(cspPath, 'utf-8');

      expect(source).toContain('static.cloudflareinsights.com');
      const scriptSrcMatch = source.match(/'script-src':\s*\[[\s\S]*?\]/);
      expect(scriptSrcMatch).not.toBeNull();
      expect(scriptSrcMatch![0]).toContain('static.cloudflareinsights.com');
    });
  });

  describe('Favicon — no 404s', () => {
    it('should not reference favicon-16x16.png (file does not exist)', () => {
      const layoutPath = join(ROOT, 'app/[locale]/layout.tsx');
      const source = readFileSync(layoutPath, 'utf-8');
      expect(source).not.toContain('favicon-16x16.png');
    });

    it('should not reference favicon-32x32.png (file does not exist)', () => {
      const layoutPath = join(ROOT, 'app/[locale]/layout.tsx');
      const source = readFileSync(layoutPath, 'utf-8');
      expect(source).not.toContain('favicon-32x32.png');
    });

    it('should not reference non-existent PNG icons in manifest.ts', () => {
      const manifestPath = join(ROOT, 'app/manifest.ts');
      const source = readFileSync(manifestPath, 'utf-8');
      expect(source).not.toContain('favicon-16x16.png');
      expect(source).not.toContain('favicon-32x32.png');
      expect(source).not.toContain('android-chrome-192x192.png');
      expect(source).not.toContain('android-chrome-512x512.png');
    });
  });

  describe('LCP anchor — server-rendered hero image', () => {
    it('should have a server-rendered priority image with the hero after image in HeroSection', () => {
      const heroPath = join(ROOT, 'client/components/landing/HeroSection.tsx');
      const heroAssetsPath = join(ROOT, 'client/components/landing/heroAssets.ts');
      const source = readFileSync(heroPath, 'utf-8');
      const heroAssetsSource = readFileSync(heroAssetsPath, 'utf-8');

      // next/image must remain server-renderable and emit an eager image for LCP.
      expect(source).toContain("import Image from 'next/image'");
      expect(source).toContain('<Image');
      expect(source).toContain('src={HERO_COMPARISON_IMAGES.after}');
      expect(source).toContain('priority');
      // next/image 16 priority no longer sets this attribute on its own.
      expect(source).toContain('fetchPriority="high"');
      expect(source).toContain('sizes="(max-width: 1023px) 100vw, 50vw"');
      expect(heroAssetsSource).toMatch(/after:\s*['"]\/before-after\/hero\/.+\.webp['"]/);
    });

    it('should disable Next.js DevTools in production (removes 223KB unused JS chunk)', () => {
      const configPath = join(ROOT, 'next.config.js');
      const source = readFileSync(configPath, 'utf-8');

      expect(source).toContain('devIndicators: false');
    });

    it('should use webpack alias to replace next-devtools with shim in production', () => {
      const configPath = join(ROOT, 'next.config.js');
      const source = readFileSync(configPath, 'utf-8');

      // Must use webpack to alias the full DevTools bundle (800KB source) to the shim (~3KB)
      // in production client builds. devIndicators: false alone doesn't prevent bundling.
      expect(source).toContain('next/dist/compiled/next-devtools');
      expect(source).toContain('dev-overlay.shim.js');
      // Must only apply in non-dev, non-server builds
      expect(source).toContain('!dev && !isServer');
    });
  });
});

describe('Homepage Performance — Phase 2', () => {
  describe('Code-split heavy components', () => {
    it('should lazy-load AmbientBackground via LandingSection', () => {
      const sectionPath = join(ROOT, 'client/components/landing/LandingSection.tsx');
      const source = readFileSync(sectionPath, 'utf-8');

      expect(source).not.toMatch(
        /^import\s*\{[^}]*AmbientBackground[^}]*\}\s*from\s*['"]@client\/components\/landing\/AmbientBackground['"]/m
      );
      expect(source).toContain("import dynamic from 'next/dynamic'");
      expect(source).toContain('AmbientBackground');
      expect(source).toMatch(/dynamic\s*\(/);
      expect(source).toContain('ssr: false');
    });
  });

  describe('Bundle optimisation config', () => {
    it('should include framer-motion in optimizePackageImports', () => {
      const configPath = join(ROOT, 'next.config.js');
      const source = readFileSync(configPath, 'utf-8');

      // Verify experimental.optimizePackageImports contains framer-motion
      expect(source).toContain('optimizePackageImports');
      expect(source).toContain('framer-motion');

      // Confirm both keys appear close together (i.e. framer-motion is inside the array)
      const optimizeIdx = source.indexOf('optimizePackageImports');
      const framerIdx = source.indexOf("'framer-motion'", optimizeIdx);
      expect(framerIdx).toBeGreaterThan(optimizeIdx);
    });
  });
});

describe('Homepage — hero section blend', () => {
  it('should fade hero glow at the bottom edge', () => {
    const cssPath = join(ROOT, 'client/styles/index.css');
    const source = readFileSync(cssPath, 'utf-8');

    expect(source).toMatch(/\.hero-gradient-2025::after\s*\{[^}]*linear-gradient/);
  });

  it('should wrap hero and creators in a shared landing shell', () => {
    const pagePath = join(ROOT, 'app/[locale]/page.tsx');
    const source = readFileSync(pagePath, 'utf-8');

    expect(source).toContain('LandingHeroShell');
    expect(source).toMatch(
      /<LandingHeroShell>[\s\S]*<HeroSection \/>[\s\S]*<DeferredCreatorsSection \/>/
    );
  });

  it('should blend the creators section from the hero background', () => {
    const shellPath = join(ROOT, 'client/components/landing/LandingHeroShell.tsx');
    const source = readFileSync(shellPath, 'utf-8');

    expect(source).toContain('hero-gradient-2025');
    expect(source).toContain('AmbientBackground');
  });

  it('should define shared landing section fade utilities', () => {
    const cssPath = join(ROOT, 'client/styles/index.css');
    const source = readFileSync(cssPath, 'utf-8');

    expect(source).toContain('.landing-section-fade-top::before');
    expect(source).toContain('.landing-section-fade-bottom::after');
  });

  it('should use LandingSection for homepage blocks without hard borders', () => {
    const howItWorksPath = join(ROOT, 'client/components/features/landing/HowItWorks.tsx');
    const clientPath = join(ROOT, 'client/components/pages/HomePageClient.tsx');

    expect(readFileSync(howItWorksPath, 'utf-8')).not.toContain('border-y border-border');
    expect(readFileSync(clientPath, 'utf-8')).toContain('LandingSection');
    expect(readFileSync(clientPath, 'utf-8')).not.toContain('section-glow-top');
  });
});

describe('Homepage Performance — CLS Prevention', () => {
  describe('Ambient orb containment', () => {
    it('should have CSS containment on .ambient-orb to prevent layout shifts', () => {
      const cssPath = join(ROOT, 'client/styles/index.css');
      const source = readFileSync(cssPath, 'utf-8');

      // .ambient-orb must include contain: layout paint style to prevent
      // the 120px blur filter from affecting CLS calculations
      expect(source).toMatch(/\.ambient-orb\s*\{[^}]*contain:\s*layout\s+paint\s+style/);
    });

    it('should have overflow-hidden on AmbientBackground hero container', () => {
      const bgPath = join(ROOT, 'client/components/landing/AmbientBackground.tsx');
      const source = readFileSync(bgPath, 'utf-8');

      // All AmbientBackground container divs must clip overflow
      // to prevent blurred orbs from contributing to CLS
      expect(source).toContain('overflow-hidden');
    });
  });

  describe('Footer logo dimensions', () => {
    it('should have footer logo dimensions matching CSS h-10 (40px height)', () => {
      const footerPath = join(ROOT, 'client/components/layout/Footer.tsx');
      const source = readFileSync(footerPath, 'utf-8');

      // Footer logo uses h-10 (40px) CSS class, so the width/height attributes
      // must produce a 40px height to prevent aspect-ratio placeholder mismatch
      expect(source).toMatch(/horizontal-logo-full\.png/);
      expect(source).toMatch(/height=\{40\}/);
    });
  });
});

describe('Self-hosted fonts', () => {
  it('should load Inter from a committed woff2 file', () => {
    const source = readFileSync(join(ROOT, 'client/styles/fonts.ts'), 'utf-8');

    expect(source).toContain("from 'next/font/local'");
    expect(source).not.toContain("from 'next/font/google'");
    for (const file of ['inter-latin-wght.woff2']) {
      expect(source).toContain(`./fonts/${file}`);
      expect(existsSync(join(ROOT, 'client/styles/fonts', file))).toBe(true);
    }
  });
});
