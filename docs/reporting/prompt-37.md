# Prompt 37 · Athlete performance reports

## Implementation and verification

The Performance entry opens `/performance`. Nine contextual sections share the reporting period. Matches, training, recovery and nutrition keep their existing entry and edit workflows. The legacy seven-day summary remains available at `/report` and links to the new weekly report. The new workspace reads saved evidence and works without a Groq key.

[Metric definitions, source fields, aggregation and limitations](metric-dictionary.md)

## Audit and data-to-question mapping

| Existing data and implementation | Calculated metric | Athlete question | Visualization and destination |
|---|---|---|---|
| Dashboard match card and individual sparklines | Aggregate match volume; runs and economy in the most recent playing context | What have I recorded, and how did my recent matches go? | Summary strip and recent observation chart, Overview |
| Match Centre, individual scorecards, context engine | Dismissal-based average, weighted strike rate, score spread, median score before the window | Is my batting changing against my own comparable history? | Rolling five-innings charts, score distribution and historical comparison, Cricket |
| Bowling spells and fielding contributions | Economy, workload in legal balls, average, strike rate, recorded fielding dismissals | Am I conceding fewer runs per over, and what workload produced that result? | Per-spell bars, rolling rates, context scatter and record drill-down, Cricket |
| Personal Tracker training sessions and normalized physical/skill derivatives | Session duration, domain mix, rated AU, weekly frequency and rolling AU | How much did I train and how consistently did I record effort? | Calendar, daily/weekly duration, domain and effort distributions, weekly/monthly and rolling load, Training |
| Physical training and optional exercise measurements | Recorded distance, paired-duration pace, selected-window best pace, measured weight | How are measured running and lifting sessions changing? | Running and gym series, best history, Athletic development |
| Wellness records and shared wellness service | Sleep mean and variability, bedtime/wake dispersion, individual fatigue ratings | Are my sleep times consistent, and how do my ratings vary around logged training? | Sleep distribution and rolling mean, schedule and rating series, sleep/load scatter and fatigue comparison, Recovery |
| Dated nutrient fields and meal records | Field-specific daily sums and weekly means per logged day | What nutrition do my logs cover? | Protein, energy, carbohydrate, fat and water series; macro comparison, Nutrition |
| Context isolation, aligned factors, relationship/evidence services | Sample size, exclusion counts, Pearson and Spearman coefficients | What paired observations support an association? | Selectable relationship, scatter preview and evidence limitations, Relationships |
| Goal evaluator, manual checkpoints, explicit related records | Baseline, measured outcome, target, verified progress and remaining difference | Am I progressing toward my target? | Measured checkpoint series and target table; links to existing goal evidence, Goals |
| Weekly summary, Intelligence workspace, scoped recommendations and data quality | Deterministic period statistics, saved confidence labels and monitored metrics | What should I review or measure next? | Structured report, linked findings, priorities, record counts, Reports |

Before this work, the weekly summary used a fixed period, the archive bars displayed six observations, and the dashboard sparklines had separate entry points. No shared custom reporting period or filtered report export was present. The weekly summary averaged per-innings strike rates and economies. Recent batting form used an arithmetic mean of runs or individual strike rates. The new reports and corrected shared rates pool the underlying counts. The main dashboard now presents self-reported energy in its original units. The weekly training-load comparison uses neutral change styling.

## User workflows and status

