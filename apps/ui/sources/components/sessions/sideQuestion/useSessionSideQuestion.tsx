import * as React from 'react';
import { Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { HAPPIER_COMPOSER_STATUS_BADGE_METRICS } from '@happier-dev/plugin-ui/presentation';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';

import type { AgentInputStatusBadge } from '@/components/sessions/agentInput/agentInputContracts';
import type { SessionComposerActionExecutor } from '@/sync/domains/input/slashCommands/executeSessionComposerResolution';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import type { WorkStatusPresentation } from '@/components/work/status/resolveWorkStatusTone';
import { WorkStatusRowMark } from '@/components/work/status/WorkStatusRowMark';
import { useExecutionRunHeaders } from '@/hooks/session/useExecutionRunHeaders';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import type { ExecutionRunHeaderReference } from '@/sync/runtime/executionRuns/executionRunHeaderReads';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useStorage } from '@/sync/domains/state/storage';
import { hasSessionSideQuestionPromotion } from '@/sync/domains/session/subagents/sideQuestions/deriveLastSessionSideQuestion';
import {
  addSessionSideQuestionToMessage,
  promoteSessionSideQuestion,
  readPrivateSideQuestionAnswer,
  retrySideQuestion,
  startSessionSideQuestion,
  stopAndDismissSessionSideQuestion,
  stopSessionSideQuestion,
} from '@/sync/domains/session/subagents/sideQuestions/sessionSideQuestionActions';
import {
  collapseSessionSideQuestion,
  dismissSessionSideQuestion,
  markSessionSideQuestionUnread,
  openSessionSideQuestion,
  readSessionSideQuestionState,
  setSessionSideQuestionRefusalPresentation,
  useSessionSideQuestionState,
  type SessionSideQuestionPresentation as StoredPresentation,
  type SessionSideQuestionRefusal,
  type SessionSideQuestionRunRef,
  type SessionSideQuestionTarget,
} from '@/sync/domains/session/subagents/sideQuestions/sessionSideQuestionUiState';
import {
  resolveSideQuestionStatus,
  type SideQuestionChipMark as SideQuestionChipMarkKind,
  type SideQuestionStatus,
} from '@/sync/domains/session/subagents/sideQuestions/sideQuestionStatus';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { t } from '@/text';

/** The chip's key in the composer's status row; the strip opens its surface by this key. */
export const SIDE_QUESTION_STATUS_BADGE_KEY = 'session-side-question';

const NO_REFERENCES: readonly ExecutionRunHeaderReference[] = Object.freeze([]);

/**
 * How the open surface leaves for its chip (lab btw-1129 Motion §4). The open surface registers one while it is
 * mounted; every collapse (chip toggle, outside press, Esc) passes through it, and it calls `commit` once its
 * departure has played (or at once when there is nothing to play).
 */
export type SideQuestionCollapseMotion = Readonly<{ collapse: (commit: () => void) => void }>;

export type SideQuestionPrivateAnswer = Readonly<{ runId: string; text?: string; failure?: string }>;

type SideQuestionPresentationBase = Readonly<{
  open: boolean;
  /** Where this opening came from: `chip` when a collapsed question reopened, `field` when it was just asked. */
  openOrigin: 'field' | 'chip';
  setOpen: (open: boolean) => void;
  /** Settles once the dismissal took or its refusal is on the surface (a refused stop keeps the chip). */
  dismiss: () => Promise<void>;
  registerCollapseMotion: (motion: SideQuestionCollapseMotion) => () => void;
}>;

type SideQuestionPresentation = SideQuestionPresentationBase & Readonly<{ status: SideQuestionStatus }>;

