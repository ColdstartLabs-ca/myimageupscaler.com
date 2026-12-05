import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assignExperimentArm,
  recordExperimentReward,
  validateExperimentCheckoutAttribution,
} from '@lib/experiments';

interface IArmRow {
  id: number;
  experiment_key: string;
  context_key: string;
  arm_key: string;
  arm_config: Record<string, unknown>;
  impressions: number;
  rewards: number;
  revenue_cents: number;
  is_active: boolean;
}

interface IAssignmentRow {
  experiment_key: string;
  context_key: string;
  arm_id: number;
  assignment_key: string;
  surface: string;
}

const arms: IArmRow[] = [];
const assignments: IAssignmentRow[] = [];
const rewards: unknown[] = [];

interface IAssignmentRequest {
  experimentKey: string;
  contextKey: string;
  assignmentKey: string;
  surface: string;
}

/** In-memory stand-ins for the D1 bandit writers, with the same outcomes. */
function assignedArm(experimentKey: string, contextKey: string, assignmentKey: string) {
  const assignment = assignments.find(
    row =>
      row.experiment_key === experimentKey &&
      row.context_key === contextKey &&
      row.assignment_key === assignmentKey
  );
  const arm = assignment && arms.find(row => row.id === assignment.arm_id);
  return arm ? { ...arm, arm_config: JSON.stringify(arm.arm_config) } : null;
}

const d1Bandits = vi.hoisted(() => ({
  read: vi.fn(),
  assign: vi.fn(),
  reward: vi.fn(),
}));

vi.mock('@server/cloudflare/account-database', () => ({
  configuredApplicationDatabase: () => ({
    prepare: () => ({ bind: () => 'statement' }),
    batch: async () => [
      {
        results: arms
          .filter(arm => arm.is_active)
          .map(arm => ({ ...arm, arm_config: JSON.stringify(arm.arm_config) })),
      },
    ],
  }),
}));
vi.mock('@server/cloudflare/bandits.mjs', () => ({
  readD1ExperimentAssignment: d1Bandits.read,
  assignD1Experiment: d1Bandits.assign,
  recordD1ExperimentReward: d1Bandits.reward,
}));

async function readAssignment(_db: unknown, params: IAssignmentRequest) {
  return assignedArm(params.experimentKey, params.contextKey, params.assignmentKey);
}

async function assign(_db: unknown, params: IAssignmentRequest, armId: number) {
  const arm = arms.find(row => row.id === armId);
  if (!arm) return null;
  const exists = assignedArm(params.experimentKey, params.contextKey, params.assignmentKey);
  if (!exists) {
    assignments.push({
      experiment_key: params.experimentKey,
      context_key: params.contextKey,
      arm_id: armId,
      assignment_key: params.assignmentKey,
      surface: params.surface,
    });
    arm.impressions += 1;
  }
  return assignedArm(params.experimentKey, params.contextKey, params.assignmentKey);
}

async function reward(_db: unknown, params: Record<string, unknown>) {
  const assignment = assignments.find(
    row =>
      row.experiment_key === params.experimentKey &&
      row.context_key === params.contextKey &&
      row.assignment_key === params.assignmentKey
  );
  if (!assignment) return 'missing_assignment';
  const arm = arms.find(
    row =>
      row.id === params.armId &&
      row.experiment_key === params.experimentKey &&
      row.context_key === params.contextKey
  );
  if (!arm || assignment.arm_id !== params.armId) return 'invalid_arm';
  const duplicate = rewards.some(
    entry =>
      (entry as Record<string, unknown>).purchaseId === params.purchaseId &&
      (entry as Record<string, unknown>).experimentKey === params.experimentKey
  );
  if (duplicate) return 'duplicate';
  rewards.push({ purchaseId: params.purchaseId, experimentKey: params.experimentKey });
  arm.rewards += Number(params.rewardValue);
  arm.revenue_cents += Number(params.revenueCents);
  return 'recorded';
}

