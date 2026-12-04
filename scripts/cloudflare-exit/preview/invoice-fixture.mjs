export const subscriptionInvoiceOwner = 'd85c0cf4-daaf-45d6-8737-8ce21b79ac18';
export const invoiceRenewal = 'in_preview_sub_renewal';
export const invoiceCapped = 'in_preview_sub_renewal_capped';
export const invoicePayment = 'inpay_preview_sub_renewal';

export function makePreviewInvoice(id) {
  return {
    id,
    object: 'invoice',
    customer: 'cus_preview_sub_renewal',
    status: 'paid',
    amount_paid: 4900,
    currency: 'usd',
    billing_reason: 'subscription_cycle',
    metadata: { preview_subscription: 'invoice' },
    parent: {
      type: 'subscription_details',
      subscription_details: { subscription: 'sub_preview_sub_renewal', metadata: null },
    },
    lines: {
      data: [
        {
          amount: 4900,
          parent: {
            type: 'subscription_item_details',
            subscription_item_details: { proration: false },
          },
          pricing: { type: 'price_details', price_details: { price: 'price_preview_pro_monthly' } },
        },
      ],
    },
  };
}