export type SessionSideQuestionRun = SideQuestionPresentation & Readonly<{
  kind: 'run';
  run: SessionSideQuestionRunRef;
  /** The Run's last known public state: who answered, on which model. */
  runState: ExecutionRunPublicState | null;
  /** A Stop (or Stop and dismiss) that did not take: the owner's typed sentence, until the next attempt. */
  controlFailure: string | null;
  /** The answer of a question outside its Session, once read (`run.machineId`); its transcript never holds one. */
  privateAnswer: SideQuestionPrivateAnswer | null;
  stop: () => void;
  /** Asks the same question again (a stopped, failed or unreachable Run); the question is kept. */
  askAgain: () => Promise<void>;
  retryRead?: () => void;
  /** Appends the answer, or only `selectedText` when text in the answer was selected, then collapses to the chip. */
  addToMessage: (answer: string, selectedText?: string) => void;
  /** Resolves to a typed failure sentence, or null once the Run became a side chat. */
  promote: (openDetails: (runId: string) => void) => Promise<string | null>;
}>;

export type SessionSideQuestionAdmissionRefusal = SideQuestionPresentation & Readonly<{
  kind: 'refused';
  refusal: SessionSideQuestionRefusal;
  retry: () => Promise<void>;
}>;

/** Bare `/btw` with nothing to reopen: the surface asks for the question itself (the main draft is untouched). */
export type SessionSideQuestionAsk = SideQuestionPresentationBase & Readonly<{
  kind: 'ask';
  noteEdit?: () => void;
  ask: (question: string) => Promise<void>;
}>;

export type SessionSideQuestion = SessionSideQuestionRun | SessionSideQuestionAdmissionRefusal | SessionSideQuestionAsk;

/** What one presentation is about: a collapse that finishes after it was replaced must not touch the newer one. */
function presentationIdentity(state: StoredPresentation): SessionSideQuestionRefusal | string | null {
  return state.refusal ?? state.run?.runId ?? null;
}

type ControlFailure = Readonly<{ runId: string; message: string }>;

function readControlFailure(result: ActionExecuteResult | null): string | null {
  if (result?.ok) return null;
  return result ? resolveActionExecutionErrorMessage(result, t('sideQuestion.stopFailed')) : t('sideQuestion.stopFailed');
}

/**
 * One Session's side question on this device, read for its chip and surface. Presentation (open,
 * collapsed, dismissed, unread) is the side-question owner's device state; the Run's lifecycle is its
 * lean header (shared acquisition, pushed by the Run activity bus, no timer). With no side question
 * nothing is read or subscribed beyond the one device key.
 */
