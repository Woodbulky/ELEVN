import { getAthleteGoals } from '@/actions/goals';
import TrainingForm from '@/components/training/TrainingForm';
import { pickFirstSearchParam, sanitizeReturnPath, type QueryParamValue } from '@/lib/navigation/safe-return';

export const dynamic = 'force-dynamic';

export default async function NewTrainingPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, QueryParamValue>>;
}) {
  const sp = searchParams ? await searchParams : {};
  const returnTo = sanitizeReturnPath(pickFirstSearchParam(sp.returnTo), '/training');
  const initialGoalId = pickFirstSearchParam(sp.goalId);
  const goalsRes = await getAthleteGoals();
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
          Unable to load development goals for linking: {goalsRes.error}
        </div>
      )}
      <TrainingForm goals={activeGoals} initialGoalId={initialGoalId} returnTo={returnTo} />
    </>
  );
}
