const experimentAssignment = `SELECT arm_id FROM experiment_assignments
    WHERE experiment_key = ? AND context_key = ? AND assignment_key = ?`;
const assignedExperimentArm = `SELECT a.id, a.experiment_key, a.context_key, a.arm_key, a.arm_config,
    a.impressions, a.rewards, a.revenue_cents FROM experiment_assignments s
    JOIN experiment_arms a ON s.arm_id = a.id
    WHERE s.experiment_key = ? AND s.context_key = ? AND s.assignment_key = ?`;

export async function readD1ExperimentAssignment(db, params) {
  const [result] = await db.batch([
    db
      .prepare(assignedExperimentArm)
      .bind(params.experimentKey, params.contextKey, params.assignmentKey),
  ]);
  return result.results[0] ?? null;
}

export async function assignD1Experiment(db, params, armId) {
  const { experimentKey, contextKey, assignmentKey, surface, assignmentScope, metadata } = params;
  const [, , result] = await db.batch([
    db
      .prepare(
        `INSERT INTO experiment_assignments
         (experiment_key, context_key, arm_id, assignment_key, surface, metadata)
         SELECT experiment_key, context_key, id, ?, ?, ? FROM experiment_arms
         WHERE id = ? AND experiment_key = ? AND context_key = ? AND is_active = 1
         ON CONFLICT(experiment_key, context_key, assignment_key) DO NOTHING`
      )
      .bind(
        assignmentKey,
        surface,
        JSON.stringify({ assignmentScope, ...metadata }),
        armId,
        experimentKey,
        contextKey
      ),
    db
      .prepare(
        `UPDATE experiment_arms SET impressions = impressions + 1,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ? AND changes() = 1`
      )
      .bind(armId),
    db.prepare(assignedExperimentArm).bind(experimentKey, contextKey, assignmentKey),
  ]);
  return result.results[0] ?? null;
}

export async function recordD1ExperimentReward(db, params) {
  const {
    experimentKey,
    contextKey,
    armId,
    assignmentKey,
    purchaseId,
    rewardType,
    rewardValue,
    revenueCents,
    metadata,
  } = params;
  if (!assignmentKey?.trim()) return 'missing_assignment';
  if (!purchaseId?.trim()) throw new Error('Experiment purchase reward requires purchaseId');
  if (
    !Number.isInteger(rewardValue) ||
    rewardValue <= 0 ||
    rewardValue > 2_147_483_647 ||
    !Number.isInteger(revenueCents) ||
    revenueCents < 0 ||
    revenueCents > 2_147_483_647 ||
    rewardType !== 'purchase_confirmed'
  )
    throw new Error('Invalid paid experiment reward');

  const [assignment, arm, insert] = await db.batch([
    db.prepare(experimentAssignment).bind(experimentKey, contextKey, assignmentKey),
    db
      .prepare(
        'SELECT id FROM experiment_arms WHERE id = ? AND experiment_key = ? AND context_key = ?'
      )
      .bind(armId, experimentKey, contextKey),
    db
      .prepare(
        `INSERT INTO experiment_rewards
         (experiment_key, context_key, arm_id, assignment_key, purchase_id, source_event,
          reward_type, reward_value, revenue_cents, metadata)
       SELECT a.experiment_key, a.context_key, a.id, s.assignment_key, ?, ?, ?, ?, ?, ?
       FROM experiment_assignments s JOIN experiment_arms a ON s.arm_id = a.id
       WHERE s.experiment_key = ? AND s.context_key = ? AND s.assignment_key = ?
         AND a.id = ? AND a.experiment_key = s.experiment_key AND a.context_key = s.context_key
       ON CONFLICT(purchase_id, experiment_key) WHERE purchase_id IS NOT NULL DO NOTHING
       RETURNING id`
      )
      .bind(
        purchaseId,
        purchaseId,
        rewardType,
        rewardValue,
        revenueCents,
        JSON.stringify(metadata),
        experimentKey,
        contextKey,
        assignmentKey,
        armId
      ),
    db
      .prepare(
        `UPDATE experiment_arms SET rewards = rewards + ?, revenue_cents = revenue_cents + ?,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND changes() = 1`
      )
      .bind(rewardValue, revenueCents, armId),
  ]);
  if (!assignment.results.length) return 'missing_assignment';
  if (!arm.results.length || assignment.results[0].arm_id !== armId) return 'invalid_arm';
  return insert.results.length ? 'recorded' : 'duplicate';
}

export async function recordD1PricingImpression(db, armId) {
  await db.batch([
    db
      .prepare(
        `UPDATE pricing_bandit_arms SET impressions = impressions + 1,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`
      )
      .bind(armId),
  ]);
}

export async function recordD1PricingConversion(db, armId, revenueCents, purchaseId) {
  if (
    !purchaseId ||
    !Number.isInteger(revenueCents) ||
    revenueCents < 0 ||
    revenueCents > 2_147_483_647
  ) {
    throw new Error('Invalid pricing conversion');
  }
  const [, , receipt] = await db.batch([
    db
      .prepare(
        `INSERT INTO pricing_bandit_conversions (purchase_id, arm_id, revenue_cents)
       SELECT ?, id, ? FROM pricing_bandit_arms WHERE id = ?
       ON CONFLICT(purchase_id) DO NOTHING`
      )
      .bind(purchaseId, revenueCents, armId),
    db
      .prepare(
        `UPDATE pricing_bandit_arms SET conversions = conversions + 1, revenue_cents = revenue_cents + ?,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND changes() = 1`
      )
      .bind(revenueCents, armId),
    db
      .prepare('SELECT arm_id, revenue_cents FROM pricing_bandit_conversions WHERE purchase_id = ?')
      .bind(purchaseId),
  ]);
  const conversion = receipt.results[0];
  if (!conversion) throw new Error('Pricing arm not found');
  if (conversion.arm_id !== armId || conversion.revenue_cents !== revenueCents) {
    throw new Error('Pricing conversion differs from the recorded purchase');
  }
}
