import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { initializeDatabase } from '@/lib/db/init';
import * as schema from '@/lib/db/schema';
import { validateMatchInput, validateTrainingInput } from '@/lib/validation/schemas';
import {
  createMatchForScope,
  createTrainingSessionForScope,
  updateMatchForScope,
  updateTrainingSessionForScope,
} from '@/services/data';
import { calculateTrainingLoad } from '@/engines/training-load';

const NOW_ISO = '2026-06-15T10:00:00.000Z';

function makeScope() {
  const sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  initializeDatabase(sqlite);
  const db = drizzle(sqlite, { schema });
  db.insert(schema.athletes)
    .values({
      id: 'ath-unrated',
      name: 'Unrated Athlete',
      playingRole: 'All-rounder',
      dataClass: 'REAL',
      source: 'manual',
      recordStatus: 'active',
      recordedAt: NOW_ISO,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    })
    .run();
  return { athleteId: 'ath-unrated', dataClass: 'REAL' as const, sqlite, db };
}

const BASE_MATCH = {
  date: '2026-06-11',
  ownTeamName: 'Elevn CC',
  opponent: 'Unrated XI',
  format: 'T20',
  matchEnvironment: 'GROUND',
  venue: 'Central Oval',
  result: 'WON',
  ballType: 'LEATHER',
  pitchType: 'TURF',
};

describe('AUD-02 / AUD-04: unrated self-ratings are stored as null, never as a silent default', () => {
  it('validation accepts null match ratings and a null training RPE', () => {
    const m = validateMatchInput({ ...BASE_MATCH, energyRating: null, fatigueRating: null, confidenceRating: null, matchIntensity: null });
    assert.equal(m.success, true);
    const t = validateTrainingInput({ date: '2026-06-10', durationMinutes: 45, activityType: 'batting', rpe: null });
    assert.equal(t.success, true);
    const bad = validateTrainingInput({ date: '2026-06-10', durationMinutes: 45, activityType: 'batting', rpe: 0 });
    assert.equal(bad.success, false);
  });

  it('saves an unrated match and clears a previously saved rating on edit', async () => {
    const scope = makeScope();
    const created = await createMatchForScope({ ...BASE_MATCH, energyRating: null, fatigueRating: null, confidenceRating: null, matchIntensity: null }, scope);
    assert.equal(created.success, true);
    if (!created.success) return;
    assert.equal(created.data.match.energyRating, null);
    assert.equal(created.data.match.matchIntensity, null);

    const rated = await updateMatchForScope(created.data.match.id, { ...BASE_MATCH, energyRating: 7, confidenceRating: 6 }, scope);
    assert.equal(rated.success, true);
    if (!rated.success) return;
    assert.equal(rated.data.match.energyRating, 7);

    const cleared = await updateMatchForScope(created.data.match.id, { ...BASE_MATCH, energyRating: null, confidenceRating: 6 }, scope);
    assert.equal(cleared.success, true);
    if (!cleared.success) return;
    assert.equal(cleared.data.match.energyRating, null);
    assert.equal(cleared.data.match.confidenceRating, 6);
  });

  it('saves an unrated training session that counts toward duration but not load', async () => {
    const scope = makeScope();
    const created = await createTrainingSessionForScope(
      { date: '2026-06-10', durationMinutes: 45, activityType: 'batting', intensity: 'Moderate', rpe: null },
      scope
    );
    assert.equal(created.success, true);
    if (!created.success) return;
    assert.equal(created.data.rpe, null);

    const load = calculateTrainingLoad([created.data], '2026-06-11');
    assert.equal(load.totalDuration7d, 45);
    assert.equal(load.unratedSessions7d, 1);
    assert.equal(load.load7d, 0);

    const rated = await updateTrainingSessionForScope(
      created.data.id,
      { date: '2026-06-10', durationMinutes: 45, activityType: 'batting', rpe: 6, expectedUpdatedAt: created.data.updatedAt ?? undefined },
      scope
    );
    assert.equal(rated.success, true);
    if (rated.success) assert.equal(rated.data.rpe, 6);
  });

  it('forms no longer pre-fill match ratings at 5 and offer an unrated RPE choice', () => {
    const matchForm = fs.readFileSync(path.join(process.cwd(), 'src/components/matches/MatchForm.tsx'), 'utf8');
    assert.ok(!/energyRating \?\? 5/.test(matchForm));
    assert.ok(matchForm.includes("'Not rated'"));
    const trainingForm = fs.readFileSync(path.join(process.cwd(), 'src/components/training/TrainingForm.tsx'), 'utf8');
    assert.ok(trainingForm.includes('training-rpe-unrated'));
    assert.ok(trainingForm.includes('rpe: rpeUnrated ? null : rpe'));
  });
});
