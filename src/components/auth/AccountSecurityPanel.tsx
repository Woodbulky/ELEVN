'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState, type FormEvent } from 'react';
import { safeFetchJson } from '@/lib/errors/client-fetch';
import { ShieldIcon } from '@/components/ui/Icons';
import { StatusAlertBanner } from '@/components/ui/StateBanners';
import { checkBrowserOfflineNow, notifyServiceWorkerLogout, useOnlineStatus } from '@/components/pwa/PwaProvider';
import { OfflineFormNotice } from '@/components/pwa/OfflineFormNotice';

export function AccountSecurityPanel({
  userEmail,
  userName,
}: {
  userEmail: string;
  userName: string;
}) {
  const router = useRouter();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const inFlightRef = useRef(false);
  const isOnline = useOnlineStatus();

  async function handlePasswordUpdate(e: FormEvent) {
    e.preventDefault();
    if (inFlightRef.current) return;
    if (checkBrowserOfflineNow()) {
      setError('You are offline — password change was NOT submitted. Reconnect and try again.');
      return;
    }
    setError('');
    setSuccess('');

    if (newPassword !== confirmNewPassword) {
      setError('New passwords do not match.');
      return;
    }

    inFlightRef.current = true;
    setLoading(true);
    try {
      const res = await safeFetchJson<{ message?: string }>(
        '/api/auth/password',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ currentPassword, newPassword }),
        },
        { timeoutMs: 15_000 }
      );
      if (!res.ok) {
        setError(res.error || 'Failed to update password.');
      } else {
        setSuccess(res.data?.message || 'Password updated cleanly.');
        setCurrentPassword('');
        setNewPassword('');
        setConfirmNewPassword('');
      }
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }

  async function handleSignOut() {
    if (signingOut || inFlightRef.current) return;
    setSigningOut(true);
    setError('');
    try {
      const res = await safeFetchJson('/api/auth/logout', { method: 'POST' }, { timeoutMs: 10_000 });
      if (!res.ok) {
        setError(res.error || 'Unable to sign out right now. Please try again.');
        return;
      }
      notifyServiceWorkerLogout();
      router.push('/login');
      router.refresh();
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <section className="form-section" aria-labelledby="sec-heading" style={{ marginTop: 'var(--space-6)' }}>
      <h2 id="sec-heading" className="form-section-title" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)' }}>
          <ShieldIcon size={16} />
          <span>Account &amp; Session Security</span>
        </span>
        <button type="button" disabled={signingOut || loading} onClick={handleSignOut} className="btn btn-secondary btn-sm">
          {signingOut ? 'Signing out...' : 'Sign out'}
        </button>
      </h2>
      <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginBottom: 'var(--space-4)' }}>
        Signed in as <strong>{userName}</strong> ({userEmail}). Changing your password revokes all other active sessions.
      </div>

      {error && (
        <div style={{ marginBottom: 'var(--space-3)' }}>
          <StatusAlertBanner tone="danger" message={error} />
        </div>
      )}
      {success && (
        <div style={{ marginBottom: 'var(--space-3)' }}>
          <StatusAlertBanner tone="success" message={success} />
        </div>
      )}

      <OfflineFormNotice isOnline={isOnline} itemLabel="account security change" />

      <form onSubmit={handlePasswordUpdate} className="form-row">
        <div className="form-group">
          <label className="form-label form-label-required" htmlFor="sec-cur-pass">
            Current password
          </label>
          <input
            id="sec-cur-pass"
            type="password"
            required
            aria-required="true"
            autoComplete="current-password"
            className="form-input"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
          />
        </div>
        <div className="form-group">
          <label className="form-label form-label-required" htmlFor="sec-new-pass">
            New password
          </label>
          <input
            id="sec-new-pass"
            type="password"
            required
            aria-required="true"
            autoComplete="new-password"
            minLength={8}
            className="form-input"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
          />
        </div>
        <div className="form-group">
          <label className="form-label form-label-required" htmlFor="sec-confirm-pass">
            Confirm new password
          </label>
          <input
            id="sec-confirm-pass"
            type="password"
            required
            aria-required="true"
            autoComplete="new-password"
            minLength={8}
            className="form-input"
            value={confirmNewPassword}
            onChange={(e) => setConfirmNewPassword(e.target.value)}
          />
        </div>
        <div style={{ display: 'flex', alignItems: 'flex-end' }}>
          <button type="submit" disabled={loading} className="btn btn-primary">
            {loading ? 'Updating...' : 'Update Password'}
          </button>
        </div>
      </form>
    </section>
  );
}
