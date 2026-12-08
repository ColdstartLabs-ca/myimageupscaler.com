#!/usr/bin/env node
/**
 * Bing Ads Phase 1 readback (docs/PRDs/revenue/bing-ads-exact-match-experiment-2026-12.md).
 * Read-only. Dependency-free.
 *
 *   node scripts/analytics/bing-ads-readback.cjs --preflight
 *   node scripts/analytics/bing-ads-readback.cjs --start=YYYY-MM-DD [--end=YYYY-MM-DD] --spend=<usd> --clicks=<n>
 *     [--source=bing --medium=cpc]   (override only to prove the filters against another source)
 *
 * Attribution: middleware 301-strips utm_* but writes the miu_first_touch_utm cookie first;
 * the client turns it into set-once Amplitude user properties (gp:first_touch_utm_*) and
 * Stripe checkout metadata (first_touch_source / first_touch_medium).
 */
const { execFileSync } = require('node:child_process');

const SITE = 'https://myimageupscaler.com';
const COOKIE = 'miu_first_touch_utm';
const UTM =
  'utm_source=bing&utm_medium=cpc&utm_campaign=bing_exact_t1_202612&utm_content=preflight&utm_term=preflight';

// 11 ad-group / keyword landing URLs + the pricing sitelink (sitelinks inherit the tracking template).
const PREFLIGHT_PATHS = [
  '/',
  '/scale/upscale-to-8k',
  '/scale/upscale-8x',
  '/scale/upscale-16x',
  '/scale/2k-upscaler',
  '/formats/upscale-tiff-images',
  '/blog/upscale-image-for-print-300-dpi-guide',
  '/alternatives/vs-bigjpg',
  '/alternatives/vs-waifu2x',
  '/alternatives/vs-topaz',
  '/use-cases/anime-image-upscaler',
  '/pricing',
];

const EVENTS = {
  pageViews: 'page_view',
  signups: 'account_created',
  activated: 'image_upscaled',
  checkouts: 'checkout_started',
  purchases: 'purchase_confirmed',
};

const ratio = (n, d) => (d > 0 ? n / d : null);

/**
 * Day 7 ($100) and Day 14 ($200) gates from the PRD. Stage follows spend.
 * "Checkout conversion" in the CONDITIONAL rule is read as signup -> paid (purchases / signups),
 * matching the PRD funnel table. Gaps the PRD leaves open resolve conservatively:
 * Day 7 without a CONTINUE proof = KILL; Day 14 between the KILL and GO bars = CONDITIONAL.
 */
function evaluateBingAdsGate(m) {
  const cpcUsd = ratio(m.spendUsd, m.clicks);
  const signupRate = ratio(m.signups, m.clicks);
  const cacUsd = ratio(m.spendUsd, m.purchases);
  const roas = ratio(m.netRevenueUsd, m.spendUsd);
  const signupToPaid = ratio(m.purchases, m.signups);
  const metrics = { cpcUsd, signupRate, cacUsd, roas, signupToPaid };
  const out = (stage, verdict, reason) => ({ stage, verdict, reason, ...metrics });

  if (m.spendUsd < 100) return out('EARLY', 'CONTINUE', 'Below the $100 Day 7 gate.');

  if (m.spendUsd < 200) {
    if (m.purchases === 0 && m.signups < 15)
      return out('DAY_7', 'HARD_KILL', '0 purchases and < 15 signups.');
    if (cpcUsd !== null && cpcUsd > 0.55 && (signupRate ?? 0) < 0.1)
      return out('DAY_7', 'HARD_KILL', 'Avg CPC > $0.55 with < 10% click-to-signup.');
    if (m.purchases >= 1) return out('DAY_7', 'CONTINUE', '>= 1 purchase.');
    if (m.activated >= 20 && m.checkouts >= 3 && cpcUsd !== null && cpcUsd <= 0.45)
      return out('DAY_7', 'CONTINUE', '>= 20 activated, >= 3 checkouts, CPC <= $0.45.');
    return out('DAY_7', 'KILL', 'No CONTINUE condition met.');
  }

  if (roas >= 0.7 && cacUsd !== null && cacUsd <= 16)
    return out('DAY_14', 'GO', 'ROAS >= 0.7 and CAC <= $16.');
  if (
    (signupRate ?? 0) >= 0.15 &&
    cpcUsd !== null &&
    cpcUsd <= 0.35 &&
    m.purchases >= 1 &&
    (signupToPaid ?? 0) < 0.08
  )
    return out('DAY_14', 'CONDITIONAL', 'Landing converts, checkout does not: 1 offer iteration.');
  if (m.purchases < 2 || roas < 0.4) return out('DAY_14', 'KILL', '< 2 purchases or ROAS < 0.4.');
  return out('DAY_14', 'CONDITIONAL', 'Between the KILL and GO bars.');
}

function parseFirstTouchCookie(setCookie) {
  if (!setCookie) return null;
  const match = new RegExp(`(?:^|[,;\\s])${COOKIE}=([^;]+)`).exec(setCookie);
  if (!match) return null;
  try {
    return JSON.parse(decodeURIComponent(match[1]));
  } catch {
    return null;
  }
}