export function useSessionSideQuestion(
  params: Readonly<{
    sessionId: string;
    accountLifetime: ServerAccountScopeLifetime | null;
    actionExecutor: SessionComposerActionExecutor;
    machineOffline?: boolean;
    editedAsk?: { current: StoredPresentation | null };
  }>,
): SessionSideQuestion | null {
  const { sessionId, accountLifetime, actionExecutor, editedAsk } = params;
  const scope = accountLifetime?.isCurrent() ? accountLifetime.scope : null;
  const state = useSessionSideQuestionState(sessionId, scope);
  const refusal = state.presentation === 'dismissed' ? undefined : state.refusal;
  const savedRun = state.presentation === 'dismissed' ? null : state.run;
  const promoted = useStorage(
    snapshot => savedRun !== null && hasSessionSideQuestionPromotion(snapshot.sessionMessages[sessionId], savedRun),
    { sessionMessages: savedRun ? [sessionId] : [] },
  );
  // Keep a local promotion's target available until its action can open Details.
  const run = promoted || refusal ? null : savedRun;
  const asking = !refusal && !savedRun && state.presentation === 'open';
  const runId = run?.runId ?? null;
  const trackedRunId = promoted ? null : savedRun?.runId ?? null;
  const runMachineId = savedRun?.machineId;
  const source = React.useMemo<ExecutionRunHeaderReference['source'] | null>(
    () => !trackedRunId ? null : runMachineId
      ? { kind: 'execution_run', machineId: runMachineId, runId: trackedRunId }
      : { kind: 'execution_run', sessionId, runId: trackedRunId },
    [trackedRunId, runMachineId, sessionId],
  );
  const references = React.useMemo<readonly ExecutionRunHeaderReference[]>(
    () => source ? [{ source, demanded: true, refreshKey: source.runId }] : NO_REFERENCES,
    [source],
  );
  const headers = useExecutionRunHeaders(
    trackedRunId ? accountLifetime : null,
    references,
  );
  const read =
    source && headers.owner
      ? headers.owner.read(source)
      : null;
  const readRun = read?.run;
  const refusalMachineOffline = !!refusal && (params.machineOffline ?? false);
  const status = React.useMemo(
    () =>
      resolveSideQuestionStatus(
        { unread: state.unread, refusal },
        read,
        refusalMachineOffline,
      ),
    [read, refusal, state.unread, refusalMachineOffline],
  );
  const [controlFailure, setControlFailure] = React.useState<ControlFailure | null>(null);

  const latest = React.useRef({ state, status, scope, readRun });
  latest.current = { state, status, scope, readRun };
  const isRunRunning = React.useCallback((id: string) => latest.current.readRun?.runId === id
    && latest.current.readRun.status === 'running', []);
  const target = React.useCallback(() => {
    const current = latest.current.scope;
    return current ? { scope: current, sessionId } : null;
  }, [sessionId]);
  const noteEdit = React.useCallback(() => {
    const current = target();
    if (current && editedAsk) editedAsk.current = readSessionSideQuestionState(current);
  }, [editedAsk, target]);

  // A new answer that lands while the chip is collapsed stays marked until it is opened.
  const phase = status.phase;
  const observedRun = readRun?.runId === runId;
  const previousObservation = React.useRef<{ source: typeof source; scope: typeof scope; phase: typeof phase } | null>(null);
  React.useEffect(() => {
    const previous = previousObservation.current;
    const settledNow = observedRun && previous !== null && previous.source === source
      && areServerAccountScopesEqual(previous.scope, scope)
      && previous.phase === 'running' && phase === 'answered';
    previousObservation.current = observedRun ? { source, scope, phase } : null;
    const current = target();
    if (
      settledNow &&
      current &&
      runId &&
      latest.current.state.presentation === 'collapsed'
    ) {
      markSessionSideQuestionUnread(current, runId);
    }
  }, [observedRun, phase, runId, scope, source, target]);

  // A reopen (collapsed → open, same question) rises from the chip; a question just asked rises from the field.
  const questionKey = refusal ? `refusal:${refusal.question}` : (run?.runId ?? null);
  const lastPresentation = React.useRef({ key: questionKey, presentation: state.presentation });
  const openOrigin = React.useRef<'field' | 'chip'>('field');
  if (lastPresentation.current.key !== questionKey || lastPresentation.current.presentation !== state.presentation) {
    if (state.presentation === 'open') {
      openOrigin.current = lastPresentation.current.key === questionKey && lastPresentation.current.presentation === 'collapsed'
        ? 'chip' : 'field';
    }
    lastPresentation.current = { key: questionKey, presentation: state.presentation };
  }

  const collapseMotion = React.useRef<SideQuestionCollapseMotion | null>(null);
  const registerCollapseMotion = React.useCallback((motion: SideQuestionCollapseMotion) => {
    collapseMotion.current = motion;
    return () => {
      if (collapseMotion.current === motion) collapseMotion.current = null;
    };
  }, []);

  const commitOpen = React.useCallback(
    (open: boolean) => {
      const current = target();
      if (!current || setSessionSideQuestionRefusalPresentation(current, open ? 'open' : 'collapsed')) return;
      const currentRun = readSessionSideQuestionState(current).run;
      // The empty question field has no chip to collapse into: leaving it ends it.
      if (!currentRun) {
        if (!open) dismissSessionSideQuestion(current, null);
        return;
      }
      if (open) openSessionSideQuestion(current, currentRun);
      else collapseSessionSideQuestion(current, currentRun.runId);
    },
    [target],
  );
  const setOpen = React.useCallback(
    (open: boolean) => {
      const motion = collapseMotion.current;
      const current = target();
      const identity = current ? presentationIdentity(readSessionSideQuestionState(current)) : null;
      if (open || !motion || identity === null || latest.current.state.presentation !== 'open') {
        commitOpen(open);
        return;
      }
      // The departure plays for this presentation only: a question that replaced it meanwhile stays open.
      motion.collapse(() => {
        const now = target();
        if (now && presentationIdentity(readSessionSideQuestionState(now)) === identity) commitOpen(false);
      });
    },
    [commitOpen, target],
  );

  const dismiss = React.useCallback(async () => {
    const current = target();
    if (!current || !accountLifetime?.isCurrent()
      || setSessionSideQuestionRefusalPresentation(current, 'dismissed')) return;
    const currentRun = readSessionSideQuestionState(current).run;
    if (!currentRun) {
      dismissSessionSideQuestion(current, null);
      return;
    }
    setControlFailure(null);
    let result: ActionExecuteResult | null = null;
    try {
      result = await stopAndDismissSessionSideQuestion(
        current,
        currentRun,
        latest.current.status.dismissStops,
        actionExecutor,
        () => accountLifetime.isCurrent(),
      );
    } catch {
      result = null;
    }
    const message = readControlFailure(result);
    if (!message || !accountLifetime.isCurrent()
      || readSessionSideQuestionState(current).run?.runId !== currentRun.runId) return;
    // The chip stays; the surface opens on the refusal so its cause is read beside its fix (Stop and dismiss again).
    setControlFailure({ runId: currentRun.runId, message });
    openSessionSideQuestion(current, currentRun);
  }, [accountLifetime, actionExecutor, target]);

  const reportPreviousStopFailure = React.useCallback(async (current: SessionSideQuestionTarget, stopPrevious: Promise<ActionExecuteResult> | null) => {
    if (!stopPrevious) return;
    const replacementId = readSessionSideQuestionState(current).run?.runId;
    const result = await stopPrevious.catch(() => null);
    const message = readControlFailure(result);
    if (message && replacementId && accountLifetime?.isCurrent()) setControlFailure({ runId: replacementId, message });
  }, [accountLifetime]);

  const retry = React.useCallback(async () => {
    const current = target();
    if (!current || !accountLifetime) return;
    const outcome = await retrySideQuestion(current, actionExecutor, {
      isCurrent: () => accountLifetime.isCurrent(),
      isRunRunning,
    });
    if (outcome?.kind === 'started') await reportPreviousStopFailure(current, outcome.stopPrevious);
  }, [accountLifetime, actionExecutor, isRunRunning, reportPreviousStopFailure, target]);

  const ask = React.useCallback(async (question: string) => {
    const current = target();
    if (!current || !accountLifetime || !question.trim()) return;
    const outcome = await startSessionSideQuestion(current, question.trim(), actionExecutor, {
      isCurrent: () => accountLifetime.isCurrent(),
      isRunRunning,
    });
    if (outcome.kind === 'started') await reportPreviousStopFailure(current, outcome.stopPrevious);
  }, [accountLifetime, actionExecutor, isRunRunning, reportPreviousStopFailure, target]);

  const askAgain = React.useCallback(async () => {
    const current = target();
    const currentRun = latest.current.state.run;
    if (!current || !currentRun || !accountLifetime) return;
    const outcome = await startSessionSideQuestion(current, currentRun.question, actionExecutor, {
      isCurrent: () => accountLifetime.isCurrent(),
      isRunRunning,
    });
    if (outcome.kind === 'started') await reportPreviousStopFailure(current, outcome.stopPrevious);
  }, [accountLifetime, actionExecutor, isRunRunning, reportPreviousStopFailure, target]);

  const stop = React.useCallback(() => {
    const currentRun = latest.current.state.run;
    const current = target();
    if (!currentRun || !current) return;
    setControlFailure(null);
    fireAndForget(
      (async () => {
        let result: ActionExecuteResult | null = null;
        try {
          result = await stopSessionSideQuestion(current, currentRun, actionExecutor);
        } catch {
          result = null;
        }
        const message = readControlFailure(result);
        if (message) setControlFailure({ runId: currentRun.runId, message });
      })(),
      { tag: 'sideQuestion.stop' },
    );
  }, [actionExecutor, target]);

  // A question outside its Session keeps its answer in the Run: read it when the finished question is open.
  const [privateAnswer, setPrivateAnswer] = React.useState<SideQuestionPrivateAnswer | null>(null);
  const readsPrivateAnswer = Boolean(run?.machineId) && phase === 'answered' && state.presentation === 'open';
  const hasPrivateAnswer = privateAnswer?.runId === runId && privateAnswer?.text !== undefined;
  React.useEffect(() => {
    const current = target();
    if (!readsPrivateAnswer || hasPrivateAnswer || !current || !runId || !runMachineId) return;
    let active = true;
    void readPrivateSideQuestionAnswer(current, { runId, machineId: runMachineId }, actionExecutor)
      .catch((): ActionExecuteFailure => ({ ok: false, errorCode: 'action_failed', error: 'action_failed' }))
      .then(result => {
        if (active) setPrivateAnswer(result.ok ? { runId, text: result.text }
          : { runId, failure: resolveActionExecutionErrorMessage(result, t('sideQuestion.failed')) });
      });
    return () => { active = false; };
  }, [actionExecutor, hasPrivateAnswer, readsPrivateAnswer, runId, runMachineId, target]);

  const addToMessage = React.useCallback(
    (answer: string, selectedText?: string) => {
      const current = target();
      const currentRun = latest.current.state.run;
      if (!current || !currentRun) return;
      fireAndForget(
        addSessionSideQuestionToMessage(current, currentRun.runId, answer, selectedText),
        { tag: 'sideQuestion.addToMessage' },
      );
    },
    [target],
  );

  const promote = React.useCallback(
    async (openDetails: (runId: string) => void): Promise<string | null> => {
      const current = target();
      const currentRun = latest.current.state.run;
      if (!current || !currentRun || !accountLifetime?.isCurrent()) return t('sideQuestion.promoteFailed');
      const result = await promoteSessionSideQuestion(
        current,
        currentRun.runId,
        actionExecutor,
        openDetails,
        () => accountLifetime.isCurrent(),
      );
      return result.ok
        ? null
        : resolveActionExecutionErrorMessage(
            result,
            t('sideQuestion.promoteFailed'),
          );
    },
    [accountLifetime, actionExecutor, target],
  );

  const runState = readRun ?? null;
  const retryRead = status.readFailure !== undefined ? headers.owner?.retryFailed : undefined;
  const open = state.presentation === 'open';
  const runControlFailure = controlFailure && controlFailure.runId === runId ? controlFailure.message : null;
  const runPrivateAnswer = privateAnswer && privateAnswer.runId === runId ? privateAnswer : null;
  return React.useMemo<SessionSideQuestion | null>(
    () =>
      refusal
        ? { kind: 'refused', refusal, status, open, openOrigin: openOrigin.current, setOpen, dismiss, registerCollapseMotion, retry }
        : run
        ? {
            kind: 'run',
            run,
            status,
            runState,
            controlFailure: runControlFailure,
            privateAnswer: runPrivateAnswer,
            open,
            openOrigin: openOrigin.current,
            setOpen,
            stop,
            askAgain,
            retryRead,
            dismiss,
            registerCollapseMotion,
            addToMessage,
            promote,
          }
        : asking
        ? { kind: 'ask', open, openOrigin: 'field', setOpen, dismiss, registerCollapseMotion, ask, noteEdit }
        : null,
    [
      addToMessage,
      ask,
      askAgain,
      asking,
      dismiss,
      noteEdit,
      open,
      promote,
      registerCollapseMotion,
      refusal,
      retry,
      retryRead,
      run,
      runControlFailure,
      runPrivateAnswer,
      runState,
      setOpen,
      status,
      stop,
    ],
  );
}

