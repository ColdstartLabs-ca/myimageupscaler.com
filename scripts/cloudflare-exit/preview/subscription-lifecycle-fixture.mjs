import { makePreviewInvoice } from './invoice-fixture.mjs';

export const lifecycleAccounts = {
  created: '8ed443b1-f31c-45f0-b7ae-962e860c244e',
  upgrade: 'b83e3b96-06f1-4335-8d37-abaf6094b8c8',
  failure: '2eec3c55-8c49-40a0-9f56-c56c6ff6e8fd',
};

export function lifecycleSubscription(variant) {
  if (!Object.hasOwn(lifecycleAccounts, variant)) return undefined;
  const plan = variant === 'upgrade' ? 'pro' : 'hobby';
  return {
    id: 'sub_preview_lifecycle_' + variant,
    object: 'subscription',
    customer: 'cus_preview_lifecycle_' + variant,
    status: variant === 'failure' ? 'past_due' : 'active',
    cancel_at_period_end: false,
    latest_invoice: 'in_preview_lifecycle_' + variant,
    metadata: { preview_subscription: 'lifecycle', variant },
    items: {
      data: [
        {
          price: {
            id: 'price_preview_' + plan + '_monthly',
            unit_amount: plan === 'pro' ? 4900 : 1900,
          },
          current_period_start: 1796371200,
          current_period_end: 1799049600,
        },
      ],
    },
  };
}

export function lifecycleInvoice(variant, stale = false) {
  const subscription = lifecycleSubscription(variant);
  if (!subscription) return undefined;
  const isFailure = variant === 'failure';
  const amount = variant === 'upgrade' ? 2800 : 1900;
  return {
    ...makePreviewInvoice(subscription.latest_invoice + (stale ? '_stale' : '')),
    customer: subscription.customer,
    status: isFailure ? 'open' : 'paid',
    amount_paid: isFailure ? 0 : amount,
    amount_due: amount,
    billing_reason:
      variant === 'created'
        ? 'subscription_create'
        : variant === 'upgrade'
          ? 'subscription_update'
          : 'subscription_cycle',
    metadata: { preview_subscription: 'lifecycle', variant },
    parent: {
      type: 'subscription_details',
      subscription_details: { subscription: subscription.id, metadata: null },
    },
    lines: {
      data: [
        {
          amount,
          parent: {
            type: 'subscription_item_details',
            subscription_item_details: { proration: variant === 'upgrade' },
          },
          pricing: {
            type: 'price_details',
            price_details: { price: subscription.items.data[0].price.id },
          },
        },
      ],
    },
  };
}
