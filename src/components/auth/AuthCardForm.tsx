'use client';

import { Pavilion } from '@/components/fieldbook/Pavilion';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { safeFetchJson } from '@/lib/errors/client-fetch';
import { checkBrowserOfflineNow, useOnlineStatus } from '@/components/pwa/PwaProvider';
import { OfflineFormNotice } from '@/components/pwa/OfflineFormNotice';

type AuthMode = 'login' | 'register' | 'recover';

function sanitizeNextPath(raw?: string): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) {
    return '/';
  }
  return raw;
}

export function AuthCardForm({
  mode,
  nextPath,
  initialToken,
}: {
  mode: AuthMode;
  nextPath?: string;
  initialToken?: string;
}) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [recoverStep, setRecoverStep] = useState<'request' | 'reset'>(
    initialToken ? 'reset' : 'request'
  );
  const [resetToken, setResetToken] = useState(initialToken ?? '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const inFlightRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isOnline = useOnlineStatus();

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (inFlightRef.current) return;
    setError('');
    setNotice('');

    if (checkBrowserOfflineNow()) {
      setError('You are offline — unable to reach ELEVN authentication service. Reconnect and try again.');
      return;
    }

    if (mode === 'register' && password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (mode === 'recover' && recoverStep === 'reset' && password !== confirmPassword) {
      setError('New passwords do not match.');
      return;
    }

    inFlightRef.current = true;
    setLoading(true);
    try {
      let endpoint = '/api/auth/login';
      let payload: Record<string, unknown> = { email, password };

      if (mode === 'register') {
        endpoint = '/api/auth/register';
        payload = { name, email, password };
      } else if (mode === 'recover') {
        endpoint = '/api/auth/recover';
        payload =
          recoverStep === 'request'
            ? { action: 'request', email }
            : { action: 'reset', token: resetToken, newPassword: password };
      }

      const res = await safeFetchJson<{
        message?: string;
        onboardingStatus?: 'not_started' | 'in_progress' | 'completed';
      }>(
        endpoint,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        },
        { timeoutMs: 15_000 }
      );

      if (!res.ok) {
        setError(res.error || 'Authentication request failed.');
        return;
      }

      if (mode === 'recover') {
        setNotice(res.data?.message || 'Done.');
        if (recoverStep === 'request') {
          setRecoverStep('reset');
        } else {
          if (timerRef.current) clearTimeout(timerRef.current);
          timerRef.current = setTimeout(() => {
            router.push('/login');
            router.refresh();
          }, 1200);
        }
        return;
      }

      const fallbackTarget = sanitizeNextPath(nextPath);
      const needsOnboarding = res.data?.onboardingStatus && res.data.onboardingStatus !== 'completed';
      const target =
        mode === 'register'
          ? needsOnboarding
            ? '/onboarding'
            : fallbackTarget
          : needsOnboarding && (!nextPath || fallbackTarget === '/')
            ? '/onboarding'
            : fallbackTarget;
      router.push(target);
      router.refresh();
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }

  return (
    <div
      style={{
        minHeight: '100dvh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 'var(--space-4)',
      }}
    >
      <div className="auth-spread">
        <div className="auth-cover"><div className="cover-kicker">ELEVN / Athlete journal</div><div className="auth-title">The fieldbook</div><Pavilion /></div>
      <div
        className="card"
        style={{
          width: '100%',
          maxWidth: '440px',
          padding: 'clamp(20px, 4vw, 32px)',
          display: 'flex',
          flexDirection: 'column',
          gap: 'var(--space-5)',
        }}
      >
        <div>
          <div className="sidebar-logo" style={{ fontSize: 'var(--text-xl)' }}>
            ELEVN
          </div>
          <h1 className="page-title" style={{ marginTop: 'var(--space-2)' }}>
            {mode === 'login'
              ? 'Sign in'
              : mode === 'register'
                ? 'Create athlete account'
                : 'Recover account'}
          </h1>
          <p className="page-subtitle" style={{ marginBottom: 0 }}>
            {mode === 'login'
              ? 'Access your personal cricket performance records and intelligence.'
              : mode === 'register'
                ? 'Each account receives an isolated personal REAL athlete workspace plus isolated Demo Sandbox access.'
                : recoverStep === 'request'
                  ? 'Record a single-use 15-minute recovery request. When outbound email is unconfigured, recovery tokens require operator/CLI issuance.'
                  : 'Enter your single-use recovery token and choose a new password.'}
          </p>
        </div>

        {error && (
          <div
            id="auth-form-error"
            role="alert"
            aria-live="assertive"
            style={{
              padding: 'var(--space-3)',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--color-danger)',
              background: 'var(--color-danger-soft)',
              color: 'var(--color-danger)',
              fontSize: 'var(--text-sm)',
              fontWeight: 600,
            }}
          >
            {error}
          </div>
        )}

        {notice && (
          <div
            role="status"
            aria-live="polite"
            style={{
              padding: 'var(--space-3)',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--color-success)',
              background: 'var(--color-success-soft)',
              color: 'var(--color-success)',
              fontSize: 'var(--text-sm)',
              fontWeight: 600,
            }}
          >
            {notice}
          </div>
        )}

        <form
          onSubmit={handleSubmit}
          style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}
        >
          <OfflineFormNotice isOnline={isOnline} itemLabel="authentication request" />
          {mode === 'register' && (
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label form-label-required" htmlFor="auth-name">
                Full name
              </label>
              <input
                id="auth-name"
                type="text"
                required
                aria-required="true"
                aria-invalid={Boolean(error) || undefined}
                aria-describedby={error ? 'auth-form-error' : undefined}
                className="form-input"
                autoComplete="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Aditya Korde"
              />
            </div>
          )}

          {(mode !== 'recover' || recoverStep === 'request') && (
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label form-label-required" htmlFor="auth-email">
                Email
              </label>
              <input
                id="auth-email"
                type="email"
                required
                aria-required="true"
                aria-invalid={Boolean(error) || undefined}
                aria-describedby={error ? 'auth-form-error' : undefined}
                className="form-input"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
              />
            </div>
          )}

          {mode === 'recover' && recoverStep === 'reset' && (
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label form-label-required" htmlFor="auth-token">
                Recovery token
              </label>
              <input
                id="auth-token"
                type="text"
                required
                className="form-input"
                value={resetToken}
                onChange={(e) => setResetToken(e.target.value)}
                placeholder="Enter single-use 15-minute recovery token"
              />
            </div>
          )}

          {(mode !== 'recover' || recoverStep === 'reset') && (
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label form-label-required" htmlFor="auth-password">
                {mode === 'recover' ? 'New password' : 'Password'}
              </label>
              <input
                id="auth-password"
                type="password"
                required
                aria-required="true"
                minLength={8}
                aria-invalid={Boolean(error) || undefined}
                aria-describedby={error ? 'auth-password-hint auth-form-error' : 'auth-password-hint'}
                className="form-input"
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 8 chars, letter + number"
              />
              <div id="auth-password-hint" className="form-hint">
                Minimum 8 characters including a letter and a number.
              </div>
            </div>
          )}

          {(mode === 'register' || (mode === 'recover' && recoverStep === 'reset')) && (
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label form-label-required" htmlFor="auth-confirm-password">
                Confirm password
              </label>
              <input
                id="auth-confirm-password"
                type="password"
                required
                aria-required="true"
                minLength={8}
                aria-invalid={Boolean(error) || undefined}
                aria-describedby={error ? 'auth-form-error' : undefined}
                className="form-input"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
              />
            </div>
          )}

          <button type="submit" disabled={loading} className="btn btn-primary" style={{ width: '100%' }}>
            {loading
              ? 'Processing...'
              : mode === 'login'
                ? 'Sign in'
                : mode === 'register'
                  ? 'Create account'
                  : recoverStep === 'request'
                    ? 'Request recovery token'
                    : 'Reset password'}
          </button>
        </form>

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 'var(--space-2)',
            fontSize: 'var(--text-xs)',
            color: 'var(--text-secondary)',
            borderTop: '1px solid var(--border-subtle)',
            paddingTop: 'var(--space-3)',
          }}
        >
          {mode === 'login' && (
            <>
              <Link href="/register">Create account</Link>
              <Link href="/recover">Forgot password?</Link>
            </>
          )}
          {mode === 'register' && (
            <>
              <Link href="/login">Already have an account? Sign in</Link>
              <Link href="/recover">Recover password</Link>
            </>
          )}
          {mode === 'recover' && (
            <>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ padding: '4px 10px', fontSize: 'var(--text-xs)' }}
                onClick={() => {
                  setError('');
                  setNotice('');
                  setRecoverStep(recoverStep === 'request' ? 'reset' : 'request');
                }}
              >
                {recoverStep === 'request' ? 'Already have a token?' : 'Request new token'}
              </button>
              <Link href="/login">Back to sign in</Link>
            </>
          )}
        </div>
      </div>
      </div>
    </div>
  );
}
