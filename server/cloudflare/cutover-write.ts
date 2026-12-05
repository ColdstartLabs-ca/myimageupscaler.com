import { getCloudflareContext } from '@opennextjs/cloudflare';

export type WriteAuthority = 'supabase' | 'cloudflare';

export interface ICutoverWriteBindings {
  CUTOVER_WRITE_LEASES?: string;
  CUTOVER_CONTROL?: {
    getByName(name: string): {
      status(): Promise<{ authority: WriteAuthority; epoch: number; fenced: boolean }>;
      acquireWrite(operationId: string, authority: WriteAuthority, epoch: number): Promise<unknown>;
      finishWrite(
        operationId: string,
        outcome: 'committed' | 'aborted' | 'uncertain',
        proof?: string
      ): Promise<unknown>;
    };
  };
}

export class CutoverWriteFencedError extends Error {
  constructor() {
    super('Writes are temporarily paused');
  }
}

export async function beginCutoverWrite(
  operationId: string,
  authority: WriteAuthority
): Promise<((outcome: 'committed' | 'aborted', proof: string) => Promise<unknown>) | undefined> {
  let env: ICutoverWriteBindings | undefined;
  try {
    env = getCloudflareContext()?.env as ICutoverWriteBindings | undefined;
  } catch {
    return;
  }

  if (env?.CUTOVER_WRITE_LEASES !== '1') return;
  if (!env.CUTOVER_CONTROL) throw new Error('Cutover control is unavailable');

  const control = env.CUTOVER_CONTROL.getByName('application');
  const state = await control.status();
  if (state.fenced || state.authority !== authority) throw new CutoverWriteFencedError();
  try {
    await control.acquireWrite(operationId, authority, state.epoch);
  } catch (error) {
    const current = await control.status();
    if (current.fenced || current.authority !== authority || current.epoch !== state.epoch)
      throw new CutoverWriteFencedError();
    throw error;
  }

  return (outcome: 'committed' | 'aborted', proof: string) =>
    control.finishWrite(operationId, outcome, proof);
}
