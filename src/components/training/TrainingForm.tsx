'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createTrainingSession, updateTrainingSession } from '@/actions/training';
import { formatActionFailure, getSafeUiErrorMessage } from '@/lib/errors/client-fetch';
import { getReturnLabel, sanitizeReturnPath } from '@/lib/navigation/safe-return';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { Breadcrumbs } from '@/components/ui/Breadcrumbs';
import type { ActivitySession, AthleteGoal } from '@/lib/db/schema';
import { ACTIVITY_TYPES, INTENSITY_LEVELS } from '@/types';
import { StatusAlertBanner } from '@/components/ui/StateBanners';
import { checkBrowserOfflineNow, useOnlineStatus } from '@/components/pwa/PwaProvider';
import { OfflineFormNotice } from '@/components/pwa/OfflineFormNotice';

interface Props {
  existing?: ActivitySession & { goalId?: string | null };
  goals?: AthleteGoal[];
  initialGoalId?: string;
  returnTo?: string;
}

export default function TrainingForm({ existing, goals = [], initialGoalId, returnTo }: Props) {
  const router = useRouter();
  const isEdit = Boolean(existing);
  const inFlightRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isOnline = useOnlineStatus();

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const cancelHref = sanitizeReturnPath(returnTo, '/training');
  const returnLabel = getReturnLabel(cancelHref, 'Training');

  const [defaultDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [loading, setLoading] = useState(false);
  const [saved, setSaved] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [date, setDate] = useState(existing?.date ?? defaultDate);
  const [startTime, setStartTime] = useState(existing?.startTime ?? '');
  const [duration, setDuration] = useState(existing?.durationMinutes ?? 60);
  const [activityType, setActivityType] = useState(existing?.activityType ?? 'batting');
  const [intensity, setIntensity] = useState(existing?.intensity ?? 'Moderate');
  const [rpe, setRpe] = useState(existing?.rpe ?? 5);
  // AUD-04: a session can be saved without an RPE. Existing unrated sessions
  // open as unrated instead of being silently re-saved at 5.
  const [rpeUnrated, setRpeUnrated] = useState(existing ? existing.rpe == null : false);
  const [goalId, setGoalId] = useState(existing?.goalId ?? initialGoalId ?? '');
  const [notes, setNotes] = useState(existing?.notes ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});

  const initialSnapshot = useMemo(
    () =>
      JSON.stringify({
        date: existing?.date ?? defaultDate,
        startTime: existing?.startTime ?? '',
        duration: existing?.durationMinutes ?? 60,
        activityType: existing?.activityType ?? 'batting',
        intensity: existing?.intensity ?? 'Moderate',
        rpe: existing?.rpe ?? 5,
        rpeUnrated: existing ? existing.rpe == null : false,
        goalId: existing?.goalId ?? initialGoalId ?? '',
        notes: existing?.notes ?? '',
      }),
    [existing, defaultDate, initialGoalId]
  );

  const currentSnapshot = JSON.stringify({
    date,
    startTime,
    duration,
    activityType,
    intensity,
    rpe,
    rpeUnrated,
    goalId,
    notes,
  });

  const isDirty = !saved && currentSnapshot !== initialSnapshot;
  const { markSavedAndBypass, guardedNavigate } = useUnsavedChangesGuard({
    isDirty,
    message: 'You have unsaved training session changes. Leaving now will discard them.',
  });

  const sessionLoad = rpeUnrated ? null : duration * rpe;

  function validate() {
    const e: Record<string, string> = {};
    if (!date) e.date = 'Required';
    if (!activityType) e.activityType = 'Required';
    if (duration < 1 || duration > 600) e.duration = 'Must be between 1 and 600 minutes';
    if (!rpeUnrated && (rpe < 1 || rpe > 10)) e.rpe = 'RPE must be 1–10';
    return e;
  }

  async function handleSubmit() {
    const e = validate();
    setErrors(e);
    if (Object.keys(e).length > 0) return;
    if (inFlightRef.current) return;
    if (checkBrowserOfflineNow()) {
      setSubmitError('You are offline — training session was NOT saved. Your entered data is preserved; reconnect before saving.');
      return;
    }

    inFlightRef.current = true;
    setSubmitError('');
    setLoading(true);
    try {
      const payload = {
        date,
        startTime: startTime || undefined,
        durationMinutes: duration,
        activityType,
        intensity,
        rpe: rpeUnrated ? null : rpe,
        goalId: goalId || undefined,
        notes: notes || undefined,
        expectedUpdatedAt: isEdit ? existing?.updatedAt ?? undefined : undefined,
      };

      const res = isEdit
        ? await updateTrainingSession(existing!.id, payload)
        : await createTrainingSession(payload);

      if (res.success) {
        markSavedAndBypass();
        if (isEdit) {
          setSaved(true);
          if (timerRef.current) clearTimeout(timerRef.current);
          timerRef.current = setTimeout(() => {
            router.push(cancelHref);
            router.refresh();
          }, 900);
        } else {
          router.push(cancelHref);
        }
      } else {
        setSubmitError(formatActionFailure(res, 'Failed to save training session.'));
      }
    } catch (err) {
      setSubmitError(getSafeUiErrorMessage(err, 'Unable to save training session. Your inputs are preserved.'));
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
              { label: isEdit ? 'Edit training session' : 'Log training session' },
            ]}
          />
          <h1 className="page-title">{isEdit ? 'Edit training session' : 'Log training session'}</h1>
          <p className="page-subtitle">
            {isEdit
              ? `${existing?.activityType} · ${existing?.date}`
              : 'Record a skills, fitness or recovery session.'}
          </p>
        </div>
      </div>

      {submitError && (
        <div style={{ marginBottom: 'var(--space-5)' }}>
          <StatusAlertBanner
            tone="danger"
            message={submitError}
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
          <StatusAlertBanner tone="success" message="Training session changes saved." />
        </div>
      )}

      {/* Live Load Display */}
      <div className="metric-strip" style={{ marginBottom: 'var(--space-6)' }} aria-live="polite">
        <div className="metric">
          <div className="metric-label">Session load</div>
          {sessionLoad == null ? (
            <>
              <div className="metric-value">—</div>
              <div className="metric-meta">Not rated: counts toward duration, not load</div>
            </>
          ) : (
            <>
              <div className="metric-value tabular-nums">{sessionLoad} <span className="metric-unit">AU</span></div>
              <div className="metric-meta tabular-nums">{duration} min × RPE {rpe}</div>
            </>
          )}
        </div>
      </div>

      <div className="form-section">
        <div className="form-row">
          <div className="form-group">
            <label htmlFor="training-date" className="form-label form-label-required">Date</label>
            <input
              id="training-date"
              type="date"
              className="form-input"
              required
              aria-required="true"
              aria-invalid={Boolean(errors.date) || undefined}
              aria-describedby={errors.date ? 'err-training-date' : undefined}
              value={date}
              onChange={e => setDate(e.target.value)}
            />
            {errors.date && <div id="err-training-date" role="alert" className="form-error">{errors.date}</div>}
          </div>
          <div className="form-group">
            <label htmlFor="training-start-time" className="form-label">Start time</label>
            <input id="training-start-time" type="time" className="form-input" value={startTime} onChange={e => setStartTime(e.target.value)} />
          </div>
        </div>

        <div className="form-row">
          <div className="form-group">
            <label htmlFor="training-activity-type" className="form-label form-label-required">Activity type</label>
            <select
              id="training-activity-type"
              className="form-input"
              required
              aria-required="true"
              aria-invalid={Boolean(errors.activityType) || undefined}
              aria-describedby={errors.activityType ? 'err-training-activity' : undefined}
              value={activityType}
              onChange={e => setActivityType(e.target.value)}
            >
              {ACTIVITY_TYPES.map(t => (
                <option key={t.value} value={t.value}>{t.label} ({t.category})</option>
              ))}
            </select>
            {errors.activityType && <div id="err-training-activity" role="alert" className="form-error">{errors.activityType}</div>}
          </div>
          <div className="form-group">
            <label htmlFor="training-intensity" className="form-label">Intensity</label>
            <select id="training-intensity" className="form-input" value={intensity} onChange={e => setIntensity(e.target.value)}>
              {INTENSITY_LEVELS.map(i => <option key={i} value={i}>{i}</option>)}
            </select>
          </div>
        </div>

        <div className="form-group">
          <label htmlFor="training-duration" className="form-label form-label-required">Duration (minutes)</label>
          <input
            id="training-duration"
            type="number"
            className="form-input"
            min="1"
            max="600"
            required
            aria-required="true"
            aria-invalid={Boolean(errors.duration) || undefined}
            aria-describedby={errors.duration ? 'training-duration-hint err-training-duration' : 'training-duration-hint'}
            value={duration}
            onChange={e => {
              const parsed = Number(e.target.value);
              setDuration(Number.isFinite(parsed) && parsed >= 1 ? Math.min(600, Math.round(parsed)) : 1);
            }}
          />
          <div id="training-duration-hint" className="form-hint">Minutes (1 to 600)</div>
          {errors.duration && <div id="err-training-duration" role="alert" className="form-error">{errors.duration}</div>}
        </div>

        <div className="form-group">
          <label htmlFor="training-rpe" className="form-label">Effort (RPE)</label>
          <div className="slider-input">
            <span className="text-xs text-tertiary">Easy</span>
            <input
              id="training-rpe"
              type="range"
              min="1"
              max="10"
              aria-valuetext={rpeUnrated ? 'Not rated' : `${rpe} out of 10`}
              aria-describedby={errors.rpe ? 'training-rpe-hint err-training-rpe' : 'training-rpe-hint'}
              data-unset={rpeUnrated ? 'true' : undefined}
              value={rpe}
              onChange={e => { setRpe(Number(e.target.value)); setRpeUnrated(false); }}
              onClick={() => { if (rpeUnrated) setRpeUnrated(false); }}
            />
            <span className="slider-value tabular-nums">{rpeUnrated ? 'Not rated' : rpe}</span>
            <span className="text-xs text-tertiary">Max</span>
          </div>
          <div id="training-rpe-hint" className="form-hint">1 = very easy, 10 = maximum effort. Unrated sessions still count toward duration.</div>
          <label className="checkbox-row" style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)', marginTop: 'var(--space-2)', fontSize: 'var(--text-sm)' }}>
            <input
              type="checkbox"
              id="training-rpe-unrated"
              checked={rpeUnrated}
              onChange={e => setRpeUnrated(e.target.checked)}
            />
            I didn&rsquo;t rate this session
          </label>
          {errors.rpe && <div id="err-training-rpe" role="alert" className="form-error">{errors.rpe}</div>}
        </div>

        {goals.length > 0 && (
          <div className="form-group">
            <label htmlFor="training-goal-id" className="form-label">Link to a goal (optional)</label>
            <select id="training-goal-id" className="form-input" value={goalId} onChange={e => setGoalId(e.target.value)}>
              <option value="">None (auto-match by training domain)</option>
              {goals.map(g => (
                <option key={g.id} value={g.id}>
                  [{g.category || g.domain}] {g.title}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="form-group">
          <label htmlFor="training-notes" className="form-label">Notes</label>
          <textarea id="training-notes" className="form-input" placeholder="Session details, focus areas..." value={notes} onChange={e => setNotes(e.target.value)} />
        </div>
      </div>

      <OfflineFormNotice isOnline={isOnline} itemLabel="training session" />

      <div className="form-actions">
        <button type="button" className="btn btn-ghost" onClick={() => guardedNavigate(cancelHref)}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary btn-lg" onClick={handleSubmit} disabled={loading}>
          {loading ? 'Saving…' : isEdit ? 'Save changes' : 'Save session'}
        </button>
      </div>
    </div>
  );
}