/** The read mark and the empty question field's mark: the side question's own glyph (`/btw`). */
export const SIDE_QUESTION_GLYPH = 'question';

/** "New answer" through the Session list's own news mark, so unread reads the same in the chip as in the list. */
const UNREAD_MARK_STATUS: WorkStatusPresentation = {
  state: 'unread',
  bucket: 'finished',
  tone: 'neutral',
  attentionType: null,
  word: '',
};

const MARK_ENTER_FRAMES: Keyframe[] = [
  { opacity: 0, transform: 'scale(0.25)', filter: 'blur(4px)' },
  { opacity: 1, transform: 'scale(1)', filter: 'blur(0px)' },
];
const MARK_ENTER_REDUCED_FRAMES: Keyframe[] = [{ opacity: 0 }, { opacity: 1 }];

/**
 * The chip's leading mark: the only part of the chip that changes (lab round 3, scene 5). A change of mark
 * cross-fades in on `durationMs.fast` (opacity, scale .25 → 1, blur 4 → 0; reduced motion: opacity only), on the
 * compositor (web); the first mark simply arrives.
 */
export function SideQuestionChipMark(
  props: Readonly<{ mark: SideQuestionChipMarkKind }>,
) {
  const { theme } = useUnistyles();
  const reducedMotion = useReducedMotionPreference();
  const size = HAPPIER_COMPOSER_STATUS_BADGE_METRICS.iconSize;
  const frame = React.useRef<View>(null);
  const shownMark = React.useRef(props.mark);
  React.useLayoutEffect(() => {
    if (shownMark.current === props.mark) return;
    shownMark.current = props.mark;
    const element: unknown = frame.current;
    if (Platform.OS !== 'web' || typeof HTMLElement === 'undefined' || !(element instanceof HTMLElement)
      || typeof element.animate !== 'function') return;
    element.animate(reducedMotion ? MARK_ENTER_REDUCED_FRAMES : MARK_ENTER_FRAMES, {
      duration: reducedMotion ? motionTokens.inPlaceMorph.reducedCrossFadeMs : motionTokens.durationMs.fast,
      easing: motionTokens.easingCss.standard,
    });
  }, [props.mark, reducedMotion]);
  return (
    <View ref={frame} style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}
      testID={`session-side-question-chip-mark-${props.mark}`}>
      {props.mark === 'spinner' ? (
        <ActivitySpinner size={size} color={theme.colors.text.tertiary} />
      ) : props.mark === 'unread' ? (
        <WorkStatusRowMark status={UNREAD_MARK_STATUS} testIDSuffix="side-question" />
      ) : props.mark === 'warning' ? (
        <Icon name="warning-circle" size={size} color={theme.colors.state.danger.foreground} />
      ) : (
        <Icon name={SIDE_QUESTION_GLYPH} size={size} color={theme.colors.text.secondary} />
      )}
    </View>
  );
}

