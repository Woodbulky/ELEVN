'use client';

import { humanizeCodes, labelForCode, labelForUnit } from '@/lib/display-labels';
import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import {
  chatWithElevn,
  generateRecommendationsByTypeAction,
  getRecommendationsFeedAction,
  loadConversationSessionAction,
  runDecisionAuditAction,
  updateRecommendationStatusAction,
  type IntelligenceContext,
} from '@/actions/intelligence';
import type {
  DecisionSupportBundle,
  RecommendationFeedbackCategory,
} from '@/services/decisions';
import {
  cancelBackgroundJobAction,
  enqueueBackgroundJobAction,
  fetchIntelligenceJobsAndSchedules,
  retryFailedJobAction,
} from '@/actions/triggers';
import { getSafeUiErrorMessage } from '@/lib/errors/client-fetch';
import { checkBrowserOfflineNow } from '@/components/pwa/PwaProvider';
import { buildUrlWithParams, withReturnTo } from '@/lib/navigation/safe-return';
import type { GoalEvaluationDTO } from '@/services/goals';
import type { IntelligenceJobRecordView } from '@/services/intelligence';
import type { StructuredRecommendationDTO } from '@/services/intelligence/recommendation-engine';
import { describeWorkloadRatio, formatDate, formatSigned, toSentenceCase } from '@/lib/format';
import type {
  ConversationMessageView,
  ConversationSessionView,
  FreshQuestionEvidenceBundle,
  StructuredInsightView,
} from '@/services/intelligence/question-evidence';
import {
  RECOMMENDATION_STATUS_CONFIG,
  type RecommendationStatus,
  type RecommendationType,
} from '@/types';

const EXAMPLE_QUESTIONS = [
  'Why did my performance change?',
  'What was different before my best matches?',
  'Compare my recent bowling performances.',
  'How is my athletic development progressing?',
  'How are my goals progressing and what should I adjust?',
  'What relationships exist between my workload and performance?',
  'What should I prioritize this week?',
  'Show me the historical evidence.',
];

const TYPE_LABELS: Record<RecommendationType, string> = {
  immediate: 'Immediate',
  daily: 'Daily',
  weekly: 'Weekly',
};

const CONFIDENCE_BADGE_MAP: Record<string, string> = {
  high: 'badge-confidence-high',
  moderate: 'badge-confidence-moderate',
  low: 'badge-confidence-low',
  insufficient: 'badge-confidence-insufficient',
};

const FEEDBACK_CATEGORY_LABELS: Array<{ value: RecommendationFeedbackCategory; label: string }> = [
  { value: 'relevant', label: 'Relevant to my focus' },
  { value: 'already_doing', label: 'Already doing this' },
  { value: 'prefer_alternative', label: 'Prefer alternative option' },
  { value: 'reconsider_later', label: 'Reconsider later (defer)' },
  { value: 'not_practical', label: 'Not practical with schedule/facilities' },
  { value: 'conflicts_coach', label: 'Conflicts with coach or clinician plan' },
  { value: 'conflicts_goals', label: 'Conflicts with my priority goal' },
  { value: 'insufficient_evidence', label: 'Insufficient evidence for me' },
  { value: 'not_relevant', label: 'Not relevant right now' },
  { value: 'other', label: 'Other feedback' },
];

interface ChatMsgItem {
  id?: string;
  role: 'user' | 'assistant';
  content: string;
  source?: string;
  modelUsed?: string | null;
  evidenceBundle?: FreshQuestionEvidenceBundle | null;
}

