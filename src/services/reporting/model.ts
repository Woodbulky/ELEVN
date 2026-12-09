export const views = {
  overview: 'Performance overview',
  cricket: 'Cricket analytics',
  training: 'Training analytics',
  athletic: 'Athletic development',
  recovery: 'Recovery analytics',
  nutrition: 'Nutrition analytics',
  relationships: 'Performance relationships',
  goals: 'Goal progress',
  reports: 'Performance report',
};
export type View = keyof typeof views;
export type Query = Record<string, string | string[] | undefined>;
export type Period = { start: string; end: string };
export type Metric = {
  name: string;
  unit: string;
  value: number | null;
  n: number;
  relative?: boolean;
};

export type PlotKind = 'bar' | 'line' | 'scatter' | 'stacked' | 'distribution' | 'calendar';
export type SeriesStackItem = { name: string; value: number; colorVar?: string };
export type Point = {
  label: string;
  value: number;
  href?: string;
  note?: string;
  x?: number;
  stack?: SeriesStackItem[];
};
export type Plot = {
  title: string;
  unit: string;
  points: Point[];
  xLabel?: string;
  kind?: PlotKind;
  baseline?: number | null;
  baselineLabel?: string;
  target?: number | null;
  targetLabel?: string;
  higherIsBetter?: boolean | null;
  emptyGuidance?: string;
};

export type SectionDetailRow = {
  label: string;
  cells: string[];
  badge?: string;
  tone?: 'good' | 'warn' | 'muted';
  href?: string;
};

export type Section = {
  key: string;
  title: string;
  reportSectionCode?: string;
  question?: string;
  note: string;
  metrics: Metric[];
  plots: Plot[];
  links?: { label: string; href: string }[];
  tableHeaders?: string[];
  tableRows?: SectionDetailRow[];
  diagnostics?: string[];
};

export interface ReportSectionExtension {
  readonly sectionId: string;
  readonly title: string;
  readonly supportedViews: readonly View[];
  readonly reportSectionCode?: string;
  buildSection(context: {
    athleteId: string;
    dataClass: import('@/types').DataClass;
    window: Period;
    between: (date: string, p: Period) => boolean;
    makeMetric: (name: string, unit: string, value: number | null, n: number, relative?: boolean) => Metric;
  }): Section | null;
}

export const presets = {
  '7': 'Last 7 days',
  '14': 'Last 14 days',
  '30': 'Last 30 days',
  '90': 'Last 90 days',
  '6m': 'Last 6 months',
  '12m': 'Last 12 months',
  month: 'Calendar month',
  all: 'All time',
  custom: 'Custom dates',
};

export const one = (q: Query, k: string) => (typeof q[k] === 'string' ? (q[k] as string) : '');

export function isDay(s: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || s < '1900-01-01') return false;
  const d = new Date(`${s}T12:00:00Z`);
  return Number.isFinite(+d) && d.toISOString().slice(0, 10) === s;
}

export function shift(s: string, days: number) {
  const d = new Date(`${s}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function length(p: Period) {
  return Math.round((Date.parse(p.end) - Date.parse(p.start)) / 86400000) + 1;
}

export function period(q: Query, today: string, first: string) {
  const range = one(q, 'range') || '30';
  const end = one(q, 'end') || today;
  if (!Object.hasOwn(presets, range) || !isDay(end) || end > today) {
    throw Error('Choose a valid reporting period ending on or before today.');
  }
  let start: string;
  if (range === 'custom') start = one(q, 'start');
  else if (range === 'all') start = first < end ? first : end;
  else if (range === 'month') start = `${end.slice(0, 7)}-01`;
  else if (range.endsWith('m')) {
    const d = new Date(`${end}T12:00:00Z`);
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() - Number(range.slice(0, -1)));
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, last));
    start = shift(d.toISOString().slice(0, 10), 1);
  } else {
    start = shift(end, 1 - Number(range));
  }
  if (!isDay(start) || start > end) {
    throw Error('Enter a valid start date on or before the end date.');
  }
  const days = length({ start, end });
  const previous =
    range === 'all' || one(q, 'compare') === 'off'
      ? null
      : { start: shift(start, -days), end: shift(start, -1) };
  return { start, end, previous, range, days };
}

export function between(date: string, p: Period) {
  return date >= p.start && date <= p.end;
}

export function metric(
  name: string,
  unit: string,
  value: number | null,
  n: number,
  relative = true
): Metric {
  return {
    name,
    unit,
    value: value != null && Number.isFinite(value) ? Math.round(value * 100) / 100 : null,
    n,
    relative,
  };
}

export function difference(now: Metric, old?: Metric) {
  if (now.value == null || old?.value == null || !old.n || !now.n) return null;
  const delta = now.value - old.value;
  return { delta, percent: now.relative !== false && old.value > 0 ? (delta / old.value) * 100 : null };
}

export type MetricPolarity = 'higher' | 'lower' | 'neutral';

/**
 * Semantic directionality so UI never equates rising training load or rising bowling economy with improvement.
 */
export function metricImprovementPolarity(name: string): MetricPolarity {
  const n = name.toLowerCase();
  if (
    n.includes('economy') ||
    n.includes('bowling average') ||
    n.includes('bowling strike rate') ||
    n.includes('pace') ||
    n.includes('fatigue') ||
    n.includes('soreness') ||
    n.includes('stress') ||
    n.includes('missing rpe') ||
    n.includes('variability') ||
    n.includes('balls per boundary') ||
    n.includes('without measured progress') ||
    n.includes('runs conceded')
  ) {
    return 'lower';
  }
  if (
    n.includes('batting average') ||
    n.includes('recent batting average') ||
    n.includes('strike rate') ||
    n.includes('highest score') ||
    n.includes('runs per innings') ||
    n.includes('wickets') ||
    n.includes('catches') ||
    n.includes('run-outs') ||
    n.includes('stumpings') ||
    n.includes('fielding dismissals') ||
    n.includes('mean sleep') ||
    n.includes('mean energy') ||
    n.includes('verified progress')
  ) {
    return 'higher';
  }
  return 'neutral';
}

export function evaluateDeltaTone(name: string, delta: number): 'favorable' | 'unfavorable' | 'neutral' {
  if (!Number.isFinite(delta) || Math.abs(delta) < 1e-6) return 'neutral';
  const polarity = metricImprovementPolarity(name);
  if (polarity === 'neutral') return 'neutral';
  const improved = polarity === 'higher' ? delta > 0 : delta < 0;
  return improved ? 'favorable' : 'unfavorable';
}

export function groups<T>(items: T[], key: (item: T) => string) {
  const buckets = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    let list = buckets.get(k);
    if (!list) {
      list = [];
      buckets.set(k, list);
    }
    list.push(item);
  }
  return buckets;
}

export const fmt = (n: number | null | undefined) =>
  n == null ? '—' : new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 }).format(n);
