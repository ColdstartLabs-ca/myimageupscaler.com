'use client';

import type { ISubscription, IUserProfile } from '@/shared/types/stripe.types';
import type { IPricingGeoSession } from '@shared/utils/pricing-geo-session';
import {
  CheckoutModal,
  CreditPackSelector,
  PlanChangeModal,
  PricingCard,
  PricingCardSkeleton,
} from '@client/components/stripe';
import { StripeService } from '@client/services/stripeService';
import { hasNativeSessionHint } from '@client/utils/native-session-bridge';
import { clientEnv } from '@shared/config/env';
import {
  STRIPE_PRICES,
  SUBSCRIPTION_PLANS,
  getPlanForPriceId,
  isStripePricesConfigured,
} from '@shared/config/stripe';
import { ArrowRight, Calendar, Loader2, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState, useRef } from 'react';
import { analytics } from '@client/analytics';
import { useRegionTier } from '@client/hooks/useRegionTier';
import {
  getCheckoutTrackingContext,
  setCheckoutTrackingContext,
} from '@client/utils/checkoutTrackingContext';
import { useSearchParams } from 'next/navigation';

interface IPricingPageClientProps {
  initialGeo: IPricingGeoSession;
}

export default function PricingPageClient({ initialGeo }: IPricingPageClientProps) {
  const t = useTranslations('pricing');
  const searchParams = useSearchParams();
  const pricesConfigured = isStripePricesConfigured();
  const [profile, setProfile] = useState<IUserProfile | null>(null);
  const [subscription, setSubscription] = useState<ISubscription | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [cancelingSchedule, setCancelingSchedule] = useState(false);
  const [buttonLoadingStates, setButtonLoadingStates] = useState<Record<string, boolean>>({});
  const [postAuthCheckoutPriceId, setPostAuthCheckoutPriceId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'credits' | 'subscribe'>('credits');
  const processedCheckoutParamRef = useRef(false);

  const {
    discountPercent,
    pricingRegion,
    isLoading: regionLoading,
    isPaywalled,
    country,
  } = useRegionTier({ initialGeo });

  // Track pricing_page_viewed event once on mount
  const hasTrackedPageView = useRef(false);
  const hasTrackedRecoveryStart = useRef(false);
  const hasTrackedPaywallHitRef = useRef(false);
  const hasCheckoutStartedRef = useRef(false);
  const pricingPageOpenedAtRef = useRef(Date.now());
  const pricingRegionRef = useRef(pricingRegion);
  const discountPercentRef = useRef(discountPercent);
  const currentPlanRef = useRef<'free' | 'starter' | 'hobby' | 'pro' | 'business'>('free');

  useEffect(() => {
    const tier = profile?.subscription_tier?.toLowerCase();
    if (tier === 'starter') {
      currentPlanRef.current = 'starter';
    } else if (tier === 'hobby') {
      currentPlanRef.current = 'hobby';
    } else if (tier === 'pro' || tier === 'professional') {
      currentPlanRef.current = 'pro';
    } else if (tier === 'business') {
      currentPlanRef.current = 'business';
    } else {
      currentPlanRef.current = 'free';
    }
  }, [profile?.subscription_tier]);

  useEffect(() => {
    pricingRegionRef.current = pricingRegion;
    discountPercentRef.current = discountPercent;
  }, [discountPercent, pricingRegion]);

  useEffect(() => {
    if (regionLoading) return;
    if (!isPaywalled) return;
    if (hasTrackedPaywallHitRef.current) return;

    if (analytics.isEnabled()) {
      analytics.track('paywall_hit', {
        country,
        pricingRegion,
        tier: 'paywalled',
        source: 'pricing_page',
      });
    }
    hasTrackedPaywallHitRef.current = true;
  }, [country, isPaywalled, pricingRegion, regionLoading]);

  useEffect(() => {
    if (loading) return; // Wait until profile data has loaded so currentPlan reflects paid tiers
    if (regionLoading) return; // Wait until pricingRegion has loaded
    if (hasTrackedPageView.current) return;
    hasTrackedPageView.current = true;

    // Determine entry point from query param or referrer
    const entrySource = searchParams.get('source');
    let entryPoint:
      | 'navbar'
      | 'batch_limit_modal'
      | 'out_of_credits_modal'
      | 'pseo_cta'
      | 'direct' = 'direct';

    if (entrySource === 'navbar') {
      entryPoint = 'navbar';
    } else if (entrySource === 'batch_limit') {
      entryPoint = 'batch_limit_modal';
    } else if (entrySource === 'credits') {
      entryPoint = 'out_of_credits_modal';
    } else if (entrySource === 'pseo') {
      entryPoint = 'pseo_cta';
    } else if (document.referrer) {
      // Try to infer from referrer
      const referrer = document.referrer.toLowerCase();
      if (referrer.includes('/workspace') || referrer.includes('/upscaler')) {
        entryPoint = 'batch_limit_modal';
      } else if (referrer.includes('/blog') || referrer.includes('/guides')) {
        entryPoint = 'pseo_cta';
      }
    }

    // Determine current plan from profile (will be null initially for unauthenticated users)
    const currentPlan = currentPlanRef.current;

    analytics.track('pricing_page_viewed', {
      entryPoint,
      currentPlan,
      referrer: document.referrer || undefined,
      pricingRegion: pricingRegion || 'standard',
      discountPercent: discountPercent || 0,
    });
  }, [
    searchParams,
    profile?.subscription_tier,
    loading,
    regionLoading,
    pricingRegion,
    discountPercent,
  ]);

  useEffect(() => {
    if (hasTrackedRecoveryStart.current) return;

    const recovery = searchParams.get('recovery');
    const recoveryConfig =
      recovery === 'checkout-abandoned'
        ? { failureType: 'checkout_abandoned', purchaseType: 'unknown' as const }
        : recovery === 'credit-wall'
          ? { failureType: 'insufficient_credits', purchaseType: 'credit_pack' as const }
          : null;
    if (!recoveryConfig) return;

    const checkoutContext = setCheckoutTrackingContext({
      entrySurface: 'recovery_email',
      trigger: 'payment_recovery',
      originatingTrigger: recoveryConfig.failureType,
    });
    const funnelAttemptId =
      checkoutContext?.funnelAttemptId || getCheckoutTrackingContext()?.funnelAttemptId;
    if (!funnelAttemptId) return;

    analytics.track('payment_recovery_started', {
      purchaseType: recoveryConfig.purchaseType,
      failureType: recoveryConfig.failureType,
      recoveryChannel: 'email',
      funnelAttemptId,
    });
    hasTrackedRecoveryStart.current = true;
  }, [searchParams]);

  useEffect(() => {
    const pricingPageOpenedAt = pricingPageOpenedAtRef.current;

    return () => {
      if (!hasTrackedPageView.current) return;
      if (hasCheckoutStartedRef.current) return;

      analytics.track('pricing_page_abandoned', {
        step: 'plan_selection',
        timeSpentMs: Date.now() - pricingPageOpenedAt,
        plan: currentPlanRef.current,
        pricingRegion: pricingRegionRef.current || 'standard',
        discountPercent: discountPercentRef.current || 0,
        source: 'pricing_page',
        checkoutOpened: false,
      });
    };
  }, []);

  const handlePlanSelect = (priceId: string) => {
    // Block if trying to select the current plan or already scheduled plan
    if (subscription?.price_id === priceId || subscription?.scheduled_price_id === priceId) {
      return;
    }

    // Track plan selection
    const planConfig = getPlanForPriceId(priceId);
    if (planConfig) {
      analytics.track('plan_selected', {
        planName: planConfig.key as 'starter' | 'hobby' | 'pro' | 'business',
        priceId,
        price: planConfig.price,
        billingInterval: 'monthly', // All plans are monthly
        pricingRegion: pricingRegion || 'standard',
        discountPercent: discountPercent || 0,
        source: 'pricing_page',
      });
    }

    hasCheckoutStartedRef.current = true;
    setSelectedPlanId(priceId);
    setIsModalOpen(true);
  };

  const handleSubscribeClick = (priceId: string, selectHandler: () => void) => {
    // For authenticated users with existing subscriptions - show plan change modal
    setButtonLoadingStates(prev => ({ ...prev, [priceId]: true }));
    // Add a small delay to show loading state, then reset after calling handler
    setTimeout(() => {
      selectHandler();
      // Reset loading state in case the modal doesn't immediately navigate
      setTimeout(() => {
        setButtonLoadingStates(prev => ({ ...prev, [priceId]: false }));
      }, 500);
    }, 100);
  };

  const handleCancelScheduledChange = async () => {
    try {
      setCancelingSchedule(true);
      await StripeService.cancelScheduledChange();
      // Refresh data
      const [profileData, subData] = await Promise.all([
        StripeService.getUserProfile(),
        StripeService.getActiveSubscription(),
      ]);
      setProfile(profileData);
      setSubscription(subData);
    } catch (error) {
      console.error('Failed to cancel scheduled change:', error);
      alert(error instanceof Error ? error.message : 'Failed to cancel scheduled change');
    } finally {
      setCancelingSchedule(false);
    }
  };

  const handleModalClose = () => {
    setIsModalOpen(false);
    setSelectedPlanId(null);
  };

  const handleModalComplete = () => {
    handleModalClose();
    // Refresh page to show updated subscription status
    window.location.reload();
  };

  useEffect(() => {
    const loadUserData = async () => {
      try {
        // Anonymous visitors have no session, so skip the account requests.
        if (!hasNativeSessionHint()) {
          setProfile(null);
          setSubscription(null);
          return;
        }
        // Add timeout to prevent hanging forever on auth checks
        // Use shorter timeout in test mode for faster test execution
        const isTestMode = clientEnv.ENV === 'test';
        const timeoutMs = isTestMode ? 500 : 2000;
        const timeoutPromise = new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error(`Auth timeout after ${timeoutMs}ms`)), timeoutMs);
        });

        const dataPromise = Promise.all([
          StripeService.getUserProfile(),
          StripeService.getActiveSubscription(),
        ]);

        const [profileData, subData] = await Promise.race([dataPromise, timeoutPromise]);

        // Debug logging
        console.log('[PricingPage] Data loaded:', {
          subscription_tier: profileData?.subscription_tier,
          subscription_status: profileData?.subscription_status,
          subscription_price_id: subData?.price_id,
        });

        setProfile(profileData);
        setSubscription(subData);
      } catch (error) {
        // User not authenticated or timeout - that's fine
        console.log('[PricingPage] User not authenticated or timeout:', error);
        // Ensure profile and subscription are null for unauthenticated users
        setProfile(null);
        setSubscription(null);
      } finally {
        setLoading(false);
      }
    };
    loadUserData();
  }, []);

  // Auto-open checkout after post-auth redirect: /pricing?checkout=<priceId>
  useEffect(() => {
    if (loading) return; // Wait until user data has loaded
    if (processedCheckoutParamRef.current) return; // Only process once

    const checkoutParam = searchParams.get('checkout');
    if (!checkoutParam || !profile) return; // Need auth + a valid priceId

    processedCheckoutParamRef.current = true;
    setPostAuthCheckoutPriceId(checkoutParam);
    const checkoutContext = getCheckoutTrackingContext();
    analytics.track('checkout_opened', {
      priceId: checkoutParam,
      source: 'post_auth_redirect',
      ...(checkoutContext?.trigger ? { trigger: checkoutContext.trigger } : {}),
      ...(checkoutContext?.originatingModel
        ? { originatingModel: checkoutContext.originatingModel }
        : {}),
    });

    // Clean up the URL param without triggering a re-render
    const params = new URLSearchParams(window.location.search);
    params.delete('checkout');
    const newUrl = params.toString()
      ? `${window.location.pathname}?${params.toString()}`
      : window.location.pathname;
    window.history.replaceState({}, '', newUrl);
  }, [loading, profile, searchParams]);

  // Compute the current subscription price for upgrade/downgrade display
  const currentSubscriptionPrice = useMemo(() => {
    if (!subscription?.price_id) return null;

    // Check for Starter tier using type-safe property access
    const starterPriceId = (STRIPE_PRICES as Record<string, string>).STARTER_MONTHLY;
    const starterPlan = (SUBSCRIPTION_PLANS as Record<string, { price?: number }>).STARTER_MONTHLY;

    // Find the matching plan to get the price
    if (starterPriceId && subscription.price_id === starterPriceId) {
      return starterPlan?.price;
    }
    if (subscription.price_id === STRIPE_PRICES.HOBBY_MONTHLY) {
      return SUBSCRIPTION_PLANS.HOBBY_MONTHLY.price;
    }
    if (subscription.price_id === STRIPE_PRICES.PRO_MONTHLY) {
      return SUBSCRIPTION_PLANS.PRO_MONTHLY.price;
    }
    if (subscription.price_id === STRIPE_PRICES.BUSINESS_MONTHLY) {
      return SUBSCRIPTION_PLANS.BUSINESS_MONTHLY.price;
    }
    return null;
  }, [subscription?.price_id]);

  return (
    <main className="flex-1 bg-main">
      <div className="container mx-auto py-16 px-6">
        {/* Current credits banner for logged-in users */}
        {!loading && profile && (
          <div className="bg-accent/10 border border-accent/20 rounded-lg p-4 mb-8 max-w-3xl mx-auto">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-accent font-medium">{t('currentBalance.title')}</p>
                <p className="text-2xl font-bold text-accent-hover">
                  {(profile.subscription_credits_balance ?? 0) +
                    (profile.purchased_credits_balance ?? 0)}{' '}
                  {t('currentBalance.credits')}
                </p>
              </div>
              {subscription && (
                <div className="text-right">
                  <p className="text-sm text-accent">{t('currentBalance.activeSubscription')}</p>
                  <p className="font-medium text-accent-hover">
                    {getPlanForPriceId(subscription.price_id)?.name || profile.subscription_tier}
                  </p>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Scheduled Downgrade Banner */}
        {!loading && subscription?.scheduled_price_id && subscription?.scheduled_change_date && (
          <div className="bg-warning/10 border border-warning/20 rounded-lg p-4 mb-8 max-w-3xl mx-auto">
            <div className="flex items-start gap-3">
              <Calendar className="w-5 h-5 text-warning mt-0.5 flex-shrink-0" />
              <div className="flex-1">
                <div className="flex items-center justify-between">
                  <h3 className="font-medium text-text-primary">{t('scheduledChange.title')}</h3>
                  <button
                    onClick={handleCancelScheduledChange}
                    disabled={cancelingSchedule}
                    className="flex items-center gap-1 px-3 py-1 text-sm text-warning hover:text-warning/80 hover:bg-warning/20 rounded transition-colors disabled:opacity-50"
                  >
                    {cancelingSchedule ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <X className="w-4 h-4" />
                    )}
                    {t('scheduledChange.cancel')}
                  </button>
                </div>
                <div className="flex items-center gap-2 text-sm text-text-secondary mt-1">
                  <span className="font-medium">
                    {getPlanForPriceId(subscription.price_id)?.name}
                  </span>
                  <ArrowRight className="w-4 h-4 text-text-muted" />
                  <span className="font-medium text-warning">
                    {getPlanForPriceId(subscription.scheduled_price_id)?.name}
                  </span>
                  <span className="text-text-muted">
                    {t('scheduledChange.on')}{' '}
                    {new Date(subscription.scheduled_change_date).toLocaleDateString('en-US', {
                      month: 'long',
                      day: 'numeric',
                      year: 'numeric',
                    })}
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Configuration Warning (dev only) */}
        {!pricesConfigured && (
          <div className="bg-warning/10 border border-warning/20 rounded-lg p-4 mb-8 max-w-3xl mx-auto">
            <div className="flex items-center gap-3">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                className="h-6 w-6 text-warning flex-shrink-0"
                fill="none"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                  d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
                />
              </svg>
              <span className="text-warning">{t('configurationWarning')}</span>
            </div>
          </div>
        )}

        {/* Paywall Warning Banner */}
        {isPaywalled && (
          <div className="bg-warning/10 border border-warning/20 rounded-lg p-4 mb-8 max-w-3xl mx-auto">
            <div className="flex items-start gap-3">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                className="h-6 w-6 text-warning flex-shrink-0 mt-0.5"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
                />
              </svg>
              <div className="flex-1">
                <h3 className="font-semibold text-warning mb-1">
                  Free tier not available in your region
                </h3>
                <p className="text-sm text-text-secondary mb-2">
                  Due to high free-tier abuse with zero conversions from your region, we require a
                  paid plan to use our service.
                </p>
                {country && <p className="text-xs text-text-muted">Detected country: {country}</p>}
              </div>
            </div>
          </div>
        )}

        {/* Page Header */}
        <div className="text-center mb-12">
          <h1
            className="text-4xl md:text-5xl font-bold text-text-primary mb-4"
            data-testid="pricing-page-title"
          >
            {t('page.title')}
          </h1>
          <p className="text-lg text-text-secondary max-w-2xl mx-auto">{t('page.subtitle')}</p>
        </div>

        {/* Credits / Subscriptions Toggle */}
        <div className="flex justify-center mb-10">
          <div className="bg-surface-light/50 p-1 rounded-xl flex gap-1 border border-surface-light">
            <button
              onClick={() => setActiveTab('credits')}
              className={`px-4 py-1.5 rounded-lg text-xs font-semibold transition-all duration-200 ${
                activeTab === 'credits'
                  ? 'gradient-cta text-white shadow-md scale-[1.02]'
                  : 'text-muted-foreground hover:text-primary hover:bg-surface-light'
              }`}
            >
              Buy Credits
            </button>
            <button
              onClick={() => setActiveTab('subscribe')}
              className={`px-4 py-1.5 rounded-lg text-xs font-semibold transition-all duration-200 ${
                activeTab === 'subscribe'
                  ? 'gradient-cta text-white shadow-md scale-[1.02]'
                  : 'text-muted-foreground hover:text-primary hover:bg-surface-light'
              }`}
            >
              Subscribe
              <span className="ml-1.5 text-[10px] bg-white/20 px-1.5 py-0.5 rounded-full uppercase tracking-wider">
                Best Value
              </span>
            </button>
          </div>
        </div>

        {/* Credit Packs Section */}
        {activeTab === 'credits' && (
          <div className="mb-16" data-testid="credit-packs-section">
            <div className="text-center mb-8">
              <p className="text-lg text-text-secondary max-w-2xl mx-auto">
                {t('creditPacks.subtitle')}
              </p>
            </div>

            <div className="max-w-5xl mx-auto">
              <CreditPackSelector
                onPurchaseStart={() => {}}
                onPurchaseComplete={() => window.location.reload()}
                onError={error => console.error(error)}
                discountPercent={discountPercent}
              />
            </div>

            <div className="mt-8 text-center">
              <p className="text-sm text-text-muted mb-2">
                <strong>{t('creditPacks.valueComparison')}</strong>{' '}
                {t('creditPacks.valueComparisonText')}
              </p>
              <button
                onClick={() => setActiveTab('subscribe')}
                className="text-sm text-accent hover:text-accent-hover underline"
              >
                {t('creditPacks.comparePlans')}
              </button>
            </div>

            {/* Trust signals */}
            <div className="mt-10 flex flex-wrap items-center justify-center gap-x-6 gap-y-3 text-sm text-text-secondary">
              <span className="flex items-center gap-1.5">
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  className="h-4 w-4 text-success flex-shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                </svg>
                {t('trustSignals.securedByStripe')}
              </span>
              <span className="text-text-muted hidden sm:inline" aria-hidden="true">
                |
              </span>
              <span className="flex items-center gap-1.5">
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  className="h-4 w-4 text-success flex-shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="20 6 9 17 4 12" />
                </svg>
                {t('trustSignals.cancelAnytime')}
              </span>
              <span className="text-text-muted hidden sm:inline" aria-hidden="true">
                |
              </span>
              <span className="flex items-center gap-1.5">
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  className="h-4 w-4 text-success flex-shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="12" cy="12" r="10" />
                  <polyline points="12 6 12 12 16 14" />
                </svg>
                {t('trustSignals.creditsNeverExpire')}
              </span>
            </div>
          </div>
        )}

        {/* Subscription Plans Section */}
        {activeTab === 'subscribe' && (
          <div className="mb-16" id="subscriptions" data-testid="subscription-plans-section">
            <p className="text-center text-text-secondary mb-8 max-w-2xl mx-auto">
              {t('subscription.subtitle')}
            </p>

            <div
              className="grid md:grid-cols-2 lg:grid-cols-4 gap-8 max-w-6xl mx-auto"
              data-testid="pricing-grid"
            >
              {loading ? (
                // Show skeleton loading cards while fetching subscription data
                <>
                  <PricingCardSkeleton />
                  <PricingCardSkeleton recommended={true} />
                  <PricingCardSkeleton />
                  <PricingCardSkeleton />
                </>
              ) : (
                <>
                  {/* Starter Plan - Add when available in configuration */}
                  {(() => {
                    const starterPriceId = (STRIPE_PRICES as Record<string, string>)
                      .STARTER_MONTHLY;
                    const starterPlan = (
                      SUBSCRIPTION_PLANS as Record<
                        string,
                        {
                          name: string;
                          description: string;
                          price: number;
                          interval: string;
                          features: readonly string[];
                        }
                      >
                    ).STARTER_MONTHLY;

                    return starterPriceId && starterPlan ? (
                      <PricingCard
                        name={starterPlan.name}
                        description={starterPlan.description}
                        price={starterPlan.price}
                        interval={starterPlan.interval as 'month' | 'year'}
                        features={starterPlan.features}
                        priceId={starterPriceId}
                        disabled={
                          profile?.subscription_tier === 'starter' ||
                          subscription?.scheduled_price_id === starterPriceId
                        }
                        scheduled={subscription?.scheduled_price_id === starterPriceId}
                        onCancelScheduled={
                          subscription?.scheduled_price_id === starterPriceId
                            ? handleCancelScheduledChange
                            : undefined
                        }
                        cancelingScheduled={cancelingSchedule}
                        onSelect={
                          subscription
                            ? () =>
                                handleSubscribeClick(starterPriceId, () =>
                                  handlePlanSelect(starterPriceId)
                                )
                            : undefined
                        }
                        currentSubscriptionPrice={currentSubscriptionPrice}
                        loading={buttonLoadingStates[starterPriceId] || false}
                        discountPercent={discountPercent}
                      />
                    ) : null;
                  })()}

                  <PricingCard
                    name={SUBSCRIPTION_PLANS.HOBBY_MONTHLY.name}
                    description={SUBSCRIPTION_PLANS.HOBBY_MONTHLY.description}
                    price={SUBSCRIPTION_PLANS.HOBBY_MONTHLY.price}
                    interval={SUBSCRIPTION_PLANS.HOBBY_MONTHLY.interval}
                    features={SUBSCRIPTION_PLANS.HOBBY_MONTHLY.features}
                    priceId={STRIPE_PRICES.HOBBY_MONTHLY}
                    disabled={
                      profile?.subscription_tier === 'hobby' ||
                      subscription?.scheduled_price_id === STRIPE_PRICES.HOBBY_MONTHLY
                    }
                    scheduled={subscription?.scheduled_price_id === STRIPE_PRICES.HOBBY_MONTHLY}
                    onCancelScheduled={
                      subscription?.scheduled_price_id === STRIPE_PRICES.HOBBY_MONTHLY
                        ? handleCancelScheduledChange
                        : undefined
                    }
                    cancelingScheduled={cancelingSchedule}
                    onSelect={
                      subscription
                        ? () =>
                            handleSubscribeClick(STRIPE_PRICES.HOBBY_MONTHLY, () =>
                              handlePlanSelect(STRIPE_PRICES.HOBBY_MONTHLY)
                            )
                        : undefined
                    }
                    currentSubscriptionPrice={currentSubscriptionPrice}
                    loading={buttonLoadingStates[STRIPE_PRICES.HOBBY_MONTHLY] || false}
                    discountPercent={discountPercent}
                  />

                  <PricingCard
                    name={SUBSCRIPTION_PLANS.PRO_MONTHLY.name}
                    description={SUBSCRIPTION_PLANS.PRO_MONTHLY.description}
                    price={SUBSCRIPTION_PLANS.PRO_MONTHLY.price}
                    interval={SUBSCRIPTION_PLANS.PRO_MONTHLY.interval}
                    features={SUBSCRIPTION_PLANS.PRO_MONTHLY.features}
                    priceId={STRIPE_PRICES.PRO_MONTHLY}
                    recommended={SUBSCRIPTION_PLANS.PRO_MONTHLY.recommended}
                    disabled={
                      profile?.subscription_tier === 'pro' ||
                      subscription?.scheduled_price_id === STRIPE_PRICES.PRO_MONTHLY
                    }
                    scheduled={subscription?.scheduled_price_id === STRIPE_PRICES.PRO_MONTHLY}
                    onCancelScheduled={
                      subscription?.scheduled_price_id === STRIPE_PRICES.PRO_MONTHLY
                        ? handleCancelScheduledChange
                        : undefined
                    }
                    cancelingScheduled={cancelingSchedule}
                    onSelect={
                      subscription
                        ? () =>
                            handleSubscribeClick(STRIPE_PRICES.PRO_MONTHLY, () =>
                              handlePlanSelect(STRIPE_PRICES.PRO_MONTHLY)
                            )
                        : undefined
                    }
                    currentSubscriptionPrice={currentSubscriptionPrice}
                    loading={buttonLoadingStates[STRIPE_PRICES.PRO_MONTHLY] || false}
                    discountPercent={discountPercent}
                  />

                  <PricingCard
                    name={SUBSCRIPTION_PLANS.BUSINESS_MONTHLY.name}
                    description={SUBSCRIPTION_PLANS.BUSINESS_MONTHLY.description}
                    price={SUBSCRIPTION_PLANS.BUSINESS_MONTHLY.price}
                    interval={SUBSCRIPTION_PLANS.BUSINESS_MONTHLY.interval}
                    features={SUBSCRIPTION_PLANS.BUSINESS_MONTHLY.features}
                    priceId={STRIPE_PRICES.BUSINESS_MONTHLY}
                    disabled={
                      profile?.subscription_tier === 'business' ||
                      subscription?.scheduled_price_id === STRIPE_PRICES.BUSINESS_MONTHLY
                    }
                    scheduled={subscription?.scheduled_price_id === STRIPE_PRICES.BUSINESS_MONTHLY}
                    onCancelScheduled={
                      subscription?.scheduled_price_id === STRIPE_PRICES.BUSINESS_MONTHLY
                        ? handleCancelScheduledChange
                        : undefined
                    }
                    cancelingScheduled={cancelingSchedule}
                    onSelect={
                      subscription
                        ? () =>
                            handleSubscribeClick(STRIPE_PRICES.BUSINESS_MONTHLY, () =>
                              handlePlanSelect(STRIPE_PRICES.BUSINESS_MONTHLY)
                            )
                        : undefined
                    }
                    currentSubscriptionPrice={currentSubscriptionPrice}
                    loading={buttonLoadingStates[STRIPE_PRICES.BUSINESS_MONTHLY] || false}
                    discountPercent={discountPercent}
                  />
                </>
              )}
            </div>
          </div>
        )}

        {/* FAQ Section */}
        <div className="max-w-3xl mx-auto mt-16">
          <h2 className="text-3xl font-bold text-center text-text-primary mb-8">
            {t('faq.title')}
          </h2>

          <div className="grid gap-6 md:grid-cols-2">
            <div className="bg-surface p-6 rounded-lg border border-border">
              <h3 className="text-lg font-semibold text-text-primary mb-2">
                {t('faq.creditsUsedFor.question')}
              </h3>
              <p className="text-text-secondary">{t('faq.creditsUsedFor.answer')}</p>
            </div>

            <div className="bg-surface p-6 rounded-lg border border-border">
              <h3 className="text-lg font-semibold text-text-primary mb-2">
                {t('faq.creditsExpire.question')}
              </h3>
              <p className="text-text-secondary">{t('faq.creditsExpire.answer')}</p>
            </div>

            <div className="bg-surface p-6 rounded-lg border border-border">
              <h3 className="text-lg font-semibold text-text-primary mb-2">
                {t('faq.batchProcessing.question')}
              </h3>
              <p className="text-text-secondary">{t('faq.batchProcessing.answer')}</p>
            </div>

            <div className="bg-surface p-6 rounded-lg border border-border">
              <h3 className="text-lg font-semibold text-text-primary mb-2">
                {t('faq.cancelSubscription.question')}
              </h3>
              <p className="text-text-secondary">{t('faq.cancelSubscription.answer')}</p>
            </div>

            <div className="bg-surface p-6 rounded-lg border border-border">
              <h3 className="text-lg font-semibold text-text-primary mb-2">
                {t('faq.paymentMethods.question')}
              </h3>
              <p className="text-text-secondary">{t('faq.paymentMethods.answer')}</p>
            </div>

            <div className="bg-surface p-6 rounded-lg border border-border">
              <h3 className="text-lg font-semibold text-text-primary mb-2">
                {t('faq.freePlan.question')}
              </h3>
              <p className="text-text-secondary">{t('faq.freePlan.answer')}</p>
            </div>
          </div>
        </div>

        {/* CTA Section */}
        <div className="text-center mt-16">
          <div className="bg-gradient-to-br from-accent/10 to-secondary/10 rounded-2xl p-8 max-w-2xl mx-auto border border-accent/20">
            <h3 className="text-2xl font-bold text-text-primary mb-4">{t('customPlan.title')}</h3>
            <p className="text-text-secondary mb-6">{t('customPlan.description')}</p>
            <div className="flex justify-center">
              <a
                href={`mailto:${clientEnv.SALES_EMAIL}`}
                className="inline-flex items-center px-6 py-3 bg-accent hover:bg-accent-hover text-white font-medium rounded-lg transition-colors"
              >
                {t('customPlan.contactSales')}
              </a>
            </div>
          </div>
        </div>
      </div>

      {/* Plan Change Modal */}
      {selectedPlanId && (
        <PlanChangeModal
          isOpen={isModalOpen}
          onClose={handleModalClose}
          targetPriceId={selectedPlanId}
          currentPriceId={subscription?.price_id}
          onComplete={handleModalComplete}
        />
      )}

      {/* Post-auth checkout modal: opens automatically after sign-in redirect */}
      {postAuthCheckoutPriceId && (
        <CheckoutModal
          priceId={postAuthCheckoutPriceId}
          onClose={() => setPostAuthCheckoutPriceId(null)}
          onSuccess={() => {
            setPostAuthCheckoutPriceId(null);
            window.location.reload();
          }}
        />
      )}
    </main>
  );
}
