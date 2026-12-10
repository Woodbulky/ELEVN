import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext, type AppRouterInstance } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { NextRequest } from 'next/server';
import * as schema from '@/lib/db/schema';
import { initializeDatabase } from '@/lib/db/init';
import { setupIsolatedTestAuthDb } from './helpers/auth-test-helper';
import { GET as onboardingGet, PATCH as onboardingPatch, POST as onboardingPost } from '@/app/api/onboarding/route';
import { POST as registerPost } from '@/app/api/auth/register/route';
import { POST as loginPost } from '@/app/api/auth/login/route';
import {
  completeOnboardingForScope,
  getOnboardingStateForScope,
  saveOnboardingStepForScope,
} from '@/services/onboarding/onboarding-service';
import { OnboardingWizard } from '@/components/onboarding/OnboardingWizard';
import { FirstTimeGuidanceCard } from '@/components/dashboard/FirstTimeGuidanceCard';
import { ProfileForm } from '@/app/profile/ProfileForm';
import {
  validateCompleteOnboardingInput,
  validateProfileInput,
} from '@/lib/validation/schemas';

const VALID_COMPLETE_PAYLOAD = {
  name: 'Rohan Kulkarni',
  dateOfBirth: '2004-04-18',
  country: 'India',
  city: 'Pune',
  heightCm: 179,
  weightKg: 73,
  primarySport: 'Cricket',
  playingRole: 'Batting all-rounder',
  battingStyle: 'Right-handed',
  bowlingStyle: 'Right-arm off-spin',
  preferredBattingPosition: 'Middle Order (4-5)',
  primaryFormats: ['T20', 'ODI'],
  experienceLevel: 'Club',
  teamOrAcademy: 'Deccan Cricket Academy',
  yearsExperience: 5,
  trainingEnvironment: 'Club',
  developmentPriorities: ['improve_batting', 'improve_speed_conditioning', 'improve_recovery'],
  primaryGoalTitle: 'Improve powerplay boundary striking consistency',
  primaryGoalTargetDate: '2027-03-31',
  primaryGoalSummary: 'Build strike rotation and pace-conditioning stability across 20-over matches.',
  cricketSessionsPerWeek: 4,
  physicalSessionsPerWeek: 3,
  avgSleepHours: 7.5,
  preferredTrainingDays: ['Tue', 'Thu', 'Sat'],
  trainingAvailability: 'Full availability',
  trainingLimitationNote: 'Managing left calf workload after heavy bowling spells.',
};

