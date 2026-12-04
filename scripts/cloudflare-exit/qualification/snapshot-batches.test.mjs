import assert from 'node:assert/strict';
import { test } from 'node:test';
import { snapshotBatches } from '../replication-checkpoint.mjs';

test('a large snapshot loads in chained pages that end at the consistent point', () => {
  const rows = Array.from({ length: 130 }, (_, index) => index);
  const pages = snapshotBatches(rows, '1/0');
  assert.deepEqual(
    pages.map(({ previousPosition, position, changes }) => [
      previousPosition,
      position,
      changes.length,
    ]),
    [
      ['0/0', '0/FFFFFFFE', 64],
      ['0/FFFFFFFE', '0/FFFFFFFF', 64],
      ['0/FFFFFFFF', '1/0', 2],
    ]
  );
  assert.deepEqual(
    pages.flatMap(page => page.changes),
    rows
  );
  // An empty source still sets the checkpoint to the consistent point.
  assert.deepEqual(snapshotBatches([], '0/1999A90'), [
    { previousPosition: '0/0', position: '0/1999A90', changes: [] },
  ]);
  assert.throws(() => snapshotBatches(rows, '0/2'), /too low/);
});
