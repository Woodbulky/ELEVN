'use client';

import { useEffect, useRef, useState } from 'react';
import { createSleepRecord, createRecoveryRecord, createNutritionRecord } from '@/actions/wellness';
import { formatActionFailure, getSafeUiErrorMessage } from '@/lib/errors/client-fetch';
import {
  buildUrlWithParams,
  getReturnLabel,
  sanitizeReturnPath,
  withReturnTo,
} from '@/lib/navigation/safe-return';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { SafeLink } from '@/components/navigation/SafeLink';
import { Breadcrumbs } from '@/components/ui/Breadcrumbs';
import { CheckIcon } from '@/components/ui/Icons';
import { StatusAlertBanner } from '@/components/ui/StateBanners';
import { checkBrowserOfflineNow, useOnlineStatus } from '@/components/pwa/PwaProvider';
import { OfflineFormNotice } from '@/components/pwa/OfflineFormNotice';

export type WellnessTabId = 'sleep' | 'recovery' | 'nutrition';

export function NewWellnessClient({
  initialTab = 'sleep',
  returnTo,
}: {
  initialTab?: WellnessTabId;
  returnTo?: string;
}) {
  const cancelHref = sanitizeReturnPath(returnTo, '/wellness');
  const returnLabel = getReturnLabel(cancelHref, 'Wellness');

  const [defaultDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [activeTab, setActiveTab] = useState<WellnessTabId>(initialTab);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState('');
  const [error, setError] = useState('');
  const inFlightRef = useRef(false);
  const isOnline = useOnlineStatus();
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Sleep
  const [sleepDate, setSleepDate] = useState(defaultDate);
  const [sleepDuration, setSleepDuration] = useState(7.5);
  const [sleepQuality, setSleepQuality] = useState(3);
  const [bedtime, setBedtime] = useState('23:00');
  const [wakeTime, setWakeTime] = useState('06:30');
  const [sleepSavedSnapshot, setSleepSavedSnapshot] = useState(() =>
    JSON.stringify({ sleepDate: defaultDate, sleepDuration: 7.5, sleepQuality: 3, bedtime: '23:00', wakeTime: '06:30' })
  );

  // Recovery
  const [recDate, setRecDate] = useState(defaultDate);
  const [energy, setEnergy] = useState(5);
  const [fatigue, setFatigue] = useState(5);
  const [soreness, setSoreness] = useState(5);
  const [stress, setStress] = useState(5);
  const [recSavedSnapshot, setRecSavedSnapshot] = useState(() =>
    JSON.stringify({ recDate: defaultDate, energy: 5, fatigue: 5, soreness: 5, stress: 5 })
  );

  // Nutrition (empty by default so omitted metrics remain null rather than synthetic numbers)
  const [nutDate, setNutDate] = useState(defaultDate);
  const [calories, setCalories] = useState('');
  const [protein, setProtein] = useState('');
  const [carbs, setCarbs] = useState('');
  const [fat, setFat] = useState('');
  const [fiber, setFiber] = useState('');
  const [water, setWater] = useState('');
  const [nutNotes, setNutNotes] = useState('');
  const [nutSavedSnapshot, setNutSavedSnapshot] = useState(() =>
    JSON.stringify({ nutDate: defaultDate, calories: '', protein: '', carbs: '', fat: '', fiber: '', water: '', nutNotes: '' })
  );

  const sleepSnapshot = JSON.stringify({ sleepDate, sleepDuration, sleepQuality, bedtime, wakeTime });
  const recSnapshot = JSON.stringify({ recDate, energy, fatigue, soreness, stress });
  const nutSnapshot = JSON.stringify({ nutDate, calories, protein, carbs, fat, fiber, water, nutNotes });

  const isDirty =
    sleepSnapshot !== sleepSavedSnapshot ||
    recSnapshot !== recSavedSnapshot ||
    nutSnapshot !== nutSavedSnapshot;

  const { guardedNavigate } = useUnsavedChangesGuard({
    isDirty,
    message: 'You have unsaved wellness entries on this page. Leaving now will discard them.',
  });

  const recoveryScore = ((energy * 10) + ((10 - fatigue) * 10) + ((10 - soreness) * 10) + ((10 - stress) * 10)) / 4;

  function showSuccessToast(msg: string) {
    setSuccess(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setSuccess(''), 4500);
  }

  function selectTab(tabId: WellnessTabId) {
    setActiveTab(tabId);
    setError('');
    setSuccess('');
    if (typeof window !== 'undefined') {
      const base = buildUrlWithParams('/wellness/new', { tab: tabId });
      const url = returnTo && returnTo !== '/wellness' ? withReturnTo(base, cancelHref) : base;
      window.history.replaceState(null, '', url);
    }
  }

  function parseOptionalNumber(raw: string, label: string): { ok: true; value: number | undefined } | { ok: false; error: string } {
    if (raw.trim() === '') return { ok: true, value: undefined };
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return { ok: false, error: `${label} must be a non-negative number.` };
    return { ok: true, value: n };
  }

  async function handleSleepSubmit() {
    if (inFlightRef.current) return;
    if (checkBrowserOfflineNow()) {
      setError('You are offline — sleep record was NOT saved. Your inputs remain intact; reconnect before saving.');
      return;
    }
    if (!sleepDate) { setError('Sleep date is required.'); return; }
    if (!Number.isFinite(sleepDuration) || sleepDuration < 0.25 || sleepDuration > 24) {
      setError('Sleep duration must be between 0.25 and 24 hours.');
      return;
    }
    inFlightRef.current = true;
    setError('');
    setSuccess('');
    setLoading(true);
    try {
      const res = await createSleepRecord({ date: sleepDate, durationHours: sleepDuration, quality: sleepQuality, bedtime, wakeTime });
      if (res.success) {
        setSleepSavedSnapshot(sleepSnapshot);
        showSuccessToast('Sleep record saved.');
      } else {
        setError(formatActionFailure(res, 'Failed to save sleep record.'));
      }
    } catch (err) {
      setError(getSafeUiErrorMessage(err, 'Unable to save sleep record. Your entries are preserved.'));
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }

  async function handleRecoverySubmit() {
    if (inFlightRef.current) return;
    if (checkBrowserOfflineNow()) {
      setError('You are offline — recovery record was NOT saved. Your inputs remain intact; reconnect before saving.');
      return;
    }
    if (!recDate) { setError('Recovery date is required.'); return; }
    inFlightRef.current = true;
    setError('');
    setSuccess('');
    setLoading(true);
    try {
      const res = await createRecoveryRecord({ date: recDate, energy, fatigue, soreness, stress });
      if (res.success) {
        setRecSavedSnapshot(recSnapshot);
        showSuccessToast('Recovery record saved.');
      } else {
        setError(formatActionFailure(res, 'Failed to save recovery record.'));
      }
    } catch (err) {
      setError(getSafeUiErrorMessage(err, 'Unable to save recovery record. Your entries are preserved.'));
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }

  async function handleNutritionSubmit() {
    if (inFlightRef.current) return;
    if (checkBrowserOfflineNow()) {
      setError('You are offline — nutrition record was NOT saved. Your inputs remain intact; reconnect before saving.');
      return;
    }
    if (!nutDate) { setError('Nutrition date is required.'); return; }
    const cal = parseOptionalNumber(calories, 'Calories');
    const pro = parseOptionalNumber(protein, 'Protein');
    const crb = parseOptionalNumber(carbs, 'Carbohydrates');
    const ft = parseOptionalNumber(fat, 'Fat');
    const fib = parseOptionalNumber(fiber, 'Fiber');
    const wtr = parseOptionalNumber(water, 'Water');
    const firstErr = [cal, pro, crb, ft, fib, wtr].find(r => !r.ok);
    if (firstErr && !firstErr.ok) {
      setError(firstErr.error);
      return;
    }

    const hasMeasurement = [cal, pro, crb, ft, fib, wtr].some(r => r.ok && r.value !== undefined);
    if (!hasMeasurement) {
      setError('Enter at least one nutrition measurement (calories, macros, or water).');
      return;
    }

    inFlightRef.current = true;
    setError('');
    setSuccess('');
    setLoading(true);
    try {
      const res = await createNutritionRecord({
        date: nutDate,
        calories: cal.ok ? cal.value : undefined,
        proteinG: pro.ok ? pro.value : undefined,
        carbohydratesG: crb.ok ? crb.value : undefined,
        fatG: ft.ok ? ft.value : undefined,
        fiberG: fib.ok ? fib.value : undefined,
        waterMl: wtr.ok ? wtr.value : undefined,
        notes: nutNotes || undefined,
      });
      if (res.success) {
        setNutSavedSnapshot(nutSnapshot);
        showSuccessToast('Nutrition record saved.');
      } else {
        setError(formatActionFailure(res, 'Failed to save nutrition record.'));
      }
    } catch (err) {
      setError(getSafeUiErrorMessage(err, 'Unable to save nutrition record. Your entries are preserved.'));
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }

  const qualityLabels = ['', 'Very Poor', 'Poor', 'Fair', 'Good', 'Excellent'];

  const tabs: Array<{ id: WellnessTabId; label: string }> = [
    { id: 'sleep', label: 'Sleep' },
    { id: 'recovery', label: 'Recovery' },
    { id: 'nutrition', label: 'Nutrition' },
  ];

  function handleTabKeyDown(e: React.KeyboardEvent<HTMLButtonElement>, currentIndex: number) {
    let nextIndex: number | null = null;
    if (e.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') nextIndex = 0;
    else if (e.key === 'End') nextIndex = tabs.length - 1;
    if (nextIndex === null) return;
    e.preventDefault();
    const targetTab = tabs[nextIndex];
    selectTab(targetTab.id);
    document.getElementById(`tab-${targetTab.id}`)?.focus();
  }

  return (
    <div className="animate-fade-in">
      <div className="page-header">
        <div>
          <Breadcrumbs
            items={[
              { label: returnLabel, href: cancelHref },
              { label: 'Log Wellness' },
            ]}
          />
          <h1 className="page-title">Log Wellness</h1>
          <p className="page-subtitle">Track sleep duration, subjective recovery readiness, and daily nutrition</p>
        </div>
      </div>

      {error && (
        <div style={{ marginBottom: 'var(--space-5)' }}>
          <StatusAlertBanner
            tone="danger"
            message={error}
            action={
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={loading}
                onClick={() => {
                  if (activeTab === 'sleep') void handleSleepSubmit();
                  else if (activeTab === 'recovery') void handleRecoverySubmit();
                  else void handleNutritionSubmit();
                }}
              >
                Retry
              </button>
            }
          />
        </div>
      )}

      {success && (
        <div
          role="status"
          aria-live="polite"
          className="toast"
          style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap' }}
        >
          <span className="text-success" style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <CheckIcon size={16} />
            <span className="font-semibold">{success}</span>
          </span>
          <SafeLink href={cancelHref} className="btn btn-secondary btn-sm">
            Return to {returnLabel}
          </SafeLink>
        </div>
      )}

      <div className="tabs" role="tablist" aria-label="Wellness record type">
        {tabs.map((tab, idx) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`tab-${tab.id}`}
            aria-selected={activeTab === tab.id}
            aria-controls={`panel-${tab.id}`}
            className={`tab ${activeTab === tab.id ? 'tab-active' : ''}`}
            onClick={() => selectTab(tab.id)}
            onKeyDown={(e) => handleTabKeyDown(e, idx)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Sleep */}
      {activeTab === 'sleep' && (
        <div id="panel-sleep" role="tabpanel" aria-labelledby="tab-sleep" className="form-section animate-fade-in">
          <h2 className="form-section-title">Sleep Record</h2>
          <div className="form-row">
            <div className="form-group">
              <label htmlFor="sleep-date" className="form-label form-label-required">Date</label>
              <input id="sleep-date" type="date" required aria-required="true" className="form-input" value={sleepDate} onChange={e => setSleepDate(e.target.value)} />
            </div>
            <div className="form-group">
              <label htmlFor="sleep-duration" className="form-label form-label-required">Duration (hours)</label>
              <input id="sleep-duration" type="number" required aria-required="true" aria-describedby="sleep-dur-hint" className="form-input" min="0.25" max="24" step="0.25" value={sleepDuration} onChange={e => setSleepDuration(Number(e.target.value))} />
              <div id="sleep-dur-hint" className="form-hint">Hours in 0.25h steps (0.25–24h)</div>
            </div>
          </div>
          <div className="form-group">
            <label htmlFor="sleep-quality" className="form-label">Sleep Quality</label>
            <div className="slider-input">
              <span className="text-xs text-tertiary">Very Poor</span>
              <input id="sleep-quality" type="range" min="1" max="5" aria-valuetext={`${sleepQuality} out of 5 (${qualityLabels[sleepQuality]})`} value={sleepQuality} onChange={e => setSleepQuality(Number(e.target.value))} />
              <span className="slider-value mono-num">{sleepQuality}</span>
              <span className="text-xs text-tertiary">{qualityLabels[sleepQuality]}</span>
            </div>
          </div>
          <div className="form-row">
            <div className="form-group">
              <label htmlFor="sleep-bedtime" className="form-label">Bedtime</label>
              <input id="sleep-bedtime" type="time" className="form-input" value={bedtime} onChange={e => setBedtime(e.target.value)} />
            </div>
            <div className="form-group">
              <label htmlFor="sleep-waketime" className="form-label">Wake Time</label>
              <input id="sleep-waketime" type="time" className="form-input" value={wakeTime} onChange={e => setWakeTime(e.target.value)} />
            </div>
          </div>
          <OfflineFormNotice isOnline={isOnline} itemLabel="sleep record" />
          <div className="form-actions">
            <button type="button" className="btn btn-ghost" onClick={() => guardedNavigate(cancelHref)}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={handleSleepSubmit} disabled={loading}>
              {loading ? 'Saving...' : 'Save Sleep Record'}
            </button>
          </div>
        </div>
      )}

      {/* Recovery */}
      {activeTab === 'recovery' && (
        <div id="panel-recovery" role="tabpanel" aria-labelledby="tab-recovery" className="form-section animate-fade-in">
          <h2 className="form-section-title">Recovery Check-in</h2>
          <div className="card-glass" style={{ padding: 'var(--space-4)', marginBottom: 'var(--space-5)', textAlign: 'center' }}>
            <div className="metric-label">Recovery Score</div>
            <div className="metric-value mono-num" style={{ color: recoveryScore >= 70 ? 'var(--color-success)' : recoveryScore >= 40 ? 'var(--color-warning)' : 'var(--color-danger)' }}>
              {Math.round(recoveryScore)}%
            </div>
          </div>
          <div className="form-group">
            <label htmlFor="recovery-date" className="form-label form-label-required">Date</label>
            <input id="recovery-date" type="date" required aria-required="true" className="form-input" value={recDate} onChange={e => setRecDate(e.target.value)} />
          </div>
          {[
            { id: 'rec-energy', label: 'Energy', value: energy, setter: setEnergy, low: 'Low', high: 'High' },
            { id: 'rec-fatigue', label: 'Fatigue', value: fatigue, setter: setFatigue, low: 'None', high: 'Extreme' },
            { id: 'rec-soreness', label: 'Soreness', value: soreness, setter: setSoreness, low: 'None', high: 'Severe' },
            { id: 'rec-stress', label: 'Stress', value: stress, setter: setStress, low: 'None', high: 'Extreme' },
          ].map(item => (
            <div className="form-group" key={item.id}>
              <label htmlFor={item.id} className="form-label">{item.label}</label>
              <div className="slider-input">
                <span className="text-xs text-tertiary">{item.low}</span>
                <input id={item.id} type="range" min="1" max="10" aria-valuetext={`${item.value} out of 10`} value={item.value} onChange={e => item.setter(Number(e.target.value))} />
                <span className="slider-value mono-num">{item.value}</span>
                <span className="text-xs text-tertiary">{item.high}</span>
              </div>
            </div>
          ))}
          <OfflineFormNotice isOnline={isOnline} itemLabel="recovery record" />
          <div className="form-actions">
            <button type="button" className="btn btn-ghost" onClick={() => guardedNavigate(cancelHref)}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={handleRecoverySubmit} disabled={loading} aria-busy={loading}>
              {loading ? 'Saving...' : 'Save Recovery'}
            </button>
          </div>
        </div>
      )}

      {/* Nutrition */}
      {activeTab === 'nutrition' && (
        <div id="panel-nutrition" role="tabpanel" aria-labelledby="tab-nutrition" className="form-section animate-fade-in">
          <h2 className="form-section-title">Nutrition Record</h2>
          <div className="form-group">
            <label htmlFor="nut-date" className="form-label form-label-required">Date</label>
            <input id="nut-date" type="date" required aria-required="true" className="form-input" value={nutDate} onChange={e => setNutDate(e.target.value)} />
          </div>
          <div className="form-row">
            <div className="form-group">
              <label htmlFor="nut-calories" className="form-label">Calories (kcal)</label>
              <input id="nut-calories" type="number" className="form-input" min="0" placeholder="e.g. 2200" value={calories} onChange={e => setCalories(e.target.value)} />
            </div>
            <div className="form-group">
              <label htmlFor="nut-water" className="form-label">Water (ml)</label>
              <input id="nut-water" type="number" className="form-input" min="0" step="100" placeholder="e.g. 2500" value={water} onChange={e => setWater(e.target.value)} />
            </div>
          </div>
          <div className="form-row">
            <div className="form-group">
              <label htmlFor="nut-protein" className="form-label">Protein (g)</label>
              <input id="nut-protein" type="number" className="form-input" min="0" placeholder="e.g. 120" value={protein} onChange={e => setProtein(e.target.value)} />
            </div>
            <div className="form-group">
              <label htmlFor="nut-carbs" className="form-label">Carbohydrates (g)</label>
              <input id="nut-carbs" type="number" className="form-input" min="0" placeholder="e.g. 250" value={carbs} onChange={e => setCarbs(e.target.value)} />
            </div>
          </div>
          <div className="form-row">
            <div className="form-group">
              <label htmlFor="nut-fat" className="form-label">Fat (g)</label>
              <input id="nut-fat" type="number" className="form-input" min="0" placeholder="e.g. 70" value={fat} onChange={e => setFat(e.target.value)} />
            </div>
            <div className="form-group">
              <label htmlFor="nut-fiber" className="form-label">Fiber (g)</label>
              <input id="nut-fiber" type="number" className="form-input" min="0" placeholder="e.g. 30" value={fiber} onChange={e => setFiber(e.target.value)} />
            </div>
          </div>
          <div className="form-group">
            <label htmlFor="nut-notes" className="form-label">Notes</label>
            <textarea id="nut-notes" className="form-input" placeholder="Meals, supplements..." value={nutNotes} onChange={e => setNutNotes(e.target.value)} />
          </div>
          <OfflineFormNotice isOnline={isOnline} itemLabel="nutrition record" />
          <div className="form-actions">
            <button type="button" className="btn btn-ghost" onClick={() => guardedNavigate(cancelHref)}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={handleNutritionSubmit} disabled={loading}>
              {loading ? 'Saving...' : 'Save Nutrition'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
