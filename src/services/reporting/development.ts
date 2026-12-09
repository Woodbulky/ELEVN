import { computeSharedWellnessAnalytics, aggregateRecordedNutrition } from '@/services/analytics/shared-wellness';
import { computeAthleticDevelopmentAnalytics } from '@/services/analytics/athletic-development';
import { meanOrNull, summarizeSeries } from '@/services/analytics/utils';
import { calculateSessionLoad } from '@/engines/training-load';
import type { ScopedDatasetCache } from '@/services/analytics/shared-dataset';
import { between, length, groups, metric, one, shift, type Section, type Period, type Plot, type Query } from './model';

export interface WellnessTargets {
  calories?: number | null;
  proteinG?: number | null;
  waterMl?: number | null;
  sleepHours?: number | null;
}

export function wellness(
  ds: ScopedDatasetCache,
  p: Period,
  q: Query,
  domain: 'nutrition' | 'recovery',
  detail: boolean,
  options?: { targets?: WellnessTargets }
): Section {
  const inScope = (r: { date: string; source: string }) =>
    between(r.date, p) && (!one(q, 'source') || q.source === r.source);
  const sleep =
    domain === 'recovery' ? ds.sleepRecords().filter(inScope).sort((a, b) => a.date.localeCompare(b.date)) : [];
  const recovery =
    domain === 'recovery' ? ds.recoveryRecords().filter(inScope).sort((a, b) => a.date.localeCompare(b.date)) : [];
  const nutrition = domain === 'nutrition' ? ds.nutritionRecords().filter(inScope) : [];
  const mealDays = groups(nutrition, (n) => n.date);
  const ambiguous = new Set(
    [...mealDays]
      .filter(([, rs]) => rs.length > 1 && rs.some((r) => !r.mealType || r.mealType === 'daily_total'))
      .map(([d]) => d)
  );
  const valid = nutrition.filter((r) => !ambiguous.has(r.date));
  const report = computeSharedWellnessAnalytics(
    { sleepRecords: sleep, recoveryRecords: recovery, nutritionRecords: valid },
    { referenceDate: p.end }
  );
  const plots: Plot[] = [];
  const targets = options?.targets;

  if (domain === 'nutrition') {
    const n = report.nutrition;
    const fields = [
      ['Protein', 'g', 'proteinG', n.dailyProteinG, targets?.proteinG ?? null],
      ['Calories', 'kcal', 'calories', n.dailyCaloriesKcal, targets?.calories ?? null],
      ['Carbohydrates', 'g', 'carbohydratesG', n.dailyCarbohydratesG, null],
      ['Fat', 'g', 'fatG', n.dailyFatG, null],
      ['Water', 'ml', 'waterMl', n.dailyWaterMl, targets?.waterMl ?? null],
    ] as const;

    const days = aggregateRecordedNutrition(valid).dailySeries;
    if (detail) {
      for (const [name, unit, key, , goalTarget] of fields) {
        plots.push({
          title: `Recorded ${name.toLowerCase()} per day`,
          unit,
          kind: 'bar',
          target: goalTarget,
          targetLabel: goalTarget != null ? 'Athlete goal' : undefined,
          emptyGuidance: `Log daily meals or nutrition totals with ${name.toLowerCase()} values to view daily intake trends.`,
          points: days.flatMap((d) =>
            d[key] == null
              ? []
              : [
                  {
                    label: d.date,
                    value: d[key]!,
                    href: `/wellness/nutrition/${mealDays.get(d.date)![0].id}/edit`,
                    note: `${mealDays.get(d.date)!.length} contributing entries; link opens the first.`,
                  },
                ]
          ),
        });
        const weeks = groups(days, (d) => shift(d.date, -((new Date(`${d.date}T12:00:00Z`).getUTCDay() + 6) % 7)));
        plots.push({
          title: `Weekly mean recorded ${name.toLowerCase()}`,
          unit: `${unit}/logged day`,
          kind: 'line',
          target: goalTarget,
          targetLabel: goalTarget != null ? 'Athlete goal' : undefined,
          points: [...weeks].flatMap(([label, rs]) => {
            const value = meanOrNull(rs.map((d) => d[key]));
            return value === null ? [] : [{ label, value }];
          }),
        });
      }
      plots.push({
        title: 'Average recorded macronutrients',
        unit: 'g/logged day',
        kind: 'bar',
        points: fields
          .filter((f) => f[1] === 'g')
          .flatMap(([label, , , s]) => (s.mean === null ? [] : [{ label, value: s.mean, note: `${s.count} days with this nutrient` }])),
      });
    }

    const loggingPct = Math.round((100 * mealDays.size) / length(p));
    const tableRows = days
      .slice()
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 12)
      .map((d) => {
        const dayEntries = mealDays.get(d.date) ?? [];
        return {
          label: d.date,
          cells: [
            d.calories != null ? `${Math.round(d.calories)} kcal` : '—',
            d.proteinG != null ? `${Math.round(d.proteinG)} g` : '—',
            d.carbohydratesG != null ? `${Math.round(d.carbohydratesG)} g` : '—',
            d.waterMl != null ? `${Math.round(d.waterMl)} ml` : '—',
          ],
          badge: ambiguous.has(d.date) ? 'Ambiguous' : `${dayEntries.length} log(s)`,
          tone: (ambiguous.has(d.date) ? 'warn' : 'muted') as 'warn' | 'muted',
          href: dayEntries[0] ? `/wellness/nutrition/${dayEntries[0].id}/edit` : undefined,
        };
      });

    return {
      key: domain,
      title: 'Recorded nutrition',
      reportSectionCode: 'E',
      question: 'What does my logged nutrition cover, and how consistent is my recorded fueling?',
      note: `Intake reflects entries the athlete logged (${loggingPct}% of period days logged). Unlogged days represent missing records rather than zero intake. ${ambiguous.size} days with overlapping daily totals omitted from intake calculations.`,
      diagnostics: [
        `Data completeness: ${mealDays.size} of ${length(p)} reporting days (${loggingPct}%) contain nutrition entries.`,
        'Nutrition summaries reflect recorded entries only and never provide medical diagnoses or arbitrary calorie targets.',
      ],
      metrics: [
        ...fields.map(([label, unit, , s]) => metric(`Mean recorded ${label.toLowerCase()}`, `${unit}/logged day`, s.mean, s.count)),
        metric('Logging frequency', '% of days', (100 * mealDays.size) / length(p), mealDays.size, false),
        metric('Nutrition entries', 'entries', nutrition.length, nutrition.length),
      ],
      plots,
      tableHeaders: ['Date', 'Calories', 'Protein', 'Carbs', 'Hydration'],
      tableRows,
      links: [{ label: 'Log Nutrition', href: '/wellness/new' }],
    };
  }

  const d = report.sleep.durationHours;
  const r = report.recovery;
  const timing = (s: string | null, noon: boolean) => {
    if (!s || !/^\d{2}:\d{2}/.test(s)) return null;
    const [h, m] = s.slice(0, 5).split(':').map(Number);
    return h > 23 || m > 59 ? null : (h + (noon && h < 12 ? 24 : 0)) * 60 + m;
  };
  const beds = sleep.map((s) => timing(s.bedtime, true));
  const wakes = sleep.map((s) => timing(s.wakeTime, false));
  const bed = summarizeSeries(beds);
  const wake = summarizeSeries(wakes);

  if (detail) {
    const days = groups(sleep, (s) => s.date);
    const sessions = groups(ds.activitySessions().filter(inScope), (s) => s.date);
    const paired = [...days].flatMap(([date, logs]) => {
      const records = sessions.get(date);
      if (!records?.length || records.some((s) => s.rpe == null)) return [];
      return [
        {
          label: date,
          x: records.reduce((sum, s) => sum + calculateSessionLoad(s.durationMinutes, s.rpe!), 0),
          value: meanOrNull(logs.map((s) => s.durationHours))!,
          note: 'Same-day observations (observational only)',
        },
      ];
    });
    plots.push(
      {
        title: 'Recorded sleep duration',
        unit: 'hours',
        kind: 'line',
        baseline: d.mean,
        baselineLabel: 'Period mean',
        target: targets?.sleepHours ?? null,
        targetLabel: targets?.sleepHours != null ? 'Sleep goal' : undefined,
        higherIsBetter: true,
        emptyGuidance: 'Log daily sleep hours in Wellness to track sleep trends.',
        points: sleep.map((s) => ({ label: s.date, value: s.durationHours, href: `/wellness/sleep/${s.id}/edit` })),
      },
      {
        title: 'Trailing seven-day mean sleep',
        unit: 'hours',
        kind: 'line',
        higherIsBetter: true,
        points: [...days.keys()].map((date) => ({
          label: date,
          value: meanOrNull(Array.from({ length: 7 }, (_, i) => days.get(shift(date, -i)) ?? []).flat().map((s) => s.durationHours))!,
        })),
      },
      {
        title: 'Sleep duration distribution',
        unit: 'records',
        kind: 'distribution',
        points: [
          [0, 5],
          [5, 6],
          [6, 7],
          [7, 8],
          [8, 9],
          [9, Infinity],
        ].map(([lo, hi]) => ({
          label: hi === Infinity ? '9 h+' : `${lo}–<${hi} h`,
          value: sleep.filter((s) => s.durationHours >= lo && s.durationHours < hi).length,
        })),
      }
    );
    for (const field of ['energy', 'fatigue', 'soreness', 'stress'] as const) {
      plots.push({
        title: `Self-reported ${field}`,
        unit: 'rating / 10',
        kind: 'line',
        higherIsBetter: field === 'energy',
        points: recovery.flatMap((v) =>
          v[field] == null ? [] : [{ label: v.date, value: v[field]!, href: `/wellness/recovery/${v.id}/edit` }]
        ),
      });
    }
    plots.push({
      title: 'Sleep alongside same-day training load',
      unit: 'hours of sleep',
      xLabel: 'Recorded session load (AU)',
      kind: 'scatter',
      emptyGuidance: 'Needs matching training load (with RPE) and sleep logs on the same date.',
      points: paired,
    });
    plots.push({
      title: 'Fatigue by training-log coverage',
      unit: 'mean self-rating / 10',
      kind: 'bar',
      higherIsBetter: false,
      points: [true, false].flatMap((trained) => {
        const values = recovery.filter((rec) => sessions.has(rec.date) === trained && rec.fatigue != null).map((rec) => rec.fatigue);
        const value = meanOrNull(values);
        return value == null ? [] : [{ label: trained ? 'Training logged' : 'No training entry', value, note: `${values.length} recovery check-ins` }];
      }),
    });
    for (const [title, values] of [
      ['Bedtime · hours after noon', beds],
      ['Wake time · hours after midnight', wakes],
    ] as const) {
      plots.push({
        title,
        unit: 'hours',
        kind: 'line',
        points: values.flatMap((v, i) => (v == null ? [] : [{ label: sleep[i].date, value: (v - (values === beds ? 720 : 0)) / 60 }])),
      });
    }
  }

  const sleepByDate = new Map(sleep.map((s) => [s.date, s]));
  const recByDate = new Map(recovery.map((v) => [v.date, v]));
  const allRecoveryDates = [...new Set([...sleepByDate.keys(), ...recByDate.keys()])].sort((a, b) => b.localeCompare(a)).slice(0, 12);
  const tableRows = allRecoveryDates.map((date) => {
    const slp = sleepByDate.get(date);
    const rec = recByDate.get(date);
    return {
      label: date,
      cells: [
        slp ? `${slp.durationHours.toFixed(1)} h (${slp.bedtime || '—'}–${slp.wakeTime || '—'})` : 'Not logged',
        rec?.energy != null ? `${rec.energy}/10` : '—',
        rec?.fatigue != null ? `${rec.fatigue}/10` : '—',
        rec?.soreness != null ? `${rec.soreness}/10` : '—',
      ],
      href: slp ? `/wellness/sleep/${slp.id}/edit` : rec ? `/wellness/recovery/${rec.id}/edit` : undefined,
    };
  });

  const recCoveragePct = Math.round((100 * new Set(recovery.map((v) => v.date)).size) / length(p));
  return {
    key: domain,
    title: 'Sleep and recovery',
    reportSectionCode: 'E',
    question: 'How consistent are my sleep schedule, duration, and subjective recovery check-ins?',
    note: 'Ratings are self-reported. Gaps indicate unlogged days, never poor recovery. Sleep schedule variability uses a noon boundary for bedtime and midnight for wake time; shift schedules may cross those boundaries.',
    diagnostics: [
      `Recovery check-ins logged on ${recCoveragePct}% of period days. Sleep and subjective recovery metrics are never compressed into an arbitrary readiness score or clinical diagnosis.`,
    ],
    metrics: [
      metric('Mean sleep', 'h', d.mean, d.count),
      metric('Sleep variability', 'SD h', d.stdDev, d.count),
      metric('Bedtime variability', 'SD min', bed.stdDev, bed.count),
      metric('Wake time variability', 'SD min', wake.stdDev, wake.count),
      metric('Recovery check-ins', 'entries', recovery.length, recovery.length),
      metric('Recovery logging', '% of days', (100 * new Set(recovery.map((v) => v.date)).size) / length(p), recovery.length, false),
      metric('Mean energy', 'rating / 10', r.energy.mean, r.energy.count, false),
      metric('Mean fatigue', 'rating / 10', r.fatigue.mean, r.fatigue.count, false),
    ],
    plots,
    tableHeaders: ['Date', 'Sleep', 'Energy', 'Fatigue', 'Soreness'],
    tableRows,
    links: [{ label: 'Log Sleep & Recovery', href: '/wellness/new' }],
  };
}

