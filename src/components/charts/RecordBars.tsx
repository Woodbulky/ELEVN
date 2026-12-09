interface Observation {
  date: string;
  value: number;
  context?: string;
}

const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** The calling archive supplies observations in its own newest-first order. */
export function RecordBars({ title, unit, records }: {
  title: string;
  unit: string;
  records: Observation[];
}) {
  const points = records.filter(point => Number.isFinite(point.value)).slice(0, 6).reverse();
  if (!points.length) return null;
  const top = Math.max(1, ...points.map(point => point.value));
  return (
    <figure className="record-bars card">
      <figcaption><h2>{title}</h2><span>{unit} · Latest {points.length}</span></figcaption>
      <ol>
        {points.map(({ date, value, context }, index) => (
          <li key={index} title={[date, context, value + ' ' + unit].filter(Boolean).join(' · ')}>
            <strong>{value}</strong>
            <i aria-hidden="true" style={{ height: (value / top) * 64 }} />
            <time dateTime={date}>{day.format(new Date(date + 'T00:00:00Z'))}</time>
            {context && <span className="sr-only">{context}</span>}
          </li>
        ))}
      </ol>
    </figure>
  );
}
