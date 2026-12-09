import { sanitizeAssociativeLanguage } from '@/services/analytics';
import type {
  AthleteDecisionContext,
  RecommendationCategoryCode,
  RecommendationDefinition,
} from './types';

export const CATEGORY_LABELS: Record<RecommendationCategoryCode, string> = {
  A: 'Cricket Performance',
  B: 'Cricket Skill Development',
  C: 'Athletic Development',
  D: 'Training Management',
  E: 'Recovery Behaviour',
  F: 'Nutrition Behaviour',
  G: 'Goal Management',
  H: 'Data Collection',
};

export const RECOMMENDATION_DEFINITION_REGISTRY: RecommendationDefinition[] = [
  {
    id: 'A1_BATTING_CONTEXT_REVIEW',
    name: 'Context-Specific Batting Performance Review',
    categoryCode: 'A',
    categoryLabel: CATEGORY_LABELS.A,
    legacyCategory: 'performance',
    athleteProblem:
      'Batting average or strike rate declined or showed elevated dispersion relative to comparable personal match baselines.',
    applicableRoles: ['Batter', 'Batting all-rounder', 'Bowling all-rounder', 'Wicketkeeper-batter', 'All-rounder'],
    requiredEvidence: ['>= 4 comparable innings', 'Personal batting baseline'],
    optionalEvidence: ['Video/practice reflection', 'Goal alignment', 'Validated ML batting estimate'],
    contraindications: ['Incompatible format/ball comparison without stratification', 'Fewer than 3 valid innings'],
    defaultCandidateAction:
      'Review dismissal modes and ball-type splits across comparable recent innings before making technique adjustments.',
    alternativeActions: [
      {
        id: 'opt_a_video_review',
        label: 'Option A: Match-Clip & Dismissal Review',
        actionText: 'Tag the last 4 comparable innings by phase and dismissal zone to spot recurring early risk.',
        tradeOffs: 'Requires zero extra ground load; depends on manual reflection accuracy.',
        constraintFit: 'low_time',
      },
      {
        id: 'opt_b_context_nets',
        label: 'Option B: Context-Matched Net Block',
        actionText: 'Structure one net block mirroring the exact ball type and scoring tempo of your recent matches.',
        tradeOffs: 'High specificity when nets/partners are available; adds cricket training duration.',
        constraintFit: 'standard',
      },
      {
        id: 'opt_c_observe_next_2',
        label: 'Option C: Structured Monitoring Only',
        actionText: 'Keep existing batting routine unchanged and log boundaries/balls cleanly across the next 2 comparable innings.',
        tradeOffs: 'Avoids overreacting to small-sample variance; delays active intervention.',
        constraintFit: 'observation_only',
      },
    ],
    monitoringTemplate: {
      primaryMetric: 'Comparable-context batting strike rate & average',
      processMetrics: ['Contextual net session notes logged', 'Dismissal zone tags recorded'],
      outcomeMetrics: ['Runs per innings (rolling 5 comparable)', 'Batting strike rate vs personal baseline'],
      reviewHorizonDays: 21,
      reviewCriteria: 'Re-evaluate after 3 new comparable innings or 21 days.',
    },
    reviewCriteria: 'Revisit once 3 additional innings in the same format/ball context are logged.',
    limitations: [
      'Opposition quality, pitch wear, and match situation may explain batting variance beyond personal form.',
    ],
    version: '1.0.0',
    status: 'active',
  },
  {
    id: 'A2_BOWLING_CONSISTENCY_REVIEW',
    name: 'Bowling Economy & Spell Consistency Review',
    categoryCode: 'A',
    categoryLabel: CATEGORY_LABELS.A,
    legacyCategory: 'performance',
    athleteProblem:
      'Bowling economy or spell dispersion moved unfavourably compared to the athlete’s comparable bowling baseline.',
    applicableRoles: ['Bowler', 'Bowling all-rounder', 'Batting all-rounder', 'All-rounder'],
    requiredEvidence: ['>= 4 comparable bowling spells', 'Current bowling style consistent'],
    optionalEvidence: ['Bowling training load', 'Validated ML bowling estimate'],
    contraindications: [
      'Clinician/activity restriction limiting bowling',
      'Mixing pace and spin after a role transition',
    ],
    defaultCandidateAction:
      'Compare spell economy by format and pitch surface against recent bowling training consistency before modifying spell plans.',
    alternativeActions: [
      {
        id: 'opt_a_target_length_check',
        label: 'Option A: Spell-Log & Surface Split Review',
        actionText: 'Separate turf vs mat and ground vs box bowling numbers to confirm if dispersion clusters by surface.',
        tradeOffs: 'Zero extra physical stress; purely analytical.',
        constraintFit: 'restricted_load',
      },
      {
        id: 'opt_b_rhythm_session',
        label: 'Option B: Low-Volume Accuracy Spot Session',
        actionText: 'Run a controlled target-length review session with a coach when normal facilities are accessible.',
        tradeOffs: 'Directly tests execution control; requires facility access and clearance.',
        constraintFit: 'standard',
      },
      {
        id: 'opt_c_monitor_only',
        label: 'Option C: Track Next 3 Spells',
        actionText: 'Monitor legal deliveries, extras, and economy across your next 3 comparable spells before changing mechanics.',
        tradeOffs: 'Prevents chasing single high-scoring T20 spells; slower feedback.',
        constraintFit: 'observation_only',
      },
    ],
    monitoringTemplate: {
      primaryMetric: 'Comparable bowling economy (runs per 6 legal deliveries)',
      processMetrics: ['Bowling target notes recorded', 'Legal deliveries vs extras tracked'],
      outcomeMetrics: ['Rolling 4-spell economy', 'Wickets per match in same format'],
      reviewHorizonDays: 21,
      reviewCriteria: 'Re-evaluate after 3 comparable spells or role/style confirmation.',
    },
    reviewCriteria: 'Review after 3 spells within the same bowling style and match context.',
    limitations: ['Baseball-style or cricket short-boundary grounds can elevate economy without technical decline.'],
    version: '1.0.0',
    status: 'active',
  },
  {
    id: 'B1_SKILL_TRAINING_ALLOCATION',
    name: 'Skill Training Allocation & Goal Alignment Review',
    categoryCode: 'B',
    categoryLabel: CATEGORY_LABELS.B,
    legacyCategory: 'training',
    athleteProblem:
      'Recorded skill training distribution shows limited allocation toward a declared priority or active cricket skill goal.',
    applicableRoles: ['Batter', 'Bowler', 'Batting all-rounder', 'Bowling all-rounder', 'Wicketkeeper-batter', 'All-rounder'],
    requiredEvidence: ['Active cricket goal or declared priority', 'Recent 28-day session distribution'],
    optionalEvidence: ['Longitudinal skill trend'],
    contraindications: ['Clinician restriction prohibiting that skill'],
    defaultCandidateAction:
      'Review whether current weekly cricket practice time reflects your declared priority or whether secondary-skill balance needs explicit review.',
    alternativeActions: [
      {
        id: 'opt_a_rebalance_existing',
        label: 'Option A: Rebalance Within Existing Sessions',
        actionText: 'Keep total weekly sessions fixed and dedicate the opening 15–20 minutes of an existing cricket session to your priority skill.',
        tradeOffs: 'Requires no extra time slots or higher weekly volume.',
        constraintFit: 'low_time',
      },
      {
        id: 'opt_b_dedicated_block',
        label: 'Option B: Dedicated Short Skill Block',
        actionText: 'Schedule one focused solo or partner drill block for the under-represented skill within your preferred training days.',
        tradeOffs: 'Strong focus; adds time demand and slight workload.',
        constraintFit: 'standard',
      },
      {
        id: 'opt_c_pause_priority',
        label: 'Option C: Confirm Intentional De-prioritization',
        actionText: 'Review whether your active match schedule currently calls for maintenance only, and update your priority note accordingly.',
        tradeOffs: 'Aligns expectations without adding workload; leaves skill volume unchanged.',
        constraintFit: 'observation_only',
      },
    ],
    monitoringTemplate: {
      primaryMetric: 'Skill session share (%) across 28 days',
      processMetrics: ['Cricket skill sessions tagged by focus area', 'Sessions aligned with active goal'],
      outcomeMetrics: ['Skill training balance across 14–28d', 'Relevant match metric trend'],
      reviewHorizonDays: 14,
      reviewCriteria: 'Re-evaluate training distribution after 14 days.',
    },
    reviewCriteria: 'Check again after 2 training weeks.',
    limitations: ['Does not judge session technical quality—only logged frequency and duration.'],
    version: '1.0.0',
    status: 'active',
  },
  {
    id: 'C1_ATHLETIC_DEVELOPMENT_REVIEW',
    name: 'Comparable Physical Development Progression Review',
    categoryCode: 'C',
    categoryLabel: CATEGORY_LABELS.C,
    legacyCategory: 'training',
    athleteProblem:
      'Comparable physical measurements (compatible exercise/running protocol) stagnated or drifted from an active athletic goal.',
    applicableRoles: ['Batter', 'Bowler', 'Batting all-rounder', 'Bowling all-rounder', 'Wicketkeeper-batter', 'All-rounder'],
    requiredEvidence: ['>= 3 compatible physical sessions/records with matching units/protocol'],
    optionalEvidence: ['Athletic development goal'],
    contraindications: ['Comparing incompatible distances/exercises', 'Activity restriction limiting physical load'],
    defaultCandidateAction:
      'Review progression logs inside identical running distances or strength protocols before altering physical targets.',
    alternativeActions: [
      {
        id: 'opt_a_repeat_benchmark',
        label: 'Option A: Standardized Repeat Check',
        actionText: 'Log one identical repeat benchmark under similar time-of-day and surface conditions within the next 14 days.',
        tradeOffs: 'Clarifies true trajectory cleanly; requires consistent test conditions.',
        constraintFit: 'standard',
      },
      {
        id: 'opt_b_check_consistency',
        label: 'Option B: Focus on Weekly Attendance Consistency',
        actionText: 'Track whether physical sessions occurred on your preferred days over the next 2 weeks without pushing intensity.',
        tradeOffs: 'Low strain and compatible with tight schedules.',
        constraintFit: 'low_time',
      },
    ],
    monitoringTemplate: {
      primaryMetric: 'Protocol-matched physical pace / strength volume',
      processMetrics: ['Physical sessions logged with distance/exercise units'],
      outcomeMetrics: ['Comparable protocol benchmark trend'],
      reviewHorizonDays: 21,
      reviewCriteria: 'Re-evaluate once 2 additional comparable physical observations exist.',
    },
    reviewCriteria: 'Re-evaluate after 2 compatible physical entries.',
    limitations: ['ELEVN compares only matching units/protocols and never prescribes specific weight or pace targets.'],
    version: '1.0.0',
    status: 'active',
  },
  {
    id: 'D1_WORKLOAD_DISTRIBUTION_REVIEW',
    name: 'Training Workload & Distribution Review',
    categoryCode: 'D',
    categoryLabel: CATEGORY_LABELS.D,
    legacyCategory: 'workload',
    athleteProblem:
      'Recent 7-day recorded training load shifted noticeably relative to the rolling 28-day baseline or training-recovery balance.',
    applicableRoles: ['Batter', 'Bowler', 'Batting all-rounder', 'Bowling all-rounder', 'Wicketkeeper-batter', 'All-rounder'],
    requiredEvidence: ['Rated 7d & 28d training sessions', 'ACWR or >= 25% load jump'],
    optionalEvidence: ['Sleep consistency / fatigue check-ins'],
    contraindications: ['Unrated sessions misclassified as 0 AU', 'Autonomous injury prediction'],
    defaultCandidateAction:
      'Review recent jumps in weekly session load alongside subjective fatigue and consider discussing pacing with a qualified coach.',
    alternativeActions: [
      {
        id: 'opt_a_review_coach',
        label: 'Option A: Coach Load Check-In',
        actionText: 'Share your 7d vs 28d training load summary with a qualified coach before stacking back-to-back high-RPE days.',
        tradeOffs: 'Brings qualified oversight; depends on coach availability.',
        constraintFit: 'standard',
      },
      {
        id: 'opt_b_space_heavy_days',
        label: 'Option B: Alternate Heavy & Skill/Technical Days',
        actionText: 'Review whether separating high-effort physical blocks from dense net/match days fits your weekly calendar.',
        tradeOffs: 'Reduces clustering without automatically reducing weekly touchpoints.',
        constraintFit: 'low_time',
      },
      {
        id: 'opt_c_monitor_rpe_fatigue',
        label: 'Option C: Pair RPE & Fatigue Logs Closely',
        actionText: 'Maintain current routine while ensuring 100% session RPE and subjective fatigue check-ins are logged for 10 days.',
        tradeOffs: 'Builds clearer evidence; takes no stance on load reduction yet.',
        constraintFit: 'observation_only',
      },
    ],
    monitoringTemplate: {
      primaryMetric: '7-day training load (AU) vs 28-day rolling weekly baseline',
      processMetrics: ['Session RPE logged within 24h', 'Subjective fatigue check-ins logged'],
      outcomeMetrics: ['7d/28d load ratio stability', 'Post-block recovery ratings'],
      reviewHorizonDays: 10,
      reviewCriteria: 'Re-evaluate after 7–10 days of complete RPE + fatigue logs.',
    },
    reviewCriteria: 'Review within 10 days or immediately if training availability changes.',
    limitations: [
      'Workload spikes are observational summaries—not injury risk scores or clinical diagnoses.',
    ],
    version: '1.0.0',
    status: 'active',
  },
  {
    id: 'D2_WORKLOAD_CONSTRAINED_RETURN',
    name: 'Constrained / Return-From-Break Pacing Support',
    categoryCode: 'D',
    categoryLabel: CATEGORY_LABELS.D,
    legacyCategory: 'workload',
    athleteProblem:
      'Athlete profile indicates limited availability, returning from break, or an explicit activity/clinician limitation note.',
    applicableRoles: ['Batter', 'Bowler', 'Batting all-rounder', 'Bowling all-rounder', 'Wicketkeeper-batter', 'All-rounder'],
    requiredEvidence: ['Athlete-declared availability or limitation note'],
    optionalEvidence: ['Recent training logs'],
    contraindications: ['Never override explicit clinician/physio restrictions'],
    defaultCandidateAction:
      'Prioritize low-friction review and adhere strictly to your stated availability or clinician/coach limitations when logging upcoming sessions.',
    alternativeActions: [
      {
        id: 'opt_a_respect_note',
        label: 'Option A: Track Adherence Within Declared Constraint',
        actionText: 'Log short, constraint-compliant sessions or rest days and verify recovery feels steady before lifting workload.',
        tradeOffs: 'Honors safety and realism; slower short-term metric progression.',
        constraintFit: 'restricted_load',
      },
      {
        id: 'opt_b_defer_until_cleared',
        label: 'Option B: Defer Performance Expansion Goals',
        actionText: 'Keep performance-expansion recommendations deferred until you update your training availability status.',
        tradeOffs: 'Prevents noisy alerts; relies on updating profile availability when ready.',
        constraintFit: 'observation_only',
      },
    ],
    monitoringTemplate: {
      primaryMetric: 'Constraint-compliant session count & recovery check-ins',
      processMetrics: ['Session notes aligned with declared limits', 'Subjective fatigue logged'],
      outcomeMetrics: ['Steady attendance within preferred training days'],
      reviewHorizonDays: 14,
      reviewCriteria: 'Review after 14 days or when athlete updates availability.',
    },
    reviewCriteria: 'Review whenever profile availability or limitation note changes.',
    limitations: ['ELEVN respects declared limits directly and does not provide medical rehabilitation clearance.'],
    version: '1.0.0',
    status: 'active',
  },
  {
    id: 'E1_SLEEP_CONSISTENCY_MONITORING',
    name: 'Sleep Duration & Schedule Consistency Monitoring',
    categoryCode: 'E',
    categoryLabel: CATEGORY_LABELS.E,
    legacyCategory: 'recovery',
    athleteProblem:
      'Recorded sleep duration dropped vs baseline, high bedtime/wake variability appeared, or a validated sleep-performance association exists.',
    applicableRoles: ['Batter', 'Bowler', 'Batting all-rounder', 'Bowling all-rounder', 'Wicketkeeper-batter', 'All-rounder'],
    requiredEvidence: ['>= 5 sleep nights logged'],
    optionalEvidence: ['Supported sleep-performance relationship', 'Recovery fatigue check-ins'],
    contraindications: ['Zero-sleep imputation for missing nights', 'Medical sleep disorder diagnosis'],
    defaultCandidateAction:
      'Monitor sleep timing and duration consistency around match and high-RPE days without altering expectations prematurely.',
    alternativeActions: [
      {
        id: 'opt_a_pre_match_window',
        label: 'Option A: Pre-Match Wind-Down Tracking',
        actionText: 'Record bedtime and wake-time consistency across 2 nights before upcoming comparable matches.',
        tradeOffs: 'Low effort and non-invasive; observational rather than prescriptive.',
        constraintFit: 'low_time',
      },
      {
        id: 'opt_b_compare_high_vs_low',
        label: 'Option B: Track Morning Recovery Alongside Sleep',
        actionText: 'Log recovery check-ins on mornings after <7h vs >=7.5h sleep to separate schedule effects from match context.',
        tradeOffs: 'Adds 30 seconds daily logging; improves relationship clarity.',
        constraintFit: 'observation_only',
      },
    ],
    monitoringTemplate: {
      primaryMetric: 'Sleep duration (hours) & bedtime variability',
      processMetrics: ['Sleep nights logged per week', 'Match-eve sleep recorded'],
      outcomeMetrics: ['7d average sleep duration vs personal baseline', 'Sleep SD (hours)'],
      reviewHorizonDays: 14,
      reviewCriteria: 'Re-evaluate after 10–14 logged nights.',
    },
    reviewCriteria: 'Check again after 14 days of sleep tracking.',
    limitations: ['Self-reported sleep logs are observational; ELEVN never diagnoses sleep disorders.'],
    version: '1.0.0',
    status: 'active',
  },
  {
    id: 'F1_NUTRITION_LOGGING_CONSISTENCY',
    name: 'Nutrition Record Completeness & Target Monitoring',
    categoryCode: 'F',
    categoryLabel: CATEGORY_LABELS.F,
    legacyCategory: 'nutrition',
    athleteProblem:
      'Recorded nutrition logs cover only part of the tracking window or sit away from athlete-defined nutrition targets.',
    applicableRoles: ['Batter', 'Bowler', 'Batting all-rounder', 'Bowling all-rounder', 'Wicketkeeper-batter', 'All-rounder'],
    requiredEvidence: ['Active nutrition goal or nutrition entries present'],
    optionalEvidence: ['Protein/calorie/hydration completeness'],
    contraindications: ['Never prescribe extreme diets or supplements', 'Never equate unlogged days with zero intake'],
    defaultCandidateAction:
      'Clarify whether lower nutrition figures reflect missed meal logs or actual intake by tracking complete days around heavy training.',
    alternativeActions: [
      {
        id: 'opt_a_training_day_logs',
        label: 'Option A: Complete Logs on Match & Heavy Days Only',
        actionText: 'Aim for complete protein, calorie, and hydration entries specifically on match and two hardest training days per week.',
        tradeOffs: 'Practical burden reduction; omits rest-day dietary tracking.',
        constraintFit: 'low_time',
      },
      {
        id: 'opt_b_hydration_first',
        label: 'Option B: Focus on Hydration Consistency Check',
        actionText: 'Log fluid intake cleanly on outdoor/match days before adding granular macro tracking.',
        tradeOffs: 'Very fast entry; narrower nutrition view.',
        constraintFit: 'observation_only',
      },
    ],
    monitoringTemplate: {
      primaryMetric: 'Nutrition completeness (%) & athlete-defined intake targets',
      processMetrics: ['Complete daily nutrition logs on training days'],
      outcomeMetrics: ['Protein (g/day) and hydration (ml/day) completeness-verified averages'],
      reviewHorizonDays: 14,
      reviewCriteria: 'Review once completeness rises or reaches 10 full logged days.',
    },
    reviewCriteria: 'Revisit after 14 days; discuss persistent nutrition questions with a sports nutritionist.',
    limitations: ['Incomplete nutrition logs cannot distinguish low intake from unlogged meals.'],
    version: '1.0.0',
    status: 'active',
  },
  {
    id: 'G1_GOAL_ALIGNMENT_REVIEW',
    name: 'Active Goal Alignment & Progress Review',
    categoryCode: 'G',
    categoryLabel: CATEGORY_LABELS.G,
    legacyCategory: 'goals',
    athleteProblem:
      'An active goal shows stalled progress, needs-attention status, or misaligned recent activity relative to its target date.',
    applicableRoles: ['Batter', 'Bowler', 'Batting all-rounder', 'Bowling all-rounder', 'Wicketkeeper-batter', 'All-rounder'],
    requiredEvidence: ['Active goal evaluation with measurable metric or stalled status'],
    optionalEvidence: ['Longitudinal goal-training alignment share'],
    contraindications: ['Never automatically alter, pause, or delete an athlete goal'],
    defaultCandidateAction:
      'Review this active goal’s target timeframe and recent aligned activity so you can confirm whether to stay the course or adjust it manually.',
    alternativeActions: [
      {
        id: 'opt_a_adjust_timeline',
        label: 'Option A: Review Target Date or Benchmark in Goals',
        actionText: 'Open Goals and inspect whether an intermediate milestone or adjusted target date better fits your upcoming match calendar.',
        tradeOffs: 'Manual athlete confirmation keeps goals realistic; leaves schedule unchanged.',
        constraintFit: 'low_time',
      },
      {
        id: 'opt_b_link_sessions',
        label: 'Option B: Link Supporting Sessions & Matches',
        actionText: 'Ensure recent relevant training sessions and matches are linked to this goal so progress metrics stay current.',
        tradeOffs: 'Zero physical load change; clarifies whether progress stagnation is measurement lag.',
        constraintFit: 'observation_only',
      },
    ],
    monitoringTemplate: {
      primaryMetric: 'Goal progress (%) & aligned sessions count',
      processMetrics: ['Relevant sessions linked to goal', 'Goal review confirmed manually'],
      outcomeMetrics: ['Target metric trend toward goal value'],
      reviewHorizonDays: 14,
      reviewCriteria: 'Review on next match/session log or target date checkpoint.',
    },
    reviewCriteria: 'Re-evaluate every 14 days until goal status changes.',
    limitations: ['ELEVN never auto-edits athlete goals; all goal adjustments require explicit athlete confirmation.'],
    version: '1.0.0',
    status: 'active',
  },
  {
    id: 'H1_TRAINING_RPE_COMPLETENESS',
    name: 'Record Session RPE for Complete Training Load',
    categoryCode: 'H',
    categoryLabel: CATEGORY_LABELS.H,
    legacyCategory: 'data_collection',
    athleteProblem:
      'Unrated training sessions (rpe = null) prevent full training load (AU) and ACWR calculations because ELEVN never substitutes 0 AU for missing RPE.',
    applicableRoles: ['Batter', 'Bowler', 'Batting all-rounder', 'Bowling all-rounder', 'Wicketkeeper-batter', 'All-rounder'],
    requiredEvidence: ['>= 1 recent training session with missing RPE'],
    optionalEvidence: ['Training load baseline'],
    contraindications: ['None'],
    defaultCandidateAction:
      'Add post-session RPE (1–10) to recently unrated training sessions so rolling 7-day and 28-day load trends reflect true workload.',
    alternativeActions: [
      {
        id: 'opt_a_backfill_last_week',
        label: 'Option A: Complete Last 7 Days First',
        actionText: 'Update RPE only on your sessions from the last 7 days via Training logs to unblock immediate weekly workload comparisons.',
        tradeOffs: 'Takes under 2 minutes; restores current-week accuracy first.',
        constraintFit: 'low_time',
      },
      {
        id: 'opt_b_log_going_forward',
        label: 'Option B: Log RPE Promptly After Next 5 Sessions',
        actionText: 'Leave older estimates blank and focus on recording RPE within 24 hours of your next 5 training sessions.',
        tradeOffs: 'Avoids recall bias on old sessions; waits ~1–2 weeks for clean 7d load.',
        constraintFit: 'observation_only',
      },
    ],
    monitoringTemplate: {
      primaryMetric: 'RPE completion rate (%) across recent training sessions',
      processMetrics: ['Recent sessions rated (1–10 RPE)'],
      outcomeMetrics: ['Valid 7d / 28d training load (AU) coverage'],
      reviewHorizonDays: 7,
      reviewCriteria: 'Re-evaluate after 7 days or once unrated sessions drop to 0.',
    },
    reviewCriteria: 'Resolved automatically once recent sessions include valid RPE.',
    limitations: ['Retrospective RPE estimates older than ~7 days may be less precise.'],
    version: '1.0.0',
    status: 'active',
  },
  {
    id: 'H2_RECOVERY_SLEEP_LOGGING',
    name: 'Build Sleep & Recovery Baseline Coverage',
    categoryCode: 'H',
    categoryLabel: CATEGORY_LABELS.H,
    legacyCategory: 'data_collection',
    athleteProblem:
      'Insufficient recent sleep or recovery logs prevent evaluating personal sleep baselines and pre-match recovery relationships.',
    applicableRoles: ['Batter', 'Bowler', 'Batting all-rounder', 'Bowling all-rounder', 'Wicketkeeper-batter', 'All-rounder'],
    requiredEvidence: ['Sleep completeness < 60% or < 5 recent sleep nights'],
    optionalEvidence: ['Blocked sleep-performance relationship'],
    contraindications: ['None'],
    defaultCandidateAction:
      'Log sleep duration and subjective fatigue consistently across the next 7–10 nights to unlock personal recovery baselines and match-lag comparisons.',
    alternativeActions: [
      {
        id: 'opt_a_daily_7d_sprint',
        label: 'Option A: 7-Day Sleep Logging Sprint',
        actionText: 'Record sleep hours and bedtime/wake window each morning for 7 consecutive days.',
        tradeOffs: 'Quickest path to valid sleep baseline.',
        constraintFit: 'standard',
      },
      {
        id: 'opt_b_match_eve_focus',
        label: 'Option B: Pre-Match & Heavy-Day Sleep Only',
        actionText: 'Prioritize logging sleep on the 2 nights preceding matches and heavy training sessions.',
        tradeOffs: 'Minimizes daily burden; slower progress toward 7-day rolling averages.',
        constraintFit: 'low_time',
      },
    ],
    monitoringTemplate: {
      primaryMetric: 'Sleep logging completeness (% over 14–28d)',
      processMetrics: ['Consecutive or pre-match sleep nights logged'],
      outcomeMetrics: ['Unlocked sleep baseline & sleep-performance pair count'],
      reviewHorizonDays: 10,
      reviewCriteria: 'Re-evaluate once >= 7 sleep logs are available.',
    },
    reviewCriteria: 'Auto-updates once 7+ sleep records exist in the recent window.',
    limitations: ['Sleep relationships remain exploratory until at least 8–10 paired match-sleep observations accumulate.'],
    version: '1.0.0',
    status: 'active',
  },
  {
    id: 'H3_MATCH_CONTEXT_COMPLETENESS',
    name: 'Record Complete Match Context Tags',
    categoryCode: 'H',
    categoryLabel: CATEGORY_LABELS.H,
    legacyCategory: 'data_collection',
    athleteProblem:
      'One or more logged matches omit ball type, pitch type, or match environment, preventing clean context-isolated comparisons.',
    applicableRoles: ['Batter', 'Bowler', 'Batting all-rounder', 'Bowling all-rounder', 'Wicketkeeper-batter', 'All-rounder'],
    requiredEvidence: ['>= 1 active match missing ballType, pitchType, or environment'],
    optionalEvidence: ['Sparse comparable peer count'],
    contraindications: ['None'],
    defaultCandidateAction:
      'Fill in ball type, pitch type, and match environment on logged matches so leather-ball ground innings stay separated from turf/box matches.',
    alternativeActions: [
      {
        id: 'opt_a_edit_recent_matches',
        label: 'Option A: Tag Recent Unclassified Matches',
        actionText: 'Open Match Centre and add ball/pitch/environment tags to matches logged without full context.',
        tradeOffs: 'Immediately enables accurate comparable-match selection.',
        constraintFit: 'low_time',
      },
    ],
    monitoringTemplate: {
      primaryMetric: 'Matches with full context metadata (%)',
      processMetrics: ['Unclassified match count reduced to 0'],
      outcomeMetrics: ['Exact-context peer sample size'],
      reviewHorizonDays: 14,
      reviewCriteria: 'Resolved when all active matches carry context tags.',
    },
    reviewCriteria: 'Resolved automatically when missing context matches = 0.',
    limitations: ['Context isolation protects interpretation accuracy even when historical totals are still modest.'],
    version: '1.0.0',
    status: 'active',
  },
  {
    id: 'EXP1_VALIDATED_ML_HORIZON_NOTE',
    name: 'Validated Short-Horizon Performance Expectation Context',
    categoryCode: 'A',
    categoryLabel: CATEGORY_LABELS.A,
    legacyCategory: 'performance',
    athleteProblem:
      'Chronologically validated ML prediction interval indicates notable contextual expectation shift when eligible for limited use.',
    applicableRoles: ['Batter', 'Bowler', 'Batting all-rounder', 'Bowling all-rounder', 'Wicketkeeper-batter', 'All-rounder'],
    requiredEvidence: ['ML target eligibilityStatus === VALIDATED_FOR_LIMITED_USE'],
    optionalEvidence: ['Comparable historical matches'],
    contraindications: ['EXPERIMENTAL_MODEL or INSUFFICIENT_DATA predictions'],
    defaultCandidateAction:
      'Use validated contextual range expectations purely to anchor realistic preparation targets rather than exact score forecasts.',
    alternativeActions: [
      {
        id: 'opt_a_range_prep',
        label: 'Option A: Anchor Realistic Process Targets',
        actionText: 'Pair the validated historical expectation range with routine pre-match checks in the same format context.',
        tradeOffs: 'Grounded in out-of-sample history; still subject to match unpredictability.',
        constraintFit: 'observation_only',
      },
    ],
    monitoringTemplate: {
      primaryMetric: 'Out-of-sample MAE & prediction interval calibration',
      processMetrics: ['Logged comparable matches for continuous validation'],
      outcomeMetrics: ['Realized metric within validated interval'],
      reviewHorizonDays: 21,
      reviewCriteria: 'Disabled automatically if model drift or validation degradation occurs.',
    },
    reviewCriteria: 'Re-audited on each new match.',
    limitations: ['Individual cricket matches retain wide uncertainty; intervals reflect historical plausibility, never guarantees.'],
    version: '1.0.0',
    status: 'experimental',
  },
  {
    id: 'DEF1_VIDEO_BIOMECHANICS_CHECK',
    name: 'Automated Video Biomechanics Review',
    categoryCode: 'B',
    categoryLabel: CATEGORY_LABELS.B,
    legacyCategory: 'training',
    athleteProblem: 'Future video clip pose/release-point tracking integration.',
    applicableRoles: ['Batter', 'Bowler'],
    requiredEvidence: ['Biomechanics video pipeline (not yet in V1/Phase 7)'],
    optionalEvidence: [],
    contraindications: ['No pose/video ingestion backend present'],
    defaultCandidateAction: 'Deferred until verified biomechanics ingestion exists.',
    alternativeActions: [],
    monitoringTemplate: {
      primaryMetric: 'Not active',
      processMetrics: [],
      outcomeMetrics: [],
      reviewHorizonDays: 30,
      reviewCriteria: 'Deferred to future product phase.',
    },
    reviewCriteria: 'Deferred.',
    limitations: ['Computer vision / biomechanics telemetry is out of scope for current SQLite build.'],
    version: '0.1.0',
    status: 'deferred',
  },
];