export function athletic(
  ds: ScopedDatasetCache,
  p: Period,
  q: Query,
  detail: boolean,
  options?: { weightKg?: number | null; allowedSessionIds?: Set<string> | null }
): Section {
  const allowedIds = options?.allowedSessionIds ?? null;
  const includeSession = (r: { date: string; source: string; id: string }) =>
    between(r.date, p) && (!one(q, 'source') || r.source === q.source) && (!allowedIds || allowedIds.has(r.id));
  const includePhysical = (r: { date: string; source: string; sessionId: string | null }) =>
    between(r.date, p) && (!one(q, 'source') || r.source === q.source) && (!allowedIds || (r.sessionId ? allowedIds.has(r.sessionId) : true));

  const { running: r, gym: g, conditioning, mobility } = computeAthleticDevelopmentAnalytics(
    {
      physicalTraining: ds.physicalTraining().filter(includePhysical),
      activitySessions: ds.activitySessions().filter(includeSession),
      sharedWellness: { sleepRecords: [], recoveryRecords: [], nutritionRecords: [] },
    },
    { referenceDate: p.end }
  );
  const plots: Plot[] = [];

  if (detail) {
    for (const [key, title, unit, kind, higher] of [
      ['paceMinPerKm', 'Running pace', 'min/km', 'line', false],
      ['distanceKm', 'Running distance', 'km', 'bar', true],
      ['durationMinutes', 'Running duration', 'min', 'bar', null],
    ] as const) {
      plots.push({
        title,
        unit,
        kind,
        higherIsBetter: higher,
        emptyGuidance: 'Log running sessions with distance (km/m) and duration in Physical Training to chart running progression.',
        points: r.runs.flatMap((v) =>
          v[key] == null ? [] : [{ label: v.date, value: v[key]!, href: `/training/${v.sessionId}/edit` }]
        ),
      });
    }
    plots.push({
      title: 'Recorded lifting volume',
      unit: 'kg',
      kind: 'line',
      higherIsBetter: true,
      emptyGuidance: 'Log gym strength sessions with sets and total load volume (or structured exercise sets) to track lifting volume.',
      points: g.exerciseProgression.sessionVolumeSeries.flatMap((v) =>
        v.totalVolumeKg == null ? [] : [{ label: v.date, value: v.totalVolumeKg, href: `/training/${v.sessionId}/edit` }]
      ),
    });
    for (const exercise of g.exerciseProgression.exercises) {
      plots.push({
        title: `${exercise.exerciseName} · measured weight`,
        unit: 'kg',
        kind: 'line',
        higherIsBetter: true,
        points: exercise.entries.flatMap((v) =>
          v.weightKg == null ? [] : [{ label: v.date, value: v.weightKg, href: `/training/${v.sessionId}/edit` }]
        ),
      });
    }
    let fastest = Infinity;
    plots.push({
      title: 'Personal best pace in selection',
      unit: 'min/km',
      kind: 'line',
      higherIsBetter: false,
      emptyGuidance: 'Needs runs with both recorded distance and duration.',
      points: r.runs.flatMap((v) => {
        if (v.paceMinPerKm == null || v.paceMinPerKm >= fastest) return [];
        fastest = v.paceMinPerKm;
        return [{ label: v.date, value: fastest, href: `/training/${v.sessionId}/edit` }];
      }),
    });
  }

  const physRows = ds
    .physicalTraining()
    .filter(includePhysical)
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 12)
    .map((pt) => {
      const dist = pt.distanceMeters != null ? `${(pt.distanceMeters / 1000).toFixed(2)} km` : '—';
      const loadStr =
        pt.totalVolumeKg != null
          ? `${pt.totalVolumeKg} kg (${pt.setsCompleted ?? 0} sets)`
          : pt.avgHeartRateBpm != null
            ? `${pt.avgHeartRateBpm} bpm`
            : '—';
      return {
        label: pt.date,
        cells: [pt.modality.replaceAll('_', ' '), `${pt.durationMinutes} min`, dist, loadStr],
        href: pt.sessionId ? `/training/${pt.sessionId}/edit` : '/training',
      };
    });

  const weightKg = options?.weightKg ?? null;
  const diagnostics = [
    'ELEVN never estimates VO2 max or unlogged sprint/1RM metrics when raw field tests are absent.',
    weightKg != null
      ? `Current athlete profile body weight is ${weightKg} kg (single current snapshot; longitudinal weigh-in history is not tracked as a time series yet).`
      : 'Add current body weight in Athlete Profile to surface weight context here.',
  ];

  return {
    key: 'athletic',
    title: 'Athletic development',
    reportSectionCode: 'D',
    question: 'How are my measured running, lifting, conditioning, and mobility outputs progressing?',
    note: 'Pace requires both distance and duration. Compare runs of similar distance and terrain. Log running distance or strength sets/weights with a training session to populate progression charts.',
    diagnostics,
    metrics: [
      metric('Running distance', 'km', r.totalDistanceKm, r.distanceRecordedCount),
      metric('Running duration', 'min', r.sessionCount ? r.totalDurationMinutes : null, r.sessionCount),
      metric('Distance-weighted pace', 'min/km', r.avgPaceMinPerKm, r.paceRecordedCount),
      metric('Fastest recorded pace', 'min/km', r.fastestPaceMinPerKm, r.paceRecordedCount),
      metric('Longest recorded run', 'km', r.longestRunKm, r.distanceRecordedCount),
      metric('Recorded lifting volume', 'kg', g.totalVolumeKg, g.volumeRecordedCount),
      metric('Recorded sets', 'sets', g.totalSetsCompleted, g.setsRecordedCount),
      metric('Conditioning duration', 'min', conditioning.sessionCount ? conditioning.totalDurationMinutes : null, conditioning.sessionCount),
      metric('Mobility sessions', 'sessions', mobility.sessionCount || null, mobility.sessionCount),
      ...(weightKg != null ? [metric('Profile body weight', 'kg', weightKg, 1, false)] : []),
    ],
    plots,
    tableHeaders: ['Date', 'Modality', 'Duration', 'Distance', 'Volume / HR'],
    tableRows: physRows,
    links: [{ label: 'Record training', href: '/training/new' }],
  };
}
