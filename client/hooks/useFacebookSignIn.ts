import { startNativeOAuth } from '@client/utils/native-oauth';
import { useState } from 'react';
import { useModalStore } from '@client/store/modalStore';
import { useToastStore } from '@client/store/toastStore';

export const useFacebookSignIn = (): { signIn: () => Promise<void>; loading: boolean } => {
  const { showToast } = useToastStore();
  const { openAuthModal } = useModalStore();
  const [loading, setLoading] = useState(false);

  const signIn = async (): Promise<void> => {
    setLoading(true);
    try {
      if (await startNativeOAuth('facebook')) return;
      showToast({ message: 'Facebook sign-in is unavailable. Try again later.', type: 'error' });
      openAuthModal('login');
    } catch (error) {
      console.error('Unexpected error during Facebook sign-in:', error);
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
