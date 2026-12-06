import type { ISubscription, IUserProfile } from '@/shared/types/stripe.types';
import { TIMEOUTS } from '@shared/config/timeouts.config';
import { clientEnv } from '@shared/config/env';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { handlePostAuthRedirect } from './auth/postAuthRedirect';
import { completeAccountSetup } from '@client/utils/account-setup';
import { fetchCurrentUser } from '@client/utils/current-user';
import { loadAnalytics } from '@client/utils/loadAnalytics';
import {
  hasNativeSessionHint,
  revokeBrowserNativeSession,
  setNativeSessionHint,
} from '@client/utils/native-session-bridge';

// Cache keys
const USER_CACHE_KEY = `${clientEnv.CACHE_USER_KEY_PREFIX}_user_cache`;
const CACHE_VERSION = 1;
const CACHE_MAX_AGE = TIMEOUTS.CACHE_MEDIUM_TTL; // 5 minutes

interface IUserCache {
  version: number;
  timestamp: number;
  user: IUserData | null;
}

interface IUserData {
  id: string;
  email: string;
  name?: string;
  provider: string;
  native?: boolean;
  canChangePassword?: boolean;
  role: 'user' | 'admin';
  profile: IUserProfile | null;
  subscription: ISubscription | null;
}

export interface IUserState {
  // State
  user: IUserData | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
  lastFetched: number | null;

  // Actions
  initialize: () => Promise<void>;
  fetchUserData: (userId: string) => Promise<void>;
  invalidate: () => void;
  reset: () => void;
  updateCreditsFromProcessing: (creditsRemaining: number) => void;

  // Auth operations (native session)
  signInWithEmail: (email: string, password: string) => Promise<void>;
  signUpWithEmail: (
    email: string,
    password: string
  ) => Promise<{ emailConfirmationRequired: boolean }>;
  signOut: () => Promise<void>;

  // Password operations
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
}

interface IUserSession {
  userId: string;
}

let activeSession: IUserSession | null = null;
let activeFetch: { session: IUserSession; promise: Promise<void> } | null = null;
let authGeneration = 0;

