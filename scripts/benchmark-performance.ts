import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import Database from 'better-sqlite3';

const SCRATCH_DIR = 'C:\\Users\\Aditya Korde\\.gemini\\antigravity\\brain\\d4cefea9-a8f9-4b52-82e6-7636fe43ead1\\scratch';
const SRC_DB = path.join(process.cwd(), 'elevn.db');
const BENCH_DB = path.join(SCRATCH_DIR, `elevn-p30-bench-${Date.now()}.db`);

async function main() {
  fs.mkdirSync(SCRATCH_DIR, { recursive: true });
  const src = new Database(SRC_DB, { readonly: true });
  await src.backup(BENCH_DB);
  src.close();

  process.env.ELEVN_DB_PATH = BENCH_DB;
  const { getDb, resolveSqliteClient, closeDbConnection } = await import('@/lib/db');
  const { getMatchesForScope } = await import('@/services/data/crud-service');
  const { getCricketPerformanceAnalytics } = await import('@/services/analytics/cricket-performance');
  const { getPersonalBaselines } = await import('@/services/analytics/personal-baseline-engine');
  const { getPerformanceRelationships } = await import('@/services/analytics/performance-relationships');
  const { getSharedWellnessAnalytics } = await import('@/services/analytics/shared-wellness');
  const { getAthleticDevelopmentAnalytics } = await import('@/services/analytics/athletic-development');
  const { auditDataQuality } = await import('@/lib/data-quality/service');
  const { evaluateAllGoalsProgress } = await import('@/services/goals/goal-monitor');
  const {
    retrieveFreshQuestionEvidence,
    listStructuredInsights,
    listConversationSessions,
  } = await import('@/services/intelligence/question-evidence');
  const { listStructuredRecommendations } = await import('@/services/intelligence/recommendation-engine');

  const db = getDb();
  const sqlite = resolveSqliteClient(db);

  let queryCount = 0;
  const queryCountsByTable = new Map<string, number>();
  const origPrepare = sqlite.prepare.bind(sqlite) as (sql: string) => Database.Statement;
  (sqlite as unknown as { prepare: (sql: string) => Database.Statement }).prepare = function (sql: string) {
    const stmt = origPrepare(sql);
    const wrap = (fnName: 'get' | 'all' | 'run') => {
      const orig = stmt[fnName].bind(stmt) as (...a: unknown[]) => unknown;
      (stmt as unknown as Record<string, (...a: unknown[]) => unknown>)[fnName] = (...args: unknown[]) => {
        queryCount++;
        const m = sql.match(/(?:from|into|update)\s+["`]?([a-z_]+)/i);
        const tbl = m ? m[1] : 'other';
        queryCountsByTable.set(tbl, (queryCountsByTable.get(tbl) || 0) + 1);
        return orig(...args);
      };
    };
    wrap('get');
    wrap('all');
    wrap('run');
    return stmt;
  };

  const resetCount = () => {
    queryCount = 0;
    queryCountsByTable.clear();
  };

  const measureSync = <T>(label: string, fn: () => T) => {
    resetCount();
    const t0 = performance.now();
    const res = fn();
    const ms = Number((performance.now() - t0).toFixed(2));
    return {
      label,
      ms,
      queries: queryCount,
      topTables: Object.fromEntries([...queryCountsByTable.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)),
      res,
    };
  };

  const measureAsync = async <T>(label: string, fn: () => Promise<T>) => {
    resetCount();
    const t0 = performance.now();
    const res = await fn();
    const ms = Number((performance.now() - t0).toFixed(2));
    return {
      label,
      ms,
      queries: queryCount,
      topTables: Object.fromEntries([...queryCountsByTable.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)),
      res,
    };
  };

  const plans: Record<string, string[]> = {};
  const explain = (name: string, sql: string) => {
    plans[name] = (origPrepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>).map(r => r.detail);
  };
  explain('matches_by_athlete_class', `SELECT * FROM matches WHERE athlete_id='demo-athlete-001' AND data_class='DEMO' AND record_status='active' ORDER BY date DESC`);
  explain('batting_by_match_id_nplus1', `SELECT * FROM batting_performances WHERE match_id='m1' AND data_class='DEMO' AND record_status='active'`);
  explain('batting_batch_by_athlete_class', `SELECT * FROM batting_performances WHERE athlete_id='demo-athlete-001' AND data_class='DEMO' AND record_status='active'`);
  explain('bowling_by_match_id_nplus1', `SELECT * FROM bowling_performances WHERE match_id='m1' AND data_class='DEMO' AND record_status='active'`);
  explain('conv_msgs_by_session', `SELECT id FROM conversation_messages WHERE session_id='s1' AND athlete_id='demo-athlete-001' AND data_class='DEMO'`);
  explain('env_matches_count', `SELECT data_class, COUNT(*) FROM matches WHERE record_status='active' GROUP BY data_class`);

  const scope = { athleteId: 'demo-athlete-001', dataClass: 'DEMO' as const };
  const realScope = { athleteId: 'athlete-primary', dataClass: 'REAL' as const };
  const refDate = '2026-12-08';

  // Warmup
  await getMatchesForScope(scope);

  const runs: Array<{ label: string; ms: number; queries: number; topTables: Record<string, number> }> = [];

  for (const s of [
    await measureAsync('getMatchesForScope(DEMO)', () => getMatchesForScope(scope)),
    await measureAsync('getMatchesForScope(REAL)', () => getMatchesForScope(realScope)),
    await measureAsync('getCricketPerformanceAnalytics(DEMO)', () =>
      getCricketPerformanceAnalytics({ ...scope, referenceDate: refDate, db })
    ),
    await measureAsync('getPersonalBaselines(DEMO)', () =>
      getPersonalBaselines({ ...scope, referenceDate: refDate, db, sqlite })
    ),
    await measureAsync('getPerformanceRelationships(DEMO)', () =>
      getPerformanceRelationships({ ...scope, referenceDate: refDate, db })
    ),
    await measureAsync('getSharedWellnessAnalytics(DEMO)', () =>
      getSharedWellnessAnalytics({ ...scope, referenceDate: refDate, windowDays: 28, db })
    ),
    await measureAsync('getAthleticDevelopmentAnalytics(DEMO)', () =>
      getAthleticDevelopmentAnalytics({ ...scope, referenceDate: refDate, db })
    ),
    measureSync('auditDataQuality(DEMO)', () =>
      auditDataQuality(sqlite, scope.athleteId, scope.dataClass)
    ),
    measureSync('evaluateAllGoalsProgress(DEMO)', () =>
      evaluateAllGoalsProgress({ ...scope, referenceDate: refDate, sqlite, db })
    ),
    measureSync('evaluateAllGoalsProgress(REAL)', () =>
      evaluateAllGoalsProgress({ ...realScope, referenceDate: refDate, sqlite, db })
    ),
    measureSync('listConversationSessions(DEMO)', () =>
      listConversationSessions({ ...scope, limit: 15, sqlite, db })
    ),
    measureSync('listStructuredRecommendations(DEMO)', () =>
      listStructuredRecommendations({ ...scope, limit: 40, sqlite, db })
    ),
    measureSync('listStructuredInsights(DEMO)', () =>
      listStructuredInsights({ ...scope, limit: 15, sqlite, db })
    ),
    await measureAsync('retrieveFreshQuestionEvidence(DEMO)', () =>
      retrieveFreshQuestionEvidence({
        question: 'Why did my performance change compared to my best matches?',
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        referenceDate: refDate,
        sqlite,
        db,
      })
    ),
    await measureAsync('retrieveFreshQuestionEvidence(REAL)', () =>
      retrieveFreshQuestionEvidence({
        question: 'How is my batting strike rate vs sleep and recovery?',
        athleteId: realScope.athleteId,
        dataClass: realScope.dataClass,
        referenceDate: refDate,
        sqlite,
        db,
      })
    ),
  ]) {
    runs.push({ label: s.label, ms: s.ms, queries: s.queries, topTables: s.topTables });
  }

  console.log(JSON.stringify({ plans, runs }, null, 2));
  closeDbConnection();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.rmSync(BENCH_DB + ext, { force: true }); } catch {}
  }
}

main().catch((err) => {
  console.error('BENCH ERROR:', err);
  process.exit(1);
});
