import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adoptInFlightAsyncJobs } from '../async-job-adoption.mjs';

test('adoption refuses to promote over a stranded sync reservation', async () => {
  const calls = [];
  const database = {
    query: async sql => ({
      rows: sql.includes('execution_mode IS NULL') ? [{ job_id: 'job-1' }] : [],
    }),
  };
  const authority = async (...args) => calls.push(args);
  await assert.rejects(
    adoptInFlightAsyncJobs(database, authority),
    /stranded sync reservations first: job-1/
  );
  assert.deepEqual(calls, []);
});