async function preflight() {
  let failures = 0;
  for (const path of PREFLIGHT_PATHS) {
    const problems = [];
    const first = await fetch(`${SITE}${path}?${UTM}`, { redirect: 'manual' });
    const location = first.headers.get('location');
    const cookie = parseFirstTouchCookie(first.headers.get('set-cookie'));
    if (first.status !== 301) problems.push(`status ${first.status} (want 301)`);
    const target = location ? new URL(location, SITE) : null;
    if (!target || target.search || target.pathname !== path)
      problems.push(`Location ${location} (want ${path})`);
    if (cookie?.utmSource !== 'bing' || cookie?.utmMedium !== 'cpc')
      problems.push('missing bing/cpc miu_first_touch_utm cookie');
    if (target) {
      const final = await fetch(target, { redirect: 'manual' });
      if (final.status !== 200) problems.push(`clean URL status ${final.status} (want 200)`);
    }
    failures += problems.length ? 1 : 0;
    console.log(
      `${problems.length ? 'FAIL' : 'ok  '} ${path}${problems.length ? ` — ${problems.join('; ')}` : ''}`
    );
  }
  console.log(
    `\n${PREFLIGHT_PATHS.length - failures}/${PREFLIGHT_PATHS.length} landing URLs pass.`
  );
  return failures === 0;
}

/** Prod secrets stay in memory: never written to disk, never printed. */
function loadProdSecrets() {
  const raw = execFileSync(
    'gcloud',
    [
      'secrets',
      'versions',
      'access',
      'latest',
      '--secret=myimageupscaler-api-prod',
      '--project=myimageupscaler-auth',
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
  const env = {};
  for (const line of raw.split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m) env[m[1]] = m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  for (const key of ['AMPLITUDE_API_KEY', 'AMPLITUDE_SECRET_KEY', 'STRIPE_SECRET_KEY'])
    if (!env[key]) throw new Error(`Secret bundle has no ${key}.`);
  return env;
}

async function amplitude(env, eventType, filters, groupBy) {
  const url = new URL('https://amplitude.com/api/2/events/segmentation');
  url.searchParams.set('start', env.start.replaceAll('-', ''));
  url.searchParams.set('end', env.end.replaceAll('-', ''));
  url.searchParams.set('m', 'uniques');
  url.searchParams.set('e', JSON.stringify({ event_type: eventType, filters }));
  if (groupBy) url.searchParams.set('g', groupBy);
  const auth = Buffer.from(`${env.AMPLITUDE_API_KEY}:${env.AMPLITUDE_SECRET_KEY}`).toString(
    'base64'
  );
  const res = await fetch(url, { headers: { Authorization: `Basic ${auth}` } });
  if (res.status === 400 && /user_property_not_found/.test(await res.clone().text())) {
    // No user has ever carried the property: a true zero, not an error.
    env.missingUserProperty = true;
    return [];
  }
  if (!res.ok) throw new Error(`Amplitude ${eventType}: HTTP ${res.status}`);
  const { data } = await res.json();
  return (data.seriesLabels ?? []).map((label, i) => ({
    label: Array.isArray(label) ? label.at(-1) : label,
    value: data.seriesCollapsed?.[i]?.[0]?.value ?? 0,
  }));
}

async function stripeGet(env, path, params) {
  const url = new URL(`https://api.stripe.com/v1/${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.append(k, v);
  const res = await fetch(url, { headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` } });
  if (!res.ok) throw new Error(`Stripe ${path}: HTTP ${res.status}`);
  return res.json();
}

