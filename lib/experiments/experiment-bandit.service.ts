import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import {
  assignD1Experiment,
  readD1ExperimentAssignment,
  recordD1ExperimentReward,
} from '@server/cloudflare/bandits.mjs';
import type {
  IExperimentAssignment,
  IExperimentAssignmentRequest,
  IExperimentArmConfig,
  IExperimentRewardRequest,
  IExperimentCheckoutAttributionInput,
  TExperimentAttributionValidationResult,
  TExperimentRewardOutcome,
} from '@shared/types/experiments.types';

interface IExperimentArmRow {
  id: number;
  experiment_key: string;
  context_key: string;
  arm_key: string;
  arm_config: IExperimentArmConfig;
  impressions: number;
  rewards: number;
  revenue_cents: number;
}

export async function validateExperimentCheckoutAttribution(
  attribution: IExperimentCheckoutAttributionInput
): Promise<TExperimentAttributionValidationResult> {
  try {
    const database = configuredApplicationDatabase();
    const arm = await readD1ExperimentAssignment(database, attribution);
    if (!arm) return { valid: false, reason: 'missing_assignment' };
    if (arm.id !== attribution.armId) return { valid: false, reason: 'assignment_mismatch' };
    if (
      arm.experiment_key !== attribution.experimentKey ||
      arm.context_key !== attribution.contextKey ||
      arm.arm_key !== attribution.armKey
    )
      return { valid: false, reason: 'invalid_arm' };
    return { valid: true, attribution };
  } catch {
    return { valid: false, reason: 'storage_error' };
  }
}

function sampleNormal(): number {
  let u: number, v: number, s: number;
  do {
    u = Math.random() * 2 - 1;
    v = Math.random() * 2 - 1;
    s = u * u + v * v;
  } while (s >= 1 || s === 0);
  return u * Math.sqrt((-2 * Math.log(s)) / s);
}

function sampleGamma(shape: number): number {
  if (shape < 1) {
    return sampleGamma(shape + 1) * Math.pow(Math.random(), 1 / shape);
  }

  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);

  for (;;) {
    let x: number, v: number;
    do {
      x = sampleNormal();
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = Math.random();
    if (u < 1 - 0.0331 * x * x * x * x) return d * v;
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

export function sampleExperimentBeta(alpha: number, beta: number): number {
  const x = sampleGamma(alpha);
  const y = sampleGamma(beta);
  if (x + y === 0) return 0.5;
  return x / (x + y);
}

function expectedRevenuePerImpression(arm: IExperimentArmRow): number {
  const failures = Math.max(0, arm.impressions - arm.rewards);
  const rewardSample = sampleExperimentBeta(arm.rewards + 1, failures + 1);
  const averageRevenue = arm.rewards > 0 ? arm.revenue_cents / arm.rewards : 100;
  return rewardSample * averageRevenue;
}

function selectArm(arms: IExperimentArmRow[]): IExperimentArmRow {
  let bestArm = arms[0];
  let bestScore = expectedRevenuePerImpression(bestArm);

  for (let index = 1; index < arms.length; index++) {
    const score = expectedRevenuePerImpression(arms[index]);
    if (score > bestScore) {
      bestArm = arms[index];
      bestScore = score;
    }
  }

  return bestArm;
}

function toAssignment(
  arm: IExperimentArmRow,
  params: IExperimentAssignmentRequest
): IExperimentAssignment {
  return {
    experimentKey: arm.experiment_key,
    contextKey: arm.context_key,
    armId: arm.id,
    armKey: arm.arm_key,
    armConfig: arm.arm_config ?? {},
    assignmentKey: params.assignmentKey,
    surface: params.surface,
  };
}

function decodeD1Arm(row: unknown): IExperimentArmRow {
  const { arm_config, ...arm } = row as Omit<IExperimentArmRow, 'arm_config'> & {
    arm_config: string;
  };
  return { ...arm, arm_config: JSON.parse(arm_config) };
}

export async function assignExperimentArm(
  params: IExperimentAssignmentRequest
): Promise<IExperimentAssignment | null> {
  const contextKey = params.contextKey || 'global';

  try {
    const database = configuredApplicationDatabase();
    const request = { ...params, contextKey };
    const existing = await readD1ExperimentAssignment(database, request);
    if (existing) return toAssignment(decodeD1Arm(existing), request);
    const [arms] = await database.batch([
      database
        .prepare(
          'SELECT * FROM experiment_arms WHERE experiment_key = ? AND context_key = ? AND is_active = 1'
        )
        .bind(params.experimentKey, contextKey),
    ]);
    if (!arms.results.length) return null;
    const selected = selectArm(arms.results.map(decodeD1Arm));
    const assigned = await assignD1Experiment(database, request, selected.id);
    return assigned ? toAssignment(decodeD1Arm(assigned), request) : null;
  } catch {
    return null;
  }
}

export async function recordExperimentReward(
  params: IExperimentRewardRequest
): Promise<TExperimentRewardOutcome> {
  const contextKey = params.contextKey || 'global';
  const rewardValue = params.rewardValue ?? 1;
  const revenueCents = params.revenueCents ?? 0;

  if (params.rewardType !== 'purchase_confirmed') {
    throw new Error('Experiment rewards must be confirmed by a paid purchase webhook');
  }
  if (!params.assignmentKey) return 'missing_assignment';
  if (!params.purchaseId) throw new Error('Experiment purchase reward requires purchaseId');

  return recordD1ExperimentReward(configuredApplicationDatabase(), {
    ...params,
    contextKey,
    rewardValue,
    revenueCents,
    metadata: params.metadata ?? {},
  });
}