export function IntelligenceWorkspace({
  context,
  initialInsights,
  initialRecommendations,
  initialGoals,
  initialSessions,
  initialActiveSessionId,
  initialMessages,
  initialJobs = [],
  initialDecisionSupportBundle = null,
  initialFilters,
}: {
  context: IntelligenceContext;
  initialInsights: StructuredInsightView[];
  initialRecommendations: StructuredRecommendationDTO[];
  initialGoals: GoalEvaluationDTO[];
  initialSessions: ConversationSessionView[];
  initialActiveSessionId: string | null;
  initialMessages: ConversationMessageView[];
  initialJobs?: IntelligenceJobRecordView[];
  initialDecisionSupportBundle?: DecisionSupportBundle | null;
  initialFilters?: {
    type?: string;
    status?: string;
    rec?: string;
    insight?: string;
    focusGoalId?: string;
  };
}) {
  const validTypes = new Set(['all', 'immediate', 'daily', 'weekly']);
  const validStatuses = new Set(['all', 'new', 'accepted', 'in_progress', 'completed', 'deferred', 'dismissed']);
  const initType = (initialFilters?.type && validTypes.has(initialFilters.type)
    ? initialFilters.type
    : 'all') as 'all' | RecommendationType;
  const initStatus = (initialFilters?.status && validStatuses.has(initialFilters.status)
    ? initialFilters.status
    : 'all') as 'all' | RecommendationStatus;
  const matchedRecId =
    initialFilters?.rec && initialRecommendations.some(r => r.id === initialFilters.rec)
      ? initialFilters.rec
      : initialRecommendations[0]?.id ?? null;
  const matchedInsightId =
    initialFilters?.insight && initialInsights.some(i => i.id === initialFilters.insight)
      ? initialFilters.insight
      : initialInsights[0]?.id ?? null;

  // ─── Recommendations State ───────────────────────────────────────────────
  const [recommendations, setRecommendations] =
    useState<StructuredRecommendationDTO[]>(initialRecommendations);
  const [typeFilter, setTypeFilter] = useState<'all' | RecommendationType>(initType);
  const [statusFilter, setStatusFilter] = useState<'all' | RecommendationStatus>(initStatus);
  const [selectedRecId, setSelectedRecId] = useState<string | null>(matchedRecId);
  const [selectedInsightId, setSelectedInsightId] = useState<string | null>(matchedInsightId);

  function syncWorkspaceUrl(patch: {
    type?: 'all' | RecommendationType;
    status?: 'all' | RecommendationStatus;
    rec?: string | null;
    insight?: string | null;
    session?: string | undefined;
  }) {
    if (typeof window === 'undefined') return;
    const t = patch.type !== undefined ? patch.type : typeFilter;
    const st = patch.status !== undefined ? patch.status : statusFilter;
    const rec = patch.rec !== undefined ? patch.rec : selectedRecId;
    const ins = patch.insight !== undefined ? patch.insight : selectedInsightId;
    const sess = patch.session !== undefined ? patch.session : activeSessionId;
    const url = buildUrlWithParams('/insights', {
      type: t !== 'all' ? t : undefined,
      status: st !== 'all' ? st : undefined,
      rec: rec || undefined,
      insight: ins || undefined,
      session: sess || undefined,
    });
    window.history.replaceState(null, '', url);
  }
  const [feedbackDraft, setFeedbackDraft] = useState('');
  const [feedbackCategory, setFeedbackCategory] = useState<RecommendationFeedbackCategory>('relevant');
  const [selectedAlternativeId, setSelectedAlternativeId] = useState<string>('');
  const [deferredUntil, setDeferredUntil] = useState<string>(() => {
    const dt = new Date(Date.now() + 7 * 86_400_000);
    return dt.toISOString().split('T')[0];
  });
  const [decisionBundle, setDecisionBundle] = useState<DecisionSupportBundle | null>(
    initialDecisionSupportBundle
  );
  const [recViewMode, setRecViewMode] = useState<'queue' | 'priorities' | 'data_gaps' | 'suppressed'>('queue');
  const [recBanner, setRecBanner] = useState<{ kind: 'info' | 'warn'; text: string } | null>(null);
  const [statusBusy, setStatusBusy] = useState(false);
  const [isGenerating, startGenerateTransition] = useTransition();
  const [bgJobs, setBgJobs] = useState<IntelligenceJobRecordView[]>(initialJobs);
  const [bgBusyAction, setBgBusyAction] = useState<string | null>(null);
  const [bgExpanded, setBgExpanded] = useState(false);

  const activeBgJobs = useMemo(
    () => bgJobs.filter(j => j.lifecycleStatus === 'QUEUED' || j.lifecycleStatus === 'RUNNING'),
    [bgJobs]
  );
  const attentionBgJobs = useMemo(
    () => bgJobs.filter(j => j.lifecycleStatus === 'RETRYING' || j.lifecycleStatus === 'FAILED'),
    [bgJobs]
  );
  const latestBgJob = bgJobs[0] ?? null;
  const hadActiveBgRef = useRef(activeBgJobs.length > 0);

  async function refreshBgJobs(): Promise<void> {
    if (checkBrowserOfflineNow()) return;
    try {
      const res = await fetchIntelligenceJobsAndSchedules({ limit: 8 });
      if (res.success) {
        const nextJobs = res.data.jobs;
        const nowActive = nextJobs.some(
          j => j.lifecycleStatus === 'QUEUED' || j.lifecycleStatus === 'RUNNING'
        );
        setBgJobs(nextJobs);
        if (hadActiveBgRef.current && !nowActive) {
          await refreshRecFeed();
        }
        hadActiveBgRef.current = nowActive;
      }
    } catch {
      // Quietly ignore transient background status polling hiccups
    }
  }

  useEffect(() => {
    hadActiveBgRef.current = activeBgJobs.length > 0;
    if (activeBgJobs.length === 0) return;
    let active = true;
    const timer = setInterval(() => {
      if (!active || checkBrowserOfflineNow()) return;
      void refreshBgJobs();
    }, 2500);
    return () => {
      active = false;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBgJobs.length]);

  async function handleQueueAiBrief() {
    if (bgBusyAction) return;
    if (checkBrowserOfflineNow()) {
      setRecBanner({
        kind: 'warn',
        text: 'You are offline — queuing background AI analysis requires server connectivity.',
      });
      return;
    }
    setBgBusyAction('queue');
    setRecBanner(null);
    try {
      const res = await enqueueBackgroundJobAction({ jobKind: 'ai_report', forceNew: true });
      if (!res.success) {
        setRecBanner({
          kind: 'warn',
          text: getSafeUiErrorMessage(res.error, 'Could not queue background AI brief.'),
        });
        return;
      }
      setRecBanner({
        kind: 'info',
        text: res.data.deduplicated
          ? 'Background AI brief is already queued or running.'
          : 'Background AI brief queued — updates will appear automatically once processed.',
      });
      hadActiveBgRef.current = true;
      await refreshBgJobs();
    } finally {
      setBgBusyAction(null);
    }
  }

  async function handleRetryBgJob(jobId: string) {
    if (bgBusyAction) return;
    if (checkBrowserOfflineNow()) {
      setRecBanner({
        kind: 'warn',
        text: 'You are offline — retrying background analysis requires connectivity.',
      });
      return;
    }
    setBgBusyAction(jobId);
    try {
      const res = await retryFailedJobAction(jobId, true);
      if (!res.success) {
        setRecBanner({
          kind: 'warn',
          text: getSafeUiErrorMessage(res.error, 'Retry attempt did not complete.'),
        });
      } else {
        setRecBanner({ kind: 'info', text: 'Background job re-run completed.' });
        await refreshRecFeed();
      }
      await refreshBgJobs();
    } finally {
      setBgBusyAction(null);
    }
  }

  async function handleCancelBgJob(jobId: string) {
    if (bgBusyAction) return;
    if (checkBrowserOfflineNow()) {
      setRecBanner({
        kind: 'warn',
        text: 'You are offline — cancelling jobs requires connectivity.',
      });
      return;
    }
    setBgBusyAction(jobId);
    try {
      const res = await cancelBackgroundJobAction(jobId);
      if (!res.success) {
        setRecBanner({
          kind: 'warn',
          text: getSafeUiErrorMessage(res.error, 'Could not cancel job.'),
        });
      } else {
        setRecBanner({ kind: 'info', text: 'Queued background job cancelled.' });
      }
      await refreshBgJobs();
    } finally {
      setBgBusyAction(null);
    }
  }

  // ─── Conversation & Live Evidence State ──────────────────────────────────
  const [sessions, setSessions] = useState<ConversationSessionView[]>(initialSessions);
  const [activeSessionId, setActiveSessionId] = useState<string | undefined>(
    initialActiveSessionId ?? undefined
  );
  const [messages, setMessages] = useState<ChatMsgItem[]>(
    initialMessages.map(m => ({
      id: m.id,
      role: m.role,
      content: m.content,
      source: m.source,
      modelUsed: m.modelUsed,
      evidenceBundle: m.evidenceBundle,
    }))
  );
  const requestedGoalObj = initialFilters?.focusGoalId
    ? initialGoals.find(g => g.id === initialFilters.focusGoalId) ?? null
    : null;
  const [focusContext, setFocusContext] = useState<{
    recommendationId?: string | null;
    insightId?: string | null;
    matchId?: string | null;
    goalId?: string | null;
    label: string;
  } | null>(
    requestedGoalObj
      ? {
          goalId: requestedGoalObj.id,
          label: requestedGoalObj.title,
        }
      : initialRecommendations[0]
        ? {
            recommendationId: initialRecommendations[0].id,
            insightId: initialRecommendations[0].insightId,
            matchId: initialRecommendations[0].matchId,
            goalId: initialRecommendations[0].relevantGoal?.id ?? null,
            label: initialRecommendations[0].title,
          }
        : null
  );
  const [activeEvidence, setActiveEvidence] = useState<FreshQuestionEvidenceBundle | null>(
    [...initialMessages].reverse().find(m => m.evidenceBundle)?.evidenceBundle ?? null
  );
  const [questionInput, setQuestionInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const [chatNotice, setChatNotice] = useState<string | null>(null);
  const [failedChatRetry, setFailedChatRetry] = useState<{
    text: string;
    focus: typeof focusContext;
  } | null>(null);
  const [loadingSession, setLoadingSession] = useState(false);
  const threadEndRef = useRef<HTMLDivElement>(null);
  const recGenInFlightRef = useRef(false);
  const recStatusInFlightRef = useRef(false);
  const chatInFlightRef = useRef(false);
  const sessionSeqRef = useRef(0);

  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    threadEndRef.current?.scrollIntoView({ behavior: prefersReduced ? 'auto' : 'smooth' });
  }, [messages]);

  const s = context.currentState;
  const visibleRecs = useMemo(() => {
    return recommendations.filter(r => {
      if (typeFilter !== 'all' && r.recommendationType !== typeFilter) return false;
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      return true;
    });
  }, [recommendations, typeFilter, statusFilter]);

  const openRec = useMemo(
    () => recommendations.find(r => r.id === selectedRecId) ?? visibleRecs[0] ?? null,
    [recommendations, selectedRecId, visibleRecs]
  );
  const openInsight = useMemo(
    () => initialInsights.find(i => i.id === selectedInsightId) ?? null,
    [initialInsights, selectedInsightId]
  );

  const currentWorkspaceHref = buildUrlWithParams('/insights', {
    type: typeFilter !== 'all' ? typeFilter : undefined,
    status: statusFilter !== 'all' ? statusFilter : undefined,
    rec: selectedRecId || undefined,
    insight: selectedInsightId || undefined,
    session: activeSessionId || undefined,
  });

  // ─── Recommendation Handlers ─────────────────────────────────────────────

  async function refreshRecFeed(selectId?: string | null): Promise<boolean> {
    try {
      const res = await getRecommendationsFeedAction({ limit: 40 });
      if (res.success) {
        setRecommendations(res.data);
        if (selectId) setSelectedRecId(selectId);
        return true;
      }
      setRecBanner({
        kind: 'warn',
        text: getSafeUiErrorMessage(res.error, 'Saved recommendation, though list refresh failed.'),
      });
      return false;
    } catch (err) {
      setRecBanner({
        kind: 'warn',
        text: getSafeUiErrorMessage(err, 'Unable to refresh recommendations feed.'),
      });
      return false;
    }
  }

  function handleGenerateRec(type: RecommendationType) {
    if (recGenInFlightRef.current) return;
    if (checkBrowserOfflineNow()) {
      setRecBanner({
        kind: 'warn',
        text: 'You are offline — generating live recommendations requires server connectivity.',
      });
      return;
    }
    recGenInFlightRef.current = true;
    setRecBanner(null);
    startGenerateTransition(async () => {
      try {
        const res = await generateRecommendationsByTypeAction(type);
        if (!res.success) {
          setRecBanner({
            kind: 'warn',
            text: getSafeUiErrorMessage(res.error, 'Failed to generate recommendation right now.'),
          });
          return;
        }
        if (res.data.generated && res.data.recommendation) {
          const refreshed = await refreshRecFeed(res.data.recommendation.id);
          if (refreshed) {
            setRecBanner({
              kind: 'info',
              text: `${TYPE_LABELS[type]} recommendation ready: "${res.data.recommendation.title}".`,
            });
          }
        } else {
          setRecBanner({
            kind: res.data.suppressedReason === 'insufficient_evidence' ? 'warn' : 'info',
            text:
              res.data.feedbackContextApplied?.[0] ||
              `No new ${TYPE_LABELS[type].toLowerCase()} recommendation generated (${res.data.suppressedReason || 'suppressed'}).`,
          });
        }
      } catch (err) {
        setRecBanner({
          kind: 'warn',
          text: getSafeUiErrorMessage(err, 'Unable to generate recommendation right now. Please try again.'),
        });
      } finally {
        recGenInFlightRef.current = false;
      }
    });
  }

  async function handleRunDecisionAudit() {
    if (recGenInFlightRef.current) return;
    if (checkBrowserOfflineNow()) {
      setRecBanner({
        kind: 'warn',
        text: 'You are offline — running the decision-support audit requires server connectivity.',
      });
      return;
    }
    recGenInFlightRef.current = true;
    setRecBanner(null);
    startGenerateTransition(async () => {
      try {
        const res = await runDecisionAuditAction(2);
        if (!res.success) {
          setRecBanner({
            kind: 'warn',
            text: getSafeUiErrorMessage(res.error, 'Decision audit could not complete.'),
          });
          return;
        }
        setDecisionBundle(res.data.bundle);
        await refreshRecFeed(res.data.persistedRecommendations[0]?.id ?? null);
        setRecBanner({
          kind: 'info',
          text: `Decision audit evaluated ${res.data.bundle.opportunitiesDetected.length} opportunity/gap items (${res.data.bundle.prioritizedDecisions.length} eligible, ${res.data.bundle.conflicts.length} conflict note(s)).`,
        });
      } catch (err) {
        setRecBanner({
          kind: 'warn',
          text: getSafeUiErrorMessage(err, 'Unable to run decision audit right now.'),
        });
      } finally {
        recGenInFlightRef.current = false;
      }
    });
  }

  async function handleStatusTransition(recId: string, nextStatus: RecommendationStatus) {
    if (recStatusInFlightRef.current) return;
    if (checkBrowserOfflineNow()) {
      setRecBanner({
        kind: 'warn',
        text: 'You are offline — feedback was NOT saved. Reconnect and try again.',
      });
      return;
    }
    recStatusInFlightRef.current = true;
    setStatusBusy(true);
    setRecBanner(null);
    try {
      const note = feedbackDraft.trim() || undefined;
      const targetRec = recommendations.find(r => r.id === recId) ?? openRec;
      const effectiveCategory =
        nextStatus === 'deferred' && feedbackCategory === 'relevant'
          ? 'reconsider_later'
          : feedbackCategory;
      const res = await updateRecommendationStatusAction(
        recId,
        nextStatus,
        note,
        targetRec?.updatedAt ?? undefined,
        {
          feedbackCategory: effectiveCategory,
          selectedAlternativeId: selectedAlternativeId || null,
          deferredUntil: nextStatus === 'deferred' ? deferredUntil : null,
        }
      );
      if (res.success) {
        setRecommendations(prev => prev.map(r => (r.id === recId ? res.data : r)));
        setFeedbackDraft('');
        setSelectedAlternativeId('');
        setRecBanner({
          kind: 'info',
          text: `Marked "${res.data.title}" as ${RECOMMENDATION_STATUS_CONFIG[nextStatus].label}${nextStatus === 'deferred' ? ` until ${deferredUntil}` : ''}.`,
        });
      } else {
        setRecBanner({
          kind: 'warn',
          text: getSafeUiErrorMessage(res.error, 'Failed to update recommendation status.'),
        });
      }
    } catch (err) {
      setRecBanner({
        kind: 'warn',
        text: getSafeUiErrorMessage(err, 'Unable to update recommendation status right now.'),
      });
    } finally {
      recStatusInFlightRef.current = false;
      setStatusBusy(false);
    }
  }

  function handleOpenRecommendation(rec: StructuredRecommendationDTO) {
    setSelectedRecId(rec.id);
    if (rec.insightId) setSelectedInsightId(rec.insightId);
    setFocusContext({
      recommendationId: rec.id,
      insightId: rec.insightId,
      matchId: rec.matchId,
      label: rec.title,
    });
    syncWorkspaceUrl({
      rec: rec.id,
      insight: rec.insightId || selectedInsightId,
    });
  }

  function handleOpenInsight(ins: StructuredInsightView) {
    setSelectedInsightId(ins.id);
    setFocusContext({
      insightId: ins.id,
      matchId: ins.matchId,
      label: ins.title,
    });
    syncWorkspaceUrl({ insight: ins.id });
  }

  // ─── Conversation & Evidence Handlers ────────────────────────────────────

  async function handleSendQuestion(
    rawText: string,
    overrideFocus?: typeof focusContext
  ) {
    const trimmed = rawText.trim();
    if (!trimmed || chatLoading || chatInFlightRef.current) return;
    if (checkBrowserOfflineNow()) {
      setQuestionInput(trimmed);
      setChatNotice('You are offline — your question is kept in the input box. Reconnect before asking ELEVN Intelligence.');
      return;
    }

    const effectiveFocus = overrideFocus !== undefined ? overrideFocus : focusContext;
    const userMsg: ChatMsgItem = { role: 'user', content: trimmed };
    const nextHistory = [...messages, userMsg];

    chatInFlightRef.current = true;
    setChatLoading(true);
    setChatNotice(null);
    setFailedChatRetry(null);

    try {
      const res = await chatWithElevn(
        nextHistory.map(m => ({ role: m.role, content: m.content })),
        {
          sessionId: activeSessionId,
          focusRecommendationId: effectiveFocus?.recommendationId ?? null,
          focusInsightId: effectiveFocus?.insightId ?? null,
          focusMatchId: effectiveFocus?.matchId ?? null,
          focusGoalId: effectiveFocus?.goalId ?? null,
        }
      );

      if (res.success) {
        setQuestionInput('');
        if (res.data.sessionId) {
          setActiveSessionId(res.data.sessionId);
          syncWorkspaceUrl({ session: res.data.sessionId });
        }
        setActiveEvidence(res.data.evidenceBundle);
        if (res.data.fallbackUsed && res.data.groqErrorNote) {
          setChatNotice(res.data.groqErrorNote);
        }
        if (res.data.sessionMeta) {
          const meta = res.data.sessionMeta;
          setSessions(prev => {
            const without = prev.filter(x => x.id !== meta.id);
            return [meta, ...without];
          });
        }
        setMessages([
          ...nextHistory,
          {
            role: 'assistant',
            content: res.data.reply,
            source: res.data.fallbackUsed ? 'system' : 'groq',
            modelUsed:
              res.data.modelUsed ??
              (res.data.fallbackUsed ? 'deterministic-fallback-v1' : 'ai-provider'),
            evidenceBundle: res.data.evidenceBundle,
          },
        ]);
      } else {
        setQuestionInput(trimmed);
        setFailedChatRetry({ text: trimmed, focus: effectiveFocus ?? null });
        setChatNotice(
          getSafeUiErrorMessage(
            res.error,
            'Could not complete Intelligence request cleanly. Your question was preserved.'
          )
        );
      }
    } catch (err) {
      setQuestionInput(trimmed);
      setFailedChatRetry({ text: trimmed, focus: effectiveFocus ?? null });
      setChatNotice(
        getSafeUiErrorMessage(
          err,
          'Unable to reach ELEVN Intelligence right now. Your question is preserved.'
        )
      );
    } finally {
      chatInFlightRef.current = false;
      setChatLoading(false);
    }
  }

  function handleAskAboutOpenRec(rec: StructuredRecommendationDTO) {
    const focusObj = {
      recommendationId: rec.id,
      insightId: rec.insightId,
      matchId: rec.matchId,
      label: rec.title,
    };
    setFocusContext(focusObj);
    void handleSendQuestion(
      `Explain the evidence behind "${rec.title}" and compare it with my historical baseline.`,
      focusObj
    );
  }

  function handleAskAboutOpenInsight(ins: StructuredInsightView) {
    const focusObj = {
      insightId: ins.id,
      matchId: ins.matchId,
      label: ins.title,
    };
    setFocusContext(focusObj);
    void handleSendQuestion(
      `Break down the supporting historical evidence for "${ins.title}".`,
      focusObj
    );
  }

  function handleAskAboutGoal(goal: GoalEvaluationDTO) {
    const focusObj = {
      goalId: goal.id,
      label: `Goal: ${goal.title}`,
    };
    setFocusContext(focusObj);
    void handleSendQuestion(
      `Review my progress, training consistency, and recommended adjustments for my goal "${goal.title}".`,
      focusObj
    );
  }

  async function handleSelectSavedSession(sessionId: string) {
    const seq = ++sessionSeqRef.current;
    if (!sessionId) {
      setActiveSessionId(undefined);
      setMessages([]);
      setActiveEvidence(null);
      setChatNotice(null);
      setFailedChatRetry(null);
      syncWorkspaceUrl({ session: '' });
      return;
    }
    setLoadingSession(true);
    setChatNotice(null);
    try {
      const res = await loadConversationSessionAction(sessionId);
      if (seq !== sessionSeqRef.current) return;
      if (res.success) {
        setActiveSessionId(sessionId);
        syncWorkspaceUrl({ session: sessionId });
        setMessages(
          res.data.map(m => ({
            id: m.id,
            role: m.role,
            content: m.content,
            source: m.source,
            modelUsed: m.modelUsed,
            evidenceBundle: m.evidenceBundle,
          }))
        );
        const latestEv = [...res.data].reverse().find(m => m.evidenceBundle)?.evidenceBundle ?? null;
        setActiveEvidence(latestEv);
      } else {
        setChatNotice(getSafeUiErrorMessage(res.error, 'Could not load selected conversation thread.'));
      }
    } catch (err) {
      if (seq === sessionSeqRef.current) {
        setChatNotice(getSafeUiErrorMessage(err, 'Unable to load conversation thread right now.'));
      }
    } finally {
      if (seq === sessionSeqRef.current) {
        setLoadingSession(false);
      }
    }
  }

  const workloadRatio = describeWorkloadRatio(s.acwr);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '32px' }}>
      {/* ── 1. Current state ── */}
      <section aria-labelledby="iw-snapshot-heading">
        <h2 id="iw-snapshot-heading" className="section-title" style={{ marginBottom: 'var(--space-3)' }}>
          Where things stand
        </h2>
        <div className="metric-strip">
          <div className="metric">
            <div className="metric-label">Batting strike rate</div>
            <div className="metric-value">{s.battingSR !== null ? s.battingSR.toFixed(1) : '—'}</div>
            <div className="metric-meta">
              {s.battingBaseline !== null ? `Usual ${s.battingBaseline.toFixed(1)}` : 'No usual level yet'}
              {s.battingDeviation !== null && (
                <span className={s.battingDeviation >= 0 ? 'text-success' : 'text-danger'}> · {formatSigned(s.battingDeviation, 1)}%</span>
              )}
            </div>
          </div>
          <div className="metric">
            <div className="metric-label">Bowling economy</div>
            <div className="metric-value">{s.bowlingEcon !== null ? s.bowlingEcon.toFixed(2) : '—'}</div>
            <div className="metric-meta">
              {s.bowlingBaseline !== null ? `Usual ${s.bowlingBaseline.toFixed(2)}` : 'No usual level yet'}
              {s.bowlingDeviation !== null && (
                <span className={s.bowlingDeviation <= 0 ? 'text-success' : 'text-danger'}> · {formatSigned(s.bowlingDeviation, 1)}%</span>
              )}
            </div>
          </div>
          <div className="metric">
            <div className="metric-label">Training load, last 7 days</div>
            <div className="metric-value">{s.load7d}<span className="metric-unit"> AU</span></div>
            <div className="metric-meta" title={workloadRatio.note}>
              Workload ratio {workloadRatio.value} · {workloadRatio.band}
            </div>
          </div>
          <div className="metric">
            <div className="metric-label">Sleep, latest night</div>
            <div className="metric-value">
              {s.latestSleep !== null ? s.latestSleep.toFixed(1) : '—'}
              {s.latestSleep !== null && <span className="metric-unit"> h</span>}
            </div>
            <div className="metric-meta">
              {s.sleepBaseline !== null ? `Usual ${s.sleepBaseline.toFixed(1)} h` : 'Needs at least 3 nights'}
              {s.sleepDeviation !== null && <span> · {formatSigned(s.sleepDeviation, 1)}%</span>}
            </div>
          </div>
        </div>
      </section>

      {/* ── 2. Unified Interactive Workspace Grid ── */}
      <div className="intelligence-workspace-grid">
        {/* LEFT COLUMN: Recommendations + Opened Recommendation Inspector + Performance Insights */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          {/* Recommendations List & Generators */}
          <section className="card-glass">
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '8px',
                flexWrap: 'wrap',
                marginBottom: '12px',
              }}
            >
              <div>
                <h2 className="card-title">Priorities and next steps</h2>
                <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-tertiary)', marginTop: '2px' }}>
                  Open an item to see why ELEVN suggests it, the evidence, and how to track it.
                </div>
              </div>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                <details className="menu">
                  <summary className="btn btn-secondary btn-sm" aria-busy={isGenerating}>
                    New suggestion
                  </summary>
                  <div className="menu-panel" style={{ right: 0, minWidth: 220 }}>
                    <div className="menu-label">Create a suggestion for</div>
                    {(['immediate', 'daily', 'weekly'] as const).map(t => (
                      <button
                        key={t}
                        type="button"
                        className="menu-item"
                        disabled={isGenerating}
                        onClick={(e) => {
                          (e.currentTarget.closest('details') as HTMLDetailsElement | null)?.removeAttribute('open');
                          handleGenerateRec(t);
                        }}
                      >
                        {TYPE_LABELS[t]}
                      </button>
                    ))}
                  </div>
                </details>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={isGenerating}
                  aria-busy={isGenerating}
                  onClick={() => handleRunDecisionAudit()}
                  title="Re-check your matches, training, sleep and goals and rank what matters most right now"
                >
                  Run decision audit
                </button>
              </div>
            </div>

            {/* Background analysis (job queue) — collapsed by default; it is diagnostics, not the main workflow */}
            <details className="iw-background-details" style={{ marginBottom: '12px', fontSize: 'var(--text-sm)' }}>
              <summary style={{ cursor: 'pointer', color: 'var(--text-secondary)', padding: '4px 0' }}>
                Background analysis
                {' · '}
                {activeBgJobs.length > 0
                  ? `${activeBgJobs.length} running`
                  : attentionBgJobs.length > 0
                    ? 'needs attention'
                    : bgJobs.length > 0
                      ? 'up to date'
                      : 'idle'}
              </summary>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', margin: '6px 0 8px' }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={bgBusyAction === 'queue'}
                  aria-busy={bgBusyAction === 'queue'}
                  onClick={() => handleQueueAiBrief()}
                  title="Prepare an AI performance brief in the background"
                >
                  {bgBusyAction === 'queue' ? 'Queuing…' : '+ Queue AI Brief'}
                </button>
                {bgJobs.length === 0 && (
                  <span style={{ color: 'var(--text-tertiary)' }}>No background jobs yet.</span>
                )}
              </div>
            {bgJobs.length > 0 && (
              <div
                role="status"
                aria-live="polite"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                  padding: '8px 10px',
                  marginBottom: '12px',
                  borderRadius: '6px',
                  background: 'var(--surface-overlay)',
                  border: `1px solid ${
                    attentionBgJobs.length > 0
                      ? 'rgba(245, 158, 11, 0.35)'
                      : activeBgJobs.length > 0
                        ? 'rgba(16, 185, 129, 0.3)'
                        : 'var(--border-subtle)'
                  }`,
                  fontSize: 'var(--text-sm)',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '8px',
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <span
                      style={{
                        fontSize: 'var(--text-xs)',
                        fontWeight: 600,
                        color:
                          attentionBgJobs.length > 0
                            ? 'var(--color-warning)'
                            : activeBgJobs.length > 0
                              ? 'var(--color-accent-bright)'
                              : 'var(--text-tertiary)',
                      }}
                    >
                      Background analysis
                    </span>
                    <span style={{ color: 'var(--text-secondary)' }}>
                      {activeBgJobs.length > 0
                        ? `Analysis in progress (${activeBgJobs.length} queued/running)`
                        : attentionBgJobs.length > 0
                          ? `${attentionBgJobs[0]?.eventName} needs attention (${attentionBgJobs[0]?.lifecycleStatus.toLowerCase()})`
                          : latestBgJob
                            ? `Up to date · ${latestBgJob.eventName}${
                                typeof latestBgJob.durationMs === 'number'
                                  ? ` (${latestBgJob.durationMs}ms)`
                                  : ''
                              }`
                            : 'Idle'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    {attentionBgJobs[0] && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={bgBusyAction === attentionBgJobs[0].id}
                        onClick={() => handleRetryBgJob(attentionBgJobs[0].id)}
                      >
                        {bgBusyAction === attentionBgJobs[0].id ? 'Retrying…' : 'Retry'}
                      </button>
                    )}
                    {activeBgJobs[0]?.lifecycleStatus === 'QUEUED' && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={bgBusyAction === activeBgJobs[0].id}
                        onClick={() => handleCancelBgJob(activeBgJobs[0].id)}
                      >
                        Cancel
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      aria-expanded={bgExpanded}
                      onClick={() => setBgExpanded(prev => !prev)}
                    >
                      {bgExpanded ? 'Hide Queue' : `Queue (${bgJobs.length})`}
                    </button>
                  </div>
                </div>

                {bgExpanded && (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '4px',
                      paddingTop: '6px',
                      borderTop: '1px solid var(--border-subtle)',
                    }}
                  >
                    {bgJobs.slice(0, 5).map(job => (
                      <div
                        key={job.id}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '8px',
                          fontSize: 'var(--text-xs)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        <span style={{ fontFamily: 'var(--font-mono)' }}>
                          {job.lifecycleStatus.charAt(0) + job.lifecycleStatus.slice(1).toLowerCase()} · {job.eventName} ({job.periodKey})
                        </span>
                        <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                          {typeof job.durationMs === 'number' && (
                            <span style={{ color: 'var(--text-tertiary)' }}>{job.durationMs}ms</span>
                          )}
                          {(job.lifecycleStatus === 'RETRYING' || job.lifecycleStatus === 'FAILED') && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              disabled={bgBusyAction === job.id}
                              onClick={() => handleRetryBgJob(job.id)}
                            >
                              Retry
                            </button>
                          )}
                          {(job.lifecycleStatus === 'QUEUED' || job.lifecycleStatus === 'RETRYING') && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              disabled={bgBusyAction === job.id}
                              onClick={() => handleCancelBgJob(job.id)}
                            >
                              Cancel
                            </button>
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            </details>

            {/* Decision Support Sub-View Selector */}
            {decisionBundle && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '10px' }} role="tablist" aria-label="Decision workspace views">
                <button
                  type="button"
                  role="tab"
                  aria-selected={recViewMode === 'queue'}
                  onClick={() => setRecViewMode('queue')}
                  className={`mi-chip${recViewMode === 'queue' ? ' mi-chip-active' : ''}`}
                >
                  Saved queue ({recommendations.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={recViewMode === 'priorities'}
                  onClick={() => setRecViewMode('priorities')}
                  className={`mi-chip${recViewMode === 'priorities' ? ' mi-chip-active' : ''}`}
                >
                  Evaluated priorities ({decisionBundle.prioritizedDecisions.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={recViewMode === 'data_gaps'}
                  onClick={() => setRecViewMode('data_gaps')}
                  className={`mi-chip${recViewMode === 'data_gaps' ? ' mi-chip-active' : ''}`}
                >
                  Data collection ({decisionBundle.dataCollectionDecisions.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={recViewMode === 'suppressed'}
                  onClick={() => setRecViewMode('suppressed')}
                  className={`mi-chip${recViewMode === 'suppressed' ? ' mi-chip-active' : ''}`}
                >
                  Suppressed / history ({decisionBundle.suppressedOrExperimentalDecisions.length + decisionBundle.freshnessAudits.filter(f => f.validityStatus !== 'current').length})
                </button>
              </div>
            )}

            {/* Explicit Constraints & Conflict Resolution Notice */}
            {decisionBundle && (decisionBundle.context.explicitConstraints.constraintFlags.length > 0 || decisionBundle.conflicts.length > 0) && (
              <div
                style={{
                  padding: '8px 12px',
                  marginBottom: '10px',
                  borderRadius: '6px',
                  background: 'var(--surface-base)',
                  border: '1px solid var(--border-subtle)',
                  fontSize: 'var(--text-xs)',
                  color: 'var(--text-secondary)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px',
                }}
              >
                {decisionBundle.context.explicitConstraints.constraintFlags.length > 0 && (
                  <div>
                    <strong style={{ color: 'var(--text-primary)' }}>Active constraints honored:</strong>{' '}
                    {decisionBundle.context.explicitConstraints.trainingAvailability ?? 'Declared schedule limits'}
                    {decisionBundle.context.explicitConstraints.trainingLimitationNote
                      ? ` — "${decisionBundle.context.explicitConstraints.trainingLimitationNote}"`
                      : ''}
                  </div>
                )}
                {decisionBundle.conflicts.map(c => (
                  <div key={c.conflictId}>
                    <strong style={{ color: 'var(--color-warning)' }}>Conflict resolved ({c.titleSummary}):</strong>{' '}
                    {humanizeCodes(c.explanation)}
                  </div>
                ))}
              </div>
            )}

            {/* Type & Status Filter Bar */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '12px' }} role="group" aria-label="Filter recommendations by type and status">
              {(['all', 'immediate', 'daily', 'weekly'] as const).map(t => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={typeFilter === t}
                  onClick={() => {
                    setTypeFilter(t);
                    syncWorkspaceUrl({ type: t });
                  }}
                  className={`mi-chip${typeFilter === t ? ' mi-chip-active' : ''}`}
                >
                  {t === 'all' ? 'All types' : TYPE_LABELS[t]}
                </button>
              ))}
              <span aria-hidden="true" style={{ color: 'var(--border-default)', fontSize: 'var(--text-sm)', alignSelf: 'center' }}>|</span>
              {(['all', 'new', 'accepted', 'in_progress', 'completed', 'deferred', 'dismissed'] as const).map(st => (
                <button
                  key={st}
                  type="button"
                  aria-pressed={statusFilter === st}
                  onClick={() => {
                    setStatusFilter(st);
                    syncWorkspaceUrl({ status: st });
                  }}
                  className={`mi-chip${statusFilter === st ? ' mi-chip-active' : ''}`}
                >
                  {st === 'all' ? 'Any status' : RECOMMENDATION_STATUS_CONFIG[st].label}
                </button>
              ))}
            </div>

            {recBanner && (
              <div
                role={recBanner.kind === 'warn' ? 'alert' : 'status'}
                aria-live={recBanner.kind === 'warn' ? 'assertive' : 'polite'}
                style={{
                  padding: '10px 12px',
                  borderRadius: '6px',
                  marginBottom: '12px',
                  fontSize: 'var(--text-sm)',
                  background:
                    recBanner.kind === 'warn' ? 'var(--color-warning-soft)' : 'var(--surface-overlay)',
                  color: recBanner.kind === 'warn' ? 'var(--color-warning)' : 'var(--text-secondary)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                {humanizeCodes(recBanner.text)}
              </div>
            )}

            {/* Evaluated Priorities / Data Collection / Suppressed Sub-Views */}
            {decisionBundle && recViewMode !== 'queue' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '320px', overflowY: 'auto' }}>
                {recViewMode === 'priorities' &&
                  (decisionBundle.prioritizedDecisions.length === 0 ? (
                    <div style={{ padding: '14px', fontSize: 'var(--text-sm)', color: 'var(--text-tertiary)', border: '1px dashed var(--border-default)', borderRadius: '6px' }}>
                      No eligible decision priorities yet — check the Data Collection tab for missing evidence steps.
                    </div>
                  ) : (
                    decisionBundle.prioritizedDecisions.map(dec => (
                      <div key={dec.opportunity.id} style={{ padding: '10px 12px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)', fontSize: 'var(--text-sm)' }}>
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '4px' }}>
                          <span className="badge badge-blue">Cat {dec.metadata.categoryCode} · {dec.metadata.priorityTier.toUpperCase()} ({dec.metadata.priorityBreakdown.totalScore}/100)</span>
                          <span className="badge badge-white">{labelForCode(dec.metadata.eligibilityStatus)}</span>
                          <span className="badge badge-green">{dec.metadata.goalRelevance.replace(/_/g, ' ')}</span>
                        </div>
                        <div style={{ fontWeight: 600, color: 'var(--text-primary)', marginBottom: '2px' }}>{dec.opportunity.title}</div>
                        <div style={{ color: 'var(--text-secondary)', marginBottom: '4px' }}>{humanizeCodes(dec.opportunity.suggestedAction)}</div>
                        <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)' }}>
                          Monitor: {labelForCode(dec.metadata.monitoringPlan.processMetrics[0]) || '—'} → {labelForCode(dec.metadata.monitoringPlan.outcomeMetrics[0]) || '—'} (Review by {dec.metadata.monitoringPlan.targetReviewDate})
                        </div>
                      </div>
                    ))
                  ))}
                {recViewMode === 'data_gaps' &&
                  (decisionBundle.dataCollectionDecisions.length === 0 ? (
                    <div style={{ padding: '14px', fontSize: 'var(--text-sm)', color: 'var(--text-tertiary)', border: '1px dashed var(--border-default)', borderRadius: '6px' }}>
                      No major data collection gaps flagged across active training, sleep, or match context logs.
                    </div>
                  ) : (
                    decisionBundle.dataCollectionDecisions.map(dec => (
                      <div key={dec.opportunity.id} style={{ padding: '10px 12px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)', fontSize: 'var(--text-sm)' }}>
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '4px' }}>
                          <span className="badge badge-yellow">Category {dec.metadata.categoryCode} · {labelForCode(dec.metadata.eligibilityStatus)}</span>
                        </div>
                        <div style={{ fontWeight: 600, color: 'var(--text-primary)', marginBottom: '2px' }}>{dec.opportunity.title}</div>
                        <div style={{ color: 'var(--text-secondary)' }}>{humanizeCodes(dec.opportunity.observation)}</div>
                        <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', marginTop: '4px' }}>
                          Next step: {humanizeCodes(dec.opportunity.suggestedAction)}
                        </div>
                      </div>
                    ))
                  ))}
                {recViewMode === 'suppressed' && (
                  <>
                    {decisionBundle.suppressedOrExperimentalDecisions.map(dec => (
                      <div key={dec.opportunity.id} style={{ padding: '10px 12px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)', fontSize: 'var(--text-sm)' }}>
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '4px' }}>
                          <span className="badge badge-gray">{labelForCode(dec.metadata.eligibilityStatus)}</span>
                        </div>
                        <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{dec.opportunity.title}</div>
                        <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--text-xs)' }}>
                          {dec.metadata.eligibilityReasons.join(' ')}
                        </div>
                      </div>
                    ))}
                    {decisionBundle.freshnessAudits
                      .filter(f => f.validityStatus !== 'current')
                      .map(audit => (
                        <div key={audit.recommendationId} style={{ padding: '10px 12px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)', fontSize: 'var(--text-sm)' }}>
                          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '4px' }}>
                            <span className="badge badge-yellow">Validity: {audit.validityStatus}</span>
                          </div>
                          <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{audit.headline}</div>
                          <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--text-xs)' }}>{audit.reasons.join(' ')}</div>
                        </div>
                      ))}
                    {decisionBundle.context.blockedExperimentalModels.map(m => (
                      <div key={m.targetId} style={{ padding: '10px 12px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)', fontSize: 'var(--text-sm)' }}>
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '4px' }}>
                          <span className="badge badge-gray">ML guard: {labelForCode(m.eligibilityStatus)}</span>
                        </div>
                        <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{m.targetId}</div>
                        <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--text-xs)' }}>{humanizeCodes(m.reason)}</div>
                      </div>
                    ))}
                  </>
                )}
              </div>
            ) : (
            <>
            {/* Compact Selectable Recommendations Queue */}
            {visibleRecs.length === 0 ? (
              <div style={{ padding: '16px', border: '1px dashed var(--border-default)', borderRadius: '6px', fontSize: 'var(--text-sm)', color: 'var(--text-tertiary)' }}>
                No recommendations match this filter. ELEVN suppresses recommendations whenever evidence is insufficient.
              </div>
            ) : (
              <div role="list" aria-label="Recommendations queue" style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '420px', overflowY: 'auto' }}>
                {visibleRecs.map(rec => {
                  const isOpen = openRec?.id === rec.id;
                  const statusCfg = RECOMMENDATION_STATUS_CONFIG[rec.status];

                  return (
                    <button
                      key={rec.id}
                      type="button"
                      aria-current={isOpen ? 'true' : undefined}
                      onClick={() => handleOpenRecommendation(rec)}
                      style={{
                        textAlign: 'left',
                        width: '100%',
                        padding: '12px 14px',
                        borderRadius: '6px',
                        cursor: 'pointer',
                        background: isOpen ? 'var(--surface-overlay)' : 'var(--surface-base)',
                        border: isOpen ? '1px solid var(--border-strong)' : '1px solid var(--border-subtle)',
                        borderLeft: isOpen ? '3px solid var(--brand-primary)' : '3px solid var(--border-default)',
                        transition: 'all 150ms ease',
                      }}
                    >
                      <div style={{ fontSize: 'var(--text-base)', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '3px' }}>
                        {rec.title}
                      </div>
                      <div className="cluster text-xs text-secondary" style={{ gap: '4px 10px', marginBottom: '4px' }}>
                        <span>{statusCfg.label}</span>
                        <span>{TYPE_LABELS[rec.recommendationType]}</span>
                        <span>{toSentenceCase(rec.confidence)} confidence</span>
                        <span>{formatDate(rec.creationDate)}</span>
                      </div>
                      <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                        {humanizeCodes(rec.observation)}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
            </>
            )}
          </section>

          {/* Opened Recommendation Detailed Inspector */}
          {openRec && (
            <section
              className="evidence-panel"
              style={{ borderLeft: '3px solid var(--brand-primary)' }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', flexWrap: 'wrap', marginBottom: '16px' }}>
                <div style={{ minWidth: 0, flex: '1 1 260px' }}>
                  <div className="cluster text-xs text-secondary" style={{ marginBottom: '6px' }}>
                    <span className="status status-brand">{RECOMMENDATION_STATUS_CONFIG[openRec.status].label}</span>
                    <span>{TYPE_LABELS[openRec.recommendationType]}</span>
                    <span>{toSentenceCase(openRec.confidence)} confidence</span>
                    {openRec.decisionSupport && <span>{toSentenceCase(openRec.decisionSupport.priorityTier)} priority</span>}
                    {openRec.decisionSupport && openRec.decisionSupport.validityStatus !== 'current' && (
                      <span className="text-warning">May be out of date</span>
                    )}
                  </div>
                  <h2 style={{ fontSize: 'var(--text-lg)', fontWeight: 600, color: 'var(--text-primary)', margin: 0 }}>
                    {openRec.title}
                  </h2>
                </div>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                  {openRec.matchId && (
                    <Link
                      href={withReturnTo(`/matches/${openRec.matchId}`, currentWorkspaceHref)}
                      className="btn btn-ghost btn-sm"
                    >
                      View match →
                    </Link>
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={chatLoading}
                    onClick={() => handleAskAboutOpenRec(openRec)}
                  >
                    Ask ELEVN about this
                  </button>
                </div>
              </div>

              <div className="stack-3" style={{ marginBottom: 'var(--space-4)' }}>
                <div className="rec-layer">
                  <div className="rec-layer-title">What to do</div>
                  <p className="rec-action" style={{ margin: 0 }}>{humanizeCodes(openRec.suggestedAction)}</p>
                  <dl className="kv-grid" style={{ marginTop: 'var(--space-3)', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
                    <div>
                      <dt>Track</dt>
                      <dd>{labelForCode(openRec.monitoringMetric) || '—'}</dd>
                    </div>
                    <div>
                      <dt>Related goal</dt>
                      <dd>
                        {openRec.relevantGoal
                          ? `${openRec.relevantGoal.title}${openRec.relevantGoal.targetValue != null ? ` (${openRec.relevantGoal.targetValue})` : ''}`
                          : 'No matching active goal'}
                      </dd>
                    </div>
                  </dl>
                </div>

                <div className="rec-layer">
                  <div className="rec-layer-title">Why ELEVN suggests it</div>
                  <p className="text-sm" style={{ margin: 0, lineHeight: 1.6 }}>{humanizeCodes(openRec.observation)}</p>
                  <p className="text-sm text-secondary" style={{ margin: 'var(--space-2) 0 0', lineHeight: 1.6 }}>{humanizeCodes(openRec.reasoning)}</p>
                </div>

                <details className="disclosure" open={openRec.supportingEvidence.length <= 3}>
                  <summary>Supporting evidence ({openRec.supportingEvidence.length})</summary>
                  <div className="disclosure-body">
                    <ul className="stack-1 text-sm text-secondary" style={{ paddingLeft: '18px', margin: 0 }}>
                      {openRec.supportingEvidence.map((pt, i) => (
                        <li key={i}>{humanizeCodes(pt)}</li>
                      ))}
                    </ul>
                  </div>
                </details>

                <details className="disclosure">
                  <summary>Technical details</summary>
                  <div className="disclosure-body">
                    <dl className="kv-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
                      <div>
                        <dt>Created</dt>
                        <dd>{formatDate(openRec.creationDate)}</dd>
                      </div>
                      <div>
                        <dt>Confidence score</dt>
                        <dd>{openRec.confidenceScore != null ? `${Math.round(openRec.confidenceScore)}%` : '—'}</dd>
                      </div>
                      {openRec.decisionSupport && (
                        <>
                          <div>
                            <dt>Category</dt>
                            <dd>{openRec.decisionSupport.categoryCode}</dd>
                          </div>
                          <div>
                            <dt>Priority score</dt>
                            <dd>{openRec.decisionSupport.priorityBreakdown.totalScore}/100</dd>
                          </div>
                          <div>
                            <dt>Eligibility</dt>
                            <dd>{labelForCode(openRec.decisionSupport.eligibilityStatus)}</dd>
                          </div>
                          <div>
                            <dt>Validity</dt>
                            <dd>{toSentenceCase(openRec.decisionSupport.validityStatus)}</dd>
                          </div>
                        </>
                      )}
                    </dl>
                  </div>
                </details>
              </div>

              {openRec.decisionSupport && (
                <>
                  {/* Alternatives & Trade-Offs */}
                  {openRec.decisionSupport.alternativeActions.length > 0 && (
                    <div className="evidence-section">
                      <div className="evidence-section-title">Alternative approaches &amp; Trade-Offs</div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                        {openRec.decisionSupport.alternativeActions.map(opt => {
                          const activeOpt =
                            (selectedAlternativeId || openRec.decisionSupport?.selectedAlternativeId) === opt.id;
                          return (
                            <label
                              key={opt.id}
                              style={{
                                display: 'flex',
                                alignItems: 'flex-start',
                                gap: '8px',
                                padding: '8px 10px',
                                borderRadius: '6px',
                                cursor: 'pointer',
                                background: activeOpt ? 'var(--surface-overlay)' : 'var(--surface-base)',
                                border: activeOpt ? '1px solid var(--border-strong)' : '1px solid var(--border-subtle)',
                                fontSize: 'var(--text-sm)',
                              }}
                            >
                              <input
                                type="radio"
                                name={`alt-${openRec.id}`}
                                checked={activeOpt}
                                onChange={() => setSelectedAlternativeId(opt.id)}
                                style={{ marginTop: '3px' }}
                              />
                              <div>
                                <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                                  {opt.label}{' '}
                                  <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', fontWeight: 500 }}>
                                    ({opt.constraintFit.replace(/_/g, ' ')})
                                  </span>
                                </div>
                                <div style={{ color: 'var(--text-secondary)', marginTop: '2px' }}>{opt.actionText}</div>
                                <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', marginTop: '2px' }}>
                                  Trade-offs: {opt.tradeOffs}
                                </div>
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Process vs Outcome Monitoring Plan */}
                  <div className="evidence-section">
                    <div className="evidence-section-title">Follow-Up Monitoring Plan</div>
                    <div className="grid-2" style={{ gap: '10px', fontSize: 'var(--text-xs)' }}>
                      <div>
                        <div style={{ fontWeight: 600, color: 'var(--text-primary)', marginBottom: '2px' }}>Process metrics</div>
                        <ul style={{ paddingLeft: '14px', margin: 0, color: 'var(--text-secondary)' }}>
                          {openRec.decisionSupport.monitoringPlan.processMetrics.map((m, idx) => (
                            <li key={idx}>{m}</li>
                          ))}
                        </ul>
                      </div>
                      <div>
                        <div style={{ fontWeight: 600, color: 'var(--text-primary)', marginBottom: '2px' }}>Outcome metrics (review {openRec.decisionSupport.monitoringPlan.targetReviewDate})</div>
                        <ul style={{ paddingLeft: '14px', margin: 0, color: 'var(--text-secondary)' }}>
                          {openRec.decisionSupport.monitoringPlan.outcomeMetrics.map((m, idx) => (
                            <li key={idx}>{m}</li>
                          ))}
                        </ul>
                      </div>
                    </div>
                    <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', marginTop: '6px' }}>
                      Role &amp; goal fit: {openRec.decisionSupport.roleFitNote} · Goal alignment:{' '}
                      {openRec.decisionSupport.goalRelevance.replace(/_/g, ' ')}
                    </div>
                    {openRec.decisionSupport.limitations.length > 0 && (
                      <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', marginTop: '4px' }}>
                        <strong>Limitations:</strong> {openRec.decisionSupport.limitations.join(' ')}
                      </div>
                    )}
                  </div>
                </>
              )}

              {(openRec.userFeedbackNote || openRec.outcomeNote) && (
                <div className="evidence-section" style={{ fontSize: 'var(--text-sm)' }}>
                  {openRec.userFeedbackNote && (
                    <div style={{ color: 'var(--text-primary)', marginBottom: '4px' }}>
                      <strong>Recorded feedback:</strong> {openRec.userFeedbackNote}
                    </div>
                  )}
                  {openRec.outcomeNote && (
                    <div style={{ color: 'var(--text-tertiary)', lineHeight: 1.45 }}>
                      {openRec.outcomeNote}
                    </div>
                  )}
                </div>
              )}

              {/* Recommendation Feedback Controls */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <select
                    aria-label="Structured feedback reason"
                    value={feedbackCategory}
                    onChange={e => setFeedbackCategory(e.target.value as RecommendationFeedbackCategory)}
                    disabled={statusBusy}
                    className="form-input"
                    style={{ fontSize: 'var(--text-sm)', padding: '7px 10px', flex: '1 1 210px' }}
                  >
                    {FEEDBACK_CATEGORY_LABELS.map(item => (
                      <option key={item.value} value={item.value}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="date"
                    aria-label="Reconsider or defer date"
                    value={deferredUntil}
                    onChange={e => setDeferredUntil(e.target.value)}
                    disabled={statusBusy}
                    className="form-input"
                    style={{ fontSize: 'var(--text-sm)', padding: '7px 10px', flex: '0 0 150px' }}
                    title="Optional date if deferring for later reconsideration"
                  />
                </div>
                <input
                  type="text"
                  aria-label="Optional recommendation feedback note"
                  value={feedbackDraft}
                  onChange={e => setFeedbackDraft(e.target.value)}
                  placeholder="Optional feedback note saved with status change..."
                  disabled={statusBusy}
                  className="form-input"
                  style={{ fontSize: 'var(--text-sm)', padding: '7px 10px' }}
                />
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  {(['accepted', 'in_progress', 'completed', 'deferred', 'dismissed'] as const).map(st =>
                    openRec.status !== st ? (
                      <button
                        key={st}
                        type="button"
                        disabled={statusBusy}
                        className={`btn btn-sm ${st === 'completed' ? 'btn-primary' : st === 'dismissed' || st === 'deferred' ? 'btn-ghost' : 'btn-secondary'}`}
                        onClick={() => handleStatusTransition(openRec.id, st)}
                      >
                        {RECOMMENDATION_STATUS_CONFIG[st].label}
                      </button>
                    ) : null
                  )}
                </div>
              </div>
            </section>
          )}

          {/* Performance Insights List */}
          <section className="card-glass" aria-labelledby="iw-insights-heading">
            <h2 id="iw-insights-heading" className="card-title" style={{ marginBottom: '12px' }}>
              Relevant performance insights ({initialInsights.length})
            </h2>
            {initialInsights.length === 0 ? (
              <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-tertiary)' }}>
                No insights recorded yet. Log matches, training sessions, or run daily/weekly triggers.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {initialInsights.slice(0, 6).map(ins => {
                  const isSelected = openInsight?.id === ins.id;
                  return (
                    <div
                      key={ins.id}
                      style={{
                        padding: '12px 14px',
                        borderRadius: '6px',
                        background: isSelected ? 'var(--surface-overlay)' : 'var(--surface-base)',
                        border: isSelected ? '1px solid var(--border-strong)' : '1px solid var(--border-subtle)',
                        borderLeft: '3px solid var(--border-strong)',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '4px', flexWrap: 'wrap' }}>
                        <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                          <span className="badge badge-gray">{ins.category}</span>
                          <span className={`badge ${CONFIDENCE_BADGE_MAP[ins.confidence] ?? 'badge-gray'}`}>
                            {ins.confidence} confidence
                          </span>
                          <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)' }}>
                            {ins.date}
                          </span>
                        </div>
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                          {ins.matchId && (
                            <Link
                              href={withReturnTo(`/matches/${ins.matchId}`, currentWorkspaceHref)}
                              className="btn btn-ghost btn-sm"
                            >
                              Match →
                            </Link>
                          )}
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => handleOpenInsight(ins)}
                          >
                            {isSelected ? 'Opened' : 'Inspect'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={chatLoading}
                            onClick={() => handleAskAboutOpenInsight(ins)}
                          >
                            Ask
                          </button>
                        </div>
                      </div>
                      <div style={{ fontSize: 'var(--text-sm)', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '4px' }}>
                        {ins.title}
                      </div>
                      {ins.explanation && (
                        <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                          {humanizeCodes(ins.explanation)}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Athlete Development Goals & Progress */}
          <section className="card-glass" aria-labelledby="iw-goals-heading">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', gap: '8px', flexWrap: 'wrap' }}>
              <h2 id="iw-goals-heading" className="card-title">
                Athlete development goals ({initialGoals.length})
              </h2>
              <Link href="/goals" className="btn btn-ghost btn-sm" style={{ fontSize: 'var(--text-xs)' }}>
                Manage goals
              </Link>
            </div>
            {initialGoals.length === 0 ? (
              <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-tertiary)' }}>
                No development goals configured yet. Create structured goals with targets and baselines in{' '}
                <Link href="/goals" style={{ textDecoration: 'underline', color: 'var(--text-secondary)' }}>
                  Goals
                </Link>.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {initialGoals.slice(0, 6).map(goal => (
                  <div
                    key={goal.id}
                    style={{
                      padding: '12px 14px',
                      borderRadius: '6px',
                      background: 'var(--surface-base)',
                      border: '1px solid var(--border-subtle)',
                      borderLeft: '3px solid var(--border-strong)',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '6px', flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                        <span className="badge badge-gray">{goal.categoryLabel}</span>
                        <span
                          className={`badge ${
                            goal.progressStatus === 'achieved' || goal.progressStatus === 'on_track'
                              ? 'badge-confidence-high'
                              : goal.progressStatus === 'needs_attention'
                                ? 'badge-confidence-low'
                                : 'badge-gray'
                          }`}
                        >
                          {goal.progressStatus.replace('_', ' ')}
                        </span>
                        <span style={{ fontSize: 'var(--text-xs)', fontFamily: 'var(--font-mono)', color: 'var(--text-tertiary)' }}>
                          {goal.measurableBasis && goal.progressPercent != null
                            ? `${goal.progressPercent}%`
                            : 'No measurable basis'}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={chatLoading}
                        onClick={() => handleAskAboutGoal(goal)}
                      >
                        Discuss goal
                      </button>
                    </div>
                    <div style={{ fontSize: 'var(--text-sm)', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '4px' }}>
                      {goal.title}
                    </div>
                    <div style={{ fontSize: 'var(--text-xs)', fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)', marginBottom: '4px' }}>
                      Baseline: {goal.baselineValue ?? '—'} → Current: {goal.currentValue ?? '—'} / Target: {goal.targetValue ?? '—'} {labelForUnit(goal.unit)}
                      {' · '}n={goal.verifiedSampleCount} · {goal.trainingCompleted.sessionsCount} sessions
                      {goal.consistency.weeklyConsistencyPct != null ? ` · ${goal.consistency.weeklyConsistencyPct}% weekly` : ''}
                    </div>
                    <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', lineHeight: 1.45 }}>
                      {goal.suggestedAdjustment}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* RIGHT COLUMN: Context-Aware Conversation + Live Retrieved Evidence */}
        <div className="iw-chat-column" style={{ gap: '20px', minWidth: 0, maxWidth: '100%' }}>
          <section className="card-glass" aria-labelledby="iw-chat-heading" style={{ display: 'flex', flexDirection: 'column', gap: '16px', minWidth: 0 }}>
            {/* Conversation Header & Saved Session Switcher */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <div style={{ minWidth: 0, flex: '1 1 200px' }}>
                <h2 id="iw-chat-heading" className="card-title">Ask ELEVN</h2>
                <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', marginTop: '2px' }}>
                  Answers are built from your own records, and any numbers are checked against them before they are shown.
                </div>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => handleSelectSavedSession('')}
              >
                + New Topic
              </button>
            </div>

            {sessions.length > 0 && (
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', minWidth: 0 }}>
                <label
                  htmlFor="iw-saved-session-select"
                  style={{ fontSize: 'var(--text-xs)', fontWeight: 600, color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}
                >
                  Saved history:
                </label>
                <select
                  id="iw-saved-session-select"
                  className="form-input"
                  value={activeSessionId || ''}
                  disabled={loadingSession || chatLoading}
                  onChange={e => handleSelectSavedSession(e.target.value)}
                  style={{ fontSize: 'var(--text-sm)', padding: '6px 8px', flex: '1 1 200px', minWidth: 0, maxWidth: '100%' }}
                >
                  <option value="">Start new saved thread...</option>
                  {sessions.map(sess => (
                    <option key={sess.id} value={sess.id}>
                      {sess.date} — {sess.title} ({sess.messageCount} msgs)
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Focused Context Pill */}
            {focusContext && (
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '8px 12px',
                  borderRadius: '6px',
                  background: 'var(--surface-overlay)',
                  border: '1px solid var(--border-default)',
                  fontSize: 'var(--text-sm)',
                }}
              >
                <span style={{ color: 'var(--text-secondary)' }}>
                  Focused context: <strong style={{ color: 'var(--text-primary)' }}>{focusContext.label}</strong>
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setFocusContext(null)}
                >
                  Clear
                </button>
              </div>
            )}

            {/* Conversation Messages Thread */}
            <div
              role="log"
              aria-live="polite"
              aria-relevant="additions text"
              aria-label="ELEVN Intelligence conversation history"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '14px',
                minHeight: '180px',
                maxHeight: 'min(440px, 55dvh)',
                overflowY: 'auto',
                overflowWrap: 'anywhere',
                padding: '12px',
                background: 'var(--surface-base)',
                border: '1px solid var(--border-subtle)',
                borderRadius: '6px',
              }}
            >
              {messages.length === 0 && !chatLoading && (
                <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-tertiary)', lineHeight: 1.6 }}>
                  Select a suggested prompt below, click <strong>Ask ELEVN about this</strong> on any opened recommendation, or ask for a comparison, relationship, or historical evidence breakdown.
                </div>
              )}

              {messages.map((msg, idx) => (
                <div key={msg.id || idx} style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span
                      style={{
                        fontSize: 'var(--text-xs)',
                        fontWeight: 600,
                        color: msg.role === 'user' ? 'var(--text-primary)' : 'var(--text-tertiary)',
                      }}
                    >
                      {msg.role === 'user' ? context.athlete.name || 'Athlete' : 'ELEVN'}
                    </span>
                    {msg.role === 'assistant' && msg.source && (
                      <span className="badge badge-gray" style={{ fontSize: 'var(--text-xs)' }}>
                        {msg.source === 'groq' ? 'Groq · Grounded in DB' : 'Deterministic DB Analysis'}
                      </span>
                    )}
                  </div>
                  <div
                    style={{
                      fontSize: 'var(--text-sm)',
                      lineHeight: 1.65,
                      color: msg.role === 'user' ? 'var(--text-primary)' : 'var(--text-secondary)',
                      paddingLeft: msg.role === 'assistant' ? '12px' : '0',
                      borderLeft: msg.role === 'assistant' ? '2px solid var(--border-default)' : 'none',
                      whiteSpace: 'pre-wrap',
                    }}
                  >
                    {humanizeCodes(msg.content)}
                  </div>
                  {msg.role === 'assistant' && msg.evidenceBundle && (
                    <div style={{ paddingLeft: '12px', marginTop: '4px' }}>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ whiteSpace: 'normal', textAlign: 'left', height: 'auto', maxWidth: '100%' }}
                        onClick={() => setActiveEvidence(msg.evidenceBundle!)}
                      >
                        View supporting evidence ({msg.evidenceBundle.keyMetrics.length} metrics · {msg.evidenceBundle.comparisons.length} comparisons)
                      </button>
                    </div>
                  )}
                </div>
              ))}

              {chatLoading && (
                <div role="status" aria-live="polite" style={{ fontSize: 'var(--text-sm)', color: 'var(--text-tertiary)', }}>
                  Retrieving fresh SQLite analytics and generating grounded explanation...
                </div>
              )}
              <div ref={threadEndRef} />
            </div>

            {chatNotice && (
              <div
                role="alert"
                style={{
                  padding: '10px 12px',
                  borderRadius: '6px',
                  background: 'var(--color-warning-soft)',
                  color: 'var(--color-warning)',
                  fontSize: 'var(--text-sm)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '10px',
                  flexWrap: 'wrap',
                }}
              >
                <span>{chatNotice}</span>
                {failedChatRetry && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={chatLoading}
                    onClick={() =>
                      void handleSendQuestion(failedChatRetry.text, failedChatRetry.focus ?? undefined)
                    }
                  >
                    Retry question
                  </button>
                )}
              </div>
            )}

            {/* Example Questions */}
            <details className="disclosure" open={messages.length === 0}>
              <summary>Suggested questions</summary>
              <div className="disclosure-body" style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {EXAMPLE_QUESTIONS.map(q => (
                  <button
                    key={q}
                    type="button"
                    disabled={chatLoading}
                    onClick={() => handleSendQuestion(q)}
                    className="btn btn-secondary btn-sm"
                    style={{ fontWeight: 500, whiteSpace: 'normal', textAlign: 'left', height: 'auto', minHeight: 32, padding: '6px 10px', lineHeight: 1.35 }}
                  >
                    {q}
                  </button>
                ))}
              </div>
            </details>

            {/* Follow-Up Question Form */}
            <form
              onSubmit={e => {
                e.preventDefault();
                void handleSendQuestion(questionInput);
              }}
              style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}
            >
              <input
                type="text"
                aria-label="Ask ELEVN a follow-up question"
                value={questionInput}
                onChange={e => setQuestionInput(e.target.value)}
                placeholder="Ask a follow-up question, request a comparison, or challenge evidence..."
                disabled={chatLoading}
                className="form-input"
                style={{ flex: '1 1 180px', minWidth: 0, fontSize: '14px' }}
              />
              <button
                type="submit"
                disabled={chatLoading || !questionInput.trim()}
                className="btn btn-primary"
              >
                {chatLoading ? '...' : 'Ask'}
              </button>
            </form>
          </section>

          {/* Retrieved Supporting Evidence Breakdown */}
          {activeEvidence && (
            <section className="evidence-panel" aria-labelledby="iw-evidence-heading">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '6px' }}>
                <h3 id="iw-evidence-heading" className="card-title">{activeEvidence.headline}</h3>
                <span className="badge badge-gray" style={{ fontFamily: 'var(--font-mono)' }}>
                  Fresh DB · {activeEvidence.dataQualitySummary.overallCompletenessPct}% complete
                </span>
              </div>

              {activeEvidence.keyMetrics.length > 0 && (
                <div className="evidence-section">
                  <div className="evidence-section-title">Validated metrics & baselines</div>
                  {activeEvidence.keyMetrics.map((m, idx) => (
                    <div key={idx} className="evidence-factor">
                      <span className="evidence-factor-name">{m.label}</span>
                      <span className="evidence-factor-values">
                        <span className="evidence-factor-current">{humanizeCodes(m.value)}</span>
                        {m.baseline && <span className="evidence-factor-baseline">{humanizeCodes(m.baseline)}</span>}
                        {m.delta && <span className="badge badge-gray">{humanizeCodes(m.delta)}</span>}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {activeEvidence.comparisons.length > 0 && (
                <div className="evidence-section">
                  <div className="evidence-section-title">Context-Isolated Comparisons</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {activeEvidence.comparisons.slice(0, 6).map((c, idx) => (
                      <div key={idx} style={{ fontSize: 'var(--text-sm)', padding: '8px 10px', background: 'var(--surface-overlay)', borderRadius: '4px' }}>
                        <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                          {humanizeCodes(c.label)} <span style={{ color: 'var(--text-tertiary)', fontWeight: 500 }}>[{humanizeCodes(c.context)}]</span>
                        </div>
                        <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginTop: '2px' }}>
                          {humanizeCodes(c.metrics)}
                        </div>
                        <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', marginTop: '2px' }}>
                          {humanizeCodes(c.summary)}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {activeEvidence.relationships.length > 0 && (
                <div className="evidence-section">
                  <div className="evidence-section-title">Workload & Performance Relationships</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                    {activeEvidence.relationships.map(r => (
                      <div key={r.id}>
                        <strong style={{ color: 'var(--text-primary)' }}>{r.title}</strong> (n={r.sampleSize}
                        {r.adequateSample && r.r != null ? `, r=${r.r}, p=${r.pValue ?? '—'}` : ', preliminary sample'}
                        ): {humanizeCodes(r.conclusion)}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {activeEvidence.goalEvaluations && activeEvidence.goalEvaluations.length > 0 && (
                <div className="evidence-section">
                  <div className="evidence-section-title">Development goals & progress evidence</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {activeEvidence.goalEvaluations.map(g => (
                      <div key={g.id} style={{ fontSize: 'var(--text-sm)', padding: '8px 10px', background: 'var(--surface-overlay)', borderRadius: '4px' }}>
                        <div style={{ fontWeight: 600, color: 'var(--text-primary)', display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                          <span>
                            {g.title} <span style={{ color: 'var(--text-tertiary)', fontWeight: 500 }}>[{g.categoryLabel}]</span>
                          </span>
                          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                            {g.progressStatus.replace('_', ' ')}
                            {g.measurableBasis && g.progressPercent != null ? ` · ${g.progressPercent}%` : ' · No measurable %'}
                          </span>
                        </div>
                        <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginTop: '2px' }}>
                          Baseline: {g.baselineValue ?? '—'} · Current: {g.currentValue ?? '—'} · Target: {g.targetValue ?? '—'} {labelForUnit(g.unit)} · n={g.verifiedSampleCount} · {g.trainingCompleted.sessionsCount} training sessions
                        </div>
                        <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', marginTop: '2px' }}>
                          Adjustment: {humanizeCodes(g.suggestedAdjustment)}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <div className="evidence-section-title">Analytical boundaries & limitations</div>
                <ul style={{ paddingLeft: '16px', margin: 0, fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  {activeEvidence.limitations.map((lim, i) => (
                    <li key={i}>{humanizeCodes(lim)}</li>
                  ))}
                </ul>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
