export function stripeWriterEvent(id, created, held = false) {
  const suffix = id + (held ? '_held' : '');
  return {
    id: 'evt_preview_writer_' + suffix,
    object: 'event',
    type: 'checkout.session.completed',
    created,
    livemode: false,
    data: {
      object: {
        id: 'cs_test_preview_writer_' + suffix,
        mode: 'payment',
        payment_status: 'paid',
        amount_total: 499,
        currency: 'usd',
        payment_intent: 'pi_preview_writer_' + suffix,
        metadata: { preview_purchase: 'application', user_id: id, credits: '6' },
      },
    },
  };
}