| Feature | Status | Delivered behavior and bounds |
|---|---|---|
| Scoped overview, period and contextual filters | Fully implemented and tested | Choose presets, end date or custom dates. Compare the adjacent equal-length period. Navigation retains the shared date selection. Data reads enforce athlete ownership, active status and REAL/DEMO scope. |
| Cricket and training reporting | Fully implemented and tested for recorded metrics | View context-specific rates, samples, distributions, rolling workloads and source records. Chart pagination preserves all supplied observations. Desktop and touch users can select a point without hovering. |
| Physical development | Partially implemented | Running pace/distance and structured gym sets, volume and exercise weights render when measured. No general sprint-test or longitudinal body-weight series is available. |
| Recovery and recorded nutrition | Fully implemented and tested for recorded metrics | Missing readings remain missing. Daily totals with overlapping entries are identified and omitted from intake sums. Subjective ratings stay separate. Goal links use saved athlete targets. |
| Relationships and goal history | Partially implemented | The relationship service supplies context, eligible-pair counts, excluded events, thresholds and coefficients. The scatter inherits its 15-pair preview cap. Goal measurements respect the end date; saved goal configuration and lifecycle labels represent the current definition. |
| Weekly, monthly and custom reports | Fully implemented and tested for the supported data | Choose seven days, a calendar month ending on the chosen date, another preset or a custom range. Review athlete context, cricket, training, physical measurements, recovery/nutrition, goals, findings, priorities and quality. Empty sections state what evidence is missing. |
| In-app, print, PDF and CSV | Fully implemented and tested for browser export | Print / Save PDF opens the browser print dialog. CSV includes scoped summary rows, comparison values, observations, date, identity, source scope, sample sizes and limitations. No external document service. |
| Delivery-by-delivery metrics, fielding efficiency, formal physical test series | Blocked by missing data or dependencies | No dot-ball or boundary-conceded rate, chance conversion rate, inferred sprint capacity or clinical readiness metric is displayed. |
| Rest-day inference and goal completion forecasting | Deferred | An unlogged date cannot establish a rest day. Goal checkpoints alone cannot establish a future completion date. |

## Architecture and files

- `src/app/performance/` serves the authenticated server-rendered workspace, report styles and private CSV download. The existing middleware and active-scope resolver gate access. CSV uses a fresh scoped report and a formula-safe serializer.
- `src/services/reporting/` selects dates and context, coordinates the existing engines, and builds reusable metric/observation sections. Request-local `createScopedDatasetCache` supplies active source tables. Expensive relationships run only for the relationships section and the full report. No cross-user report cache is introduced.
- `src/components/reports/` provides the period controls, chart/point selector, calendar and print/export controls. The original chart components remain available on record pages. The reporting charts use native SVG with no additional dependencies.
- The cricket, training-load, shared-wellness, personal-baseline, athletic-development, statistical relationship and goal services supply the analytical calculations. The wellness service exposes its existing daily nutrient aggregator. The cricket engine and legacy weekly summary use consistent pooled-rate denominators.
- `src/app/page.tsx`, `src/app/report/page.tsx`, the navigation shell, navigation labels and match archive chart integrate the workspace and correct earlier presentation issues.
- `tests/performance-reporting.test.ts` adds direct numerical, scope, date and export checks. `scripts/verify-reporting-browser.mjs` creates a disposable SQLite database, seeds DEMO, exercises a production build, compares rendered AU with SQL, and captures screenshots.
- The existing bulk athlete-data export has a different scope and includes technical identifiers. The report download serializes only the athlete-facing report model. It does not export redirect URLs or raw record identifiers.
- No database schema change, migration, new tracker, external integration or background job was required.

## Screenshots

All images show isolated DEMO data. For sections that did not previously exist, the before image shows the closest available product screen. Before and after were independently seeded; compare information design and workflow, rather than the specific scores in the two runs.

| Screen | Before | After |
|---|---|---|
| Main dashboard | [Before](screenshots/before/dashboard.png) | [After](screenshots/after/dashboard.png) |
| Performance overview | [Weekly summary](screenshots/before/overview.png) | [Overview](screenshots/after/overview.png) |
| Cricket | [Match archive](screenshots/before/cricket.png) | [Cricket analytics](screenshots/after/cricket.png) |
| Training | [Session list](screenshots/before/training.png) | [Training analytics](screenshots/after/training.png) |
| Athletic development | [Physical sessions](screenshots/before/athletic.png) | [Athletic development](screenshots/after/athletic.png) |
| Recovery | [Wellness](screenshots/before/recovery.png) | [Recovery](screenshots/after/recovery.png) |
| Nutrition | [Wellness](screenshots/before/nutrition.png) | [Nutrition](screenshots/after/nutrition.png) |
| Relationships | [Intelligence](screenshots/before/relationships.png) | [Relationships](screenshots/after/relationships.png) |
| Goals | [Goal management](screenshots/before/goals.png) | [Goal progress](screenshots/after/goals.png) |
| Report | [Weekly summary](screenshots/before/reports.png) | [Report](screenshots/after/reports.png) |
| Mobile | [Weekly summary](screenshots/before/mobile.png) | [Overview](screenshots/after/mobile.png) |

## Known limits and future improvements