describe('experiment bandit service', () => {
  beforeEach(() => {
    d1Bandits.read.mockImplementation(readAssignment);
    d1Bandits.assign.mockImplementation(assign);
    d1Bandits.reward.mockImplementation(reward);
    arms.splice(0, arms.length);
    assignments.splice(0, assignments.length);
    rewards.splice(0, rewards.length);
    arms.push(
      {
        id: 10,
        experiment_key: 'purchase_modal_default_selection',
        context_key: 'global',
        arm_key: 'control',
        arm_config: { description: 'control' },
        impressions: 0,
        rewards: 0,
        revenue_cents: 0,
        is_active: true,
      },
      {
        id: 11,
        experiment_key: 'purchase_modal_default_selection',
        context_key: 'global',
        arm_key: 'compact',
        arm_config: { layout: 'compact' },
        impressions: 0,
        rewards: 0,
        revenue_cents: 0,
        is_active: true,
      }
    );
  });

  it('selects an active arm and records assignment', async () => {
    const assignment = await assignExperimentArm({
      experimentKey: 'purchase_modal_default_selection',
      contextKey: 'global',
      assignmentKey: 'session:abc',
      assignmentScope: 'session',
      surface: 'purchase_modal',
    });

    expect(assignment).not.toBeNull();
    expect([10, 11]).toContain(assignment?.armId);
    expect(assignments).toHaveLength(1);
    expect(arms.reduce((sum, arm) => sum + arm.impressions, 0)).toBe(1);
  });

  it('reuses stable assignment key', async () => {
    const first = await assignExperimentArm({
      experimentKey: 'purchase_modal_default_selection',
      contextKey: 'global',
      assignmentKey: 'session:stable',
      assignmentScope: 'session',
      surface: 'purchase_modal',
    });
    const second = await assignExperimentArm({
      experimentKey: 'purchase_modal_default_selection',
      contextKey: 'global',
      assignmentKey: 'session:stable',
      assignmentScope: 'session',
      surface: 'purchase_modal',
    });

    expect(second?.armId).toBe(first?.armId);
    expect(assignments).toHaveLength(1);
    expect(arms.reduce((sum, arm) => sum + arm.impressions, 0)).toBe(1);
  });

  it('records revenue reward', async () => {
    assignments.push({
      experiment_key: 'purchase_modal_default_selection',
      context_key: 'global',
      arm_id: 10,
      assignment_key: 'session:abc',
      surface: 'purchase_modal',
    });

    await expect(
      recordExperimentReward({
        experimentKey: 'purchase_modal_default_selection',
        contextKey: 'global',
        armId: 10,
        assignmentKey: 'session:abc',
        purchaseId: 'cs_test_123',
        rewardType: 'purchase_confirmed',
        revenueCents: 1499,
      })
    ).resolves.toBe('recorded');

    expect(rewards).toHaveLength(1);
    expect(arms[0].rewards).toBe(1);
    expect(arms[0].revenue_cents).toBe(1499);
  });

  it('rejects client-side or non-purchase reward events', async () => {
    assignments.push({
      experiment_key: 'purchase_modal_default_selection',
      context_key: 'global',
      arm_id: 10,
      assignment_key: 'session:abc',
      surface: 'purchase_modal',
    });

    await expect(
      recordExperimentReward({
        experimentKey: 'purchase_modal_default_selection',
        contextKey: 'global',
        armId: 10,
        assignmentKey: 'session:abc',
        purchaseId: 'cs_test_client_event',
        rewardType: 'checkout_completed',
        revenueCents: 1499,
      })
    ).rejects.toThrow('paid purchase webhook');

    expect(rewards).toHaveLength(0);
    expect(arms[0].rewards).toBe(0);
  });

  it('should ignore duplicate Stripe purchase reward', async () => {
    assignments.push({
      experiment_key: 'purchase_modal_default_selection',
      context_key: 'global',
      arm_id: 10,
      assignment_key: 'session:abc',
      surface: 'purchase_modal',
    });
    const request = {
      experimentKey: 'purchase_modal_default_selection',
      contextKey: 'global',
      armId: 10,
      assignmentKey: 'session:abc',
      purchaseId: 'cs_test_duplicate',
      rewardType: 'purchase_confirmed',
      revenueCents: 1499,
    };

    await expect(recordExperimentReward(request)).resolves.toBe('recorded');
    await expect(recordExperimentReward(request)).resolves.toBe('duplicate');

    expect(rewards).toHaveLength(1);
    expect(arms[0].rewards).toBe(1);
    expect(arms[0].revenue_cents).toBe(1499);
  });

  it('should report missing assignment without recording reward', async () => {
    await expect(
      recordExperimentReward({
        experimentKey: 'purchase_modal_default_selection',
        contextKey: 'global',
        armId: 10,
        assignmentKey: 'session:missing',
        purchaseId: 'cs_test_missing',
        rewardType: 'purchase_confirmed',
        revenueCents: 1499,
      })
    ).resolves.toBe('missing_assignment');

    expect(rewards).toHaveLength(0);
    expect(arms[0].rewards).toBe(0);
  });

  it('should report invalid arm without recording reward', async () => {
    assignments.push({
      experiment_key: 'purchase_modal_default_selection',
      context_key: 'global',
      arm_id: 10,
      assignment_key: 'session:abc',
      surface: 'purchase_modal',
    });

    await expect(
      recordExperimentReward({
        experimentKey: 'purchase_modal_default_selection',
        contextKey: 'global',
        armId: 11,
        assignmentKey: 'session:abc',
        purchaseId: 'cs_test_invalid',
        rewardType: 'purchase_confirmed',
        revenueCents: 1499,
      })
    ).resolves.toBe('invalid_arm');

    expect(rewards).toHaveLength(0);
    expect(arms.every(arm => arm.rewards === 0)).toBe(true);
  });

  it('should validate a complete assignment for checkout metadata', async () => {
    assignments.push({
      experiment_key: 'purchase_modal_default_selection',
      context_key: 'global',
      arm_id: 10,
      assignment_key: 'session:abc',
      surface: 'purchase_modal',
    });

    await expect(
      validateExperimentCheckoutAttribution({
        experimentKey: 'purchase_modal_default_selection',
        contextKey: 'global',
        armId: 10,
        armKey: 'control',
        assignmentKey: 'session:abc',
      })
    ).resolves.toEqual({
      valid: true,
      attribution: {
        experimentKey: 'purchase_modal_default_selection',
        contextKey: 'global',
        armId: 10,
        armKey: 'control',
        assignmentKey: 'session:abc',
      },
    });
  });

  it('should reject checkout attribution when the arm does not match assignment', async () => {
    assignments.push({
      experiment_key: 'purchase_modal_default_selection',
      context_key: 'global',
      arm_id: 10,
      assignment_key: 'session:abc',
      surface: 'purchase_modal',
    });

    await expect(
      validateExperimentCheckoutAttribution({
        experimentKey: 'purchase_modal_default_selection',
        contextKey: 'global',
        armId: 11,
        armKey: 'compact',
        assignmentKey: 'session:abc',
      })
    ).resolves.toEqual({ valid: false, reason: 'assignment_mismatch' });
  });

  it('returns null when no active arms exist', async () => {
    arms.splice(0, arms.length);

    const assignment = await assignExperimentArm({
      experimentKey: 'missing',
      assignmentKey: 'session:none',
      assignmentScope: 'session',
      surface: 'purchase_modal',
    });

    expect(assignment).toBeNull();
  });
});
