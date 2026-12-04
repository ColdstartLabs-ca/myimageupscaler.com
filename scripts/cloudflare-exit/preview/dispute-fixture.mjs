export const disputeOwner = '51cb9b50-91b9-49c5-8d8a-01f74548ae26';
const charge = 'ch_preview_dispute';
const payment = 'pi_preview_dispute';
const invoice = 'in_preview_dispute';
const customer = 'cus_preview_dispute';

export function previewDispute(status) {
  return {
    id: 'dp_preview_d1',
    object: 'dispute',
    charge,
    payment_intent: payment,
    amount: 123,
    currency: 'usd',
    status,
    reason: 'fraudulent',
    metadata: { preview_dispute: 'd1' },
  };
}

export function previewDisputeProvider(request, url) {
  if (request.method !== 'GET') return;
  if (url.pathname === '/v1/charges/' + charge) {
    return Response.json({ id: charge, object: 'charge', customer, payment_intent: payment });
  }
  if (
    url.pathname === '/v1/invoice_payments' &&
    url.searchParams.get('status') === 'paid' &&
    url.searchParams.get('payment[type]') === 'payment_intent' &&
    url.searchParams.get('payment[payment_intent]') === payment
  ) {
    return Response.json({
      object: 'list',
      has_more: false,
      data: [{ id: 'inpay_preview_dispute', object: 'invoice_payment', invoice, status: 'paid' }],
    });
  }
}
