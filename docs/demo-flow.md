# ELEVN — Five-Minute Product Demonstration Flow (18-Step E2E)

> **Target Environment:** Isolated **DEMO** mode (`Arjun Mehta` · `demo-athlete-001`, `data_class = 'DEMO'`).  
> **Safety Guarantee:** Real athlete data (`athlete-primary`, `data_class = 'REAL'`) remains 100% isolated and uncontaminated throughout the demo.

---

## Preparation (Before Starting Timer)
1. Confirm clean DB demo seed if needed (`npm run seed` — clears/recreates only `DEMO` rows).
2. Run app (`npm run dev` or `npm run build && npm start`) and open `http://localhost:3000`.
3. In the left sidebar **Environment Switcher**, click **Demo** and verify badge shows `DEMO` (`Arjun Mehta`).

---

## Minute 0:00 – 1:00 · Athlete Profile & Multi-Domain Telemetry Entry (Steps 1–5)
- **Step 1 (0:00) — Open Athlete Profile (`/profile`):**
  Show Arjun Mehta's Club All-rounder profile, anthropometric dimensions, and active **Athlete Development Goals** across Cricket (`batting`), Athletic Development (`conditioning`), and Recovery (`sleep_consistency`), noting verified pre-start baselines and real-time consistency tracking (and zero arbitrary percentages when unmeasured).
- **Step 2 (0:15) — Log a Cricket Match (`/matches/new`):**
  Enter a `Leather` · `Ground` · `Turf` · `T20` (`20 overs`) match (e.g., `66 (40)` with `6 fours, 3 sixes`, bowling `3.4 overs` = 22 legal balls for `22` runs & `3` wickets, `2 catches`). Point out real-time integer ball validation (`.0`–`.5` only).
- **Step 3 (0:35) — Log Cricket Skill Training (`/training/new`):**
  Log `batting` nets (`60 min`, `RPE 6`, `Moderate`), optionally selecting the T20 Strike Rate **Development Goal** in `"Link to Development Goal"`, saving cleanly into Domain 6 (`cricket_skill_training`).
- **Step 4 (0:45) — Log Physical Training (`/training/new`):**
  Log `gym` (`50 min`, `RPE 8`, `High`), demonstrating automatic Domain 7 separation (`physical_training`) without polluting Cricket Skill training metrics.
- **Step 5 (0:55) — Enter Sleep & Recovery (`/wellness/new`):**
  Enter restorative sleep (`8.1h`, quality `5/5`) and morning readiness check-in (`Energy 9`, `Fatigue 2`, `Soreness 2`, `Stress 2`).

---

## Minute 1:00 – 2:15 · Unified Timeline, Separated Analytics & Baselines (Steps 6–9)
- **Step 6 (1:00) — View Unified Athlete Timeline (`/timeline`):**
  Inspect chronological stream unifying matches, cricket nets, physical gym/runs, sleep, recovery, nutrition, and generated insights under single-athlete `DEMO` isolation.
- **Step 7 (1:20) — View Cricket Performance Analytics (`/matches/[id]` & `/api/analytics/cricket?env=demo`):**
  Open the logged match detail card to show Batting SR, Boundary %, True Base-6 Bowling Economy (`3.4 ov = 22 balls`), Fielding summary, and strict **Cohort Context Isolation** separating Leather Ground T20 from Box-Turf Tennis matches.
- **Step 8 (1:40) — View Athletic Development Analytics (`/training` & `/api/analytics/athletic?env=demo`):**
  Show separate Service B metrics: gym session volume/load, running distance & pace, session RPE, rolling 7d/28d load & ACWR — noting unrated sessions never default to RPE 5 or 0.
- **Step 9 (2:00) — View Personal Baselines (`/report` & `/api/analytics/baselines?env=demo`):**
  Show `7d` / `14d` / `28d` Mean, Median, Rolling Average, StdDev, EWMA, Percentiles, Deviation %, and Trend Direction alongside sample counts (`n`) and historical window bounds.

---

## Minute 2:15 – 4:15 · Triggers, Evidence, Confidence & Interactive Intelligence (Steps 10–17)
- **Step 10 (2:15) — Open Event-Driven Intelligence (`/insights`):**
  Show the **Immediate** recommendation triggered right after match creation (`target_domain: cricket`, `scopeMode: targeted_record_only` without running an unnecessary full historical rescan).
- **Step 11 (2:30) — Open Daily Intelligence (`/insights`):**
  Inspect the **Daily** recommendation banner & schedule status covering daily activity, cricket/physical workload split, sleep, recovery, and nutrition completeness.
- **Step 12 (2:45) — Open Weekly Intelligence (`/insights`):**
  Inspect the **Weekly** synthesis recommendation (`Weekly Trend: Consolidate Leather Ground T20 Strike Rate Rebound`) comparing weekly metrics against the prior week.
- **Step 13 (3:00) — Inspect Supporting Evidence (`/insights`):**
  Open any recommendation to review its **Observation**, **Reasoning**, numeric **Supporting Evidence** bullets, **Monitoring Metric**, and aligned **Relevant Goal** (plus right-hand fresh DB evidence breakdown with comparable sessions & statistical findings).
- **Step 14 (3:15) — Inspect Confidence (`/insights` & `/matches/[id]`):**
  Point out the deterministic confidence badge (`high` / `moderate` / `low` / `insufficient`) computed across Sample Size, Data Quality, Consistency, Context Relevance, and Statistical Uncertainty, explicitly highlighting limitations and non-causation.
- **Step 15 (3:30) — Open a Recommendation (`/insights`):**
  Review `Immediate` / `Daily` / `Weekly` filters and inspect the actionable suggestion cleanly.
- **Step 16 (3:40) — Ask a Follow-Up Question in the Same Intelligence Section (`/insights`):**
  Click **"Ask ELEVN About This"** on the opened recommendation (or click **"Discuss Goal"** / `"How are my goals progressing and what should I adjust?"`) to show fresh DB evidence retrieval, persisted conversation session continuity, Groq narrative explanation, Hallucination/Causation safeguards (or instant deterministic fallback if Groq API is disabled/offline).
- **Step 17 (4:05) — Accept a Recommendation (`/insights`):**
  Add an optional athlete feedback note and click **Accepted**. Highlight status transition history (`new → accepted`) and observational non-causation note.

---

## Minute 4:15 – 5:00 · Subsequent Monitoring & Isolation Verification (Step 18 + Proof)
- **Step 18 (4:15) — Monitor Subsequent Measurements (`/matches/new`, `/profile`, `/insights`):**
  Return to `/profile` or `/insights` to show newly logged matches/sessions feeding live **Goal Progress**, **Weekly Consistency %**, **Suggested Adjustments**, and recommendation outcome tracking (`observational tracking only`) without ever assuming causation or fabricating percentages when baseline/post-start data is absent.
- **Environment Isolation Check (4:45):**
  Toggle sidebar Environment Switcher back from **Demo** to **Real** (`athlete-primary`), proving Demo inputs and Intelligence sessions had zero effect on the Real athlete's workspace.
