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

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '32px' }}>
      {/* ── 1. Current State Telemetry Strip ── */}
      <section aria-labelledby="iw-snapshot-heading">
        <h2
          id="iw-snapshot-heading"
          style={{
            fontSize: '11px',
            fontWeight: 700,
            textTransform: 'uppercase',
            letterSpacing: '0.1em',
            color: 'var(--text-tertiary)',
            marginBottom: '12px',
          }}
        >
          Current State Snapshot
        </h2>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
            gap: '1px',
            background: 'var(--border-subtle)',
            borderRadius: '8px',
            overflow: 'hidden',
            border: '1px solid var(--border-subtle)',
          }}
        >
          <div style={{ background: 'var(--surface-card)', padding: '16px' }}>
            <div style={{ fontSize: '10px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--text-tertiary)', marginBottom: '6px' }}>
              Batting SR
            </div>
            <div style={{ fontSize: '24px', fontWeight: 800, fontFamily: 'var(--font-mono)' }}>
              {s.battingSR !== null ? s.battingSR.toFixed(1) : '—'}
            </div>
            {s.battingBaseline !== null && (
              <div style={{ fontSize: '11px', color: 'var(--text-tertiary)', marginTop: '4px' }}>
                Baseline: {s.battingBaseline.toFixed(1)}
                {s.battingDeviation !== null && (
                  <span style={{ marginLeft: '6px', color: s.battingDeviation >= 0 ? 'var(--color-success)' : 'var(--color-danger)', fontWeight: 600 }}>
                    {s.battingDeviation >= 0 ? '↑ +' : '↓ '}
                    {s.battingDeviation.toFixed(1)}%
                  </span>
                )}
              </div>
            )}
          </div>

          <div style={{ background: 'var(--surface-card)', padding: '16px' }}>
            <div style={{ fontSize: '10px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--text-tertiary)', marginBottom: '6px' }}>
              Bowling Econ
            </div>
            <div style={{ fontSize: '24px', fontWeight: 800, fontFamily: 'var(--font-mono)' }}>
              {s.bowlingEcon !== null ? s.bowlingEcon.toFixed(2) : '—'}
            </div>
            {s.bowlingBaseline !== null && (
              <div style={{ fontSize: '11px', color: 'var(--text-tertiary)', marginTop: '4px' }}>
                Baseline: {s.bowlingBaseline.toFixed(2)}
                {s.bowlingDeviation !== null && (
                  <span style={{ marginLeft: '6px', color: s.bowlingDeviation <= 0 ? 'var(--color-success)' : 'var(--color-danger)', fontWeight: 600 }}>
                    {s.bowlingDeviation >= 0 ? '↑ +' : '↓ '}
                    {s.bowlingDeviation.toFixed(1)}%
                  </span>
                )}
              </div>
            )}
          </div>

          <div style={{ background: 'var(--surface-card)', padding: '16px' }}>
            <div style={{ fontSize: '10px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--text-tertiary)', marginBottom: '6px' }}>
              7-Day Physical Load
            </div>
            <div style={{ fontSize: '24px', fontWeight: 800, fontFamily: 'var(--font-mono)' }}>
              {s.load7d}
            </div>
            <div style={{ fontSize: '11px', color: 'var(--text-tertiary)', marginTop: '4px' }}>
              ACWR: {s.acwr !== null ? s.acwr.toFixed(2) : '—'} · {s.acwrClass}
            </div>
          </div>

          <div style={{ background: 'var(--surface-card)', padding: '16px' }}>
            <div style={{ fontSize: '10px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--text-tertiary)', marginBottom: '6px' }}>
              Sleep Recovery
            </div>
            <div style={{ fontSize: '24px', fontWeight: 800, fontFamily: 'var(--font-mono)' }}>
              {s.latestSleep !== null ? `${s.latestSleep.toFixed(1)}h` : '—'}
            </div>
            <div style={{ fontSize: '11px', color: 'var(--text-tertiary)', marginTop: '4px' }}>
              {s.sleepBaseline !== null ? `Baseline: ${s.sleepBaseline.toFixed(1)}h` : 'Need >=3 logs'}
              {s.sleepDeviation !== null && (
                <span style={{ marginLeft: '6px', color: s.sleepDeviation >= 0 ? 'var(--color-success)' : 'var(--color-danger)', fontWeight: 600 }}>
                  {s.sleepDeviation >= 0 ? '+' : ''}
                  {s.sleepDeviation.toFixed(1)}%
                </span>
              )}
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
                <h2 className="card-title">Recommendations (Immediate · Daily · Weekly)</h2>
                <div style={{ fontSize: '12px', color: 'var(--text-tertiary)', marginTop: '2px' }}>
                  Select any item to inspect full evidence, link goals, give feedback, or ask follow-up questions.
                </div>
              </div>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                {(['immediate', 'daily', 'weekly'] as const).map(t => (
                  <button
                    key={t}
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={isGenerating}
                    aria-busy={isGenerating}
                    onClick={() => handleGenerateRec(t)}
                  >
                    + {TYPE_LABELS[t]}
                  </button>
                ))}
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={isGenerating}
                  aria-busy={isGenerating}
                  onClick={() => handleRunDecisionAudit()}
                  title="Run full personalized decision-support audit across matches, training, sleep, goals, and constraints"
                >
                  Run Decision Audit
                </button>
              </div>
            </div>

            {/* Background analysis (job queue) — collapsed by default; it is diagnostics, not the main workflow */}
            <details className="iw-background-details" style={{ marginBottom: '12px', fontSize: '12px' }}>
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
                  fontSize: '12px',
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
                        fontSize: '10px',
                        fontWeight: 700,
                        letterSpacing: '0.06em',
                        textTransform: 'uppercase',
                        color:
                          attentionBgJobs.length > 0
                            ? 'var(--color-warning)'
                            : activeBgJobs.length > 0
                              ? 'var(--color-accent-bright)'
                              : 'var(--text-tertiary)',
                      }}
                    >
                      Background Analysis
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
                          fontSize: '11px',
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
                  Saved Queue ({recommendations.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={recViewMode === 'priorities'}
                  onClick={() => setRecViewMode('priorities')}
                  className={`mi-chip${recViewMode === 'priorities' ? ' mi-chip-active' : ''}`}
                >
                  Evaluated Priorities ({decisionBundle.prioritizedDecisions.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={recViewMode === 'data_gaps'}
                  onClick={() => setRecViewMode('data_gaps')}
                  className={`mi-chip${recViewMode === 'data_gaps' ? ' mi-chip-active' : ''}`}
                >
                  Data Collection ({decisionBundle.dataCollectionDecisions.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={recViewMode === 'suppressed'}
                  onClick={() => setRecViewMode('suppressed')}
                  className={`mi-chip${recViewMode === 'suppressed' ? ' mi-chip-active' : ''}`}
                >
                  Suppressed / History ({decisionBundle.suppressedOrExperimentalDecisions.length + decisionBundle.freshnessAudits.filter(f => f.validityStatus !== 'current').length})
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
                  fontSize: '11px',
                  color: 'var(--text-secondary)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px',
                }}
              >
                {decisionBundle.context.explicitConstraints.constraintFlags.length > 0 && (
                  <div>
                    <strong style={{ color: 'var(--text-primary)' }}>Active Constraints Honored:</strong>{' '}
                    {decisionBundle.context.explicitConstraints.trainingAvailability ?? 'Declared schedule limits'}
                    {decisionBundle.context.explicitConstraints.trainingLimitationNote
                      ? ` — "${decisionBundle.context.explicitConstraints.trainingLimitationNote}"`
                      : ''}
                  </div>
                )}
                {decisionBundle.conflicts.map(c => (
                  <div key={c.conflictId}>
                    <strong style={{ color: 'var(--color-warning)' }}>Conflict Resolved ({c.titleSummary}):</strong>{' '}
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
                  {t === 'all' ? 'All Types' : TYPE_LABELS[t]}
                </button>
              ))}
              <span aria-hidden="true" style={{ color: 'var(--border-default)', fontSize: '12px', alignSelf: 'center' }}>|</span>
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
                  {st === 'all' ? 'All Status' : RECOMMENDATION_STATUS_CONFIG[st].label}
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
                  fontSize: '12px',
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
                    <div style={{ padding: '14px', fontSize: '12px', color: 'var(--text-tertiary)', border: '1px dashed var(--border-default)', borderRadius: '6px' }}>
                      No eligible decision priorities yet — check the Data Collection tab for missing evidence steps.
                    </div>
                  ) : (
                    decisionBundle.prioritizedDecisions.map(dec => (
                      <div key={dec.opportunity.id} style={{ padding: '10px 12px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)', fontSize: '12px' }}>
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '4px' }}>
                          <span className="badge badge-blue">Cat {dec.metadata.categoryCode} · {dec.metadata.priorityTier.toUpperCase()} ({dec.metadata.priorityBreakdown.totalScore}/100)</span>
                          <span className="badge badge-white">{labelForCode(dec.metadata.eligibilityStatus)}</span>
                          <span className="badge badge-green">{dec.metadata.goalRelevance.replace(/_/g, ' ')}</span>
                        </div>
                        <div style={{ fontWeight: 700, color: 'var(--text-primary)', marginBottom: '2px' }}>{dec.opportunity.title}</div>
                        <div style={{ color: 'var(--text-secondary)', marginBottom: '4px' }}>{humanizeCodes(dec.opportunity.suggestedAction)}</div>
                        <div style={{ fontSize: '11px', color: 'var(--text-tertiary)' }}>
                          Monitor: {labelForCode(dec.metadata.monitoringPlan.processMetrics[0]) || '—'} → {labelForCode(dec.metadata.monitoringPlan.outcomeMetrics[0]) || '—'} (Review by {dec.metadata.monitoringPlan.targetReviewDate})
                        </div>
                      </div>
                    ))
                  ))}
                {recViewMode === 'data_gaps' &&
                  (decisionBundle.dataCollectionDecisions.length === 0 ? (
                    <div style={{ padding: '14px', fontSize: '12px', color: 'var(--text-tertiary)', border: '1px dashed var(--border-default)', borderRadius: '6px' }}>
                      No major data collection gaps flagged across active training, sleep, or match context logs.
                    </div>
                  ) : (
                    decisionBundle.dataCollectionDecisions.map(dec => (
                      <div key={dec.opportunity.id} style={{ padding: '10px 12px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)', fontSize: '12px' }}>
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '4px' }}>
                          <span className="badge badge-yellow">Category {dec.metadata.categoryCode} · {labelForCode(dec.metadata.eligibilityStatus)}</span>
                        </div>
                        <div style={{ fontWeight: 700, color: 'var(--text-primary)', marginBottom: '2px' }}>{dec.opportunity.title}</div>
                        <div style={{ color: 'var(--text-secondary)' }}>{humanizeCodes(dec.opportunity.observation)}</div>
                        <div style={{ fontSize: '11px', color: 'var(--text-tertiary)', marginTop: '4px' }}>
                          Next step: {humanizeCodes(dec.opportunity.suggestedAction)}
                        </div>
                      </div>
                    ))
                  ))}
                {recViewMode === 'suppressed' && (
                  <>
                    {decisionBundle.suppressedOrExperimentalDecisions.map(dec => (
                      <div key={dec.opportunity.id} style={{ padding: '10px 12px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)', fontSize: '12px' }}>
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '4px' }}>
                          <span className="badge badge-gray">{labelForCode(dec.metadata.eligibilityStatus)}</span>
                        </div>
                        <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{dec.opportunity.title}</div>
                        <div style={{ color: 'var(--text-secondary)', fontSize: '11px' }}>
                          {dec.metadata.eligibilityReasons.join(' ')}
                        </div>
                      </div>
                    ))}
                    {decisionBundle.freshnessAudits
                      .filter(f => f.validityStatus !== 'current')
                      .map(audit => (
                        <div key={audit.recommendationId} style={{ padding: '10px 12px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)', fontSize: '12px' }}>
                          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '4px' }}>
                            <span className="badge badge-yellow">Validity: {audit.validityStatus}</span>
                          </div>
                          <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{audit.headline}</div>
                          <div style={{ color: 'var(--text-secondary)', fontSize: '11px' }}>{audit.reasons.join(' ')}</div>
                        </div>
                      ))}
                    {decisionBundle.context.blockedExperimentalModels.map(m => (
                      <div key={m.targetId} style={{ padding: '10px 12px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)', fontSize: '12px' }}>
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '4px' }}>
                          <span className="badge badge-gray">ML Guard: {labelForCode(m.eligibilityStatus)}</span>
                        </div>
                        <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{m.targetId}</div>
                        <div style={{ color: 'var(--text-secondary)', fontSize: '11px' }}>{humanizeCodes(m.reason)}</div>
                      </div>
                    ))}
                  </>
                )}
              </div>
            ) : (
            <>
            {/* Compact Selectable Recommendations Queue */}
            {visibleRecs.length === 0 ? (
              <div style={{ padding: '16px', border: '1px dashed var(--border-default)', borderRadius: '6px', fontSize: '12px', color: 'var(--text-tertiary)' }}>
                No recommendations match this filter. ELEVN suppresses recommendations whenever evidence is insufficient.
              </div>
            ) : (
              <div role="list" aria-label="Recommendations queue" style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '280px', overflowY: 'auto' }}>
                {visibleRecs.map(rec => {
                  const isOpen = openRec?.id === rec.id;
                  const statusCfg = RECOMMENDATION_STATUS_CONFIG[rec.status];
                  const confBadge = CONFIDENCE_BADGE_MAP[rec.confidence] ?? 'badge-gray';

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
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '6px', flexWrap: 'wrap' }}>
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                          <span className="badge badge-white">{TYPE_LABELS[rec.recommendationType]}</span>
                          <span className={`badge ${statusCfg.badgeClass}`}>{statusCfg.label}</span>
                          <span className={`badge ${confBadge}`}>Confidence: {rec.confidence}</span>
                        </div>
                        <span style={{ fontSize: '11px', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)' }}>
                          {rec.creationDate}
                        </span>
                      </div>
                      <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--text-primary)', marginBottom: '3px' }}>
                        {rec.title}
                      </div>
                      <div style={{ fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.4 }}>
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
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', flexWrap: 'wrap', marginBottom: '12px' }}>
                <div>
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '6px' }}>
                    <span className="badge badge-white">{TYPE_LABELS[openRec.recommendationType]}</span>
                    <span className={`badge ${RECOMMENDATION_STATUS_CONFIG[openRec.status].badgeClass}`}>
                      {RECOMMENDATION_STATUS_CONFIG[openRec.status].label}
                    </span>
                    <span className={`badge ${CONFIDENCE_BADGE_MAP[openRec.confidence] ?? 'badge-gray'}`}>
                      Confidence: {openRec.confidence}
                      {openRec.confidenceScore != null ? ` (${Math.round(openRec.confidenceScore)}%)` : ''}
                    </span>
                    {openRec.decisionSupport && (
                      <>
                        <span className="badge badge-blue">
                          Cat {openRec.decisionSupport.categoryCode} · {openRec.decisionSupport.priorityTier.toUpperCase()} ({openRec.decisionSupport.priorityBreakdown.totalScore}/100)
                        </span>
                        <span className="badge badge-white">
                          {labelForCode(openRec.decisionSupport.eligibilityStatus)}
                        </span>
                        {openRec.decisionSupport.validityStatus !== 'current' && (
                          <span className="badge badge-yellow">
                            Validity: {openRec.decisionSupport.validityStatus}
                          </span>
                        )}
                      </>
                    )}
                  </div>
                  <h2 style={{ fontSize: '17px', fontWeight: 800, color: 'var(--text-primary)' }}>
                    {openRec.title}
                  </h2>
                </div>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                  {openRec.matchId && (
                    <Link
                      href={withReturnTo(`/matches/${openRec.matchId}`, currentWorkspaceHref)}
                      className="btn btn-secondary btn-sm"
                    >
                      View Match →
                    </Link>
                  )}
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={chatLoading}
                    onClick={() => handleAskAboutOpenRec(openRec)}
                  >
                    Ask ELEVN About This
                  </button>
                </div>
              </div>

              <div className="evidence-section">
                <div style={{ fontSize: '12px', color: 'var(--text-primary)', lineHeight: 1.55, marginBottom: '8px' }}>
                  <strong style={{ color: 'var(--text-tertiary)', fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.08em', marginRight: '6px' }}>
                    Observation:
                  </strong>
                  {humanizeCodes(openRec.observation)}
                </div>
                <div style={{ fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.55 }}>
                  <strong style={{ color: 'var(--text-tertiary)', fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.08em', marginRight: '6px' }}>
                    Reasoning:
                  </strong>
                  {openRec.reasoning}
                </div>
              </div>

              <div className="evidence-section">
                <div className="evidence-section-title">Supporting Evidence</div>
                <ul style={{ paddingLeft: '16px', margin: 0, fontSize: '12px', color: 'var(--text-secondary)', display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  {openRec.supportingEvidence.map((pt, i) => (
                    <li key={i}>{humanizeCodes(pt)}</li>
                  ))}
                </ul>
              </div>

              <div className="evidence-section">
                <div className="evidence-section-title">Action & Tracking Metadata</div>
                <div style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '10px', lineHeight: 1.5 }}>
                  {humanizeCodes(openRec.suggestedAction)}
                </div>
                <div className="grid-3" style={{ gap: '10px', fontSize: '11px' }}>
                  <div>
                    <div style={{ fontSize: '9px', fontWeight: 800, textTransform: 'uppercase', color: 'var(--text-tertiary)' }}>
                      Monitoring Metric
                    </div>
                    <div style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)', marginTop: '2px' }}>
                      {labelForCode(openRec.monitoringMetric) || '—'}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '9px', fontWeight: 800, textTransform: 'uppercase', color: 'var(--text-tertiary)' }}>
                      Relevant Goal
                    </div>
                    <div style={{ color: 'var(--text-secondary)', marginTop: '2px' }}>
                      {openRec.relevantGoal
                        ? `${openRec.relevantGoal.title}${openRec.relevantGoal.targetValue != null ? ` (${openRec.relevantGoal.targetValue})` : ''}`
                        : 'No matching active goal'}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '9px', fontWeight: 800, textTransform: 'uppercase', color: 'var(--text-tertiary)' }}>
                      Creation Date
                    </div>
                    <div style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)', marginTop: '2px' }}>
                      {openRec.creationDate}
                    </div>
                  </div>
                </div>
              </div>

              {openRec.decisionSupport && (
                <>
                  {/* Alternatives & Trade-Offs */}
                  {openRec.decisionSupport.alternativeActions.length > 0 && (
                    <div className="evidence-section">
                      <div className="evidence-section-title">Alternative Approaches &amp; Trade-Offs</div>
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
                                fontSize: '12px',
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
                                <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                                  {opt.label}{' '}
                                  <span style={{ fontSize: '10px', color: 'var(--text-tertiary)', fontWeight: 500 }}>
                                    ({opt.constraintFit.replace(/_/g, ' ')})
                                  </span>
                                </div>
                                <div style={{ color: 'var(--text-secondary)', marginTop: '2px' }}>{opt.actionText}</div>
                                <div style={{ fontSize: '11px', color: 'var(--text-tertiary)', marginTop: '2px' }}>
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
                    <div className="grid-2" style={{ gap: '10px', fontSize: '11px' }}>
                      <div>
                        <div style={{ fontWeight: 700, color: 'var(--text-primary)', marginBottom: '2px' }}>Process Metrics</div>
                        <ul style={{ paddingLeft: '14px', margin: 0, color: 'var(--text-secondary)' }}>
                          {openRec.decisionSupport.monitoringPlan.processMetrics.map((m, idx) => (
                            <li key={idx}>{m}</li>
                          ))}
                        </ul>
                      </div>
                      <div>
                        <div style={{ fontWeight: 700, color: 'var(--text-primary)', marginBottom: '2px' }}>Outcome Metrics (Review {openRec.decisionSupport.monitoringPlan.targetReviewDate})</div>
                        <ul style={{ paddingLeft: '14px', margin: 0, color: 'var(--text-secondary)' }}>
                          {openRec.decisionSupport.monitoringPlan.outcomeMetrics.map((m, idx) => (
                            <li key={idx}>{m}</li>
                          ))}
                        </ul>
                      </div>
                    </div>
                    <div style={{ fontSize: '11px', color: 'var(--text-tertiary)', marginTop: '6px' }}>
                      Role &amp; Goal Fit: {openRec.decisionSupport.roleFitNote} · Goal alignment:{' '}
                      {openRec.decisionSupport.goalRelevance.replace(/_/g, ' ')}
                    </div>
                    {openRec.decisionSupport.limitations.length > 0 && (
                      <div style={{ fontSize: '11px', color: 'var(--text-tertiary)', marginTop: '4px' }}>
                        <strong>Limitations:</strong> {openRec.decisionSupport.limitations.join(' ')}
                      </div>
                    )}
                  </div>
                </>
              )}

              {(openRec.userFeedbackNote || openRec.outcomeNote) && (
                <div className="evidence-section" style={{ fontSize: '12px' }}>
                  {openRec.userFeedbackNote && (
                    <div style={{ color: 'var(--text-primary)', marginBottom: '4px' }}>
                      <strong>Recorded Feedback:</strong> {openRec.userFeedbackNote}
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
                    style={{ fontSize: '12px', padding: '7px 10px', flex: '1 1 210px' }}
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
                    style={{ fontSize: '12px', padding: '7px 10px', flex: '0 0 150px' }}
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
                  style={{ fontSize: '12px', padding: '7px 10px' }}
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
              Relevant Performance Insights ({initialInsights.length})
            </h2>
            {initialInsights.length === 0 ? (
              <div style={{ fontSize: '12px', color: 'var(--text-tertiary)' }}>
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
                          <span style={{ fontSize: '11px', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)' }}>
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
                      <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--text-primary)', marginBottom: '4px' }}>
                        {ins.title}
                      </div>
                      {ins.explanation && (
                        <div style={{ fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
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
                Athlete Development Goals ({initialGoals.length})
              </h2>
              <Link href="/goals" className="btn btn-ghost btn-sm" style={{ fontSize: '11px' }}>
                Manage Goals
              </Link>
            </div>
            {initialGoals.length === 0 ? (
              <div style={{ fontSize: '12px', color: 'var(--text-tertiary)' }}>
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
                        <span style={{ fontSize: '11px', fontFamily: 'var(--font-mono)', color: 'var(--text-tertiary)' }}>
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
                        Discuss Goal
                      </button>
                    </div>
                    <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--text-primary)', marginBottom: '4px' }}>
                      {goal.title}
                    </div>
                    <div style={{ fontSize: '11px', fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)', marginBottom: '4px' }}>
                      Baseline: {goal.baselineValue ?? '—'} → Current: {goal.currentValue ?? '—'} / Target: {goal.targetValue ?? '—'} {labelForUnit(goal.unit)}
                      {' · '}n={goal.verifiedSampleCount} · {goal.trainingCompleted.sessionsCount} sessions
                      {goal.consistency.weeklyConsistencyPct != null ? ` · ${goal.consistency.weeklyConsistencyPct}% weekly` : ''}
                    </div>
                    <div style={{ fontSize: '11px', color: 'var(--text-tertiary)', lineHeight: 1.45 }}>
                      {goal.suggestedAdjustment}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* RIGHT COLUMN: Context-Aware Conversation + Live Retrieved Evidence */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', minWidth: 0, maxWidth: '100%' }}>
          <section className="card-glass" style={{ display: 'flex', flexDirection: 'column', gap: '16px', minWidth: 0 }}>
            {/* Conversation Header & Saved Session Switcher */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <div style={{ minWidth: 0, flex: '1 1 200px' }}>
                <h2 className="card-title">Ask ELEVN · Evidence-Grounded Analysis</h2>
                <div style={{ fontSize: '11px', color: 'var(--text-tertiary)', marginTop: '2px' }}>
                  Every question queries live SQLite metrics & comparisons before explanation.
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
                  style={{ fontSize: '10px', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}
                >
                  Saved History:
                </label>
                <select
                  id="iw-saved-session-select"
                  className="form-input"
                  value={activeSessionId || ''}
                  disabled={loadingSession || chatLoading}
                  onChange={e => handleSelectSavedSession(e.target.value)}
                  style={{ fontSize: '12px', padding: '6px 8px', flex: '1 1 200px', minWidth: 0, maxWidth: '100%' }}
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
                  fontSize: '12px',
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
                <div style={{ fontSize: '12px', color: 'var(--text-tertiary)', lineHeight: 1.6 }}>
                  Select a suggested prompt below, click <strong>Ask ELEVN About This</strong> on any opened recommendation, or ask for a comparison, relationship, or historical evidence breakdown.
                </div>
              )}

              {messages.map((msg, idx) => (
                <div key={msg.id || idx} style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span
                      style={{
                        fontSize: '10px',
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        letterSpacing: '0.08em',
                        color: msg.role === 'user' ? 'var(--text-primary)' : 'var(--text-tertiary)',
                      }}
                    >
                      {msg.role === 'user' ? context.athlete.name || 'Athlete' : 'ELEVN'}
                    </span>
                    {msg.role === 'assistant' && msg.source && (
                      <span className="badge badge-gray" style={{ fontSize: '9px' }}>
                        {msg.source === 'groq' ? 'Groq · Grounded in DB' : 'Deterministic DB Analysis'}
                      </span>
                    )}
                  </div>
                  <div
                    style={{
                      fontSize: '13px',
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
                        View Supporting Evidence ({msg.evidenceBundle.keyMetrics.length} metrics · {msg.evidenceBundle.comparisons.length} comparisons)
                      </button>
                    </div>
                  )}
                </div>
              ))}

              {chatLoading && (
                <div role="status" aria-live="polite" style={{ fontSize: '12px', color: 'var(--text-tertiary)', fontStyle: 'italic' }}>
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
                  fontSize: '12px',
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
                    Retry Question
                  </button>
                )}
              </div>
            )}

            {/* Example Questions Chips */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
              {EXAMPLE_QUESTIONS.map(q => (
                <button
                  key={q}
                  type="button"
                  disabled={chatLoading}
                  onClick={() => handleSendQuestion(q)}
                  className="btn btn-secondary btn-sm"
                  style={{ textTransform: 'none', fontWeight: 500, letterSpacing: '0', whiteSpace: 'normal', textAlign: 'left', height: 'auto' }}
                >
                  {q}
                </button>
              ))}
            </div>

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
                  <div className="evidence-section-title">Validated Metrics & Baselines</div>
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
                      <div key={idx} style={{ fontSize: '12px', padding: '8px 10px', background: 'var(--surface-overlay)', borderRadius: '4px' }}>
                        <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                          {humanizeCodes(c.label)} <span style={{ color: 'var(--text-tertiary)', fontWeight: 500 }}>[{humanizeCodes(c.context)}]</span>
                        </div>
                        <div style={{ fontFamily: 'var(--font-mono)', fontSize: '11px', color: 'var(--text-secondary)', marginTop: '2px' }}>
                          {humanizeCodes(c.metrics)}
                        </div>
                        <div style={{ fontSize: '11px', color: 'var(--text-tertiary)', marginTop: '2px' }}>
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
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '11px', color: 'var(--text-secondary)' }}>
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
                  <div className="evidence-section-title">Development Goals & Progress Evidence</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {activeEvidence.goalEvaluations.map(g => (
                      <div key={g.id} style={{ fontSize: '12px', padding: '8px 10px', background: 'var(--surface-overlay)', borderRadius: '4px' }}>
                        <div style={{ fontWeight: 700, color: 'var(--text-primary)', display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                          <span>
                            {g.title} <span style={{ color: 'var(--text-tertiary)', fontWeight: 500 }}>[{g.categoryLabel}]</span>
                          </span>
                          <span style={{ fontFamily: 'var(--font-mono)', fontSize: '11px', color: 'var(--text-secondary)' }}>
                            {g.progressStatus.replace('_', ' ')}
                            {g.measurableBasis && g.progressPercent != null ? ` · ${g.progressPercent}%` : ' · No measurable %'}
                          </span>
                        </div>
                        <div style={{ fontFamily: 'var(--font-mono)', fontSize: '11px', color: 'var(--text-secondary)', marginTop: '2px' }}>
                          Baseline: {g.baselineValue ?? '—'} · Current: {g.currentValue ?? '—'} · Target: {g.targetValue ?? '—'} {labelForUnit(g.unit)} · n={g.verifiedSampleCount} · {g.trainingCompleted.sessionsCount} training sessions
                        </div>
                        <div style={{ fontSize: '11px', color: 'var(--text-tertiary)', marginTop: '2px' }}>
                          Adjustment: {humanizeCodes(g.suggestedAdjustment)}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <div className="evidence-section-title">Analytical Boundaries & Limitations</div>
                <ul style={{ paddingLeft: '16px', margin: 0, fontSize: '11px', color: 'var(--text-tertiary)', display: 'flex', flexDirection: 'column', gap: '4px' }}>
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