/** Paid checkout sessions carrying the first-touch metadata, minus refunds on their charges. */
async function stripeRevenue(env, source, medium) {
  const gte = Math.floor(Date.parse(`${env.start}T00:00:00Z`) / 1000);
  const lte = Math.floor(Date.parse(`${env.end}T23:59:59Z`) / 1000);
  const sessions = [];
  let startingAfter;
  do {
    const page = await stripeGet(env, 'checkout/sessions', {
      limit: '100',
      'created[gte]': String(gte),
      'created[lte]': String(lte),
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    sessions.push(...page.data);
    startingAfter = page.has_more ? page.data.at(-1).id : undefined;
  } while (startingAfter);

  const paid = sessions.filter(
    s =>
      s.payment_status === 'paid' &&
      s.metadata?.first_touch_source === source &&
      s.metadata?.first_touch_medium === medium
  );
  let grossCents = 0;
  let refundedCents = 0;
  const nonUsd = [];
  for (const s of paid) {
    if (s.currency !== 'usd') {
      nonUsd.push(`${s.id} ${s.amount_total} ${s.currency}`);
      continue;
    }
    grossCents += s.amount_total ?? 0;
    const charges = s.payment_intent
      ? await stripeGet(env, 'charges', { payment_intent: s.payment_intent })
      : s.customer
        ? await stripeGet(env, 'charges', { customer: s.customer, 'created[gte]': String(gte) })
        : { data: [] };
    refundedCents += charges.data.reduce((sum, c) => sum + (c.amount_refunded ?? 0), 0);
  }
  return {
    scanned: sessions.length,
    paidSessions: paid.length,
    netRevenueUsd: (grossCents - refundedCents) / 100,
    refundedUsd: refundedCents / 100,
    nonUsd,
  };
}

const pct = v => (v === null ? 'n/a' : `${(v * 100).toFixed(1)}%`);
const usd = v => (v === null ? 'n/a' : `$${v.toFixed(2)}`);

async function readback(args) {
  const source = args.source ?? 'bing';
  const medium = args.medium ?? 'cpc';
  const env = {
    ...loadProdSecrets(),
    start: args.start,
    end: args.end ?? new Date().toISOString().slice(0, 10),
  };
  const filters = [
    {
      subprop_type: 'user',
      subprop_key: 'gp:first_touch_utm_source',
      subprop_op: 'is',
      subprop_value: [source],
    },
    {
      subprop_type: 'user',
      subprop_key: 'gp:first_touch_utm_medium',
      subprop_op: 'is',
      subprop_value: [medium],
    },
  ];

  const counts = {};
  for (const [key, event] of Object.entries(EVENTS)) {
    const [row] = await amplitude(env, event, filters);
    counts[key] = row?.value ?? 0;
  }
  const signupsByAdGroup = await amplitude(
    env,
    EVENTS.signups,
    filters,
    'gp:first_touch_utm_content'
  );
  const signupsByKeyword = await amplitude(env, EVENTS.signups, filters, 'gp:first_touch_utm_term');
  const stripe = await stripeRevenue(env, source, medium);

  const spendUsd = Number(args.spend);
  const clicks = Number(args.clicks);
  const gate = evaluateBingAdsGate({
    spendUsd,
    clicks,
    signups: counts.signups,
    activated: counts.activated,
    checkouts: counts.checkouts,
    purchases: Math.max(counts.purchases, stripe.paidSessions),
    netRevenueUsd: stripe.netRevenueUsd,
  });

  console.log(`Bing Ads readback ${env.start} → ${env.end} (first touch ${source}/${medium})`);
  console.log(`Microsoft Ads: spend ${usd(spendUsd)}, clicks ${clicks}, CPC ${usd(gate.cpcUsd)}`);
  console.log('Amplitude distinct users (Amplitude project time zone):');
  if (env.missingUserProperty)
    console.log(
      '  ⚠️ gp:first_touch_utm_* does not exist in Amplitude yet: no attributed visit recorded.'
    );
  for (const [key, event] of Object.entries(EVENTS))
    console.log(`  ${String(counts[key]).padStart(6)}  ${event}`);
  const groups = (title, rows) =>
    rows.length &&
    console.log(
      `${title}\n${rows.map(r => `  ${String(r.value).padStart(6)}  ${r.label}`).join('\n')}`
    );
  groups('Signups by ad group (utm_content):', signupsByAdGroup);
  groups('Signups by keyword (utm_term):', signupsByKeyword);
  console.log(
    `Stripe: ${stripe.paidSessions} paid sessions of ${stripe.scanned} scanned, net ${usd(stripe.netRevenueUsd)} (refunds ${usd(stripe.refundedUsd)})`
  );
  if (stripe.nonUsd.length)
    console.log(`  ⚠️ non-USD sessions not summed: ${stripe.nonUsd.join(', ')}`);
  if (counts.purchases !== stripe.paidSessions)
    console.log(
      `  ⚠️ Amplitude purchases (${counts.purchases}) ≠ Stripe paid sessions (${stripe.paidSessions}); gate uses the max.`
    );
  console.log(
    `Signup rate ${pct(gate.signupRate)} · signup→paid ${pct(gate.signupToPaid)} · CAC ${usd(gate.cacUsd)} · ROAS ${gate.roas === null ? 'n/a' : `${gate.roas.toFixed(2)}×`}`
  );
  console.log(`\nVERDICT [${gate.stage}]: ${gate.verdict} — ${gate.reason}`);
}

function parseArgs(argv) {
  const args = {};
  for (const arg of argv) {
    const m = /^--([a-z]+)(?:=(.*))?$/.exec(arg);
    if (m) args[m[1]] = m[2] ?? true;
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.preflight) {
    process.exitCode = (await preflight()) ? 0 : 1;
    return;
  }
  const isDay = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const isNum = v =>
    typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0;
  if (
    !isDay(args.start) ||
    (args.end && !isDay(args.end)) ||
    !isNum(args.spend) ||
    !isNum(args.clicks)
  ) {
    console.error(
      'Usage: --preflight | --start=YYYY-MM-DD [--end=YYYY-MM-DD] --spend=<usd> --clicks=<n>'
    );
    process.exitCode = 2;
    return;
  }
  await readback(args);
}

if (require.main === module) {
  main().catch(error => {
    // Messages above carry no secret values; keep it that way.
    console.error(`bing-ads-readback failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { evaluateBingAdsGate, parseFirstTouchCookie, PREFLIGHT_PATHS };