async function fetchWithTimeout() {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('User data request timed out after 5s'));
    }, 5000);
  });
  try {
    return await Promise.race([fetchCurrentUser(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function restoreNativeSession(afterSignIn = false): Promise<void> {
  if (
    typeof window === 'undefined' ||
    (!afterSignIn &&
      !window.location.pathname.split('/').includes('dashboard') &&
      !useUserStore.getState().user?.native &&
      !hasNativeSessionHint())
  )
    return;

  const generation = authGeneration;
  useUserStore.setState({ isLoading: true });
  try {
    const data = await fetchWithTimeout();
    if (authGeneration !== generation || (activeSession && !afterSignIn)) return;
    if (!data.email) throw new Error('Verified session email is unavailable');
    activeSession = { userId: data.userId };
    const user: IUserData = {
      id: data.userId,
      email: data.email,
      provider: 'email',
      native: true,
      canChangePassword: data.canChangePassword === true,
      role: data.profile?.role ?? 'user',
      profile: data.profile,
      subscription: data.subscription,
    };
    useUserStore.setState({
      user,
      isAuthenticated: true,
      isLoading: false,
      lastFetched: Date.now(),
    });
    saveUserCache(user);
    setNativeSessionHint(true);
  } catch (error) {
    if ((error as { status?: number }).status === 401) setNativeSessionHint(false);
    if (afterSignIn) throw new Error('Could not verify the new session');
    if (authGeneration === generation && !activeSession) useUserStore.getState().reset();
  }
}

export async function completeNativeSignIn(): Promise<void> {
  await completeAccountSetup();
  await restoreNativeSession(true);
}

export const useUserStore = create<IUserState>((set, get) => ({
  // Initial state
  user: null,
  isAuthenticated: false,
  isLoading: true,
  error: null,
  lastFetched: null,

  initialize: async () => {
    // Load cache first for instant UI
    const cached = loadUserCache();
    if (cached) {
      set({
        user: cached,
        isAuthenticated: true,
        isLoading: false,
      });
    } else {
      // No cache = likely unauthenticated, show UI immediately
      set({ isLoading: false });
    }

    await restoreNativeSession();
  },

  fetchUserData: async (userId: string) => {
    const session = activeSession;
    if (!session || session.userId !== userId || get().user?.id !== userId) return;
    if (activeFetch?.session === session) return activeFetch.promise;

    const isCurrent = () => activeSession === session && get().user?.id === userId;
    const promise = (async () => {
      const maxRetries = 2;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        if (attempt > 0) await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
        if (!isCurrent()) return;

        try {
          const data = await fetchWithTimeout();
          const currentUser = get().user;
          if (!isCurrent() || !currentUser || data.userId !== userId) return;

          const updatedUser: IUserData = {
            ...currentUser,
            profile: data.profile,
            subscription: data.subscription,
            role: data.profile?.role ?? 'user',
          };
          set({ user: updatedUser, lastFetched: Date.now(), error: null });
          saveUserCache(updatedUser);

          void loadAnalytics()
            .then(analytics => {
              if (isCurrent()) {
                return analytics.identify({
                  userId,
                  email: updatedUser.email || undefined,
                  subscriptionTier: data.profile?.subscription_tier ?? undefined,
                });
              }
            })
            .catch(() => {});
          return;
        } catch (err) {
          if (!isCurrent()) return;
          if (attempt === maxRetries) {
            const error = err instanceof Error ? err : new Error('Unknown error');
            console.error('Failed to fetch user data after retries:', error);
            set({ error: error.message });
          }
        }
      }
    })();

    activeFetch = { session, promise };
    try {
      await promise;
    } finally {
      if (activeFetch?.promise === promise) activeFetch = null;
    }
  },

  invalidate: () => {
    set({ lastFetched: null });
    const userId = get().user?.id;
    if (userId) {
      get().fetchUserData(userId);
    }
  },

  reset: () => {
    authGeneration++;
    activeSession = null;
    activeFetch = null;
    set({
      user: null,
      isAuthenticated: false,
      isLoading: false,
      error: null,
      lastFetched: null,
    });
    clearUserCache();
  },

  updateCreditsFromProcessing: (creditsRemaining: number) => {
    const currentUser = get().user;
    if (!currentUser?.profile) return;

    const currentTotal =
      (currentUser.profile.subscription_credits_balance ?? 0) +
      (currentUser.profile.purchased_credits_balance ?? 0);
    const creditsDelta = creditsRemaining - currentTotal;

    // If credits decreased, deduct from subscription first (FIFO), then purchased
    // If credits increased (refund), add back proportionally
    let newSubscriptionBalance = currentUser.profile.subscription_credits_balance ?? 0;
    let newPurchasedBalance = currentUser.profile.purchased_credits_balance ?? 0;

    if (creditsDelta < 0) {
      // Credits were consumed
      const consumed = Math.abs(creditsDelta);
      const fromSubscription = Math.min(newSubscriptionBalance, consumed);
      const fromPurchased = consumed - fromSubscription;
      newSubscriptionBalance -= fromSubscription;
      newPurchasedBalance -= fromPurchased;
    } else if (creditsDelta > 0) {
      // Credits were refunded - add to purchased balance
      newPurchasedBalance += creditsDelta;
    }

    const updatedUser: IUserData = {
      ...currentUser,
      profile: {
        ...currentUser.profile,
        subscription_credits_balance: newSubscriptionBalance,
        purchased_credits_balance: newPurchasedBalance,
      },
    };

    set({ user: updatedUser });
    saveUserCache(updatedUser);
  },

  signInWithEmail: async (email, password) => {
    const response = await fetch('/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-miu-recovery-sign-in': '1' },
      body: JSON.stringify({ email, password }),
    });
    if (response.ok) {
      await completeNativeSignIn();
      await handlePostAuthRedirect();
      return;
    }
    if (response.status === 403) throw new Error('Check your email to confirm your account');
    if (response.status === 401) throw new Error('Invalid email or password');
    throw new Error('Sign in failed');
  },

  signUpWithEmail: async (email, password) => {
    const response = await fetch('/api/auth/sign-up/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: email.split('@')[0], email, password }),
    });
    if (!response.ok) throw new Error('Account registration failed');
    return { emailConfirmationRequired: true };
  },

  signOut: async () => {
    const response = await revokeBrowserNativeSession();
    if (!response.ok) throw new Error('Failed to sign out');
    get().reset();
    window.location.href = '/';
  },

  changePassword: async (currentPassword, newPassword) => {
    const currentUser = get().user;
    if (!currentUser?.email) {
      throw new Error('No authenticated user found');
    }

    const previous = activeSession;
    const response = await fetch('/api/auth/password/change', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    if (!response.ok) throw new Error('Password change failed');
    if (activeSession === previous) await restoreNativeSession(true);
  },

  resetPassword: async email => {
    const response = await fetch('/api/auth/request-password-reset', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    if (!response.ok) throw new Error('Password reset request failed');
  },
}));

// Cache helpers
function loadUserCache(): IUserData | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(USER_CACHE_KEY);
    if (!raw) return null;
    const cache: IUserCache = JSON.parse(raw);
    if (cache.version !== CACHE_VERSION) return null;
    if (Date.now() - cache.timestamp > CACHE_MAX_AGE) return null;
    return cache.user;
  } catch {
    return null;
  }
}

