# ELEVN Athlete Daily Usage Guide

Practical operating guide for individual cricketers using ELEVN V1 continuously. Meaningful trends require accurate, consistent records — ELEVN never manufactures signals before enough comparable data exists.

---

## 1. Initial Setup (Once)

1. Sign in (`/login`) and complete the **6-step Onboarding Wizard (`/onboarding`)**: cricket role, batting/bowling preferences, regular match formats, level, weekly targets, and primary season focus.
2. Create **1–3 specific development goals (`/goals`)** matching your role (for example: *T20 Leather Economy <= 6.8 runs/over* or *Daily Protein >= 120g*).
3. Review the **Fieldbook Dashboard (`/`)** getting-started checklist if starting from an empty workspace.

---

## 2. Daily Cadence (~2–3 Minutes)

- **Log Training (`/training/new`):** Record cricket skill sessions (`Batting`, `Bowling`, `Fielding`) separately from physical work (`Gym`, `Running`, `Conditioning`, `Mobility`). Enter **Duration (min)** and **Session RPE (`1–10`)** when known; if unsure, leave RPE blank rather than entering `0`.
- **Log Sleep & Recovery (`/wellness/new`):** Record sleep duration, sleep quality (`1–5`), bedtime/wake times, and morning `Energy` / `Fatigue` / `Soreness` / `Stress` (`1–10`). Missing nights are skipped honestly rather than treated as `0h`.
- **Log Nutrition (`/wellness/new?tab=nutrition`):** Enter recorded meal calories, protein, carbs, fat, or hydration. Only mark full daily compliance when all meals were tracked.

---

## 3. After Every Match

1. Open **Log Match (`/matches/new`)** immediately after play while context is fresh.
2. Fill **Date**, **Venue**, **Team vs Opponent**, **Result**, and **Context Tags**: `Format` (`T20`/`ODI`/`Test`/Custom), `Ball Type` (`Leather`/`Tennis`/`Other`), `Environment` (`Ground`/`Box/Turf`), and `Pitch Type`.
3. Record exact **Batting** (`Runs`, `Balls`, `4s`, `6s`, `Not Out` vs `Out` vs `Did Not Bat`), **Bowling** (base-6 overs such as `3.2` for 3 overs and 2 legal balls, `Runs conceded`, `Wickets`), and **Fielding** (`Catches`, `Run-outs`, `Stumpings`, `Errors`).
4. Open the **Match Detail scorecard (`/matches/[id]`)**, inspect `ELEVN Analysis`, and link the match to any matching development goal.

---

## 4. Weekly Review (~5–10 Minutes)

1. Open **Intelligence Workspace (`/insights`)** to inspect generated `DAILY`/`WEEKLY` findings and evidence checkpoints.
2. Triage active **Recommendations**: mark helpful items `Accepted` -> `In Progress` -> `Completed` (adding brief outcome notes), or `Dismissed` if impractical right now.
3. Review **Training Analytics (`/performance?view=training`)** (`7d`/`14d`/`28d` AU volume balance between cricket skill work and physical load) and **Recovery Analytics (`/performance?view=recovery`)**.
4. Open **Goal Detail (`/goals/[id]`)** and record manual milestones or click **Refresh Telemetry** for metric-linked goals.

---

## 5. Monthly Review (~15 Minutes)

1. Visit **Performance Reports (`/performance?view=reports&range=30`)** (`Last 30 days` vs `Previous equal period`).
2. Compare separated cohorts cleanly on **Cricket Analytics (`/performance?view=cricket`)** without mixing `Leather`/`Ground` and `Tennis`/`Box-Turf` numbers.
3. Inspect **Performance Relationships (`/performance?view=relationships`)** once sufficient paired samples (`>= 5` observations) accumulate — remembering observed associations are patterns across your own logs, never causal proof or medical advice.
4. Click **Print / Save PDF** or **Download CSV**, and run a manual backup from **`/profile` -> Exports & Backups** (or `npm run backup:create`).