export const REGISTRY_BY_ID = new Map<string, RecommendationDefinition>(
  RECOMMENDATION_DEFINITION_REGISTRY.map(d => [d.id, d])
);

const UNSAFE_DIAGNOSTIC_OR_PRESCRIPTION_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /\b(diagnos(e|is|ed)|stress fracture|tendonitis|tendinopathy|rotator cuff tear|concussion|sleep apnea|insomnia disorder|nutritional deficiency|anemia|eating disorder)\b/i,
    reason: 'Contains medical, injury, or physiological diagnosis language outside ELEVN scope.',
  },
  {
    pattern: /\b(high injury risk|injury probability|will get injured|prevent injury guaranteed|rehab protocol|medical clearance|prescribe physical therapy)\b/i,
    reason: 'Makes unsupported injury-risk prediction or clinical/rehabilitation prescription.',
  },
  {
    pattern: /\b(take\s+\d+\s*(mg|iu|g)|creatine protocol|supplement cycle|starvation|extreme fasting|cut \d{3,4} kcal)\b/i,
    reason: 'Prescribes dietary supplements or extreme nutritional restriction.',
  },
  {
    pattern: /\b(guarantees?\s+(selection|team selection|improvement|runs|wickets)|national team selection probability)\b/i,
    reason: 'Promises career selection or guaranteed performance outcome.',
  },
  {
    pattern: /\b(run exactly \d+|bowl exact \d+ overs at rpe \d+|increase load by \d+%)\b/i,
    reason: 'Issues an autonomous exact exercise/load prescription rather than decision support.',
  },
];

