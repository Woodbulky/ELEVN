import MatchForm from '@/components/matches/MatchForm';
import { pickFirstSearchParam, sanitizeReturnPath, type QueryParamValue } from '@/lib/navigation/safe-return';

export default async function NewMatchPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, QueryParamValue>>;
}) {
  const sp = searchParams ? await searchParams : {};
  const returnTo = sanitizeReturnPath(pickFirstSearchParam(sp.returnTo), '/matches');
  return <MatchForm returnTo={returnTo} />;
}
