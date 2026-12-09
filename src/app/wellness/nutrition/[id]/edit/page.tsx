import { notFound } from 'next/navigation';
import { getNutritionRecord } from '@/actions/wellness';
import EditNutritionForm from '@/components/wellness/EditNutritionForm';
import { PageErrorCard } from '@/components/ui/PageErrorCard';
import { getReturnLabel, pickFirstSearchParam, sanitizeReturnPath, type QueryParamValue } from '@/lib/navigation/safe-return';

export const dynamic = 'force-dynamic';

export default async function EditNutritionPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, QueryParamValue>>;
}) {
  const { id } = await params;
  const sp = searchParams ? await searchParams : {};
  const returnTo = sanitizeReturnPath(pickFirstSearchParam(sp.returnTo), '/wellness');
  const result = await getNutritionRecord(id);

  if (!result.success) {
    if (result.category === 'NOT_FOUND') {
      notFound();
    }
    return (
      <PageErrorCard
        title="Edit Nutrition Record"
        message={result.error || 'Failed to load nutrition record.'}
        category={result.category}
        backHref={returnTo}
        backLabel={`Back to ${getReturnLabel(returnTo, 'Wellness')}`}
      />
    );
  }

  return <EditNutritionForm record={result.data} returnTo={returnTo} />;
}
