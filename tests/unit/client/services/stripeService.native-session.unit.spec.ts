import { describe, it, expect, vi } from 'vitest';
import { StripeService } from '@client/services/stripeService';

describe('StripeService native session', () => {
  it('sends a same-origin plan change with the session cookie and no bearer token', async () => {
    const fetchRequest = vi
      .fn()
      .mockResolvedValue(Response.json({ success: true, data: { status: 'active' } }));
    vi.stubGlobal('fetch', fetchRequest);
    try {
      await expect(StripeService.changeSubscription('price_plan')).resolves.toEqual({
        status: 'active',
      });
      expect(fetchRequest).toHaveBeenCalledWith('/api/subscription/change', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetPriceId: 'price_plan' }),
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
