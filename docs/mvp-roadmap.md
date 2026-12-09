# ELEVN — Legacy MVP Roadmap (Superseded)

> **Archival Notice:** This pre-build draft predates ELEVN's SQLite (`better-sqlite3` + Drizzle ORM) architecture. For the current canonical roadmap and implemented module matrix, see **[project/roadmap.md](project/roadmap.md)** and **[project/feature-inventory.md](project/feature-inventory.md)**.

## Development Phases

### Phase 0: Project Setup & Foundation ✅
**Objective:** Establish project architecture, tooling, and documentation.

- [x] Create architecture documentation
- [x] Create database schema documentation
- [x] Create analytics engine specification
- [x] Create API design documentation
- [x] Create MVP roadmap

### Phase 1: Project Scaffolding & Database
**Objective:** Set up Next.js project, Supabase, and complete database schema.

- [ ] Initialize Next.js 15 project with TypeScript
- [ ] Set up Supabase project and connection
- [ ] Create database migration with full schema
- [ ] Set up Drizzle ORM with schema definitions
- [ ] Configure RLS policies
- [ ] Set up CSS design system (globals.css)
- [ ] Create base UI components (Button, Card, Input, etc.)
- [ ] Create app layout with sidebar navigation

**Acceptance:** App runs, connects to Supabase, all tables created.

---

### Phase 2: Athlete Profile & Data Entry
**Objective:** Build all manual data entry interfaces.

- [ ] Athlete profile creation/edit
- [ ] Match entry form (batting + bowling + fielding + experience)
- [ ] Training session entry form
- [ ] Sleep entry form
- [ ] Recovery entry form
- [ ] Nutrition entry form
- [ ] List views for all entry types

**Acceptance:** All data types can be entered, saved, viewed, and edited.

---

### Phase 3: Cricket Metrics & Training Load
**Objective:** Implement core calculation engines.

- [ ] Cricket Metrics Engine (SR, Economy, averages, rolling stats)
- [ ] Training Load Engine (session, daily, 7/14/28-day, cricket/physical)
- [ ] Display calculated metrics on match detail pages
- [ ] Display training load on training pages
- [ ] Basic charts for metrics over time

**Acceptance:** All cricket stats calculate correctly. Training load computes correctly.

---

### Phase 4: Personal Baselines & Performance Analysis
**Objective:** Build the personal baseline and deviation detection systems.

- [ ] Personal Baseline Engine (mean, median, SD, EWMA, percentiles)
- [ ] Baseline storage and recomputation
- [ ] Performance Analysis Engine (deviation detection, factor examination)
- [ ] Performance analysis UI on match detail pages
- [ ] "Show Evidence" panel
- [ ] Deviation indicators in UI

**Acceptance:** After entering a match, deviations from baseline are detected and factors are examined.

---

### Phase 5: Comparable Sessions & Evidence
**Objective:** Build KNN comparable sessions, evidence assembly, and confidence.

- [ ] Comparable Session Engine (KNN similarity search)
- [ ] Evidence Engine (structured evidence assembly)
- [ ] Confidence Engine (scoring algorithm)
- [ ] Evidence panel UI with confidence badges
- [ ] Comparable sessions display

**Acceptance:** Comparable sessions found. Evidence objects assembled. Confidence scored correctly.

---

### Phase 6: Dashboard & Timeline
**Objective:** Build the main dashboard and unified timeline.

- [ ] Dashboard: Performance card
- [ ] Dashboard: Training load card
- [ ] Dashboard: Recovery card
- [ ] Dashboard: ELEVN insights panel
- [ ] Dashboard: Recent activity
- [ ] Unified athlete timeline (chronological view of all data)

**Acceptance:** Dashboard shows current state. Timeline shows all entries chronologically.

---

### Phase 7: Insights & AI Explanation Layer
**Objective:** Generate insights and natural language explanations.

- [ ] Insight generation on match entry
- [ ] LLM explanation endpoint (`/api/explain`)
- [ ] Natural language display in insight cards
- [ ] "Why?" interaction flow
- [ ] Fallback to structured evidence if LLM unavailable

**Acceptance:** Insights generate automatically. Natural language explanations are accurate and don't claim causation.

---

### Phase 8: Weekly Report & Correlation Analysis
**Objective:** Build weekly intelligence report and correlation analysis.

- [ ] Correlation Engine (Pearson, Spearman, lagged)
- [ ] Weekly Intelligence Report generation
- [ ] Weekly Report UI page
- [ ] Week-over-week comparison

**Acceptance:** Weekly report generates with correct data. Correlations calculate correctly.

---

### Phase 9: Seed Data & Demo Polish
**Objective:** Create realistic demo data and polish the entire experience.

- [ ] Create demo athlete profile
- [ ] Generate 6 weeks of realistic seed data (5-8 matches, 10-20 training, daily wellness)
- [ ] Ensure varied and realistic patterns (NOT perfectly correlated)
- [ ] Run full analytics pipeline on seed data
- [ ] Polish all UI states (loading, empty, error)
- [ ] Demo walkthrough verification (3-5 minute flow)
- [ ] Responsive design check

**Acceptance:** A reviewer can complete the full demo flow in 3-5 minutes and understand ELEVN's value.

---

## Priority Map

### P0 — Must Work for Review
1. Project architecture & database
2. Athlete profile
3. Match entry (batting + bowling + fielding)
4. Training entry
5. Sleep/recovery entry
6. Unified timeline
7. Cricket metrics engine
8. Training load engine
9. Personal baseline engine
10. Performance analysis
11. Evidence engine
12. Confidence system
13. Dashboard
14. Seeded demo data

### P1 — Important
15. Comparable sessions
16. Correlation analysis
17. Weekly intelligence report
18. Nutrition entry
19. LLM explanation layer

### P2 — Future
20. CricHeroes integration
21. Strava integration
22. Apple Health / Health Connect
23. Garmin / WHOOP
24. Video analysis
25. Advanced ML models
26. Coach dashboard

---

## Timeline Estimate

| Phase | Effort | Dependencies |
|---|---|---|
| Phase 1 | Foundation | None |
| Phase 2 | Data Entry | Phase 1 |
| Phase 3 | Engines | Phase 2 |
| Phase 4 | Analysis | Phase 3 |
| Phase 5 | Evidence | Phase 4 |
| Phase 6 | UI | Phase 2+ |
| Phase 7 | AI | Phase 5 |
| Phase 8 | Reports | Phase 5 |
| Phase 9 | Polish | All |

---

## Risks

| Risk | Mitigation |
|---|---|
| Supabase free tier limits | Monitor usage; schema designed for efficiency |
| LLM hallucination | Evidence engine is deterministic; LLM only narrates |
| Insufficient demo data quality | Carefully crafted seed data with realistic variance |
| Complex analytics over-engineering | Start with simple stats; add ML later |
| UI complexity | Keep dashboard focused; avoid chart overload |
| Scope creep | Strict P0/P1/P2 prioritization |