/** A reader has no message field for `/btw`: the same place in the status row opens the question field. */
export function buildSideQuestionEntryBadge(open: () => void): AgentInputStatusBadge {
  return {
    key: 'session-side-question-ask',
    placement: 'withStatus',
    label: t('sideQuestion.askPlaceholder'),
    testID: 'session-side-question-entry',
    tone: 'neutral',
    emphasis: 'quiet',
    icon: () => <SideQuestionChipMark mark="question" />,
    onPress: open,
  };
}

/**
 * The collapsed chip: one more status item beside the Session's status, the question in one line. It
 * stays in the row while the surface is open (expanded, `aria-expanded`), so pressing it again
 * collapses; × dismisses, stopping a working Run first. The empty question field keeps a chip too
 * ("Side question"), so the field is reached and closed like any side question.
 */
export function buildSideQuestionStatusBadge(
  sideQuestion: SessionSideQuestion,
  renderSurface: NonNullable<AgentInputStatusBadge['renderPopover']>,
): AgentInputStatusBadge {
  const asking = sideQuestion.kind === 'ask';
  const dismissLabel = !asking && sideQuestion.status.dismissStops
    ? t('sideQuestion.stopAndDismiss')
    : t('sideQuestion.dismiss');
  const mark: SideQuestionChipMarkKind = asking ? 'question' : sideQuestion.status.mark;
  return {
    key: SIDE_QUESTION_STATUS_BADGE_KEY,
    placement: 'withStatus',
    label: sideQuestion.kind === 'run'
      ? sideQuestion.run.question
      : sideQuestion.kind === 'refused' ? sideQuestion.refusal.question : t('sideQuestion.accessibilityName'),
    testID: 'session-side-question-chip',
    tone: 'neutral',
    emphasis: 'prominent',
    icon: () => <SideQuestionChipMark mark={mark} />,
    dismiss: { label: dismissLabel, onPress: sideQuestion.dismiss },
    renderPopover: renderSurface,
  };
}
