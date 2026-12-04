export const accounts = {
  downgrade: '34167593-fff6-4792-9df1-91123f9afbd0',
  upgrade: 'c17137bf-5a10-46ad-8a24-6528523996d3',
};

export const hobby = 'price_preview_hobby_monthly';
export const pro = 'price_preview_pro_monthly';
const start = 1796371200;
const end = 1799049600;

export async function planChangeFixture(request, path, bucket) {
  const variant = /^\/v1\/subscriptions\/sub_preview_change_(upgrade|downgrade|retention)$/.exec(
    path
  )?.[1];
  const create = path === '/v1/subscription_schedules' && request.method === 'POST';
  const scheduleVariant =
    /^\/v1\/subscription_schedules\/sub_sched_preview_change_(downgrade|retention)$/.exec(
      path
    )?.[1];
  if (!variant && !create && !scheduleVariant) return;
  const form = request.method === 'POST' ? new URLSearchParams(await request.clone().text()) : null;
  const createVariant =
    create && /^sub_preview_change_(downgrade|retention)$/.exec(form.get('from_subscription'))?.[1];
  const subject = variant || scheduleVariant || createVariant;
  if (!subject) return;
  const subscription = 'sub_preview_change_' + subject;
  const customer = 'cus_preview_change_' + subject;
  const item = 'si_preview_change_' + subject;
  const scheduleId = 'sub_sched_preview_change_' + subject;
  const schedulePath = '/v1/subscription_schedules/' + scheduleId;
  const prefix = 'preview-stripe/plan-change/' + (subject === 'retention' ? 'retention/' : '');
  const schedule = {
    id: scheduleId,
    customer,
    subscription,
    status: 'active',
    current_phase: { start_date: start, end_date: end },
    phases: [{ start_date: start, end_date: end, items: [{ price: pro }] }],
  };
  const subscriptionResponse = (price, id = null) =>
    Response.json({
      id: subscription,
      customer,
      status: 'active',
      schedule: id,
      cancel_at_period_end: false,
      metadata: {},
      items: {
        data: [
          { id: item, price: { id: price }, current_period_start: start, current_period_end: end },
        ],
      },
    });
  if (request.method === 'GET') {
    if (path === schedulePath) return Response.json(schedule);
    if (variant === 'upgrade')
      return subscriptionResponse((await bucket.head(prefix + 'upgrade')) ? pro : hobby);
    return subscriptionResponse(pro, (await bucket.head(prefix + 'create')) ? scheduleId : null);
  }
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  const key = request.headers.get('idempotency-key');
  const isoStart = '2026-12-04T08:00:00.000Z';
  const invalid = new Response(null, { status: 400 });
  if (create) {
    if (form.get('from_subscription') !== subscription) return;
    if (key !== `plan-change:${subscription}:${pro}:${hobby}:${isoStart}:create`) return invalid;
    await bucket.put(prefix + 'create', key, { onlyIf: { etagDoesNotMatch: '*' } });
    return Response.json(schedule);
  }
  if (path === schedulePath) {
    if (
      key !== `plan-change:${subscription}:${pro}:${hobby}:${isoStart}:schedule` ||
      form.get('phases[0][items][0][price]') !== pro ||
      form.get('phases[0][end_date]') !== String(end) ||
      form.get('phases[1][start_date]') !== String(end) ||
      form.get('phases[1][items][0][price]') !== hobby ||
      form.get('phases[1][proration_behavior]') !== 'none'
    )
      return invalid;
    await bucket.put(prefix + 'schedule', key, { onlyIf: { etagDoesNotMatch: '*' } });
    schedule.phases.push({ start_date: end, items: [{ price: hobby }] });
    return Response.json(schedule);
  }
  if (
    variant !== 'upgrade' ||
    key !== `plan-change:${subscription}:${hobby}:${pro}:${isoStart}:update` ||
    form.get('items[0][id]') !== item ||
    form.get('items[0][price]') !== pro ||
    form.get('proration_behavior') !== 'always_invoice' ||
    form.get('payment_behavior') !== 'error_if_incomplete'
  )
    return invalid;
  await bucket.put(prefix + 'upgrade', key, { onlyIf: { etagDoesNotMatch: '*' } });
  return subscriptionResponse(pro);
}
