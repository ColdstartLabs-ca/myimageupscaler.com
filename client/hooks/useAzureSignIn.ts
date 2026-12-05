import { startNativeOAuth } from '@client/utils/native-oauth';
import { useState } from 'react';
import { useModalStore } from '@client/store/modalStore';
import { useToastStore } from '@client/store/toastStore';

export const useAzureSignIn = (): { signIn: () => Promise<void>; loading: boolean } => {
  const { showToast } = useToastStore();
  const { openAuthModal } = useModalStore();
  const [loading, setLoading] = useState(false);

  const signIn = async (): Promise<void> => {
    setLoading(true);
    try {
      if (await startNativeOAuth('microsoft')) return;
      showToast({ message: 'Microsoft sign-in is unavailable. Try again later.', type: 'error' });
      openAuthModal('login');
    } catch (error) {
      console.error('Unexpected error during Azure sign-in:', error);
      showToast({
        message: error instanceof Error ? error.message : 'An unexpected error occurred.',
        type: 'error',
      });
    } finally {
      setLoading(false);
    }
  };

  return { signIn, loading };
};
