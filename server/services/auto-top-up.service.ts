export interface IAutoTopUpRunResult {
  scanned: number;
  claimed: number;
  paymentPending: number;
  failed: number;
}

export function dailyAttemptKey(userId: string, consentVersion: string, now: Date): string {
  return `auto-top-up:${userId}:${consentVersion}:${now.toISOString().slice(0, 10)}`;
}

export function isAutoTopUpEligibleBalance(balance: number, threshold: number): boolean {
  return balance < threshold;
}

export function parseAutoTopUpBalance(value: unknown): number {
  if (value === null || value === undefined) {
    throw new Error('Unable to read auto top-up balance: missing credit balance');
  }
  const balance = Number(value);
  if (!Number.isFinite(balance) || balance < 0) {
    throw new Error('Unable to read auto top-up balance: invalid credit balance');
  }
  return balance;
}

export function isAutoTopUpPayableStatus(status: string): boolean {
  return status === 'succeeded' || status === 'processing';
}

export function isStaleAutoTopUpLease(claimedAt: string | null, now: Date): boolean {
  if (!claimedAt) return true;
  const timestamp = Date.parse(claimedAt);
  return !Number.isFinite(timestamp) || now.getTime() - timestamp >= 5 * 60 * 1000;
}
