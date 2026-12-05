'use client';

import { Suspense } from 'react';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ForgotPasswordSetNewPasswordForm } from '@client/components/modal/auth/ForgotPasswordSetNewPasswordForm';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';

function ResetPasswordContent() {
  const [status, setStatus] = useState<'loading' | 'success' | 'error'>('loading');
  const [nativeToken, setNativeToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const t = useTranslations('auth.resetPassword');

  useEffect(() => {
    const handleReset = async () => {
      const token = new URLSearchParams(window.location.hash.slice(1)).get('token');
      if (token) {
        setNativeToken(token);
        setStatus('success');
        return;
      }

      setError(t('invalidCode'));
      setStatus('error');
    };

    handleReset();
  }, [t]);

  const handlePasswordSet = () => {
    router.push('/');
  };

  const setNativePassword = async (newPassword: string) => {
    const response = await fetch('/api/auth/reset-password', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: nativeToken, newPassword }),
    });
    if (!response.ok) throw new Error(t('invalidOrExpired'));
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-surface px-4">
      <div className="max-w-md w-full bg-surface rounded-xl shadow-lg p-8">
        <div className="text-center mb-8">
          <h1 className="text-2xl font-bold text-primary">{t('title')}</h1>
          <p className="text-muted-foreground mt-2">{t('subtitle')}</p>
        </div>

        {status === 'loading' && (
          <div className="flex flex-col items-center py-8">
            <Loader2 className="w-8 h-8 text-accent animate-spin mb-4" />
            <p className="text-muted-foreground">{t('verifying')}</p>
          </div>
        )}

        {status === 'error' && (
          <div className="bg-error/10 text-error p-4 rounded-lg text-center">
            <p>{error || t('invalidOrExpired')}</p>
            <button
              onClick={() => router.push('/')}
              className="mt-4 text-sm font-semibold hover:underline"
            >
              {t('returnToHome')}
            </button>
          </div>
        )}

        {status === 'success' && (
          <ForgotPasswordSetNewPasswordForm
            onClose={handlePasswordSet}
            onSetPassword={setNativePassword}
          />
        )}
      </div>
    </div>
  );
}

function LoadingFallback() {
  const t = useTranslations('auth');
  return (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <div className="text-center">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-accent mx-auto mb-4"></div>
        <p className="text-muted-foreground">{t('loading')}</p>
      </div>
    </div>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<LoadingFallback />}>
      <ResetPasswordContent />
    </Suspense>
  );
}