function saveUserCache(user: IUserData): void {
  if (typeof window === 'undefined') return;
  try {
    const cache: IUserCache = { version: CACHE_VERSION, timestamp: Date.now(), user };
    localStorage.setItem(USER_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Fail silently
  }
}

function clearUserCache(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(USER_CACHE_KEY);
  } catch {
    // Fail silently
  }
}

// Only run client-side initialization
if (typeof window !== 'undefined') {
  useUserStore.getState().initialize();
}

// Convenience hooks - use useShallow for object selectors to prevent infinite loops
export const useCredits = (): {
  total: number;
  subscription: number;
  purchased: number;
} =>
  useUserStore(
    useShallow(state => ({
      total:
        (state.user?.profile?.subscription_credits_balance ?? 0) +
        (state.user?.profile?.purchased_credits_balance ?? 0),
      subscription: state.user?.profile?.subscription_credits_balance ?? 0,
      purchased: state.user?.profile?.purchased_credits_balance ?? 0,
    }))
  );

export const useIsAdmin = (): boolean => useUserStore(state => state.user?.role === 'admin');

export const useSubscription = (): ISubscription | null =>
  useUserStore(state => state.user?.subscription ?? null);

export const useProfile = (): IUserProfile | null =>
  useUserStore(state => state.user?.profile ?? null);

// Combined selector for components that need multiple values
export const useUserData = (): {
  totalCredits: number;
  profile: IUserProfile | null;
  subscription: ISubscription | null;
  isAuthenticated: boolean;
  isFreeUser: boolean;
} =>
  useUserStore(
    useShallow(state => {
      const profile = state.user?.profile ?? null;
      const subscription = state.user?.subscription ?? null;
      const subscriptionTier = profile?.subscription_tier?.toLowerCase() ?? null;
      const hasPaidTier = !!subscriptionTier && subscriptionTier !== 'free';
      const hasSubscription =
        hasPaidTier ||
        !!subscription?.price_id ||
        (!!profile?.subscription_status &&
          profile.subscription_status !== 'canceled' &&
          profile.subscription_status !== 'unpaid');
      const hasPurchasedCredits = (profile?.purchased_credits_balance ?? 0) > 0;

      return {
        totalCredits:
          (profile?.subscription_credits_balance ?? 0) + (profile?.purchased_credits_balance ?? 0),
        profile,
        subscription,
        isAuthenticated: state.isAuthenticated,
        isFreeUser: !hasSubscription && !hasPurchasedCredits,
      };
    })
  );
