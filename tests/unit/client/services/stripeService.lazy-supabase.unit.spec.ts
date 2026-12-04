import { describe, it, expect, vi } from 'vitest';
import { clientEnv } from '@shared/config/env';
import { StripeService } from '@client/services/stripeService';

// vitest.setup.tsx clears vi.fn() calls before each test. Use a plain counter instead.
const { supabaseModuleLoads } = vi.hoisted(() => ({ supabaseModuleLoads: { count: 0 } }));

vi.mock('@server/supabase/supabaseClient', () => {
  supabaseModuleLoads.count += 1;
  return {
    supabase: {
      auth: { getSession: async () => ({ data: { session: null } }) },
    },
  };
});

describe('StripeService lazy Supabase loading', () => {
  it('does not evaluate the Supabase client until a method needs it', async () => {
    expect(supabaseModuleLoads.count).toBe(0);

    await expect(StripeService.getUserProfile()).resolves.toBeNull();

    expect(supabaseModuleLoads.count).toBe(1);
  });
  it('sends a same-origin plan change with no legacy token when native sessions are enabled', async () => {
    const nativeSessions = vi
      .spyOn(clientEnv, 'ENABLE_NATIVE_SESSION_BRIDGE', 'get')
      .mockReturnValue('true');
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
      nativeSessions.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
