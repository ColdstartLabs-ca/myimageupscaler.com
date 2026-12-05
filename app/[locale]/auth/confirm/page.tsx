'use client';

import { useEffect, useRef, useState, Suspense } from 'react';
import { useRouter } from 'next/navigation';
import { setAuthIntent } from '@client/utils/authRedirectManager';
import { useTranslations } from 'next-intl';

function AuthConfirmContent() {
  const [status, setStatus] = useState<
    'loading' | 'success' | 'verified_please_login' | 'setup_error'
  >('loading');
  const nativeConfirmation = useRef(false);
  const [isEmailChange, setIsEmailChange] = useState(false);
  const [message, setMessage] = useState('Confirming your email...');
  const router = useRouter();
  const t = useTranslations('auth.confirm');
  const changeEmail = useTranslations('auth.emailChange');

  useEffect(() => {
    if (nativeConfirmation.current) return;
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const approval = fragment.get('change-email');
    if (approval) {
      nativeConfirmation.current = true;
      setIsEmailChange(true);
      void (async () => {
        try {
          const response = await fetch('/api/auth/email/confirm-change', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ token: approval }),
          });
          if (!response.ok) throw new Error('Email change approval failed');
          const { stage } = await response.json();
          const awaitingNew = stage === 'new';
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
          setStatus(awaitingNew ? 'success' : 'verified_please_login');
          setMessage(changeEmail(awaitingNew ? 'checkNew' : 'updated'));
        } catch {
          setStatus('setup_error');
          setMessage(changeEmail('error'));
        }
      })();
      return;
    }
    const token = fragment.get('native');
    if (token) {
      nativeConfirmation.current = true;
      void (async () => {
        try {
          const response = await fetch('/api/auth/verify-email', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ token }),
          });
          if (!response.ok) throw new Error('Verification failed');
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
          setStatus('verified_please_login');
          setMessage(t('verifiedPleaseLogin'));
        } catch {
          setStatus('setup_error');
          setMessage(t('pleaseLogin'));
        }
      })();
      return;
    }

    // No native token in the link: ask the customer to sign in.
    setStatus('verified_please_login');
    setMessage(t('pleaseLogin'));
  }, [t, changeEmail]);

  const handleLoginClick = () => {
    if (isEmailChange) {
      router.push('/dashboard/settings');
      return;
    }
    if (nativeConfirmation.current) {
      router.push('/?login=1&next=/dashboard');
      return;
    }

    setAuthIntent({
      action: 'email_confirm_return',
      returnTo: window.location.pathname + window.location.search,
    });
    router.push('/?login=true');
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <div className="max-w-md w-full mx-4">
        <div className="bg-card rounded-2xl shadow-xl p-8 text-center">
          {/* Icon based on status */}
          <div
            className={`w-16 h-16 mx-auto mb-6 rounded-full flex items-center justify-center ${
              status === 'setup_error'
                ? 'bg-destructive'
                : status === 'success'
                  ? 'bg-gradient-to-r from-success to-success/80'
                  : status === 'verified_please_login'
                    ? 'bg-gradient-to-r from-success to-success/80'
                    : 'bg-accent glow-blue'
            }`}
          >
            {status === 'setup_error' ? (
              <svg
                className="w-8 h-8 text-white"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            ) : status === 'success' || status === 'verified_please_login' ? (
              <svg
                className="w-8 h-8 text-white"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M5 13l4 4L19 7"
                />
              </svg>
            ) : (
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-white"></div>
            )}
          </div>

          <h1 className="text-2xl font-bold text-foreground mb-2">
            {isEmailChange
              ? changeEmail('title')
              : status === 'setup_error'
                ? 'Account Setup Error'
                : status === 'success'
                  ? t('emailConfirmedTitle')
                  : status === 'verified_please_login'
                    ? t('emailConfirmedTitle')
                    : t('confirmingEmailTitle')}
          </h1>

          <p className="text-muted-foreground mb-6">{message}</p>

          {status === 'loading' && (
            <div className="space-y-2">
              <div className="w-full bg-muted rounded-full h-2">
                <div className="bg-accent h-2 rounded-full animate-pulse glow-blue"></div>
              </div>
            </div>
          )}

          {(status === 'verified_please_login' || status === 'setup_error') && (
            <div className="space-y-3 mt-4">
              <button
                onClick={handleLoginClick}
                className="w-full px-4 py-2 bg-accent hover:bg-accent-hover text-white rounded-lg transition-all duration-200 shadow-lg shadow-accent/25 hover:shadow-xl hover:shadow-accent/30 active:scale-[0.98] glow-blue"
              >
                {isEmailChange ? changeEmail('settings') : 'Log In Now'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function AuthConfirmPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-background">
          <div className="text-center">
            <div className="animate-spin rounded-full h-12 w-12 border-b-4 border-accent mx-auto mb-4 glow-blue"></div>
            <p className="text-muted-foreground">Loading...</p>
          </div>
        </div>
      }
    >
      <AuthConfirmContent />
    </Suspense>
  );
}
