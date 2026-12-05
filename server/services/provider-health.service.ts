import { configuredCreditAuthority } from '@server/cloudflare/credit-authority-binding';

const PROCESSING_PROVIDER_KEY = 'image-processing';

export const PROCESSING_FAILURE_ALERT_POLICY = {
  windowMinutes: 15,
  minimumAttempts: 20,
  warningRatio: 0.05,
  criticalRatio: 0.1,
  criticalBaselineMultiplier: 3,
  alertCooldownMinutes: 30,
} as const;

export type ProviderFailureKind =
  | 'authentication'
  | 'billing'
  | 'internal'
  | 'provider_unavailable'
  | 'rate_limited'
  | 'timeout';

export interface IProviderCircuitAvailability {
  available: boolean;
  status: 'closed' | 'open' | 'half_open';
  retryAt: Date | null;
}

export interface IProviderHealthAlertSnapshot {
  shouldAlert: boolean;
  severity: 'warning' | 'critical' | null;
  attempts: number;
  failures: number;
  failureRatio: number;
  baselineRatio: number | null;
  billingFailures: number;
  circuitStatus: 'closed' | 'open' | 'half_open';
  retryAt: Date | null;
}

interface IDbProviderHealthAlert {
  should_alert: boolean;
  severity?: 'warning' | 'critical' | null;
  attempts: number;
  failures: number;
  failure_ratio: number | string;
  baseline_ratio?: number | string | null;
  billing_failures: number;
  circuit_status: 'closed' | 'open' | 'half_open';
  retry_at: string | null;
}

interface IProviderAlertAuthority {
  claimProviderHealthAlert(
    provider: string,
    policy: typeof PROCESSING_FAILURE_ALERT_POLICY
  ): Promise<IDbProviderHealthAlert>;
  releaseProviderHealthAlert(provider: string): Promise<void>;
}

function firstRow<T>(data: T | T[] | null): T | null {
  return Array.isArray(data) ? (data[0] ?? null) : data;
}

export const providerHealthService = {
  async getAvailability(): Promise<IProviderCircuitAvailability> {
    const cloudflare = configuredCreditAuthority<{
      getProviderAvailability(provider: string): Promise<{
        available: boolean;
        status: IProviderCircuitAvailability['status'];
        retryAt: string | null;
      }>;
    }>();
    const result = await cloudflare.authority.getProviderAvailability(PROCESSING_PROVIDER_KEY);
    return { ...result, retryAt: result.retryAt ? new Date(result.retryAt) : null };
  },

  async claimAlert(): Promise<IProviderHealthAlertSnapshot | null> {
    const cloudflare = configuredCreditAuthority<IProviderAlertAuthority>();
    const data = await cloudflare.authority.claimProviderHealthAlert(
      PROCESSING_PROVIDER_KEY,
      PROCESSING_FAILURE_ALERT_POLICY
    );

    const result = firstRow(data as IDbProviderHealthAlert | IDbProviderHealthAlert[] | null);
    if (!result) {
      return null;
    }

    return {
      shouldAlert: result.should_alert,
      severity: result.severity ?? null,
      attempts: Number(result.attempts),
      failures: Number(result.failures),
      failureRatio: Number(result.failure_ratio),
      baselineRatio:
        result.baseline_ratio === null || result.baseline_ratio === undefined
          ? null
          : Number(result.baseline_ratio),
      billingFailures: Number(result.billing_failures),
      circuitStatus: result.circuit_status,
      retryAt: result.retry_at ? new Date(result.retry_at) : null,
    };
  },

  async releaseAlertClaim(): Promise<void> {
    const cloudflare = configuredCreditAuthority<IProviderAlertAuthority>();
    await cloudflare.authority.releaseProviderHealthAlert(PROCESSING_PROVIDER_KEY);
  },
};
