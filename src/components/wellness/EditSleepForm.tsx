'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { updateSleepRecord } from '@/actions/wellness';
import { formatActionFailure, getSafeUiErrorMessage } from '@/lib/errors/client-fetch';
import { getReturnLabel, sanitizeReturnPath } from '@/lib/navigation/safe-return';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { Breadcrumbs } from '@/components/ui/Breadcrumbs';
import type { SleepRecord } from '@/lib/db/schema';
import { StatusAlertBanner } from '@/components/ui/StateBanners';
import { checkBrowserOfflineNow, useOnlineStatus } from '@/components/pwa/PwaProvider';
import { OfflineFormNotice } from '@/components/pwa/OfflineFormNotice';

export default function EditSleepPage({
  record,
  returnTo,
}: {
  record: SleepRecord;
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
  const [duration, setDuration] = useState(record.durationHours);
  const [quality, setQuality] = useState(record.quality ?? 3);
  const [bedtime, setBedtime] = useState(record.bedtime ?? '23:00');
  const [wakeTime, setWakeTime] = useState(record.wakeTime ?? '06:30');
  const [notes, setNotes] = useState(record.notes ?? '');

  const initialSnapshot = useMemo(
    () =>
      JSON.stringify({
        date: record.date,
        duration: record.durationHours,
        quality: record.quality ?? 3,
        bedtime: record.bedtime ?? '23:00',
        wakeTime: record.wakeTime ?? '06:30',
        notes: record.notes ?? '',
      }),
    [record]
  );

  const isDirty =
    !saved &&
    JSON.stringify({ date, duration, quality, bedtime, wakeTime, notes }) !== initialSnapshot;
  const { markSavedAndBypass, guardedNavigate } = useUnsavedChangesGuard({
    isDirty,
    message: 'You have unsaved sleep record edits. Leaving now will discard them.',
  });

  const qualityLabels = ['', 'Very Poor', 'Poor', 'Fair', 'Good', 'Excellent'];

  async function handleSubmit() {
    if (inFlightRef.current) return;
    if (checkBrowserOfflineNow()) {
      setError('You are offline — sleep changes were NOT saved. Your inputs remain intact; reconnect before saving.');
      return;
    }
    if (!date) { setError('Date is required.'); return; }
    if (!Number.isFinite(duration) || duration < 0.25 || duration > 24) {
      setError('Duration must be between 0.25 and 24 hours.');
      return;
    }
    inFlightRef.current = true;
    setError('');
    setLoading(true);
    try {
      const res = await updateSleepRecord(record.id, {
        date,
        durationHours: duration,
        quality,
        bedtime,
        wakeTime,
        notes: notes || undefined,
        expectedUpdatedAt: record.updatedAt ?? undefined,
      });
      if (res.success) {
        markSavedAndBypass();
        setSaved(true);
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => { router.push(cancelHref); router.refresh(); }, 900);
      } else {
        setError(formatActionFailure(res, 'Failed to update sleep record.'));
      }
    } catch (err) {
      setError(getSafeUiErrorMessage(err, 'Unable to update sleep record. Your inputs are preserved.'));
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
              { label: 'Edit Sleep Record' },
            ]}
          />
          <h1 className="page-title">Edit Sleep Record</h1>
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
          <StatusAlertBanner tone="success" message="Sleep record changes saved." />
        </div>
      )}
      <div className="form-section">
        <div className="form-row">
          <div className="form-group">
            <label htmlFor="edit-sleep-date" className="form-label form-label-required">Date</label>
            <input id="edit-sleep-date" type="date" required aria-required="true" className="form-input" value={date} onChange={e => setDate(e.target.value)} />
          </div>
          <div className="form-group">
            <label htmlFor="edit-sleep-duration" className="form-label form-label-required">Duration (hours)</label>
            <input id="edit-sleep-duration" type="number" required aria-required="true" aria-describedby="edit-sleep-dur-hint" className="form-input" min="0.25" max="24" step="0.25" value={duration} onChange={e => setDuration(Number(e.target.value))} />
            <div id="edit-sleep-dur-hint" className="form-hint">Hours in 0.25h steps (0.25–24h)</div>
          </div>
        </div>
        <div className="form-group">
          <label htmlFor="edit-sleep-quality" className="form-label">Sleep Quality — {qualityLabels[quality]}</label>
          <div className="slider-input">
            <span className="text-xs text-tertiary">Poor</span>
            <input id="edit-sleep-quality" type="range" min="1" max="5" aria-valuetext={`${quality} out of 5 (${qualityLabels[quality]})`} value={quality} onChange={e => setQuality(Number(e.target.value))} />
            <span className="slider-value mono-num">{quality}/5</span>
            <span className="text-xs text-tertiary">Excellent</span>
          </div>
        </div>
        <div className="form-row">
          <div className="form-group">
            <label htmlFor="edit-sleep-bedtime" className="form-label">Bedtime</label>
            <input id="edit-sleep-bedtime" type="time" className="form-input" value={bedtime} onChange={e => setBedtime(e.target.value)} />
          </div>
          <div className="form-group">
            <label htmlFor="edit-sleep-waketime" className="form-label">Wake Time</label>
            <input id="edit-sleep-waketime" type="time" className="form-input" value={wakeTime} onChange={e => setWakeTime(e.target.value)} />
          </div>
        </div>
        <div className="form-group">
          <label htmlFor="edit-sleep-notes" className="form-label">Notes</label>
          <textarea id="edit-sleep-notes" className="form-input" value={notes} onChange={e => setNotes(e.target.value)} />
        </div>
      </div>
      <OfflineFormNotice isOnline={isOnline} itemLabel="sleep record changes" />
      <div className="form-actions">
        <button type="button" className="btn btn-ghost" onClick={() => guardedNavigate(cancelHref)}>Cancel</button>
        <button type="button" className="btn btn-primary btn-lg" onClick={handleSubmit} disabled={loading}>
          {loading ? 'Saving...' : 'Save Changes'}
        </button>
      </div>
    </div>
  );
}
