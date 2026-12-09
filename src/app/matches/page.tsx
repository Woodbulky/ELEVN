import { getMatches } from '@/actions/matches';
import { buildContextLabel, extractMatchContext } from '@/engines/contextual-baseline';
import { MatchListClient } from '@/components/matches/MatchListClient';
import { ReturnActionLink } from '@/components/navigation/ReturnActionLink';
import { MatchIcon, PlusIcon } from '@/components/ui/Icons';
import { PageErrorCard } from '@/components/ui/PageErrorCard';
import {
  pickFirstSearchParam,
  type QueryParamValue,
} from '@/lib/navigation/safe-return';
import Link from 'next/link';

export const metadata = {
  title: 'Matches — ELEVN',
  description: 'Contextual match archive with format, venue, and performance telemetry',
};

export default async function MatchesPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, QueryParamValue>>;
}) {
  const sp = searchParams ? await searchParams : {};
  const initialFilters = {
    ball: pickFirstSearchParam(sp.ball),
    env: pickFirstSearchParam(sp.env),
    format: pickFirstSearchParam(sp.format),
    result: pickFirstSearchParam(sp.result).toUpperCase(),
  };

  const result = await getMatches();
  if (!result.success) {
    return (
      <PageErrorCard
        title="Matches"
        message={result.error || 'Failed to load match history.'}
        category={result.category}
        backHref="/"
        backLabel="Return to Dashboard"
      />
    );
  }
  const rawMatches = result.data;

  // Attach contextLabel to each match for the client
  const matches = rawMatches.map(({ match, batting, bowling }) => ({
    match: {
      id: match.id,
      date: match.date,
      opponent: match.opponent,
      format: match.format,
      result: match.result,
      venue: match.venue,
      ownTeamName: match.ownTeamName,
      ballType: match.ballType,
      matchEnvironment: match.matchEnvironment ?? null,
      pitchType: match.pitchType,
      matchOvers: match.matchOvers,
    },
    batting: batting ? { runs: batting.runs, balls: batting.balls, dismissal: batting.dismissal } : null,
    bowling: bowling ? { wickets: bowling.wickets, runsConceded: bowling.runsConceded, overs: bowling.overs } : null,
    contextLabel: buildContextLabel(extractMatchContext(match)),
  }));

  return (
    <div className="animate-fade-in">
      <div className="page-header">
        <div>
          <div className="page-header-eyebrow">Match Archive</div>
          <h1 className="page-title">Matches</h1>
          <p className="page-subtitle mono-num">{matches.length} match{matches.length !== 1 ? 'es' : ''} recorded</p>
        </div>
        <div className="page-actions">
          <ReturnActionLink href="/matches/new" className="btn btn-primary">
            <PlusIcon size={15} /> Log Match
          </ReturnActionLink>
        </div>
      </div>

      {matches.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-icon"><MatchIcon size={24} /></div>
          <div className="empty-state-title">No matches yet</div>
          <div className="empty-state-description">Record your first match to start building your performance profile.</div>
          <Link href="/matches/new" className="btn btn-primary">Log Your First Match</Link>
        </div>
      ) : (
        <MatchListClient matches={matches} initialFilters={initialFilters} />
      )}
    </div>
  );
}
