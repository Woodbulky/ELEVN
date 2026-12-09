'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { updateRecoveryRecord } from '@/actions/wellness';
import { formatActionFailure, getSafeUiErrorMessage } from '@/lib/errors/client-fetch';
import { getReturnLabel, sanitizeReturnPath } from '@/lib/navigation/safe-return';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { Breadcrumbs } from '@/components/ui/Breadcrumbs';
import type { RecoveryRecord } from '@/lib/db/schema';
import { StatusAlertBanner } from '@/components/ui/StateBanners';
import { checkBrowserOfflineNow, useOnlineStatus } from '@/components/pwa/PwaProvider';
import { OfflineFormNotice } from '@/components/pwa/OfflineFormNotice';

export default function EditRecoveryForm({
  record,
  returnTo,
}: {
  record: RecoveryRecord;
  returnTo?: string;
}) {
  const router = useRouter();
  const cancelHref = sanitizeReturnPath(returnTo, '/wellness');
  const returnLabel = getReturnLabel(cancelHref, 'Wellness');

  const [loading, setLoading] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const inFlightRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isOnline = useOnlineStatus();

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);
  const [date, setDate] = useState(record.date);
  const [energy, setEnergy] = useState<number>(record.energy ?? 5);
  const [fatigue, setFatigue] = useState<number>(record.fatigue ?? 5);
  const [soreness, setSoreness] = useState<number>(record.soreness ?? 5);
  const [stress, setStress] = useState<number>(record.stress ?? 5);
  const [notes, setNotes] = useState(record.notes ?? '');

  const initialSnapshot = useMemo(
    () =>
      JSON.stringify({
        date: record.date,
        energy: record.energy ?? 5,
        fatigue: record.fatigue ?? 5,
        soreness: record.soreness ?? 5,
        stress: record.stress ?? 5,
        notes: record.notes ?? '',
      }),
    [record]
  );

  const isDirty =
    !saved &&
    JSON.stringify({ date, energy, fatigue, soreness, stress, notes }) !== initialSnapshot;
  const { markSavedAndBypass, guardedNavigate } = useUnsavedChangesGuard({
    isDirty,
    message: 'You have unsaved recovery record edits. Leaving now will discard them.',
  });

  const recoveryScore = ((energy * 10) + ((10 - fatigue) * 10) + ((10 - soreness) * 10) + ((10 - stress) * 10)) / 4;

  async function handleSubmit() {
    if (inFlightRef.current) return;
    if (checkBrowserOfflineNow()) {
      setError('You are offline — recovery changes were NOT saved. Your inputs remain intact; reconnect before saving.');
      return;
    }
    if (!date) { setError('Date is required.'); return; }
    inFlightRef.current = true;
    setError('');
    setLoading(true);
    try {
      const res = await updateRecoveryRecord(record.id, {
        date,
        energy,
        fatigue,
        soreness,
        stress,
        notes: notes || undefined,
        expectedUpdatedAt: record.updatedAt ?? undefined,
      });
      if (res.success) {
        markSavedAndBypass();
        setSaved(true);
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => { router.push(cancelHref); router.refresh(); }, 900);
      } else {
        setError(formatActionFailure(res, 'Failed to update recovery record.'));
      }
    } catch (err) {
      setError(getSafeUiErrorMessage(err, 'Unable to update recovery record. Your inputs are preserved.'));
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }

  return (
    <div className="animate-fade-in">
      <div className="page-header">
        <div>
          <Breadcrumbs
            items={[
              { label: returnLabel, href: cancelHref },
              { label: 'Edit Recovery Record' },
            ]}
          />
          <h1 className="page-title">Edit Recovery Record</h1>
          <p className="page-subtitle mono-num">{record.date}</p>
        </div>
      </div>
      {error && (
        <div style={{ marginBottom: 'var(--space-5)' }}>
          <StatusAlertBanner
            tone="danger"
            message={error}
            action={
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void handleSubmit()} disabled={loading}>
                Retry
              </button>
            }
          />
        </div>
      )}
      {saved && (
        <div style={{ marginBottom: 'var(--space-5)' }}>
          <StatusAlertBanner tone="success" message="Recovery record changes saved." />
        </div>
      )}
      <div className="card-glass" style={{ padding: 'var(--space-5)', marginBottom: 'var(--space-6)', textAlign: 'center' }}>
        <div className="metric-label">Recovery Score</div>
        <div className="metric-value mono-num">{recoveryScore.toFixed(0)}%</div>
      </div>
      <div className="form-section">
        <div className="form-group">
          <label htmlFor="edit-rec-date" className="form-label form-label-required">Date</label>
          <input id="edit-rec-date" type="date" required aria-required="true" className="form-input" value={date} onChange={e => setDate(e.target.value)} />
        </div>
        {([
          { id: 'edit-rec-energy', label: 'Energy (1=Low, 10=High)', value: energy, setter: setEnergy },
          { id: 'edit-rec-fatigue', label: 'Fatigue (1=None, 10=Extreme)', value: fatigue, setter: setFatigue },
          { id: 'edit-rec-soreness', label: 'Soreness (1=None, 10=Extreme)', value: soreness, setter: setSoreness },
          { id: 'edit-rec-stress', label: 'Stress (1=None, 10=Extreme)', value: stress, setter: setStress },
        ] as Array<{ id: string; label: string; value: number; setter: (v: number) => void }>).map(item => (
          <div className="form-group" key={item.id}>
            <label htmlFor={item.id} className="form-label">{item.label}</label>
            <div className="slider-input">
              <span className="text-xs text-tertiary">Low</span>
              <input id={item.id} type="range" min="1" max="10" aria-valuetext={`${item.value} out of 10`} value={item.value} onChange={e => item.setter(Number(e.target.value))} />
              <span className="slider-value mono-num">{item.value}</span>
              <span className="text-xs text-tertiary">High</span>
            </div>
          </div>
        ))}
        <div className="form-group">
          <label htmlFor="edit-rec-notes" className="form-label">Notes</label>
          <textarea id="edit-rec-notes" className="form-input" value={notes} onChange={e => setNotes(e.target.value)} />
        </div>
      </div>
      <OfflineFormNotice isOnline={isOnline} itemLabel="recovery record changes" />
      <div className="form-actions">
        <button type="button" className="btn btn-ghost" onClick={() => guardedNavigate(cancelHref)}>Cancel</button>
        <button type="button" className="btn btn-primary btn-lg" onClick={handleSubmit} disabled={loading}>
          {loading ? 'Saving...' : 'Save Changes'}
        </button>
      </div>
    </div>
  );
}
