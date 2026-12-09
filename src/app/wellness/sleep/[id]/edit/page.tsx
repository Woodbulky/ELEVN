import { notFound } from 'next/navigation';
import { getSleepRecord } from '@/actions/wellness';
import EditSleepForm from '@/components/wellness/EditSleepForm';
import { PageErrorCard } from '@/components/ui/PageErrorCard';
import { getReturnLabel, pickFirstSearchParam, sanitizeReturnPath, type QueryParamValue } from '@/lib/navigation/safe-return';

export const dynamic = 'force-dynamic';

export default async function EditSleepPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, QueryParamValue>>;
}) {
  const { id } = await params;
  const sp = searchParams ? await searchParams : {};
  const returnTo = sanitizeReturnPath(pickFirstSearchParam(sp.returnTo), '/wellness');
  const result = await getSleepRecord(id);

  if (!result.success) {
    if (result.category === 'NOT_FOUND') {
      notFound();
    }
    return (
      <PageErrorCard
        title="Edit Sleep Record"
        message={result.error || 'Failed to load sleep record.'}
        category={result.category}
        backHref={returnTo}
        backLabel={`Back to ${getReturnLabel(returnTo, 'Wellness')}`}
      />
    );
  }

  return <EditSleepForm record={result.data} returnTo={returnTo} />;
}
