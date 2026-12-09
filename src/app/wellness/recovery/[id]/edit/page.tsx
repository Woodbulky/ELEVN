import { notFound } from 'next/navigation';
import { getRecoveryRecord } from '@/actions/wellness';
import EditRecoveryForm from '@/components/wellness/EditRecoveryForm';
import { PageErrorCard } from '@/components/ui/PageErrorCard';
import { getReturnLabel, pickFirstSearchParam, sanitizeReturnPath, type QueryParamValue } from '@/lib/navigation/safe-return';

export const dynamic = 'force-dynamic';

export default async function EditRecoveryPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, QueryParamValue>>;
}) {
  const { id } = await params;
  const sp = searchParams ? await searchParams : {};
  const returnTo = sanitizeReturnPath(pickFirstSearchParam(sp.returnTo), '/wellness');
  const result = await getRecoveryRecord(id);

  if (!result.success) {
    if (result.category === 'NOT_FOUND') {
      notFound();
    }
    return (
      <PageErrorCard
        title="Edit Recovery Record"
        message={result.error || 'Failed to load recovery record.'}
        category={result.category}
        backHref={returnTo}
        backLabel={`Back to ${getReturnLabel(returnTo, 'Wellness')}`}
      />
    );
  }

  return <EditRecoveryForm record={result.data} returnTo={returnTo} />;
}
