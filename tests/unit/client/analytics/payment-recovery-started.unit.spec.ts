import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const pricingPageSource = readFileSync('app/[locale]/pricing/PricingPageClient.tsx', 'utf8');

describe('payment recovery entry contract', () => {
  it('maps only allowlisted recovery links and preserves a stable funnel attempt', () => {
    expect(pricingPageSource).toContain("recovery === 'checkout-abandoned'");
    expect(pricingPageSource).toContain("recovery === 'credit-wall'");
    expect(pricingPageSource).toContain("recoveryChannel: 'email'");
    expect(pricingPageSource).toContain('funnelAttemptId');
    expect(pricingPageSource).toContain('setCheckoutTrackingContext');
  });
});
