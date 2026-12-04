import { getCloudflareContext } from '@opennextjs/cloudflare';

interface IAccountStatement {
  bind(...values: (string | number)[]): IAccountStatement;
}

export interface IAccountDatabase {
  prepare(sql: string): IAccountStatement;
  batch(statements: IAccountStatement[]): Promise<{ results: unknown[] }[]>;
}

export function configuredAccountDatabase(): IAccountDatabase | undefined {
  let env;
  try {
    env = getCloudflareContext()?.env as
      | { ACCOUNT_READS_ON_D1?: string; APP_DB?: IAccountDatabase }
      | undefined;
  } catch {
    return;
  }
  if (env?.ACCOUNT_READS_ON_D1 !== '1') return;
  if (!env.APP_DB) throw new Error('D1 account database binding is unavailable');
  return env.APP_DB;
}
