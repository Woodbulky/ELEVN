import { notFound } from 'next/navigation';
import { getMatch } from '@/actions/matches';
import MatchForm from '@/components/matches/MatchForm';
import { PageErrorCard } from '@/components/ui/PageErrorCard';
import {
  getReturnLabel,
  pickFirstSearchParam,
  sanitizeReturnPath,
  type QueryParamValue,
} from '@/lib/navigation/safe-return';

export default async function EditMatchPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, QueryParamValue>>;
}) {
  const { id } = await params;
  const sp = searchParams ? await searchParams : {};
  const returnTo = sanitizeReturnPath(pickFirstSearchParam(sp.returnTo), `/matches/${id}`);
  const result = await getMatch(id);

  if (!result.success) {
    if (result.category === 'NOT_FOUND') {
      notFound();
    }
    return (
      <PageErrorCard
        title="Edit Match"
        message={result.error || 'Failed to load match.'}
        category={result.category}
        backHref={returnTo}
        backLabel={`Back to ${getReturnLabel(returnTo, 'Matches')}`}
      />
    );
  }

  return <MatchForm existing={result.data} returnTo={returnTo} />;
}
