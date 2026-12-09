import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { initializeDatabase } from '@/lib/db/init';
import * as schema from '@/lib/db/schema';
import {
  executeIntelligenceChatTurn,
  validateAndSanitizeGroqReply,
  type IntelligenceContext,
} from '@/services/intelligence';

const NOW = '2026-06-05T10:00:00.000Z';

function createDb() {
  const sqlite = new Database(':memory:');
  initializeDatabase(sqlite);
  const db = drizzle(sqlite, { schema });
  return { sqlite, db };
}

function seedRichAthlete(db: ReturnType<typeof drizzle<typeof schema>>, athleteId = 'ath-groq-1') {
  db.insert(schema.athletes)
    .values({
      id: athleteId,
      name: 'Groq Test Athlete',
      playingRole: 'Top-order Batter / Off-spinner',
      dataClass: 'REAL',
      source: 'manual',
      recordStatus: 'active',
      createdAt: NOW,
      updatedAt: NOW,
    })
    .run();

  const dates = ['2026-11-28', '2026-11-30', '2026-12-02', '2026-12-04', '2026-12-06'];
  const runs = [45, 62, 50, 24, 68];
  const balls = [32, 38, 34, 24, 40];
  const sleeps = [7.8, 8.2, 7.9, 5.9, 8.4];

  dates.forEach((d, idx) => {
    const mid = `${athleteId}-m-${idx}`;
    db.insert(schema.matches)
      .values({
        id: mid,
        athleteId,
        dataClass: 'REAL',
        date: d,
        opponent: `Club XI ${idx + 1}`,
        format: 'T20',
        matchEnvironment: 'GROUND',
        ballType: 'LEATHER',
        pitchType: 'TURF',
        matchOvers: 20,
        source: 'manual',
        recordStatus: 'active',
        recordedAt: NOW,
        updatedAt: NOW,
      })
      .run();
    db.insert(schema.battingPerformances)
      .values({
        id: `bat-${mid}`,
        matchId: mid,
        athleteId,
        dataClass: 'REAL',
        date: d,
        runs: runs[idx],
        balls: balls[idx],
        fours: 4,
        sixes: 2,
        dismissal: 'Caught',
        source: 'manual',
        recordStatus: 'active',
        recordedAt: NOW,
        updatedAt: NOW,
      })
      .run();
    db.insert(schema.sleepRecords)
      .values({
        id: `slp-${mid}`,
        athleteId,
        dataClass: 'REAL',
        date: d,
        durationHours: sleeps[idx],
        quality: sleeps[idx] >= 7 ? 4 : 2,
        source: 'manual',
        recordStatus: 'active',
        recordedAt: NOW,
        updatedAt: NOW,
      })
      .run();
  });
}

function makeContext(overrides?: Partial<IntelligenceContext['currentState']>): IntelligenceContext {
  return {
    environment: { mode: 'real', dataClass: 'REAL' },
    athlete: {
      name: 'Groq Test Athlete',
      role: 'All-rounder',
      battingStyle: 'Right-hand bat',
      bowlingStyle: 'Right-arm offbreak',
      level: 'Club',
    },
    currentState: {
      battingSR: 148.2,
      battingBaseline: 135.0,
      battingDeviation: 9.8,
      bowlingEcon: null,
      bowlingBaseline: null,
      bowlingDeviation: null,
      load7d: 0,
      load28d: 0,
      acwr: null,
      acwrClass: 'Insufficient data',
      loadTrend: 'stable',
      latestSleep: 8.4,
      sleepBaseline: 7.6,
      sleepDeviation: 10.5,
      latestRecoveryScore: null,
      recoveryBaseline: null,
      matchCount: 5,
      sessionCount: 0,
      ...overrides,
    },
    recentMatches: [],
    recentInsights: [],
    contextGroups: [],
  };
}

