import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const cohort = { users: 31_333, credentials: 3_943, google: 27_461 };
const bcrypt = '$2a$10$abcdefghijklmnopqrstuu.sl6VqUSCqd3XO4i6erG2URZlakVxXy';
const scrypt = `${'0'.repeat(32)}:${'0'.repeat(128)}`;
const epoch = 1_785_542_400_000;
const schema = readFileSync(new URL('./auth-schema.sql', import.meta.url), 'utf8');

function fixtureId(namespace, index) {
  const hex = createHash('sha256').update(`${namespace}:${index}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const users = [];
const accounts = [];
for (let index = 0; index < cohort.users; index++) {
  const userId = fixtureId('user', index);
  users.push(`('${userId}','Fixture User ${index}','${userId}@example.test',1,${epoch},${epoch})`);
  if (index < cohort.credentials) {
    accounts.push(
      `('${fixtureId('credential', index)}','${userId}','credential','${userId}','${bcrypt}',${epoch},${epoch})`
    );
  }
  if (index >= cohort.users - cohort.google) {
    const subject = `900${String(index).padStart(18, '0')}`;
    accounts.push(
      `('${fixtureId('google', index)}','${userId}','google','${subject}',NULL,${epoch},${epoch})`
    );
  }
}

if (process.argv.includes('--emit-d1')) {
  assert.equal(process.argv.length, 3, 'Pass only --emit-d1 to generate the synthetic D1 import');
  console.log(schema);
  for (const [table, rows] of [
    ['"user"', users],
    ['account', accounts],
  ]) {
    for (let offset = 0; offset < rows.length; offset += 250) {
      const statement = `INSERT INTO ${table} VALUES ${rows.slice(offset, offset + 250).join(',')};`;
      assert(Buffer.byteLength(statement) <= 100_000, 'D1 statement exceeds the SQL size limit');
      console.log(statement);
    }
  }
  process.exit(0);
}

const result = spawnSync('sqlite3', ['-batch', '-bail', '-json', ':memory:'], {
  encoding: 'utf8',
  input: `
    PRAGMA page_size = 4096;
    PRAGMA foreign_keys = ON;
    ${schema}
    BEGIN;
    INSERT INTO "user" VALUES ${users.join(',')};
    INSERT INTO account VALUES ${accounts.join(',')};
    COMMIT;

    CREATE TEMP VIEW footprint AS
      SELECT name, sum(pgsize) AS bytes, sum(payload) AS payloadBytes,
        (SELECT page_count * page_size FROM pragma_page_count(), pragma_page_size()) AS databaseBytes
      FROM dbstat('main') GROUP BY name;
    CREATE TEMP TABLE sizes AS SELECT 'imported' AS phase, * FROM footprint;
    CREATE TEMP TABLE checks AS SELECT
      (SELECT count(*) FROM "user") AS users,
      (SELECT count(*) FROM account WHERE providerId = 'credential' AND accountId = userId
        AND substr(password, 1, 7) = '$2a$10$' AND length(password) = 60) AS credentials,
      (SELECT count(*) FROM account WHERE providerId = 'google' AND length(accountId) = 21
        AND password IS NULL) AS google,
      (SELECT count(*) FROM account) AS accounts,
      (SELECT count(*) FROM pragma_foreign_key_check) AS foreignKeyErrors,
      (SELECT count(*) FROM "user" WHERE NOT EXISTS
        (SELECT 1 FROM account WHERE account.userId = "user".id)) AS missingAccounts;

    UPDATE account SET password = '${scrypt}' WHERE providerId = 'credential';
    INSERT INTO sizes SELECT 'afterRehash', * FROM footprint;
    SELECT json_object(
      'sqliteVersion', sqlite_version(),
      'pageBytes', (SELECT page_size FROM pragma_page_size),
      'checks', json((SELECT json_object(
        'users', users, 'credentials', credentials, 'google', google,
        'accounts', accounts, 'foreignKeyErrors', foreignKeyErrors, 'missingAccounts', missingAccounts
      ) FROM checks)),
      'scryptAccounts', (SELECT count(*) FROM account WHERE password = '${scrypt}'),
      'sizes', json((SELECT json_group_array(json_object('phase', phase, 'name', name, 'bytes', bytes,
        'payloadBytes', payloadBytes, 'databaseBytes', databaseBytes)) FROM sizes))
    ) AS report;
  `,
});
if (result.error) throw result.error;
assert.equal(result.status, 0, result.stderr);
const { sqliteVersion, pageBytes, checks, scryptAccounts, sizes } = JSON.parse(
  JSON.parse(result.stdout)[0].report
);
assert.deepEqual(checks, {
  ...cohort,
  accounts: cohort.credentials + cohort.google,
  foreignKeyErrors: 0,
  missingAccounts: 0,
});
assert.equal(scryptAccounts, cohort.credentials);

function footprint(phase) {
  const entries = sizes.filter(entry => entry.phase === phase);
  const tables = entries.filter(entry => ['user', 'account'].includes(entry.name));
  const { databaseBytes } = entries[0];
  const allocatedBytes = entries.reduce((bytes, entry) => bytes + entry.bytes, 0);
  assert(databaseBytes >= allocatedBytes);
  const tablePayloadBytes = tables.reduce((bytes, entry) => bytes + entry.payloadBytes, 0);
  const indexBytes = entries
    .filter(entry => entry.name.startsWith('sqlite_autoindex_'))
    .reduce((bytes, entry) => bytes + entry.bytes, 0);
  assert(
    entries.some(entry => entry.name === 'sqlite_schema') && indexBytes > 0 && tablePayloadBytes > 0
  );
  return {
    databaseBytes,
    indexBytes,
    tablePayloadBytes,
    allocatedToTablePayloadRatio: Number((databaseBytes / tablePayloadBytes).toFixed(3)),
  };
}

console.log(
  JSON.stringify(
    {
      sqliteVersion,
      pageBytes,
      ...checks,
      scryptAccounts,
      dualProviderUsers: checks.accounts - checks.users,
      imported: footprint('imported'),
      afterRehash: footprint('afterRehash'),
      scope: 'Synthetic auth user/account tables and indexes in local SQLite',
    },
    null,
    2
  )
);
