import { notFound } from 'next/navigation';
import { getTrainingSession } from '@/actions/training';
import { getAthleteGoals } from '@/actions/goals';
import TrainingForm from '@/components/training/TrainingForm';
import { PageErrorCard } from '@/components/ui/PageErrorCard';
import {
  getReturnLabel,
  pickFirstSearchParam,
  sanitizeReturnPath,
  type QueryParamValue,
} from '@/lib/navigation/safe-return';

export const dynamic = 'force-dynamic';

export default async function EditTrainingPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, QueryParamValue>>;
}) {
  const { id } = await params;
  const sp = searchParams ? await searchParams : {};
  const returnTo = sanitizeReturnPath(pickFirstSearchParam(sp.returnTo), '/training');
  const [result, goalsRes] = await Promise.all([
    getTrainingSession(id),
    getAthleteGoals(),
  ]);

  if (!result.success) {
    if (result.category === 'NOT_FOUND') {
      notFound();
    }
    return (
      <PageErrorCard
        title="Edit Training Session"
        message={result.error || 'Failed to load training session.'}
        category={result.category}
        backHref={returnTo}
        backLabel={`Back to ${getReturnLabel(returnTo, 'Training')}`}
      />
    );
  }

  const activeGoals = goalsRes.success
    ? goalsRes.data.filter(g => g.goalStatus === 'active')
    : [];

  return (
    <>
      {!goalsRes.success && (
        <div
          role="alert"
          style={{
            marginBottom: 'var(--space-4)',
            padding: '10px 14px',
            borderRadius: 'var(--radius-md)',
            border: '1px solid var(--color-warning)',
            background: 'var(--color-warning-soft)',
            color: 'var(--color-warning)',
            fontSize: 'var(--text-xs)',
          }}
        >
          Unable to load linked goals: {goalsRes.error}
        </div>
      )}
      <TrainingForm existing={result.data} goals={activeGoals} returnTo={returnTo} />
    </>
  );
}