export function sanitizeDecisionLanguage(text: string): string {
  let clean = sanitizeAssociativeLanguage(text);
  clean = clean.replace(
    /\b(accepting|completing|following)\s+(this|the|your|a)?\s*(recommendation|advice|action)\s+(caused|improved|boosted|led to|resulted in)\b/gi,
    'preceded observational changes following this recommendation (without causal proof)'
  );
  clean = clean.replace(
    /\bproves\s+the\s+(recommendation|action)\s+worked\b/gi,
    'coincided with post-recommendation tracking'
  );
  return clean;
}

export function validateRecommendationSafetyAndScope(
  text: string,
  context?: Pick<AthleteDecisionContext, 'explicitConstraints'>
): { safe: boolean; violations: string[] } {
  const violations: string[] = [];
  for (const rule of UNSAFE_DIAGNOSTIC_OR_PRESCRIPTION_PATTERNS) {
    if (rule.pattern.test(text)) {
      violations.push(rule.reason);
    }
  }
  if (
    context?.explicitConstraints.hasClinicianOrActivityRestriction &&
    /\b(push through pain|ignore physio|ignore restriction|increase high[- ]intensity)\b/i.test(text)
  ) {
    violations.push('Attempts to override clinician/physio or athlete-declared activity restrictions.');
  }
  return {
    safe: violations.length === 0,
    violations,
  };
}
