import { startNativeOAuth } from '@client/utils/native-oauth';
import { useState, useCallback } from 'react';
import { useToastStore } from '@client/store/toastStore';
import { setAuthIntent } from '@client/utils/authRedirectManager';

export const useGoogleSignIn = (): {
  signIn: (returnTo?: string) => Promise<void>;
  loading: boolean;
} => {
  const { showToast } = useToastStore();
  const [loading, setLoading] = useState(false);

  const signIn = useCallback(
    async (returnTo?: string): Promise<void> => {
      setLoading(true);

      try {
        // Store return URL for after auth
        if (returnTo) {
          setAuthIntent({ action: 'oauth_complete', returnTo });
        }

        if (await startNativeOAuth('google', returnTo)) return;
        showToast({ message: 'Google sign-in is unavailable. Try again later.', type: 'error' });
        setLoading(false);
        // Note: Don't setLoading(false) on success - page will redirect
      } catch (err) {
        console.error('Error during Google sign-in:', err);
        showToast({
          message: err instanceof Error ? err.message : 'An unexpected error occurred',
          type: 'error',
        });
        setLoading(false);
      }
    },
    [showToast]
  );

  return { signIn, loading };
};
