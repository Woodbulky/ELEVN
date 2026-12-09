'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { updateNutritionRecord } from '@/actions/wellness';
import { formatActionFailure, getSafeUiErrorMessage } from '@/lib/errors/client-fetch';
import { getReturnLabel, sanitizeReturnPath } from '@/lib/navigation/safe-return';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { Breadcrumbs } from '@/components/ui/Breadcrumbs';
import type { NutritionRecord } from '@/lib/db/schema';
import { StatusAlertBanner } from '@/components/ui/StateBanners';
import { checkBrowserOfflineNow, useOnlineStatus } from '@/components/pwa/PwaProvider';
import { OfflineFormNotice } from '@/components/pwa/OfflineFormNotice';

export default function EditNutritionForm({
  record,
  returnTo,
}: {
  record: NutritionRecord;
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
  const [calories, setCalories] = useState(record.calories != null ? String(record.calories) : '');
  const [protein, setProtein] = useState(record.proteinG != null ? String(record.proteinG) : '');
  const [carbs, setCarbs] = useState(record.carbohydratesG != null ? String(record.carbohydratesG) : '');
  const [fat, setFat] = useState(record.fatG != null ? String(record.fatG) : '');
  const [fiber, setFiber] = useState(record.fiberG != null ? String(record.fiberG) : '');
  const [water, setWater] = useState(record.waterMl != null ? String(record.waterMl) : '');
  const [notes, setNotes] = useState(record.notes ?? '');

  const initialSnapshot = useMemo(
    () =>
      JSON.stringify({
        date: record.date,
        calories: record.calories != null ? String(record.calories) : '',
        protein: record.proteinG != null ? String(record.proteinG) : '',
        carbs: record.carbohydratesG != null ? String(record.carbohydratesG) : '',
        fat: record.fatG != null ? String(record.fatG) : '',
        fiber: record.fiberG != null ? String(record.fiberG) : '',
        water: record.waterMl != null ? String(record.waterMl) : '',
        notes: record.notes ?? '',
      }),
    [record]
  );

  const isDirty =
    !saved &&
    JSON.stringify({ date, calories, protein, carbs, fat, fiber, water, notes }) !== initialSnapshot;
  const { markSavedAndBypass, guardedNavigate } = useUnsavedChangesGuard({
    isDirty,
    message: 'You have unsaved nutrition record edits. Leaving now will discard them.',
  });

  async function handleSubmit() {
    if (inFlightRef.current) return;
    if (checkBrowserOfflineNow()) {
      setError('You are offline — nutrition changes were NOT saved. Your inputs remain intact; reconnect before saving.');
      return;
    }
    if (!date) { setError('Date is required.'); return; }
    const parseOpt = (raw: string) => {
      if (raw.trim() === '') return undefined;
      const n = Number(raw);
      return Number.isFinite(n) && n >= 0 ? n : NaN;
    };
    const vals = {
      calories: parseOpt(calories),
      proteinG: parseOpt(protein),
      carbohydratesG: parseOpt(carbs),
      fatG: parseOpt(fat),
      fiberG: parseOpt(fiber),
      waterMl: parseOpt(water),
    };
    if (Object.values(vals).some(v => typeof v === 'number' && Number.isNaN(v))) {
      setError('Nutrition fields must be valid non-negative numbers.');
      return;
    }

    inFlightRef.current = true;
    setError('');
    setLoading(true);
    try {
      const res = await updateNutritionRecord(record.id, {
        date,
        ...vals,
        notes: notes || undefined,
        expectedUpdatedAt: record.updatedAt ?? undefined,
      });
      if (res.success) {
        markSavedAndBypass();
        setSaved(true);
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => { router.push(cancelHref); router.refresh(); }, 900);
      } else {
        setError(formatActionFailure(res, 'Failed to update nutrition record.'));
      }
    } catch (err) {
      setError(getSafeUiErrorMessage(err, 'Unable to update nutrition record. Your inputs are preserved.'));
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
              { label: 'Edit Nutrition Record' },
            ]}
          />
          <h1 className="page-title">Edit Nutrition Record</h1>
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
          <StatusAlertBanner tone="success" message="Nutrition record changes saved." />
        </div>
      )}
      <div className="form-section">
        <div className="form-group">
          <label htmlFor="edit-nut-date" className="form-label form-label-required">Date</label>
          <input id="edit-nut-date" type="date" required aria-required="true" className="form-input" value={date} onChange={e => setDate(e.target.value)} />
        </div>
        <div className="form-row">
          <div className="form-group">
            <label htmlFor="edit-nut-calories" className="form-label">Calories (kcal)</label>
            <input id="edit-nut-calories" type="number" className="form-input" min="0" placeholder="e.g. 2200" value={calories} onChange={e => setCalories(e.target.value)} />
          </div>
          <div className="form-group">
            <label htmlFor="edit-nut-water" className="form-label">Water (ml)</label>
            <input id="edit-nut-water" type="number" className="form-input" min="0" placeholder="e.g. 2500" value={water} onChange={e => setWater(e.target.value)} />
          </div>
        </div>
        <div className="form-row">
          <div className="form-group">
            <label htmlFor="edit-nut-protein" className="form-label">Protein (g)</label>
            <input id="edit-nut-protein" type="number" className="form-input" min="0" placeholder="e.g. 120" value={protein} onChange={e => setProtein(e.target.value)} />
          </div>
          <div className="form-group">
            <label htmlFor="edit-nut-carbs" className="form-label">Carbohydrates (g)</label>
            <input id="edit-nut-carbs" type="number" className="form-input" min="0" placeholder="e.g. 250" value={carbs} onChange={e => setCarbs(e.target.value)} />
          </div>
        </div>
        <div className="form-row">
          <div className="form-group">
            <label htmlFor="edit-nut-fat" className="form-label">Fat (g)</label>
            <input id="edit-nut-fat" type="number" className="form-input" min="0" placeholder="e.g. 70" value={fat} onChange={e => setFat(e.target.value)} />
          </div>
          <div className="form-group">
            <label htmlFor="edit-nut-fiber" className="form-label">Fiber (g)</label>
            <input id="edit-nut-fiber" type="number" className="form-input" min="0" placeholder="e.g. 30" value={fiber} onChange={e => setFiber(e.target.value)} />
          </div>
        </div>
        <div className="form-group">
          <label htmlFor="edit-nut-notes" className="form-label">Notes</label>
          <textarea id="edit-nut-notes" className="form-input" value={notes} onChange={e => setNotes(e.target.value)} />
        </div>
      </div>
      <OfflineFormNotice isOnline={isOnline} itemLabel="nutrition record changes" />
      <div className="form-actions">
        <button type="button" className="btn btn-ghost" onClick={() => guardedNavigate(cancelHref)}>Cancel</button>
        <button type="button" className="btn btn-primary btn-lg" onClick={handleSubmit} disabled={loading}>
          {loading ? 'Saving...' : 'Save Changes'}
        </button>
      </div>
    </div>
  );
}