- The date and comparison logic uses both periods' exact inclusive calendar-day counts. Data-source and activity controls appear in their relevant domain views. Full cross-domain reports use all sources in the chosen athlete scope.
- There is no verified historical change log for every goal definition. Historical reports can reproduce measured outcomes using the current saved goal definition. Edited or archived records intentionally change a freshly generated report.
- Cricket session types support batting, bowling and fielding; an independently tagged combined-cricket category is unavailable. Gym detail depends on structured measurements already present. Athlete profile weight is a current snapshot.
- Mixed-source duplicates that survive the existing write-time duplicate checks are distinct recorded entries. The report does not silently merge similar training sessions. Overlapping nutrition totals are identified separately.
- Printed pages show the chart measure and observation page selected on screen. CSV is preferable for a full numerical series. A standalone server-generated PDF, arbitrary non-adjacent comparison ranges and frozen signed report snapshots are possible future extensions.
- For larger deployments, benchmark scoped SQL date aggregation and on-demand observation retrieval against multi-year athlete histories before introducing cross-request caching. Add validated delivery-level and longitudinal test records before expanding into the unavailable metrics.
## Verification evidence

The production build completed in an isolated copy of the project using the installed dependencies. This kept the previous localhost server and its build assets available during review. Browser tests used a disposable database without a Groq key. No test or seed operation targeted the working athlete database.

| Check | Result |
|---|---|
| TypeScript, repository ESLint, optimized Next.js production build | Passed |
| Repository unit, integration and end-to-end suites, including the new reporting tests | 165 passed, 0 failed |
| Independent batting example | A 40-run not-out off 20 balls and 10 runs dismissed off 20 balls produced a batting average of 50 and aggregate strike rate of 125. |
| Independent bowling example | 41 runs from 6.5 overs used 41 deliveries and produced an economy of 6. Zero wickets produced no bowling average or strike rate. |
| Missing RPE and high-volume history | 45 unrated minutes and 30 minutes at RPE 4 yielded 75 minutes and 120 AU. A 5,000-session fixture retained 4,900 selected records and counted qualifying pre-period sessions in its trailing load. |
| Wellness and missing data | Two meals containing 20 g and 30 g protein produced 50 g for the logged day. An unmeasured nutrient remained missing. Bedtimes at 23:50 and 00:10 produced a 10-minute population SD. |
| Scope and freshness | An in-memory SQLite test checked ownership, REAL, DEMO, TEST and UNKNOWN rows. Updating duration changed the next report; archiving the last qualifying session removed its load. |
| Browser workflows | Production pages rendered for an empty new account and an extensive DEMO profile. The navigation regression exercised registration/onboarding, opening and filtering records, the unsaved-change dialog, match creation, training creation, timeline and wellness tabs, profile, goals, mobile navigation, and the unknown route. No uncaught browser runtime errors. |
| Exports and access | The authenticated report returned a private no-store CSV with athlete context and goal metrics. Chrome generated a PDF with a valid PDF header. Unauthenticated HTML and export requests redirected to sign-in. Formula-escaping and omission of private drill-down IDs were checked independently. |
| Accessibility and layout | The browser checked one primary heading, labeled form controls, and viewport overflow on the reporting screens. Existing accessibility tests and navigation regression also passed. This is functional coverage; a manual assistive-technology audit remains available for a release review. |
| Working SQLite database | Read-only integrity check returned **ok** and foreign-key check returned **0 violations**. No migration or write to existing athlete records was part of the reporting implementation. |

Early verification found a TypeScript scope error after extracting the nutrition helper, nullable legacy fielding counts, and a lint error on an immutable date variable. These were corrected before the successful checks.

### Performance measurements

On the isolated local production build, five warm authenticated full-report requests took **169, 170, 173, 207 and 151 ms** including body transfer, with a median of **170 ms**. The DEMO seed contained 15 matches, 23 training sessions, 42 sleep records and 42 recovery records. Browser navigation through the nine desktop sections took **484–622 ms** in the same run, including a deliberate 250 ms capture-settling delay; the mobile overview took **563 ms** under the same procedure. These are measurements on this workstation and fixture. They do not establish a production latency guarantee for larger databases.

### Reproduction

Run `npm run typecheck`, `npm run lint`, `npm test` and `npm run build`. On a machine with Chrome, run `node scripts/verify-reporting-browser.mjs` against the built project. The browser audit uses loopback port 3197, an isolated seed database and a temporary browser profile. Set `CHROME_PATH` for other Chrome installations. An existing process on port 3197 causes the audit to stop before seeding or registering an account. The audited build is separate from the previously running local server.
