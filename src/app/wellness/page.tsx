import { RecordBars } from '@/components/charts/RecordBars';
import Link from 'next/link';
import { getSleepRecords, getRecoveryRecords, getNutritionRecords } from '@/actions/wellness';
import { EditIcon, PlusIcon, WellnessIcon } from '@/components/ui/Icons';
import { PageErrorCard } from '@/components/ui/PageErrorCard';
import { StatusAlertBanner } from '@/components/ui/StateBanners';
import { withReturnTo } from '@/lib/navigation/safe-return';

export const metadata = {
  title: 'Wellness — ELEVN',
  description: 'Sleep, recovery, and nutrition tracking logs',
};

export default async function WellnessPage() {
  const [sleepRes, recoveryRes, nutritionRes] = await Promise.all([
    getSleepRecords(), getRecoveryRecords(), getNutritionRecords(),
  ]);
  if (!sleepRes.success && !recoveryRes.success && !nutritionRes.success) {
    return (
      <PageErrorCard
        title="Wellness"
        message={sleepRes.error || recoveryRes.error || nutritionRes.error || 'Failed to load wellness records.'}
        category={sleepRes.category ?? recoveryRes.category ?? nutritionRes.category}
        backHref="/"
        backLabel="Return to Dashboard"
      />
    );
  }
  const partialErrors = [
    !sleepRes.success ? `Sleep: ${sleepRes.error}` : null,
    !recoveryRes.success ? `Recovery: ${recoveryRes.error}` : null,
    !nutritionRes.success ? `Nutrition: ${nutritionRes.error}` : null,
  ].filter(Boolean) as string[];
  const sleep = sleepRes.success ? sleepRes.data : [];
  const recovery = recoveryRes.success ? recoveryRes.data : [];
  const nutrition = nutritionRes.success ? nutritionRes.data : [];

  return (
    <div className="animate-fade-in">
      <div className="page-header">
        <div>
          <div className="page-header-eyebrow">Recovery &amp; Fuel</div>
          <h1 className="page-title">Wellness</h1>
          <p className="page-subtitle">Sleep, recovery, and nutrition records</p>
        </div>
        <div className="page-actions">
          <Link href="/timeline?type=sleep" className="btn btn-secondary btn-sm">
            View Full Timeline
          </Link>
          <Link href={withReturnTo('/wellness/new', '/wellness')} className="btn btn-primary">
            <PlusIcon size={15} /> Log Wellness
          </Link>
        </div>
      </div>

      {partialErrors.length > 0 && (
        <div style={{ marginBottom: 'var(--space-5)' }}>
          <StatusAlertBanner
            tone="danger"
            message={`Some wellness sections could not be loaded: ${partialErrors.join(' · ')}`}
          />
        </div>
      )}

      <div className="grid-3" style={{ marginBottom: 'var(--space-6)' }}>
        <div className="card">
          <h2 className="card-title" style={{ marginBottom: 'var(--space-2)' }}>Sleep Records</h2>
          <div className="card-value mono-num">{sleep.length}</div>
        </div>
        <div className="card">
          <h2 className="card-title" style={{ marginBottom: 'var(--space-2)' }}>Recovery Records</h2>
          <div className="card-value mono-num">{recovery.length}</div>
        </div>
        <div className="card">
          <h2 className="card-title" style={{ marginBottom: 'var(--space-2)' }}>Nutrition Records</h2>
          <div className="card-value mono-num">{nutrition.length}</div>
        </div>
      </div>

      {/* Recent Sleep */}
      <RecordBars title="Sleep duration" unit="Hours" records={sleep.map(s => ({ date: s.date, value: s.durationHours }))} />
      {sleep.length > 0 && (
        <section className="card" aria-labelledby="recent-sleep-heading" style={{ marginBottom: 'var(--space-5)' }}>
          <div className="card-header">
            <h2 id="recent-sleep-heading" className="card-title">Recent Sleep</h2>
            <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center' }}>
              {sleep.length > 7 && (
                <Link href="/timeline?type=sleep" className="btn btn-ghost btn-sm">
                  View all {sleep.length} →
                </Link>
              )}
              <Link href={withReturnTo('/wellness/new?tab=sleep', '/wellness')} className="btn btn-ghost btn-sm">
                <PlusIcon size={13} /> Log Sleep
              </Link>
            </div>
          </div>
          {sleep.slice(0, 7).map(s => (
            <div key={s.id} className="evidence-factor">
              <div>
                <span className="font-semibold mono-num">{s.date}</span>
                {s.bedtime && <span className="text-xs text-tertiary mono-num"> · {s.bedtime} – {s.wakeTime}</span>}
              </div>
              <div className="evidence-factor-values">
                <span className="evidence-factor-current mono-num">{s.durationHours.toFixed(1)}h</span>
                {s.quality && (
                  <span className="badge badge-gray mono-num" aria-label={`Sleep quality ${s.quality} out of 5`}>
                    Q{s.quality}/5
                  </span>
                )}
                <Link
                  href={withReturnTo(`/wellness/sleep/${s.id}/edit`, '/wellness')}
                  aria-label={`Edit sleep record for ${s.date}`}
                  className="btn btn-ghost btn-sm"
                >
                  <EditIcon size={13} /> Edit
                </Link>
              </div>
            </div>
          ))}
        </section>
      )}

      {/* Recent Recovery */}
      {recovery.length > 0 && (
        <section className="card" aria-labelledby="recent-recovery-heading" style={{ marginBottom: 'var(--space-5)' }}>
          <div className="card-header">
            <h2 id="recent-recovery-heading" className="card-title">Recent Recovery</h2>
            <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center' }}>
              {recovery.length > 7 && (
                <Link href="/timeline?type=recovery" className="btn btn-ghost btn-sm">
                  View all {recovery.length} →
                </Link>
              )}
              <Link href={withReturnTo('/wellness/new?tab=recovery', '/wellness')} className="btn btn-ghost btn-sm">
                <PlusIcon size={13} /> Log Recovery
              </Link>
            </div>
          </div>
          {recovery.slice(0, 7).map(r => {
            const parts: number[] = [];
            if (r.energy != null) parts.push(r.energy * 10);
            if (r.fatigue != null) parts.push((10 - r.fatigue) * 10);
            if (r.soreness != null) parts.push((10 - r.soreness) * 10);
            if (r.stress != null) parts.push((10 - r.stress) * 10);
            const score = parts.length > 0 ? parts.reduce((a, b) => a + b, 0) / parts.length : null;
            return (
              <div key={r.id} className="evidence-factor">
                <div><span className="font-semibold mono-num">{r.date}</span></div>
                <div className="evidence-factor-values">
                  {score !== null ? (
                    <span className="mono-num" style={{ color: score >= 70 ? 'var(--color-success)' : score >= 40 ? 'var(--color-warning)' : 'var(--color-danger)', fontWeight: 700 }}>
                      {Math.round(score)}%
                    </span>
                  ) : (
                    <span className="text-xs text-tertiary">—</span>
                  )}
                  <span
                    className="text-xs text-tertiary mono-num"
                    aria-label={`Energy ${r.energy ?? 'not recorded'}, Fatigue ${r.fatigue ?? 'not recorded'}, Soreness ${r.soreness ?? 'not recorded'}, Stress ${r.stress ?? 'not recorded'} out of 10`}
                  >
                    <span aria-hidden="true">E{r.energy ?? '—'} F{r.fatigue ?? '—'} S{r.soreness ?? '—'} St{r.stress ?? '—'}</span>
                  </span>
                  <Link
                    href={withReturnTo(`/wellness/recovery/${r.id}/edit`, '/wellness')}
                    aria-label={`Edit recovery record for ${r.date}`}
                    className="btn btn-ghost btn-sm"
                  >
                    <EditIcon size={13} /> Edit
                  </Link>
                </div>
              </div>
            );
          })}
        </section>
      )}

      {/* Recent Nutrition */}
      {nutrition.length > 0 && (
        <section className="card" aria-labelledby="recent-nutrition-heading" style={{ marginBottom: 'var(--space-5)' }}>
          <div className="card-header">
            <h2 id="recent-nutrition-heading" className="card-title">Recent Nutrition</h2>
            <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center' }}>
              {nutrition.length > 7 && (
                <Link href="/timeline?type=nutrition" className="btn btn-ghost btn-sm">
                  View all {nutrition.length} →
                </Link>
              )}
              <Link href={withReturnTo('/wellness/new?tab=nutrition', '/wellness')} className="btn btn-ghost btn-sm">
                <PlusIcon size={13} /> Log Nutrition
              </Link>
            </div>
          </div>
          {nutrition.slice(0, 7).map(n => (
            <div key={n.id} className="evidence-factor">
              <div><span className="font-semibold mono-num">{n.date}</span></div>
              <div className="evidence-factor-values">
                {n.calories != null && <span className="evidence-factor-current mono-num">{n.calories} kcal</span>}
                {n.proteinG != null && <span className="badge badge-gray mono-num">{n.proteinG}g protein</span>}
                <Link
                  href={withReturnTo(`/wellness/nutrition/${n.id}/edit`, '/wellness')}
                  aria-label={`Edit nutrition record for ${n.date}`}
                  className="btn btn-ghost btn-sm"
                >
                  <EditIcon size={13} /> Edit
                </Link>
              </div>
            </div>
          ))}
        </section>
      )}

      {sleep.length === 0 && recovery.length === 0 && nutrition.length === 0 && (
        <div className="empty-state">
          <div className="empty-state-icon"><WellnessIcon size={24} /></div>
          <div className="empty-state-title">No wellness data yet</div>
          <div className="empty-state-description">Track your sleep, recovery, and nutrition to help ELEVN understand your performance patterns.</div>
          <Link href={withReturnTo('/wellness/new', '/wellness')} className="btn btn-primary">Log Wellness</Link>
        </div>
      )}
    </div>
  );
}
