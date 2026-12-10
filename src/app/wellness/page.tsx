import { RecordBars } from '@/components/charts/RecordBars';
import Link from 'next/link';
import { getSleepRecords, getRecoveryRecords, getNutritionRecords } from '@/actions/wellness';
import { EditIcon, PlusIcon, WellnessIcon } from '@/components/ui/Icons';
import { PageErrorCard } from '@/components/ui/PageErrorCard';
import { StatusAlertBanner } from '@/components/ui/StateBanners';
import { withReturnTo } from '@/lib/navigation/safe-return';
import { PageHeader, SectionHeader } from '@/components/ui/PageHeader';
import { formatDate, toSentenceCase } from '@/lib/format';

export const metadata = {
  title: 'Wellness — ELEVN',
  description: 'Your sleep, check-ins and nutrition records',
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
        backLabel="Back to overview"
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

  const latestSleep = sleep[0] ?? null;
  const latestCheckIn = recovery[0] ?? null;
  const latestNutrition = nutrition[0] ?? null;
  const rating = (v: number | null | undefined) => (v == null ? '—' : `${v}/10`);

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="Wellness"
        description="Your sleep, how your body feels and what you ate — all self-reported. Ratings are shown as you entered them, never combined into a single score."
        actions={
          <Link href={withReturnTo('/wellness/new', '/wellness')} className="btn btn-primary">
            <PlusIcon size={15} /> Log wellness
          </Link>
        }
      />

      {partialErrors.length > 0 && (
        <div style={{ marginBottom: 'var(--space-5)' }}>
          <StatusAlertBanner
            tone="danger"
            message={`Some wellness sections could not be loaded: ${partialErrors.join(' · ')}`}
          />
        </div>
      )}

      {sleep.length === 0 && recovery.length === 0 && nutrition.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-icon"><WellnessIcon size={24} /></div>
          <div className="empty-state-title">No wellness records yet</div>
          <div className="empty-state-description">Log your sleep, a quick check-in on how you feel, or your nutrition. ELEVN uses these to put your match and training figures in context.</div>
          <Link href={withReturnTo('/wellness/new', '/wellness')} className="btn btn-primary">Log wellness</Link>
        </div>
      ) : (
        <div className="stack-6">
          {/* Latest condition */}
          <section aria-labelledby="latest-heading">
            <SectionHeader id="latest-heading" title="Latest" description="Your most recent entry of each kind." />
            <div className="metric-strip">
              <div className="metric">
                <div className="metric-label">Sleep</div>
                {latestSleep ? (
                  <>
                    <div className="metric-value">{latestSleep.durationHours.toFixed(1)}<span className="metric-unit"> h</span></div>
                    <div className="metric-meta">
                      {formatDate(latestSleep.date)}{latestSleep.quality ? ` · quality ${latestSleep.quality}/5` : ''}
                    </div>
                  </>
                ) : (
                  <div className="metric-meta">Not logged yet</div>
                )}
              </div>
              <div className="metric" style={{ gridColumn: 'span 2' }}>
                <div className="metric-label">How you felt{latestCheckIn ? ` · ${formatDate(latestCheckIn.date)}` : ''}</div>
                {latestCheckIn ? (
                  <dl className="kv-grid" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', marginTop: 'var(--space-2)' }}>
                    <div><dt>Energy</dt><dd>{rating(latestCheckIn.energy)}</dd></div>
                    <div><dt>Fatigue</dt><dd>{rating(latestCheckIn.fatigue)}</dd></div>
                    <div><dt>Soreness</dt><dd>{rating(latestCheckIn.soreness)}</dd></div>
                    <div><dt>Stress</dt><dd>{rating(latestCheckIn.stress)}</dd></div>
                  </dl>
                ) : (
                  <div className="metric-meta">No check-in logged yet</div>
                )}
              </div>
              <div className="metric">
                <div className="metric-label">Nutrition</div>
                {latestNutrition ? (
                  <>
                    <div className="metric-value">
                      {latestNutrition.calories != null ? latestNutrition.calories : '—'}
                      {latestNutrition.calories != null && <span className="metric-unit"> kcal</span>}
                    </div>
                    <div className="metric-meta">
                      {formatDate(latestNutrition.date)}{latestNutrition.proteinG != null ? ` · ${latestNutrition.proteinG} g protein` : ''}
                    </div>
                  </>
                ) : (
                  <div className="metric-meta">Not logged yet</div>
                )}
              </div>
            </div>
          </section>

          {/* Sleep */}
          <section aria-labelledby="recent-sleep-heading" className="stack-3">
            <SectionHeader
              id="recent-sleep-heading"
              title="Sleep"
              description={`${sleep.length} night${sleep.length === 1 ? '' : 's'} recorded`}
              action={
                <div className="cluster">
                  {sleep.length > 7 && <Link href="/timeline?type=sleep" className="section-link">All {sleep.length} in timeline →</Link>}
                  <Link href={withReturnTo('/wellness/new?tab=sleep', '/wellness')} className="btn btn-secondary btn-sm">
                    <PlusIcon size={13} /> Log sleep
                  </Link>
                </div>
              }
            />
            {sleep.length === 0 ? (
              <div className="surface-muted text-sm text-secondary">No sleep logged yet.</div>
            ) : (
              <>
                <RecordBars title="Sleep duration" unit="Hours" records={sleep.map(s => ({ date: s.date, value: s.durationHours }))} />
                <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
                  <table className="data-table data-table-responsive data-table-compact">
                    <caption className="sr-only">Recent sleep, newest first</caption>
                    <thead>
                      <tr>
                        <th scope="col">Night of</th>
                        <th scope="col">Bed – wake</th>
                        <th scope="col" className="num">Duration</th>
                        <th scope="col" className="num">Quality</th>
                        <th scope="col"><span className="sr-only">Actions</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {sleep.slice(0, 7).map(s => (
                        <tr key={s.id}>
                          <td data-label="Night of" className="cell-primary responsive-td-primary">{formatDate(s.date)}</td>
                          <td data-label="Bed – wake" className="muted">{s.bedtime ? `${s.bedtime} – ${s.wakeTime ?? '—'}` : '—'}</td>
                          <td data-label="Duration" className="num"><strong>{s.durationHours.toFixed(1)} h</strong></td>
                          <td data-label="Quality" className="num">
                            {s.quality ? <span aria-label={`Sleep quality ${s.quality} out of 5`}>{s.quality}/5</span> : <span className="muted">Not rated</span>}
                          </td>
                          <td data-label="Actions" className="num cell-actions">
                            <Link
                              href={withReturnTo(`/wellness/sleep/${s.id}/edit`, '/wellness')}
                              aria-label={`Edit sleep record for ${s.date}`}
                              className="btn btn-ghost btn-sm"
                            >
                              <EditIcon size={13} /> Edit
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>

          {/* Check-ins */}
          <section aria-labelledby="recent-recovery-heading" className="stack-3">
            <SectionHeader
              id="recent-recovery-heading"
              title="How you felt"
              description="Self-reported on a 1–10 scale. Higher energy is better; lower fatigue, soreness and stress are better."
              action={
                <div className="cluster">
                  {recovery.length > 7 && <Link href="/timeline?type=recovery" className="section-link">All {recovery.length} in timeline →</Link>}
                  <Link href={withReturnTo('/wellness/new?tab=recovery', '/wellness')} className="btn btn-secondary btn-sm">
                    <PlusIcon size={13} /> Log check-in
                  </Link>
                </div>
              }
            />
            {recovery.length === 0 ? (
              <div className="surface-muted text-sm text-secondary">No check-ins logged yet.</div>
            ) : (
              <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
                <table className="data-table data-table-responsive data-table-compact">
                  <caption className="sr-only">Recent check-ins, newest first</caption>
                  <thead>
                    <tr>
                      <th scope="col">Date</th>
                      <th scope="col" className="num">Energy</th>
                      <th scope="col" className="num">Fatigue</th>
                      <th scope="col" className="num">Soreness</th>
                      <th scope="col" className="num">Stress</th>
                      <th scope="col"><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {recovery.slice(0, 7).map(r => (
                      <tr
                        key={r.id}
                        aria-label={`Energy ${r.energy ?? 'not recorded'}, Fatigue ${r.fatigue ?? 'not recorded'}, Soreness ${r.soreness ?? 'not recorded'}, Stress ${r.stress ?? 'not recorded'} out of 10`}
                      >
                        <td data-label="Date" className="cell-primary responsive-td-primary">{formatDate(r.date)}</td>
                        <td data-label="Energy" className="num">{rating(r.energy)}</td>
                        <td data-label="Fatigue" className="num">{rating(r.fatigue)}</td>
                        <td data-label="Soreness" className="num">{rating(r.soreness)}</td>
                        <td data-label="Stress" className="num">{rating(r.stress)}</td>
                        <td data-label="Actions" className="num cell-actions">
                          <Link
                            href={withReturnTo(`/wellness/recovery/${r.id}/edit`, '/wellness')}
                            aria-label={`Edit recovery record for ${r.date}`}
                            className="btn btn-ghost btn-sm"
                          >
                            <EditIcon size={13} /> Edit
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Nutrition */}
          <section aria-labelledby="recent-nutrition-heading" className="stack-3">
            <SectionHeader
              id="recent-nutrition-heading"
              title="Nutrition"
              description={`${nutrition.length} entr${nutrition.length === 1 ? 'y' : 'ies'} recorded`}
              action={
                <div className="cluster">
                  {nutrition.length > 7 && <Link href="/timeline?type=nutrition" className="section-link">All {nutrition.length} in timeline →</Link>}
                  <Link href={withReturnTo('/wellness/new?tab=nutrition', '/wellness')} className="btn btn-secondary btn-sm">
                    <PlusIcon size={13} /> Log nutrition
                  </Link>
                </div>
              }
            />
            {nutrition.length === 0 ? (
              <div className="surface-muted text-sm text-secondary">No nutrition logged yet.</div>
            ) : (
              <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
                <table className="data-table data-table-responsive data-table-compact">
                  <caption className="sr-only">Recent nutrition, newest first</caption>
                  <thead>
                    <tr>
                      <th scope="col">Date</th>
                      <th scope="col">Meal</th>
                      <th scope="col" className="num">Calories</th>
                      <th scope="col" className="num">Protein</th>
                      <th scope="col" className="num">Carbs</th>
                      <th scope="col"><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {nutrition.slice(0, 7).map(n => (
                      <tr key={n.id}>
                        <td data-label="Date" className="cell-primary responsive-td-primary">{formatDate(n.date)}</td>
                        <td data-label="Meal" className="muted">{n.mealType ? toSentenceCase(n.mealType) : '—'}</td>
                        <td data-label="Calories" className="num">{n.calories != null ? `${n.calories} kcal` : '—'}</td>
                        <td data-label="Protein" className="num">{n.proteinG != null ? `${n.proteinG} g` : '—'}</td>
                        <td data-label="Carbs" className="num">{n.carbohydratesG != null ? `${n.carbohydratesG} g` : '—'}</td>
                        <td data-label="Actions" className="num cell-actions">
                          <Link
                            href={withReturnTo(`/wellness/nutrition/${n.id}/edit`, '/wellness')}
                            aria-label={`Edit nutrition record for ${n.date}`}
                            className="btn btn-ghost btn-sm"
                          >
                            <EditIcon size={13} /> Edit
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