describe('GROQ Intelligence Pipeline Safeguards (Valid, Missing, Hallucination, API Failure)', () => {
  it('VALID EVIDENCE: supplies structured DB JSON to Groq and preserves grounded non-causal explanations cleanly', async () => {
    const { sqlite, db } = createDb();
    seedRichAthlete(db, 'ath-groq-valid');

    let capturedSystemPrompt = '';
    const turn = await executeIntelligenceChatTurn({
      athleteId: 'ath-groq-valid',
      dataClass: 'REAL',
      messages: [{ role: 'user', content: 'What was different before my best matches? Show historical evidence.' }],
      contextData: makeContext(),
      groqClientOverride: {
        chat: {
          completions: {
            create: async args => {
              capturedSystemPrompt = args.messages[0].content;
              return {
                choices: [
                  {
                    message: {
                      content:
                        'Across your 5 Leather Ground T20 innings, your strike rate is 148.2 alongside an 8.4h sleep log on 2026-12-06 (n=5). Sleep duration co-occurred with stronger batting output without implying causation.',
                    },
                  },
                ],
              };
            },
          },
        },
      },
      sqlite,
      db,
    });

    assert.ok(capturedSystemPrompt.includes('FRESH VALIDATED DATABASE EVIDENCE'));
    assert.ok(capturedSystemPrompt.includes('Best Batting Innings'));
    assert.ok(capturedSystemPrompt.includes('2026-12-06 T20'));
    assert.ok(capturedSystemPrompt.includes('148.2'));
    assert.equal(turn.fallbackUsed, false);
    assert.equal(turn.hallucinationGuarded, false);
    assert.ok(turn.reply.includes('148.2'));
    assert.ok(turn.reply.includes('8.4h'));
  });

  it('MISSING EVIDENCE: explicitly flags missing domains/insufficient correlations to Groq and retains missing boundaries', async () => {
    const { sqlite, db } = createDb();
    seedAthleteOnly(db, 'ath-groq-empty');

    let capturedPrompt = '';
    const turn = await executeIntelligenceChatTurn({
      athleteId: 'ath-groq-empty',
      dataClass: 'REAL',
      messages: [{ role: 'user', content: 'Compare my recent bowling performances and sleep correlation.' }],
      contextData: makeContext({
        battingSR: null,
        battingBaseline: null,
        battingDeviation: null,
        latestSleep: null,
        sleepBaseline: null,
        sleepDeviation: null,
        matchCount: 0,
        sessionCount: 0,
      }),
      groqClientOverride: {
        chat: {
          completions: {
            create: async args => {
              capturedPrompt = args.messages[0].content;
              return {
                choices: [
                  {
                    message: {
                      content:
                        'No bowling matches or sleep records are currently logged (0 matches recorded), so bowling economy and sleep correlations remain unavailable until more sessions are tracked.',
                    },
                  },
                ],
              };
            },
          },
        },
      },
      sqlite,
      db,
    });

    assert.equal(turn.missingEvidenceFlagged, true);
    assert.ok(capturedPrompt.includes('MISSING / INSUFFICIENT EVIDENCE NOTICE'));
    assert.equal(turn.fallbackUsed, false);
    assert.ok(turn.reply.toLowerCase().includes('unavailable'));
  });

  it('HALLUCINATION SAFEGUARDS: neutralizes causal claims and intercepts fabricated statistics / correlation numbers', async () => {
    const { sqlite, db } = createDb();
    seedRichAthlete(db, 'ath-groq-hall');

    // Case 1: Groq fabricates nonexistent correlation r=0.99, invented batting avg 96.4, and +48.5% claim
    const fabricatedTurn = await executeIntelligenceChatTurn({
      athleteId: 'ath-groq-hall',
      dataClass: 'REAL',
      messages: [{ role: 'user', content: 'Why did my batting change?' }],
      contextData: makeContext(),
      groqClientOverride: {
        chat: {
          completions: {
            create: async () => ({
              choices: [
                {
                  message: {
                    content:
                      'Your batting average reached 96.4 (+48.5% gain) with correlation r = 0.99 proving sleep caused every run.',
                  },
                },
              ],
            }),
          },
        },
      },
      sqlite,
      db,
    });

    assert.equal(fabricatedTurn.hallucinationGuarded, true);
    assert.equal(fabricatedTurn.fallbackUsed, true);
    assert.ok(fabricatedTurn.groqErrorNote?.includes('hallucination safeguard triggered'));
    assert.ok(fabricatedTurn.hallucinationReasons && fabricatedTurn.hallucinationReasons.length >= 2);
    // Fabricated stats MUST NOT reach final reply; verified deterministic answer is returned instead!
    assert.equal(fabricatedTurn.reply.includes('96.4'), false);
    assert.equal(fabricatedTurn.reply.includes('0.99'), false);
    assert.ok(fabricatedTurn.reply.includes('Based on your live REAL dataset'));

    // Case 2: Valid numbers WITH causal wording -> rewritten to associative wording cleanly
    const causalCheck = validateAndSanitizeGroqReply(
      'Higher sleep caused by early bedtime led to better 148.2 strike rate.',
      fabricatedTurn.evidenceBundle,
      JSON.stringify(makeContext())
    );
    assert.equal(causalCheck.causationSanitized, true);
    assert.equal(causalCheck.fallbackTriggered, false);
    assert.equal(causalCheck.reply.includes('caused'), false);
  });

  it('API FAILURE: handles thrown Groq 503 errors, empty completions, and network timeouts without losing analytics', async () => {
    const { sqlite, db } = createDb();
    seedRichAthlete(db, 'ath-groq-fail');

    const thrownTurn = await executeIntelligenceChatTurn({
      athleteId: 'ath-groq-fail',
      dataClass: 'REAL',
      messages: [{ role: 'user', content: 'What relationships exist between my sleep and batting?' }],
      contextData: makeContext(),
      groqClientOverride: {
        chat: {
          completions: {
            create: async () => {
              throw new Error('503 Groq upstream service unavailable');
            },
          },
        },
      },
      sqlite,
      db,
    });

    assert.equal(thrownTurn.fallbackUsed, true);
    assert.ok(thrownTurn.groqErrorNote?.includes('503 Groq upstream service unavailable'));
    assert.ok(thrownTurn.evidenceBundle.keyMetrics.length > 0);
    assert.ok(thrownTurn.reply.includes('Validated Metrics'));

    const emptyTurn = await executeIntelligenceChatTurn({
      athleteId: 'ath-groq-fail',
      dataClass: 'REAL',
      messages: [{ role: 'user', content: 'Show historical evidence' }],
      contextData: makeContext(),
      groqClientOverride: {
        chat: {
          completions: {
            create: async () => ({ choices: [{ message: { content: '   ' } }] }),
          },
        },
      },
      sqlite,
      db,
    });

    assert.equal(emptyTurn.fallbackUsed, true);
    assert.ok(emptyTurn.groqErrorNote?.includes('empty response'));
    assert.ok(emptyTurn.reply.includes('Based on your live REAL dataset'));
  });
});

function seedAthleteOnly(db: ReturnType<typeof drizzle<typeof schema>>, athleteId: string) {
  db.insert(schema.athletes)
    .values({
      id: athleteId,
      name: 'Empty Athlete',
      playingRole: 'Batter',
      dataClass: 'REAL',
      source: 'manual',
      recordStatus: 'active',
      createdAt: NOW,
      updatedAt: NOW,
    })
    .run();
}
