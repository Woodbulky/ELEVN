import { notFound } from 'next/navigation';
import { getGoalDetail } from '@/actions/goals';
import { GoalDetailClient } from '@/components/goals/GoalDetailClient';
import { PageErrorCard } from '@/components/ui/PageErrorCard';
import {
  getReturnLabel,
  pickFirstSearchParam,
  sanitizeReturnPath,
  type QueryParamValue,
} from '@/lib/navigation/safe-return';

export const dynamic = 'force-dynamic';

export default async function GoalDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, QueryParamValue>>;
}) {
  const { id } = await params;
  const sp = searchParams ? await searchParams : {};
  const returnTo = sanitizeReturnPath(pickFirstSearchParam(sp.returnTo), '/goals');
  const returnLabel = getReturnLabel(returnTo, 'Goals');

  const result = await getGoalDetail(id);
  if (!result.success) {
    return (
      <PageErrorCard
        title="Goal Detail"
        message={result.error || 'Failed to load development goal.'}
        category={result.category}
        backHref={returnTo}
        backLabel={`Back to ${returnLabel}`}
      />
    );
  }

  if (!result.data) {
    notFound();
  }

  return (
    <GoalDetailClient
      initialDetail={result.data}
      returnTo={returnTo}
      returnLabel={returnLabel}
    />
  );
}
