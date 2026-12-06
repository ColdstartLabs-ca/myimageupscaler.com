import { describe, expect, it, vi } from 'vitest';

import type { IAccountDatabase } from '@server/cloudflare/account-database';
import {
  revenueRolloutBucket,
  isRevenueFeatureEligible,
} from '@server/services/revenue-feature-rollout.service';

function databaseWith(row: Record<string, unknown> | undefined) {
  const bind = vi.fn().mockReturnValue('statement');
  const database = {
    prepare: vi.fn().mockReturnValue({ bind }),
    batch: vi.fn().mockResolvedValue([{ results: row ? [row] : [] }]),
  };
  return { database: database as unknown as IAccountDatabase, bind };
}

const rollout = {
  auto_top_up_enabled: 1,
  auto_top_up_percent: 100,
  repeat_purchase_enabled: 1,
  repeat_purchase_percent: 0,
  role: 'user',
  purchased: 1,
};

describe('revenue feature rollout', () => {
  it('fails closed when the kill switch is disabled', async () => {
    const { database, bind } = databaseWith({ ...rollout, auto_top_up_enabled: 0 });

    await expect(isRevenueFeatureEligible('user-1', 'auto_top_up', database)).resolves.toBe(false);
    expect(bind).toHaveBeenCalledWith('user-1');
  });

  it('fails closed when the rollout row or the profile is missing', async () => {
    const { database } = databaseWith(undefined);

    await expect(isRevenueFeatureEligible('user-1', 'auto_top_up', database)).resolves.toBe(false);
  });

  it('always includes staff while enabled', async () => {
    const { database } = databaseWith({ ...rollout, role: 'admin', purchased: 0 });

    await expect(isRevenueFeatureEligible('staff-1', 'repeat_purchase', database)).resolves.toBe(
      true
    );
  });

  it('uses a stable percentage bucket only for prior pack buyers', async () => {
    const percent = revenueRolloutBucket('buyer-1') + 1;
    const { database } = databaseWith({ ...rollout, auto_top_up_percent: percent });

    await expect(isRevenueFeatureEligible('buyer-1', 'auto_top_up', database)).resolves.toBe(true);
    expect(revenueRolloutBucket('buyer-1')).toBe(revenueRolloutBucket('buyer-1'));
  });

  it('excludes users without a genuine prior pack purchase', async () => {
    const { database } = databaseWith({ ...rollout, purchased: 0 });

    await expect(isRevenueFeatureEligible('user-2', 'auto_top_up', database)).resolves.toBe(false);
  });
});
