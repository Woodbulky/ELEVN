# ELEVN Product Demonstration Guide (V1)

Structured 8–10 minute walkthrough demonstrating ELEVN's complete intelligence loop using **strictly isolated synthetic/demo records** — never touching real `REAL`-classified athlete data in `elevn.db`.

---

## 1. Safe Environment Setup (~2 Minutes)

### Option A — Disposable Demonstration Database (Recommended)
Run a clean production build against a temporary SQLite copy without touching `elevn.db`:
```powershell
npm run build
# Set ELEVN_DB_PATH to a disposable tmp copy seeded with synthetic demo data, e.g.:
# $env:ELEVN_DB_PATH="$env:TEMP\elevn-demo-stage.db"; $env:ELEVN_ALLOW_DEMO_MODE="true"
npm run start
```
Sign in or switch header environment switcher cleanly to **DEMO** mode (uses isolated `demo-athlete-001` seeded by `src/demo/seed.ts`: `15` synthetic matches, cricket/physical sessions, sleep, recovery, nutrition, insights, and goals).

### Backup Offline Plan (No Groq Network / API Key Unset)
ELEVN runs identically during demos without external Groq connectivity: `/insights` Q&A and `/performance?view=reports` **Generate AI summary** automatically switch to deterministic verified SQLite evidence synthesis (`mode: "deterministic"`) with explicit caution notes and zero errors.

---

## 2. 6-Step Guided Walkthrough

| Step | Route | What to Show & Point Out | Expected Verified Outcome |
| :--- | :--- | :--- | :--- |
| **1. Athlete Profile & Goals** | `/` -> `/goals` | Cricket role tags (`Bowling all-rounder`, `T20`, `ODI`), development priorities, primary goal progress bar | Real DB metrics load cleanly; goals display explicit baseline, target, polarity (`higher_is_better` vs `lower_is_better`), and checkpoint source |
| **2. Data Collection** | `/matches/new`, `/training/new`, `/wellness/new` | Show context isolation fields (`Format`, `Leather`/`Tennis`, `Ground`/`Box-Turf`), base-6 overs validation, optional `RPE` (unrated != `0 AU`), and partial nutrition notes | Server-side Zod validation blocks negative/impossible entries cleanly; saves persist cleanly in SQLite WAL |
| **3. Performance Analytics** | `/performance?view=cricket&range=90` & `?view=training` | Show separate context cohorts (`Leather T20` never averaged into `Tennis Box/Turf`), batting SR/Avg trends, `AU` load split, and missing-RPE honesty banner | Filters dynamically recalculate every metric and SVG chart cleanly across mobile and desktop |
| **4. Evidence & Intelligence** | `/insights` | Show a grounded recommendation card (`SUPPORTING EVIDENCE`, alternatives, non-causal limitations) & ask `"How are my goals progressing?"` or `"What should I focus on this week?"` *(avoid leaving unrelated card focus locked if testing new topics, and explain `mlFoundation` stays honestly at `BASELINE_ONLY` on small cohorts)* | Returns grounded deterministic or Groq narration (`validateAndSanitizeGroqReply`) without fabricating ML predictions or causal proof |
| **5. Athlete Action & Goals** | `/insights` -> `/goals/[id]` | Click **Accepted** (or **Completed** with brief outcome note) on a recommendation card, then open its linked goal detail page | Recommendation status persists cleanly; Goal Detail shows baseline -> target progress without falsely claiming causation |
| **6. Performance Report** | `/performance?view=reports&range=30` | Review Sections `A–I` side-by-side comparison (`Current` vs `Prior`), click **Generate AI summary**, and click **Download CSV** | Narrative card summarizes grounded sections cleanly; CSV downloads with `no-store` header and formula-injection sanitization |

---

## 3. Truthful EDI Review Scope & Honest Q&A Preparation (`Prompt 50` Phase 47)

### Safe Claims You CAN Make Confidently
1. **Context-isolated domain analytics work end-to-end:** Base-6 overs, `not_out` exclusion, `Leather/Ground` vs `Tennis/Box-Turf` cohort separation, unpadded sleep averages, and pre-cutoff temporal baselines (`7d..all`).
2. **Real database security & integrity:** Scrypt/HMAC sessions, strict `(athleteId, dataClass, recordStatus)` tenant boundaries, `26` normalized SQLite tables (`integrity: ok`, `0` FK errors), WAL online backup & verified rollback (`233ms`), and privacy-isolated PWA shell (`/offline`, `0` leaked private routes).
3. **Honest scientific uncertainty:** Small cohorts (`n < 5` pairs or `< 18` matched-context ML rows) honestly suppress unvalidated predictions (`BASELINE_ONLY`) and block hallucinated causal prompts cleanly.

### Limitations to State Honestly If Asked
- **Do NOT claim:** live Groq API works offline without `GROQ_API_KEY`, ML actively predicts next-innings scores for `15`-match seasons (`BASELINE_ONLY`), CricHeroes/wearable syncs exist today (`schema slots deferred`), email recovery sends SMTP emails (`DEF-003` local DB token only), or Vercel serverless persists real SQLite data cleanly (persistent disk host such as Render Disk required per [../../deploy.md](../../deploy.md)).
- **Known V1 polish caveats identified in Prompt 49/50 audit:** `Recovery Score %` legacy widget still appears in Recovery UI/timeline (`AUD-01`), `/insights` still displays developer diagnostics/enums inline (`AUD-05`), and offline deterministic Q&A intent detection misses several open phrasings (`AUD-03`) pending post-roadmap refinement (**Option B**).
