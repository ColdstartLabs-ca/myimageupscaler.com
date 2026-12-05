const ledgerColumns = [
  'id',
  'user_id',
  'amount',
  'type',
  'reference_id',
  'description',
  'created_at',
];
const ledgerTypes = new Set([
  'purchase',
  'subscription',
  'usage',
  'refund',
  'bonus',
  'plan_upgrade',
  'plan_downgrade',
  'trial',
  'expiration',
  'clawback',
]);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const optionalText = value => value === null || typeof value === 'string';

export async function importCreditSnapshotPage(db, authority, rows) {
  if (
    !Array.isArray(rows) ||
    rows.length < 1 ||
    rows.length > 64 ||
    rows.some(
      row =>
        !row ||
        typeof row.id !== 'string' ||
        !uuid.test(row.id) ||
        typeof row.user_id !== 'string' ||
        !uuid.test(row.user_id) ||
        !Number.isInteger(row.amount) ||
        row.amount < -2147483648 ||
        row.amount > 2147483647 ||
        !ledgerTypes.has(row.type) ||
        !optionalText(row.reference_id) ||
        !optionalText(row.description) ||
        typeof row.created_at !== 'string' ||
        !Number.isFinite(Date.parse(row.created_at))
    )
  ) {
    throw new Error('Invalid source credit snapshot page');
  }

  const sameRow = ledgerColumns
    .slice(1)
    .map(column => `${column} IS excluded.${column}`)
    .join(' AND ');
  const insert = db.prepare(
    `INSERT INTO credit_transactions (${ledgerColumns.join(', ')}) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET type = CASE WHEN ${sameRow} THEN credit_transactions.type ELSE NULL END`
  );
  await db.batch(rows.map(row => insert.bind(...ledgerColumns.map(column => row[column]))));

  await importCreditReferences(authority, rows);
}

export async function importCreditReferences(authority, rows) {
  const subscriptions = rows
    .filter(row => row.type === 'subscription' && row.amount > 0 && row.reference_id !== null)
    .map(row => row.reference_id);
  const purchases = rows
    .filter(row => row.type === 'purchase' && row.amount > 0 && row.reference_id?.trim())
    .map(row => ({ userId: row.user_id, amount: row.amount, reference: row.reference_id }));
  if (subscriptions.length) await authority.importSubscriptionReferences(subscriptions);
  if (purchases.length) await authority.importPurchaseReferences(purchases);
}