describe('Prompt 35 — Athlete Onboarding & First-Time User Experience', () => {
  it('enforces unauthenticated 401 and cross-athlete 403 isolation on onboarding endpoints', async () => {
    const iso1 = setupIsolatedTestAuthDb('elevn-p35-auth');
    try {
      // 10. Unauthenticated GET / PATCH / POST all return 401
      const unauthGet = await onboardingGet(new NextRequest('http://127.0.0.1:3000/api/onboarding'));
      assert.equal(unauthGet.status, 401);

      const unauthPatch = await onboardingPatch(
        new NextRequest('http://127.0.0.1:3000/api/onboarding', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ step: 1, data: { name: 'Hack' } }),
        })
      );
      assert.equal(unauthPatch.status, 401);

      const unauthPost = await onboardingPost(
        new NextRequest('http://127.0.0.1:3000/api/onboarding', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(VALID_COMPLETE_PAYLOAD),
        })
      );
      assert.equal(unauthPost.status, 401);

      // Register a second isolated user & test cross-athlete modification rejection (403)
      const regRes = await registerPost(
        new NextRequest('http://127.0.0.1:3000/api/auth/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            email: 'second-athlete@elevn.test',
            name: 'Second Athlete',
            password: 'Password123',
          }),
        })
      );
      assert.equal(regRes.status, 201);
      const regBody = (await regRes.json()) as {
        onboardingStatus: string;
        user: { athleteId: string };
      };
      assert.equal(regBody.onboardingStatus, 'not_started');

      // 9. Primary authenticated user cannot target second user's athleteId
      const spoofedReq = new NextRequest('http://127.0.0.1:3000/api/onboarding', {
        method: 'PATCH',
        headers: {
          cookie: iso1.cookieHeader,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          athleteId: regBody.user.athleteId,
          step: 1,
          data: { name: 'Tampered' },
        }),
      });
      const spoofedRes = await onboardingPatch(spoofedReq);
      assert.equal(spoofedRes.status, 403);
    } finally {
      iso1.cleanup();
    }
  });

  it('supports leave-midway draft persistence, login resume, validation rules, and idempotent completion', async () => {
    const iso = setupIsolatedTestAuthDb('elevn-p35-flow');
    try {
      // Register brand-new athlete account after iso has already registered user #1
      const regRes = await registerPost(
        new NextRequest('http://127.0.0.1:3000/api/auth/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            email: 'newcomer@elevn.test',
            name: 'Aarav Patel',
            password: 'Password123',
          }),
        })
      );
      assert.equal(regRes.status, 201);
      const regCookie = regRes.headers.get('set-cookie')?.split(';')[0] ?? '';
      assert.ok(regCookie.includes('elevn_session='));
      const regData = (await regRes.json()) as {
        onboardingStatus: string;
        user: { athleteId: string };
      };
      assert.equal(regData.onboardingStatus, 'not_started');

      // 2. Save Step 1 & Step 2 partial steps, then stop midway (onboardingStep = 3, in_progress)
      const step1Res = await onboardingPatch(
        new NextRequest('http://127.0.0.1:3000/api/onboarding', {
          method: 'PATCH',
          headers: { cookie: regCookie, 'content-type': 'application/json' },
          body: JSON.stringify({
            step: 1,
            currentStep: 2,
            data: {
              name: 'Aarav Patel',
              dateOfBirth: '2005-09-12',
              country: 'India',
              city: 'Ahmedabad',
              heightCm: 176,
              weightKg: 68,
            },
          }),
        })
      );
      assert.equal(step1Res.status, 200);

      const step2Res = await onboardingPatch(
        new NextRequest('http://127.0.0.1:3000/api/onboarding', {
          method: 'PATCH',
          headers: { cookie: regCookie, 'content-type': 'application/json' },
          body: JSON.stringify({
            step: 2,
            currentStep: 3,
            data: {
              playingRole: 'Batter',
              battingStyle: 'Left-handed',
              primaryFormats: ['T20', 'BOX_TURF'],
            },
          }),
        })
      );
      assert.equal(step2Res.status, 200);

      // 3. Return via login and confirm saved progress resumes cleanly at Step 3
      const loginRes = await loginPost(
        new NextRequest('http://127.0.0.1:3000/api/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: 'newcomer@elevn.test', password: 'Password123' }),
        })
      );
      assert.equal(loginRes.status, 200);
      const loginJson = (await loginRes.json()) as { onboardingStatus: string };
      assert.equal(loginJson.onboardingStatus, 'in_progress');
      const resumedCookie = loginRes.headers.get('set-cookie')?.split(';')[0] ?? regCookie;

      const resumedGet = await onboardingGet(
        new NextRequest('http://127.0.0.1:3000/api/onboarding', {
          headers: { cookie: resumedCookie },
        })
      );
      assert.equal(resumedGet.status, 200);
      const resumedJson = (await resumedGet.json()) as {
        data: {
          profile: {
            onboardingStatus: string;
            onboardingStep: number;
            country: string;
            city: string;
            battingStyle: string;
            primaryFormats: string[];
          };
        };
      };
      assert.equal(resumedJson.data.profile.onboardingStatus, 'in_progress');
      assert.equal(resumedJson.data.profile.onboardingStep, 3);
      assert.equal(resumedJson.data.profile.country, 'India');
      assert.equal(resumedJson.data.profile.city, 'Ahmedabad');
      assert.equal(resumedJson.data.profile.battingStyle, 'Left-hand');
      assert.deepEqual(resumedJson.data.profile.primaryFormats, ['T20', 'BOX_TURF']);

      // 6 & 7. Invalid inputs and conditional bowling check
      assert.equal(
        validateCompleteOnboardingInput({
          ...VALID_COMPLETE_PAYLOAD,
          playingRole: 'Bowler',
          bowlingStyle: 'None',
        }).success,
        false
      );
      assert.equal(
        validateCompleteOnboardingInput({
          ...VALID_COMPLETE_PAYLOAD,
          playingRole: 'Batter',
          bowlingStyle: null,
        }).success,
        true
      );
      assert.equal(
        validateCompleteOnboardingInput({
          ...VALID_COMPLETE_PAYLOAD,
          dateOfBirth: '2099-01-01',
        }).success,
        false
      );

      const badPost = await onboardingPost(
        new NextRequest('http://127.0.0.1:3000/api/onboarding', {
          method: 'POST',
          headers: { cookie: resumedCookie, 'content-type': 'application/json' },
          body: JSON.stringify({
            name: 'Aarav Patel',
            country: 'India',
            playingRole: 'Bowler',
            bowlingStyle: null,
          }),
        })
      );
      assert.equal(badPost.status, 400);

      // 1 & 8. Complete onboarding cleanly AND verify duplicate POST is strictly idempotent
      const completePayload = {
        ...VALID_COMPLETE_PAYLOAD,
        name: 'Aarav Patel',
        playingRole: 'Batter',
        battingStyle: 'Left-handed',
        bowlingStyle: null,
        primaryFormats: ['T20', 'BOX_TURF'],
      };
      const done1 = await onboardingPost(
        new NextRequest('http://127.0.0.1:3000/api/onboarding', {
          method: 'POST',
          headers: { cookie: resumedCookie, 'content-type': 'application/json' },
          body: JSON.stringify(completePayload),
        })
      );
      assert.equal(done1.status, 200);
      const done1Json = (await done1.json()) as {
        data: { profile: { onboardingStatus: string; onboardingCompletedAt: string } };
      };
      assert.equal(done1Json.data.profile.onboardingStatus, 'completed');

      const done2 = await onboardingPost(
        new NextRequest('http://127.0.0.1:3000/api/onboarding', {
          method: 'POST',
          headers: { cookie: resumedCookie, 'content-type': 'application/json' },
          body: JSON.stringify(completePayload),
        })
      );
      assert.equal(done2.status, 200);
      const done2Json = (await done2.json()) as {
        data: {
          profile: { onboardingStatus: string; onboardingCompletedAt: string };
          counts: { goals: number };
        };
      };
      assert.equal(
        done2Json.data.profile.onboardingCompletedAt,
        done1Json.data.profile.onboardingCompletedAt
      );
      assert.equal(done2Json.data.counts.goals, 1);

      // Verify zero duplicate athlete rows and zero fabricated targetValue on goal
      const athleteRows = iso.sqlite
        .prepare('SELECT id FROM athletes WHERE id = ?')
        .all(regData.user.athleteId) as Array<{ id: string }>;
      assert.equal(athleteRows.length, 1);

      const goalRow = iso.sqlite
        .prepare(
          'SELECT title, target_value, baseline_value FROM athlete_goals WHERE athlete_id = ? AND record_status = ?'
        )
        .get(regData.user.athleteId, 'active') as {
        title: string;
        target_value: number | null;
        baseline_value: number | null;
      };
      assert.equal(goalRow.title, completePayload.primaryGoalTitle);
      assert.equal(goalRow.target_value, null);
      assert.equal(goalRow.baseline_value, null);

      // Login after completion confirms onboardingStatus is 'completed' (not forced back)
      const postCompleteLogin = await loginPost(
        new NextRequest('http://127.0.0.1:3000/api/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: 'newcomer@elevn.test', password: 'Password123' }),
        })
      );
      const postCompleteJson = (await postCompleteLogin.json()) as { onboardingStatus: string };
      assert.equal(postCompleteJson.onboardingStatus, 'completed');

      // Dismiss guidance persists
      const dismissRes = await onboardingPatch(
        new NextRequest('http://127.0.0.1:3000/api/onboarding', {
          method: 'PATCH',
          headers: { cookie: resumedCookie, 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'dismiss_guidance' }),
        })
      );
      assert.equal(dismissRes.status, 200);
      const dismissJson = (await dismissRes.json()) as {
        data: { profile: { guidanceDismissed: boolean } };
      };
      assert.equal(dismissJson.data.profile.guidanceDismissed, true);
    } finally {
      iso.cleanup();
    }
  });

  it('preserves pre-Prompt-35 athlete records and matches cleanly during additive SQLite upgrade migration', () => {
    const sqlite = new Database(':memory:');
    // Simulate a legacy pre-Prompt-35 database schema + populated athlete & match records
    sqlite.exec(`
      CREATE TABLE athletes (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        name TEXT NOT NULL,
        date_of_birth TEXT,
        playing_role TEXT,
        batting_style TEXT,
        bowling_style TEXT,
        height_cm REAL,
        weight_kg REAL,
        experience_level TEXT,
        source TEXT NOT NULL DEFAULT 'manual',
        data_class TEXT NOT NULL DEFAULT 'UNKNOWN',
        measurement_units TEXT NOT NULL DEFAULT '{"height":"cm","weight":"kg"}',
        record_status TEXT NOT NULL DEFAULT 'active',
        external_id TEXT,
        source_synced_at TEXT,
        source_metadata TEXT,
        recorded_at TEXT DEFAULT (datetime('now')),
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE matches (
        id TEXT PRIMARY KEY,
        athlete_id TEXT NOT NULL REFERENCES athletes(id),
        date TEXT NOT NULL,
        format TEXT NOT NULL,
        data_class TEXT NOT NULL DEFAULT 'REAL',
        record_status TEXT NOT NULL DEFAULT 'active',
        source TEXT NOT NULL DEFAULT 'manual',
        measurement_units TEXT NOT NULL DEFAULT '{}',
        recorded_at TEXT DEFAULT (datetime('now')),
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now'))
      );
      INSERT INTO athletes (id, name, date_of_birth, playing_role, batting_style, bowling_style, experience_level, data_class)
      VALUES ('athlete-primary', 'Existing Pro', '2003-02-10', 'All-rounder', 'Right-hand', 'Right-arm fast', 'District', 'REAL');
      INSERT INTO matches (id, athlete_id, date, format, data_class)
      VALUES ('legacy-match-1', 'athlete-primary', '2026-01-15', 'T20', 'REAL');
    `);

    // 4 & 13. Run safe additive migration
    initializeDatabase(sqlite);
    const db = drizzle(sqlite, { schema });

    const state = getOnboardingStateForScope(
      { athleteId: 'athlete-primary', dataClass: 'REAL' },
      { db, sqlite }
    );
    assert.equal(state.profile.name, 'Existing Pro');
    assert.equal(state.profile.playingRole, 'All-rounder');
    assert.equal(state.profile.experienceLevel, 'District');
    assert.equal(state.profile.onboardingStatus, 'completed');
    assert.equal(state.counts.matches, 1);

    // Editing extended fields preserves match history and completion status
    const saved = saveOnboardingStepForScope(
      { athleteId: 'athlete-primary', dataClass: 'REAL' },
      { step: 1, data: { country: 'India', city: 'Mumbai' } },
      { db, sqlite }
    );
    assert.equal(saved.profile.onboardingStatus, 'completed');
    assert.equal(saved.profile.country, 'India');
    assert.equal(saved.profile.city, 'Mumbai');
    assert.equal(saved.counts.matches, 1);

    // Partial incomplete pre-Prompt-35 athlete without role/level enters resumable state
    sqlite
      .prepare(
        "INSERT INTO athletes (id, name, date_of_birth, data_class, record_status) VALUES ('legacy-partial', 'Partial User', '2004-01-01', 'REAL', 'active')"
      )
      .run();
    assert.equal(
      validateProfileInput({ name: 'Partial User', country: 'India', heightCm: 175 }).success,
      true
    );
    const completed = completeOnboardingForScope(
      { athleteId: 'legacy-partial', dataClass: 'REAL' },
      {
        ...VALID_COMPLETE_PAYLOAD,
        name: 'Partial User',
      },
      { db, sqlite }
    );
    assert.equal(completed.profile.onboardingStatus, 'completed');
    assert.equal(completed.profile.dateOfBirth, '2004-04-18');
    sqlite.close();
  });

  it('renders personalized first-time guidance and profile/wizard UI contracts without fabricating metrics', async () => {
    (globalThis as unknown as { React: typeof React }).React = React;
    const iso = setupIsolatedTestAuthDb('elevn-p35-dash');
    try {
      // Complete onboarding over HTTP API using authenticated session cookie
      const doneRes = await onboardingPost(
        new NextRequest('http://127.0.0.1:3000/api/onboarding', {
          method: 'POST',
          headers: { cookie: iso.cookieHeader, 'content-type': 'application/json' },
          body: JSON.stringify({
            ...VALID_COMPLETE_PAYLOAD,
            name: 'Kabir Verma',
            playingRole: 'Bowling all-rounder',
            bowlingStyle: 'Right-arm fast',
            experienceLevel: 'District',
            developmentPriorities: ['improve_bowling', 'improve_mobility'],
            primaryGoalTitle: 'Increase spell pace consistency',
          }),
        })
      );
      assert.equal(doneRes.status, 200);
      const doneBody = (await doneRes.json()) as {
        data: ReturnType<typeof getOnboardingStateForScope>;
      };

      const state = doneBody.data;
      assert.equal(state.profile.playingRole, 'Bowling all-rounder');
      assert.equal(state.profile.experienceLevel, 'District');
      assert.deepEqual(state.profile.developmentPriorities, [
        'improve_bowling',
        'improve_mobility',
      ]);
      assert.equal(state.counts.matches, 1);
      assert.equal(state.counts.sessions, 0);

      // 12. Verify FirstTimeGuidanceCard surfaces real incomplete-threshold guidance without fake metrics
      const guidanceHtml = renderToStaticMarkup(
        React.createElement(FirstTimeGuidanceCard, {
          profile: state.profile,
          counts: state.counts,
          isDemoMode: false,
        })
      );
      assert.ok(guidanceHtml.includes('Recommended next actions'));
      assert.ok(guidanceHtml.includes('Record your first training session'));
      assert.ok(guidanceHtml.includes('needs at least 3 matches, sessions or nights of sleep'));

      // Verify ProfileForm renders extended profile inputs cleanly with offline guard
      const athleteRow = iso.db
        .select()
        .from(schema.athletes)
        .all()
        .find((a) => a.id === iso.user.athleteId) ?? null;
      const profileHtml = renderToStaticMarkup(
        React.createElement(ProfileForm, { athlete: athleteRow })
      );
      assert.ok(profileHtml.includes('Kabir Verma'));
      assert.ok(profileHtml.includes('Preferred batting position'));
      assert.ok(profileHtml.includes('Development priorities'));

      // 11. Render OnboardingWizard Welcome & Review screens cleanly inside AppRouterContext
      const stubRouter: AppRouterInstance = {
        back: () => {},
        forward: () => {},
        refresh: () => {},
        push: () => {},
        replace: () => {},
        prefetch: () => {},
      };
      const baseProfile = {
        id: iso.user.athleteId,
        name: 'New Athlete',
        dateOfBirth: '2005-05-05',
        ageYears: 21,
        country: 'India',
        city: 'Pune',
        primarySport: 'Cricket',
        playingRole: 'Batter',
        battingStyle: 'Right-hand',
        bowlingStyle: 'None',
        preferredBattingPosition: 'Top Order (3)',
        primaryFormats: ['T20'],
        heightCm: 175,
        weightKg: 70,
        experienceLevel: 'Club',
        teamOrAcademy: null,
        yearsExperience: 3,
        trainingEnvironment: 'Club',
        developmentPriorities: ['improve_batting'],
        primaryGoalTitle: 'Increase boundary control',
        primaryGoalTargetDate: null,
        primaryGoalSummary: null,
        cricketSessionsPerWeek: 4,
        physicalSessionsPerWeek: 2,
        avgSleepHours: 7.5,
        preferredTrainingDays: ['Tue', 'Thu'],
        trainingAvailability: 'Full availability',
        trainingLimitationNote: null,
        onboardingStatus: 'not_started' as const,
        onboardingStep: 1,
        onboardingCompletedAt: null,
        guidanceDismissed: false,
        updatedAt: null,
      };
      const welcomeHtml = renderToStaticMarkup(
        React.createElement(
          AppRouterContext.Provider,
          { value: stubRouter },
          React.createElement(OnboardingWizard, { initialProfile: baseProfile })
        )
      );
      assert.ok(welcomeHtml.includes('Configure Your Athlete Intelligence Workspace'));
      assert.ok(!/gender/i.test(welcomeHtml));

      const reviewHtml = renderToStaticMarkup(
        React.createElement(
          AppRouterContext.Provider,
          { value: stubRouter },
          React.createElement(OnboardingWizard, {
            initialProfile: {
              ...baseProfile,
              onboardingStatus: 'in_progress',
              onboardingStep: 6,
            },
          })
        )
      );
      assert.ok(reviewHtml.includes('Review &amp; Complete'));
      assert.ok(reviewHtml.includes('Complete Setup &amp; Open Dashboard'));
      assert.ok(reviewHtml.includes('onboarding-stepper'));

      const wizardSource = fs.readFileSync(
        path.join(process.cwd(), 'src/components/onboarding/OnboardingWizard.tsx'),
        'utf8'
      );
      assert.ok(wizardSource.includes('checkBrowserOfflineNow'));
      assert.ok(wizardSource.includes('inFlightRef'));
      assert.ok(wizardSource.includes('finally'));
    } finally {
      iso.cleanup();
    }
  });
});
