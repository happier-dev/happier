import type { BrowserFocusedCredentialTargetV1 } from '@happier-dev/protocol/browser/automation/v1';
import { BROWSER_AUTOMATION_NOT_IMPLEMENTED_ACTION_KINDS } from '@happier-dev/protocol/browser/automation/notImplemented';
import { BrowserActiveTargetV1Schema } from '@happier-dev/protocol/browser/events/activeTarget';
import type { BrowserActiveTargetV1, BrowserCommandV1, BrowserCommandDispatchResultV1, BrowserEventV1, BrowserAutomationActionKindV1, BrowserAutomationActionResultV1, BrowserAutomationControllerKindV1, BrowserAutomationControllerStateV1, BrowserAutomationErrorCodeV1, BrowserAutomationRequesterKindV1, BrowserAutomationRequesterRefV1, BrowserAutomationTimelineEntryV1, BrowserAutomationTimelineV1 } from '@happier-dev/protocol';
import { browserViewKey } from '@happier-dev/protocol/browser/view/key';
import type { RuntimeActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import { BrowserAutomationActionResultV1Schema, BrowserCheckPayloadV1Schema, BrowserExactReviewedClickPayloadV1Schema, BrowserAutomationTimelineEntryV1Schema, BrowserAutomationTimelineV1Schema, hasPortableBrowserAutomationOperandsV1, isBrowserAutomationMutatingActionKind, isBrowserAutomationPageObservationV1 } from '@happier-dev/protocol/browser/automation/v1';

import { executeBrowserAutomationAction, readBrowserAutomationReviewEvidence, type BrowserAutomationActionOutcome, type BrowserAutomationReviewCheck } from './actions';
import { redactTranscriptSecrets } from '@/api/session/client/transport/transcriptSecretRedaction';
import type { BrowserAutomationAdapter, BrowserAutomationExecutionRequest, BrowserConfidentialFillPreparation } from './adapters/types';
import type { BrowserAutomationSecretFillRequestV1 } from '@happier-dev/protocol/browser/automation/v1';
import { SecretFillSettlementV1Schema } from '@happier-dev/protocol/computer/v1';
import type { SecretFillSettlementV1 } from '@happier-dev/protocol/computer/v1';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import type { SurfaceInputAdmissionFailure, SurfaceInputControl, SurfaceInputExecutionResult } from '../../surfaces/inputControl';
import type { SubscribeRecordingActionChapters, TimedRecordingActionChapter } from '../../recording/service';
import { classifyBrowserCommandCompletion, type BrowserCommandScope } from '../control/types';
import { logger } from '@/ui/logger';
import {
  createBrowserAutomationOwnerRegistry,
  type BrowserAutomationOwnerRegistry,
  type BrowserAutomationViewRef,
} from './owners';

// Recent activity, not an audit log (owner ruling 2026-10-30). This producer
// owns retention; wire readers and UI control projections do not choose a cap.
const TIMELINE_MAX_ENTRIES = 500;

// F3/G19: the one owner of "which verbs are declared but not executed" is the protocol
// (`browser/automation/notImplemented.ts`). The server publishes `supportedActions` from the same
// list, so a verb can never be refused here while advertised there — which had already happened
// once, when the server's hand-maintained copy silently stopped publishing `upload` and `drag`.
const NOT_IMPLEMENTED_ACTIONS: ReadonlySet<BrowserAutomationActionKindV1> = new Set(
  BROWSER_AUTOMATION_NOT_IMPLEMENTED_ACTION_KINDS,
);

type ActiveBrowserAutomationControllerKind = Exclude<BrowserAutomationControllerKindV1, 'none'>;

const AUTOMATION_CONTROLLER_BY_REQUESTER = {
  user: 'human',
  agent: 'agent',
  plugin: 'agent',
  system: 'system',
} as const satisfies Readonly<Record<BrowserAutomationRequesterKindV1, ActiveBrowserAutomationControllerKind>>;

function projectAutomationRequesterToController(
  requester: BrowserAutomationRequesterKindV1,
): ActiveBrowserAutomationControllerKind {
  return AUTOMATION_CONTROLLER_BY_REQUESTER[requester];
}

/** The action finished, or sent its form, although somebody interrupted it: its own result is the truth. */
function tookEffect(outcome: BrowserAutomationActionOutcome): boolean {
  return outcome.result.status === 'succeeded' || outcome.result.interactionResult?.kind === 'submission';
}

function browserAdmissionError(errorCode: SurfaceInputAdmissionFailure): BrowserAutomationErrorCodeV1 {
  switch (errorCode) {
    case 'busy': return 'automation_busy';
    case 'closed': return 'view_closed';
    case 'human_interrupted': return 'human_interrupted';
    case 'observation_required': return 'stale_navigation';
    case 'observation_held': return 'policy_denied';
    case 'uncertain': return 'runtime_unavailable';
  }
}

export type BrowserAutomationCancelResult =
  | Readonly<{ ok: true; completion: 'stopped' | 'uncertain' }>
  | Readonly<{ ok: false; errorCode: 'owner_mismatch' | 'no_active_action' }>;

export type BrowserAutomationViewLifecycleSubscriber = (
  event: Readonly<{ type: 'bound' | 'unbound'; browserSessionId: string; viewId: string; sourceDestroyed?: boolean }>,
) => void;

/** Host policy admission retains the original caller; yielding control is not human input provenance. */
export type BrowserControllerAuthority = Readonly<{ authority: 'present_user' | 'account_automation' }>;

export type BrowserAutomationDaemonService = Readonly<{
  getInputControl(view: BrowserAutomationViewRef): SurfaceInputControl;
  readCredentialTarget(view: BrowserAutomationViewRef, locator: string): Promise<BrowserFocusedCredentialTargetV1 | undefined>;
  prepareConfidentialFill(request: BrowserAutomationSecretFillRequestV1, context?: ActionExecutorContext): Promise<BrowserConfidentialFillPreparation>;
  execute(request: BrowserAutomationExecutionRequest, context?: BrowserCommandScope, actionId?: RuntimeActionIdV1): Promise<BrowserAutomationActionResultV1>;
  cancelActive(
    input: BrowserAutomationViewRef & BrowserControllerAuthority,
  ): Promise<BrowserAutomationCancelResult>;
  /** `viewerId` names the live stream that asks; control then belongs to it, also when another person held it. */
  recordHumanInput(input: BrowserAutomationViewRef & BrowserControllerAuthority & Readonly<{ viewerId?: string }>): Promise<BrowserAutomationCancelResult>;
  claimViewerInput(input: BrowserAutomationViewRef & Readonly<{ viewerId: string; controlEpoch?: number }>): Readonly<{ ok: true } | { ok: false; reasonCode: 'stale_control' | 'viewer_not_controlling' }>;
  /** `watchOnly`: somebody who sees the page and may not control it. They keep it open and never take control. */
  registerViewer(input: BrowserAutomationViewRef & Readonly<{ viewerId: string; watchOnly?: boolean }>): void;
  /** Whether a person who may use the page has it open now. */
  hasSessionViewer(browserSessionId: string): boolean;
  releaseViewerInput(input: BrowserAutomationViewRef & Readonly<{ viewerId: string }>): Promise<void>;
  isViewerControlling(input: BrowserAutomationViewRef & Readonly<{ viewerId: string }>): boolean;
  /** Control commands share the drain; only page-changing commands take input ownership. */
  executeControlCommand(view: BrowserAutomationViewRef & BrowserCommandV1, authority: 'present_user' | 'account_automation', dispatch: (signal?: AbortSignal) => Promise<BrowserCommandDispatchResultV1>): Promise<SurfaceInputExecutionResult<BrowserCommandDispatchResultV1>>;
  handBack(input: BrowserAutomationViewRef & BrowserControllerAuthority): Promise<Readonly<{ ok: boolean }>>;
  getStatus(view: BrowserAutomationViewRef): BrowserAutomationControllerStateV1;
  getTimeline(view: BrowserAutomationViewRef): BrowserAutomationTimelineV1;
  readReviewActions(view: BrowserAutomationViewRef): readonly BrowserAutomationReviewEvidence[];
  subscribeActionChapters: SubscribeRecordingActionChapters<BrowserAutomationViewRef>;
  closeView(view: BrowserAutomationViewRef): void;
  dispose(): void;
  getRuntimeStats(): Readonly<{ runtimeCount: number }>;
  /**
   * The action kinds the bound adapter supports (BA-6). `null` means the adapter declares no
   * `supportedOperations` set, so it accepts every kind (no up-front negotiation). The host/agent
   * reads this to negotiate before dispatching, avoiding a round-trip for an unsupported verb.
   */
  getSupportedOperations(): ReadonlySet<BrowserAutomationActionKindV1> | null;
  subscribeBrowserEvents(listener: (event: BrowserEventV1) => void): () => void;
}>;

type BrowserAutomationReviewAction = Readonly<{
  requestId: string;
  actionId: RuntimeActionIdV1;
  status: 'succeeded' | 'failed' | 'canceled';
  errorCode?: BrowserAutomationErrorCodeV1;
  check?: BrowserAutomationReviewCheck;
  onCurrentNavigation?: true;
  pageUrl?: string;
  refusedBeforeExecution?: true;
}> & ReturnType<typeof readBrowserAutomationReviewEvidence>;

export type BrowserAutomationReviewEvidence = BrowserAutomationReviewAction & Readonly<{
  timelineEntryId?: string;
  ambiguousRequestId?: true;
}>;

type ViewRuntime = {
  view: BrowserAutomationViewRef;
  navigationGeneration: number;
  timelineTruncated: boolean;
  timeline: Readonly<{ entry: BrowserAutomationTimelineEntryV1; review?: BrowserAutomationReviewAction }>[];
  inputControl: SurfaceInputControl;
  /** Browser-only provenance/projection; inputControl owns admission and effect settlement. */
  activeAutomationRequestId: string | null;
  activeRequesterRef: BrowserAutomationRequesterRefV1 | null;
  activeController: BrowserAutomationControllerKindV1 | null;
  activeActionKind: BrowserAutomationActionKindV1 | null;
  activeTarget: BrowserActiveTargetV1 | null;
  confidentialPreparationActive: boolean;
  humanViewerId: string | null;
  humanViewers: Set<string>;
  watchers: Set<string>;
  /** What the Agent entered here. Compared with page addresses in memory, never stored or returned. */
  enteredText: Set<string>;
};

/** The page's address for everybody who reads the Review: no query, and no path that repeats what was entered. */
function reviewPageAddress(observed: string | undefined, enteredText: ReadonlySet<string>): string | undefined {
  const url = observed === undefined ? null : URL.parse(observed);
  if (!url) return undefined;
  let path: string;
  try { path = decodeURIComponent(url.pathname).toLowerCase(); }
  catch { return url.origin; }
  return [...enteredText].some(text => path.includes(text)) ? url.origin : `${url.origin}${url.pathname}`;
}

export function createBrowserAutomationDaemonService(input: Readonly<{
  adapter: BrowserAutomationAdapter;
  owners?: BrowserAutomationOwnerRegistry;
  now?: () => number;
  generateTimelineEntryId?: () => string;
  subscribeViewLifecycle?: (listener: BrowserAutomationViewLifecycleSubscriber) => () => void;
}>): BrowserAutomationDaemonService {
  const now = input.now ?? (() => Date.now());
  const owners = input.owners ?? createBrowserAutomationOwnerRegistry();
  let timelineCounter = 0;
  const generateTimelineEntryId = input.generateTimelineEntryId
    ?? (() => `timeline_${(timelineCounter += 1)}_${now()}`);
  const runtimes = new Map<string, ViewRuntime>();
  const eventListeners = new Set<(event: BrowserEventV1) => void>();
  const chapterListenersByView = new Map<string, Set<(entry: TimedRecordingActionChapter) => void>>();
  let eventSequence = 0;
  function emitController(view: BrowserAutomationViewRef): void {
    const runtime = runtimeFor(view);
    const event: BrowserEventV1 = { kind: 'controllerChanged', eventId: `automation:${++eventSequence}`, occurredAt: now(),
      browserSessionId: view.browserSessionId, viewId: view.viewId,
      navigationGeneration: input.adapter.getNavigationGeneration?.(view) ?? 0,
      state: controllerState(view, runtime) };
    for (const listener of [...eventListeners]) { try { listener(event); } catch { /* Observer cannot break admission. */ } }
  }
  const unsubscribeViewLifecycle = input.subscribeViewLifecycle?.((event) => {
    if (event.type === 'unbound') {
      closeView({ browserSessionId: event.browserSessionId, viewId: event.viewId }, event.sourceDestroyed);
    }
  }) ?? null;

  function runtimeFor(view: BrowserAutomationViewRef): ViewRuntime {
    const key = browserViewKey(view);
    const existing = runtimes.get(key);
    if (existing) return existing;
    const created: ViewRuntime = {
      view: { browserSessionId: view.browserSessionId, viewId: view.viewId },
      navigationGeneration: 0,
      timelineTruncated: false,
      timeline: [],
      inputControl: owners.getInputControl(view),
      activeAutomationRequestId: null,
      activeRequesterRef: null,
      activeController: null,
      activeActionKind: null,
      activeTarget: null,
      confidentialPreparationActive: false,
      humanViewerId: null,
      humanViewers: new Set(),
      watchers: new Set(),
      enteredText: new Set(),
    };
    runtimes.set(key, created);
    return created;
  }

  function appendTimeline(
    runtime: ViewRuntime, entry: BrowserAutomationTimelineEntryV1, actionId?: RuntimeActionIdV1,
    review?: BrowserAutomationReviewAction, refusedAtMs?: number,
  ): void {
    runtime.timeline.push({ entry, ...(review ? { review } : {}) });
    if (runtime.timeline.length > TIMELINE_MAX_ENTRIES) {
      runtime.timelineTruncated = true;
      runtime.timeline.splice(0, runtime.timeline.length - TIMELINE_MAX_ENTRIES);
    }
    if (chapterListenersByView.size === 0) return;
    const startedAtMs = entry.startedAtMs ?? refusedAtMs;
    const finishedAtMs = entry.finishedAtMs ?? refusedAtMs;
    if (startedAtMs === undefined || finishedAtMs === undefined) return;
    const listeners = chapterListenersByView.get(browserViewKey(runtime.view));
    if (!listeners || runtime.inputControl.hasConfidentialityHold()) return;
    const timed: TimedRecordingActionChapter = {
      automationRequestId: entry.automationRequestId,
      startedAtMs,
      finishedAtMs,
      chapter: {
        v: 1,
        chapterId: entry.timelineEntryId,
        ...(actionId ? { actionId } : {}),
        actionKind: entry.actionKind,
        // A chapter knows how an action ended, not every refusal; the reason carries that.
        status: entry.status === 'timed_out' || entry.status === 'stale' || entry.status === 'policy_denied'
          || entry.status === 'unsupported' ? 'failed' : entry.status,
        requesterClass: projectAutomationRequesterToController(entry.requesterKind),
        ...(entry.reasonCode ? { reason: entry.reasonCode } : {}),
        diagnosticsRefs: [],
      },
    };
    for (const listener of listeners) listener(timed);
  }

  function adoptSoleHumanViewer(runtime: ViewRuntime): boolean {
    if (runtime.humanViewerId !== null || runtime.humanViewers.size !== 1
      || runtime.inputControl.getStatus().controller !== 'human') return false;
    // Toolbar commands take human control without a stream id. Once there is only
    // one connected presentation, it is the unambiguous owner of that human hold.
    runtime.humanViewerId = runtime.humanViewers.values().next().value ?? null;
    return true;
  }

  function controllerState(view: BrowserAutomationViewRef, runtime: ViewRuntime): BrowserAutomationControllerStateV1 {
    return { ...owners.getControllerState(view, { activeAutomationRequestId: runtime.activeAutomationRequestId,
      ...(runtime.activeController ? { controller: runtime.activeController } : {}) }),
      ...(runtime.activeActionKind ? { activeActionKind: runtime.activeActionKind } : {}),
      ...(runtime.activeTarget ? { activeTarget: runtime.activeTarget } : {}) };
  }

  async function releasePhysicalInput(view: BrowserAutomationViewRef, runtime: ViewRuntime, drain: Promise<unknown>): Promise<boolean> {
    await drain;
    const releaseInput = input.adapter.releaseInput;
    if (!releaseInput) return true;
    try {
      await runtime.inputControl.drainWhile(() => releaseInput(view));
      return true;
    } catch {
      // No page content or native error payload belongs in this lifecycle warning.
      logger.warn('[browserAutomation] Viewer pointer release was not acknowledged; retry hand back.');
      return false;
    }
  }

  function closeView(view: BrowserAutomationViewRef, sourceDestroyed = false): void {
    const key = browserViewKey(view);
    const runtime = runtimes.get(key);
    const drain = runtime?.inputControl.takeOver('view_closed');
    owners.closeView(view, { sourceDestroyed });
    if (runtime && drain) void releasePhysicalInput(view, runtime, drain);
    if (!runtime?.activeAutomationRequestId) runtimes.delete(key);
  }

  function failureResult(
    runtime: ViewRuntime,
    request: BrowserAutomationExecutionRequest,
    controlEpoch: number,
    errorCode: BrowserAutomationErrorCodeV1,
    status: 'failed' | 'canceled' = 'failed',
  ) {
    const navigationGeneration = runtime.navigationGeneration;
    const controlEpochAfter = status === 'canceled' ? runtime.inputControl.getStatus().controlEpoch : controlEpoch;
    const entry = BrowserAutomationTimelineEntryV1Schema.parse({
      v: 1,
      timelineEntryId: generateTimelineEntryId(),
      automationRequestId: request.automationRequestId,
      browserSessionId: request.browserSessionId,
      viewId: request.viewId,
      actionKind: request.actionKind,
      requesterKind: request.requestedBy,
      status,
      adapterKind: input.adapter.adapterKind,
      fidelity: 'unavailable',
      trustedInput: false,
      queuedAtMs: now(),
      navigationGenerationBefore: navigationGeneration,
      navigationGenerationAfter: navigationGeneration,
      controlEpochBefore: controlEpoch,
      controlEpochAfter,
      reasonCode: errorCode,
    });
    const result = BrowserAutomationActionResultV1Schema.parse({
      v: 1,
      automationRequestId: request.automationRequestId,
      status,
      durationMs: 0,
      adapterKind: input.adapter.adapterKind,
      fidelity: 'unavailable',
      trustedInput: false,
      navigationGenerationBefore: navigationGeneration,
      navigationGenerationAfter: navigationGeneration,
      controlEpochBefore: controlEpoch,
      controlEpochAfter,
      errorCode,
    });
    return { entry, result };
  }

  async function execute(request: BrowserAutomationExecutionRequest, context?: BrowserCommandScope, actionId?: RuntimeActionIdV1) {
    const runtime = runtimeFor(request);
    // Replayed locators have no previous observation to preserve, even in a legacy test
    // whose input still includes the preceding step's generation.
    const followsCurrentDocument = context?.workflowAction === true && hasPortableBrowserAutomationOperandsV1(request);
    const recordsReviewAction = actionId && request.requestedBy === 'agent'
      && (context?.callerSessionId === request.browserSessionId
        || context?.sessionBrowserPolicy?.sessionId === request.browserSessionId);
    const record = (entry: BrowserAutomationTimelineEntryV1, result: BrowserAutomationActionResultV1, protectedOperand?: true,
      protectedFieldLocator?: string) => {
      const { status, errorCode, check } = result;
      const refusedBeforeExecution = entry.startedAtMs === undefined;
      let evidence: ReturnType<typeof readBrowserAutomationReviewEvidence> | undefined;
      let reviewCheck: BrowserAutomationReviewCheck | undefined;
      if (recordsReviewAction && !runtime.inputControl.hasConfidentialityHold()) {
        const registeredSecret = check && (redactTranscriptSecrets(check.expected) !== check.expected
          || redactTranscriptSecrets(check.observed) !== check.observed);
        // An admission refusal links the request to its chapter without claiming page evidence.
        evidence = refusedBeforeExecution ? {}
          : readBrowserAutomationReviewEvidence(request, protectedOperand || (registeredSecret ? true : undefined),
            status === 'succeeded' && entry.navigationGenerationBefore === entry.navigationGenerationAfter ? protectedFieldLocator : undefined);
      }
      if (evidence?.withheldOperand && request.actionKind !== 'check') {
        const { url, text, value } = request.payload;
        const destination = typeof url === 'string' ? URL.parse(url)?.pathname : undefined;
        for (const entered of [text, value, destination]) {
          if (typeof entered !== 'string' || !entered || entered === '/') continue;
          let plain = entered;
          try { plain = decodeURIComponent(entered); } catch { /* Not an encoded value. */ }
          runtime.enteredText.add(plain.toLowerCase());
        }
      }
      if (evidence && status === 'succeeded' && check) {
        reviewCheck = check;
        if (evidence.withheldOperand) {
          const { targetLabel: _label, ...payload } = request.payload;
          const checkInput = BrowserCheckPayloadV1Schema.safeParse(payload);
          reviewCheck = { met: check.met, ...(checkInput.success ? { kind: checkInput.data.expect.kind } : {}),
            ...(evidence.withheldOperand.protection === 'protected' ? { reason: 'protected element' }
              : !check.met ? { reason: check.reason ?? 'the value was different' } : {}) };
        }
      }
      const pageUrl = evidence && !refusedBeforeExecution && entry.actionKind === 'check' && (status === 'succeeded' || status === 'failed')
        && entry.navigationGenerationBefore === entry.navigationGenerationAfter
        ? reviewPageAddress(input.adapter.readReviewPageUrl?.(request, entry.navigationGenerationBefore), runtime.enteredText) : undefined;
      const refusedAtMs = refusedBeforeExecution && (context?.workflowAction || recordsReviewAction) ? entry.queuedAtMs : undefined;
      appendTimeline(runtime, entry, actionId, actionId && evidence ? {
        requestId: entry.automationRequestId, actionId,
        status: status === 'succeeded' ? 'succeeded'
          : status === 'canceled' || status === 'interrupted' ? 'canceled' : 'failed',
        ...(errorCode ? { errorCode } : {}),
        ...evidence,
        ...(refusedBeforeExecution ? { refusedBeforeExecution: true } : {}),
        ...(reviewCheck ? { check: reviewCheck } : {}),
        ...(pageUrl ? { pageUrl } : {}),
      } : undefined, refusedAtMs);
    };
    const engineGeneration = input.adapter.getNavigationGeneration?.(request) ?? 0;
    // The request binds the page generation below. A new page alone is not a
    // human handback or an uncertain effect requiring recovery observation.
    runtime.navigationGeneration = engineGeneration;
    const controlEpoch = owners.getControlEpoch(request);
    const refuse = (errorCode: BrowserAutomationErrorCodeV1, status?: 'failed' | 'canceled') => {
      const { entry, result } = failureResult(runtime, request, controlEpoch, errorCode, status);
      record(entry, result);
      return result;
    };
    if (owners.isObservationHeld(request)) await owners.tryReleaseConfidentiality(request);

    if (NOT_IMPLEMENTED_ACTIONS.has(request.actionKind)) {
      return refuse('not_implemented');
    }

    // BA-6 supportedOperations negotiation: fail closed UP-FRONT (before lease acquisition or any
    // dispatch) when the bound adapter/host version does not support this operation. This is the
    // precise-reason fail-closed for engine-skew / mixed host versions — never a silent mis-route.
    if (input.adapter.supportedOperations && !input.adapter.supportedOperations.has(request.actionKind)) {
      return refuse('unsupported_action');
    }

    const mutating = isBrowserAutomationMutatingActionKind(request.actionKind);
    // A page dialog suspends the CDP operation which opened it. Its exact-ID human reply
    // continues that operation; acquiring input again would deadlock behind the pending click.
    // The sidecar interaction owner validates the pending dialog before any reply is sent.
    const humanDialogAnswer = request.requestedBy === 'user' && request.actionKind === 'answerDialog';
    const ownsInput = mutating && !humanDialogAnswer;

    const requestedBy = request.requestedBy === 'user' ? 'human' : 'agent';
    if (!ownsInput && runtime.inputControl.isClosed()) return refuse('view_closed');
    const interruptibleRead = requestedBy === 'agent' && (request.actionKind === 'waitFor' || request.actionKind === 'check');
    // A form is read to be sent next. Refuse before reading it out while the person has the page.
    if (requestedBy === 'agent' && request.actionKind === 'queryElements'
      && (request.payload?.form === true || request.payload?.reviewForm !== undefined)
      && runtime.inputControl.getStatus().controller === 'human') {
      return refuse('human_interrupted');
    }
    const requestedGeneration = request.navigationGeneration;
    if (!followsCurrentDocument && (mutating || requestedGeneration !== undefined || context?.workflowAction)
      && requestedGeneration !== runtime.navigationGeneration) {
      return refuse('stale_navigation');
    }

    const admittedGeneration = runtime.navigationGeneration;
    let inputAdmitted = false;
    const effect = async (signal: AbortSignal) => {
      if (ownsInput) {
        inputAdmitted = true;
        runtime.activeAutomationRequestId = request.automationRequestId;
        runtime.activeRequesterRef = request.requesterRef;
        runtime.activeController = projectAutomationRequesterToController(request.requestedBy);
        runtime.activeActionKind = request.actionKind;
        emitController(request);
      }
      try {
        const navigationGenerationBefore = followsCurrentDocument
          ? input.adapter.getNavigationGeneration?.(request) ?? admittedGeneration : admittedGeneration;
        return await executeBrowserAutomationAction({
          request: followsCurrentDocument ? { ...request, navigationGeneration: navigationGenerationBefore } : request,
          adapter: input.adapter,
          controlEpoch,
          navigationGenerationBefore,
          getNavigationGenerationAfter: () => input.adapter.getNavigationGeneration?.(request) ?? navigationGenerationBefore,
          now,
          generateTimelineEntryId,
          executionContext: { ...context, signal, ...(request.timeoutMs === undefined ? {} : { deadlineMs: now() + request.timeoutMs }),
            onActiveTarget: target => {
              if (!mutating || signal.aborted || runtime.activeAutomationRequestId !== request.automationRequestId) return;
              const parsed = BrowserActiveTargetV1Schema.safeParse(target);
              if (!parsed.success) return;
              runtime.activeTarget = parsed.data;
              emitController(request);
            } },
        });
      } finally {
        if (ownsInput) {
          runtime.activeAutomationRequestId = null;
          runtime.activeRequesterRef = null;
          runtime.activeController = null;
          runtime.activeActionKind = null;
          runtime.activeTarget = null;
        }
      }
    };

    const wasUncertainBeforeRead = runtime.inputControl.getStatus().uncertain;
    try {
      // These explicit human reads return to the requesting viewer even during its confidential
      // hold. Keep them in the existing drain; agent observation still uses observeWhile.
      const humanInteractionRead = request.requestedBy === 'user'
        && (request.actionKind === 'clipboardRead' || request.actionKind === 'download' || request.actionKind === 'getInteractionState');
      const read = ownsInput ? undefined : await runtime.inputControl.readUntilInterrupted(
        signal => humanInteractionRead || humanDialogAnswer
          ? runtime.inputControl.drainWhile(() => effect(signal))
          : runtime.inputControl.observeWhile(() => effect(signal),
            outcome => outcome.interruptionCompletion === 'uncertain' ? 'unknown' : 'known'),
        { signal: context?.signal, interruptOnTakeOver: interruptibleRead },
      );
      if (read?.ok === false) {
        const status = read.reason === 'human_interrupted' || read.reason === 'user_canceled' ? 'canceled' : 'failed';
        return refuse(read.reason, status);
      }
      const readOutcome = read?.value;
      if (!ownsInput && !readOutcome) {
        const refusal = runtime.inputControl.getObservationFailure('agent');
        return refuse(refusal ? browserAdmissionError(refusal) : 'policy_denied');
      }
      const execution = ownsInput ? await runtime.inputControl.execute({
        requestedBy,
        ...(request.actionKind === 'click' && BrowserExactReviewedClickPayloadV1Schema.safeParse(request.payload).success
          ? { requiresObservation: 'during_effect' as const } : {}),
        signal: context?.signal,
        effect,
        classifyCompletion: (outcome, signal) => tookEffect(outcome) || outcome.interruptionCompletion === 'stopped' ? 'known'
          : signal.aborted || outcome.interruptionCompletion === 'uncertain' || outcome.result.status === 'canceled' ? 'unknown' : 'known',
      }) : { ok: true as const, value: readOutcome!, interrupted: context?.signal?.aborted ?? false, reason: undefined };
      if (!execution.ok) {
        return refuse(browserAdmissionError(execution.errorCode));
      }
      const outcome = execution.value;
      // Workflow results can be retained after the active secret registration ends.
      const { check } = outcome.result;
      const workflowResult = context?.workflowAction && check
        ? { ...outcome.result, check: { ...check, ...redactTranscriptSecrets({ expected: check.expected, observed: check.observed }) } }
        : outcome.result;
      const completion = outcome.interruptionCompletion ?? 'uncertain';
      if (execution.interrupted) {
        const controlEpochAfter = owners.getControlEpoch(request);
        if (tookEffect(outcome)) {
          const interruptionCause = execution.reason === 'human_interrupted' || execution.reason === 'user_canceled'
            ? execution.reason : undefined;
          const result = { ...workflowResult, controlEpochAfter,
            ...(interruptionCause ? { resultSummary: { ...outcome.result.resultSummary, interruptionCause } } : {}),
          };
          record({ ...outcome.timelineEntry, controlEpochAfter,
            ...(interruptionCause ? { resultSummary: { ...outcome.timelineEntry.resultSummary, interruptionCause } } : {}),
          }, result, outcome.protectedOperand);
          return result;
        }
        const cancelReason = execution.reason === 'view_closed' || execution.reason === 'owner_disconnected'
          || execution.reason === 'human_interrupted'
          ? execution.reason : 'user_canceled';
        const result = BrowserAutomationActionResultV1Schema.parse({ ...workflowResult,
          status: 'canceled', errorCode: cancelReason, controlEpochAfter,
          resultSummary: { ...outcome.result.resultSummary, completion },
        });
        record(BrowserAutomationTimelineEntryV1Schema.parse({ ...outcome.timelineEntry,
          status: 'canceled', reasonCode: cancelReason, controlEpochAfter: result.controlEpochAfter,
          resultSummary: { ...outcome.timelineEntry.resultSummary, completion },
        }), result, outcome.protectedOperand);
        return result;
      }
      record(outcome.timelineEntry, outcome.result, outcome.protectedOperand, outcome.protectedFieldLocator);
      if (outcome.result.status === 'succeeded' && isBrowserAutomationPageObservationV1(request)
        && owners.getControlEpoch(request) === controlEpoch
        && outcome.result.navigationGenerationBefore === outcome.result.navigationGenerationAfter
        && (input.adapter.getNavigationGeneration?.(request) ?? 0) === outcome.result.navigationGenerationAfter) {
        const wasUncertain = runtime.inputControl.getStatus().uncertain;
        if (runtime.inputControl.observe(controlEpoch) && wasUncertain) emitController(request);
      }
      return workflowResult;
    } finally {
      if (ownsInput) {
        if (runtime.inputControl.isClosed()) runtimes.delete(browserViewKey(request));
        else if (inputAdmitted) emitController(request);
      } else if (!runtime.inputControl.isClosed() && !wasUncertainBeforeRead && runtime.inputControl.getStatus().uncertain) emitController(request);
    }
  }

  async function interruptForControl(
    cancelInput: BrowserAutomationViewRef & BrowserControllerAuthority & Readonly<{ viewerId?: string }>,
    reason: 'human_interrupted' | 'user_canceled',
  ): Promise<BrowserAutomationCancelResult> {
    const runtime = runtimeFor(cancelInput);
    const activeRequesterRef = runtime.activeRequesterRef;
    const interruption = runtime.inputControl.takeOver(reason);
    // The screen that asks gets control, also from another person's screen. That screen's held
    // pointer is let go, and its later input is refused until it asks in turn.
    const replacesViewer = cancelInput.viewerId !== undefined && runtime.humanViewers.has(cancelInput.viewerId)
      && runtime.humanViewerId !== cancelInput.viewerId;
    const previousViewerId = runtime.humanViewerId;
    if (replacesViewer) runtime.humanViewerId = cancelInput.viewerId ?? null;
    else adoptSoleHumanViewer(runtime);
    if (replacesViewer && previousViewerId !== null) await releasePhysicalInput(cancelInput, runtime, interruption);
    emitController(cancelInput);
    // Provenance is stored atomically with admission. Routes retain the authenticated
    // caller; approval to yield control does not turn an agent into a present user.
    if (runtime.activeAutomationRequestId && !activeRequesterRef) {
      return { ok: false, errorCode: 'owner_mismatch' };
    }
    const result = await interruption;
    return result.active || result.completion === 'unknown' ? { ok: true, completion: result.completion === 'known' ? 'stopped' : 'uncertain' }
      : { ok: false, errorCode: 'no_active_action' };
  }
  return {
    getInputControl: view => owners.getInputControl(view),
    async readCredentialTarget(view, locator) {
      if (runtimeFor(view).inputControl.isClosed()) return undefined;
      return await input.adapter.readCredentialTarget?.(view, locator);
    },
    async prepareConfidentialFill(request, context) {
      if (!input.adapter.prepareConfidentialFill) return { status: 'refused', code: 'field_verification_unsupported' };
      const runtime = runtimeFor(request);
      if (runtime.inputControl.isClosed()) return { status: 'refused', code: 'target_unavailable' };
      // A retained page-secret hold blocks observation, not a fresh reviewed human fill.
      // Only overlapping preparations are refused; the shared input owner still serializes input.
      if (runtime.confidentialPreparationActive) return { status: 'refused', code: 'observation_unavailable' };
      runtime.confidentialPreparationActive = true;
      const alreadyHeld = owners.isObservationHeld(request);
      const clearUnusedHold = () => {
        if (!alreadyHeld && runtime.inputControl.clearConfidentialityHold()) emitController(request);
      };
      const abandonPreparation = () => {
        runtime.confidentialPreparationActive = false;
        clearUnusedHold();
      };
      try {
        const hold = owners.acquireConfidentiality(request);
        emitController(request);
        await hold;
      }
      catch { abandonPreparation(); return { status: 'refused', code: 'observation_unavailable' }; }
      if (context?.signal?.aborted || runtime.inputControl.isClosed()) {
        abandonPreparation(); return { status: 'refused', code: 'target_changed' };
      }
      let prepared: BrowserConfidentialFillPreparation;
      try { prepared = await input.adapter.prepareConfidentialFill(request); }
      catch { abandonPreparation(); return { status: 'refused', code: 'target_unavailable' }; }
      if ('status' in prepared) { abandonPreparation(); return prepared; }
      const target = prepared;
      let finished = false;
      owners.setConfidentialitySafetyCheck(request, () => target.isSafe?.() ?? Promise.resolve(false));
      const current = () => !finished && !runtime.inputControl.isClosed() && !context?.signal?.aborted;
      const submit = target.submit;
      let filled = false;
      let issued = false;
      return {
        ...(target.nativeObservation === 'not_observable' ? { nativeObservation: 'not_observable' as const } : {}),
        async fill(value, signal) {
          if (issued) return { status: 'refused', code: 'approval_changed' };
          if (signal?.aborted || context?.signal?.aborted) return { status: 'canceled', code: 'canceled' };
          if (!current()) return { status: 'refused', code: 'target_changed' };
          const result = await runtime.inputControl.execute({ requestedBy: 'human', signal,
            effect: async physicalSignal => {
              if (physicalSignal.aborted || context?.signal?.aborted) return { status: 'canceled', code: 'canceled' } satisfies SecretFillSettlementV1;
              if (!current()) return { status: 'refused', code: 'target_changed' } satisfies SecretFillSettlementV1;
              issued = true;
              try { return SecretFillSettlementV1Schema.parse(await target.fill(value, physicalSignal)); }
              catch { return { status: 'unknown', code: 'delivery_unknown' } satisfies SecretFillSettlementV1; }
            },
            classifyCompletion: result => result.status === 'unknown' ? 'unknown' : 'known',
          });
          if (!result.ok) return { status: 'refused', code: 'target_changed' };
          filled = result.value.status === 'filled';
          return result.value;
        },
        ...(submit && request.submit ? { async submit(signal?: AbortSignal) {
          if (!filled || signal?.aborted || !current()) return { status: 'refused', code: 'submit_refused' } as const;
          filled = false;
          const result = await runtime.inputControl.execute({ requestedBy: 'human', signal,
            effect: async physicalSignal => {
              if (physicalSignal.aborted || !current()) return { status: 'refused', code: 'submit_refused' } as const;
              try { return await submit(physicalSignal); }
              catch { return { status: 'unknown', code: 'submit_unknown' } as const; }
            }, classifyCompletion: value => value.status === 'unknown' ? 'unknown' : 'known',
          });
          return result.ok ? result.value : { status: 'refused', code: 'submit_refused' } as const;
        } } : {}),
        async finish() {
          if (finished) return;
          finished = true;
          try {
            await target.finish();
            if (!issued) clearUnusedHold();
            else await owners.tryReleaseConfidentiality(request);
          } finally {
            runtime.confidentialPreparationActive = false;
            emitController(request);
          }
        },
      };
    },
    execute,
    async executeControlCommand(view, authority, dispatch) {
      const runtime = runtimeFor(view);
      if (view.kind === 'focusView') {
        const errorCode = runtime.inputControl.getObservationFailure(authority === 'present_user' ? 'human' : 'agent');
        if (errorCode) return { ok: false, errorCode };
        const value = await runtime.inputControl.drainWhile(dispatch);
        return { ok: true, value, interrupted: false, completion: classifyBrowserCommandCompletion(value) };
      }
      if (authority === 'present_user') await interruptForControl({ ...view, authority },
        view.kind === 'stop' ? 'user_canceled' : 'human_interrupted');
      const navigationGeneration = input.adapter.getNavigationGeneration?.(view) ?? 0;
      runtime.navigationGeneration = navigationGeneration;
      try {
        return await runtime.inputControl.execute({
          requestedBy: authority === 'present_user' ? 'human' : 'agent',
          // Control commands address the view/history/URL, never coordinates or a DOM
          // locator from a previous observation. Native page changes must not gate them.
          requiresObservation: false,
          effect: async signal => {
            emitController(view);
            // The engine bridge interrupts pending navigation on cancellation, then drains
            // its physical acknowledgement before the input owner admits the next command.
            return await dispatch(signal);
          },
          classifyCompletion: classifyBrowserCommandCompletion,
        });
      } finally { emitController(view); }
    },
    cancelActive: view => interruptForControl(view, 'user_canceled'),
    recordHumanInput: view => interruptForControl(view, view.authority === 'present_user' ? 'human_interrupted' : 'user_canceled'),
    claimViewerInput(view) {
      const runtime = runtimeFor(view);
      if (view.controlEpoch !== undefined && view.controlEpoch !== runtime.inputControl.getStatus().controlEpoch) {
        return { ok: false, reasonCode: 'stale_control' };
      }
      if (runtime.humanViewerId !== null && runtime.humanViewerId !== view.viewerId) {
        return { ok: false, reasonCode: 'viewer_not_controlling' };
      }
      if (runtime.humanViewerId !== view.viewerId) {
        runtime.humanViewerId = view.viewerId;
        emitController(view);
      }
      return { ok: true };
    },
    isViewerControlling(view) {
      const runtime = runtimes.get(browserViewKey(view));
      return runtime?.humanViewerId === view.viewerId && controllerState(view, runtime).controller === 'human';
    },
    registerViewer(view) {
      const runtime = runtimeFor(view);
      if (view.watchOnly) { runtime.watchers.add(view.viewerId); return; }
      runtime.humanViewers.add(view.viewerId);
      if (adoptSoleHumanViewer(runtime)) emitController(view);
    },
    hasSessionViewer: browserSessionId => [...runtimes.values()]
      .some(runtime => runtime.view.browserSessionId === browserSessionId && runtime.humanViewers.size + runtime.watchers.size > 0),
    async releaseViewerInput(view) {
      const runtime = runtimes.get(browserViewKey(view));
      if (!runtime || runtime.watchers.delete(view.viewerId)) return;
      const wasConnected = runtime.humanViewers.delete(view.viewerId);
      const wasControlling = runtime.humanViewerId === view.viewerId;
      if (!wasControlling && wasConnected && adoptSoleHumanViewer(runtime)) emitController(view);
      // Toolbar commands can hold human control before this viewer sends stream input.
      // Its last stream disconnect is the same withdrawal boundary as a claimed viewer.
      if (!wasControlling && !(wasConnected && runtime.humanViewers.size === 0 && runtime.humanViewerId === null)) return;
      runtime.humanViewerId = null;
      if (runtime.inputControl.getStatus().controller !== 'human') return;
      if (!await releasePhysicalInput(view, runtime, runtime.inputControl.takeOver('owner_disconnected'))) return;
      // A different live viewer may claim control while the old pointer is draining.
      if (runtime.humanViewerId !== null) return;
      if (runtime.inputControl.handBack()) emitController(view);
    },
    async handBack(view) {
      const runtime = runtimeFor(view);
      // Retire the viewer before draining, so no new held input can overtake its release.
      const viewerId = runtime.humanViewerId;
      runtime.humanViewerId = null;
      if (!await releasePhysicalInput(view, runtime, runtime.inputControl.takeOver('user_canceled')) || !runtime.inputControl.handBack()) {
        // Still the same person's, unless another viewer took over meanwhile or this one left.
        if (viewerId !== null && runtime.humanViewers.has(viewerId)) runtime.humanViewerId ??= viewerId;
        return { ok: false };
      }
      emitController(view);
      return { ok: true };
    },
    getStatus(view) {
      const runtime = runtimeFor(view);
      return controllerState(view, runtime);
    },
    closeView,
    dispose() {
      unsubscribeViewLifecycle?.();
      for (const runtime of runtimes.values()) {
        void releasePhysicalInput(runtime.view, runtime, runtime.inputControl.close('owner_disconnected'));
      }
      eventListeners.clear();
      chapterListenersByView.clear();
    },
    getRuntimeStats: () => ({ runtimeCount: runtimes.size }),
    getTimeline(view) {
      const runtime = runtimeFor(view);
      return BrowserAutomationTimelineV1Schema.parse({
        v: 1,
        browserSessionId: view.browserSessionId,
        viewId: view.viewId,
        maxEntries: TIMELINE_MAX_ENTRIES,
        entries: runtime.timeline.map(({ entry }) => entry),
      });
    },
    readReviewActions(view) {
      const runtime = runtimes.get(browserViewKey(view));
      if (!runtime) return [];
      const { timeline, timelineTruncated } = runtime;
      const generation = input.adapter.getNavigationGeneration?.(view);
      const seen = new Set<string>();
      const duplicates = new Set<string>();
      for (const { entry } of timeline) {
        if (seen.has(entry.automationRequestId)) duplicates.add(entry.automationRequestId);
        seen.add(entry.automationRequestId);
      }
      const evidence = new Map<string, BrowserAutomationReviewEvidence>();
      for (const { review, entry } of timeline) {
        if (!review) continue;
        const { requestId, actionId, status } = review;
        // Once the timeline has evicted an entry, the retained IDs alone cannot prove uniqueness.
        if (timelineTruncated || duplicates.has(requestId)) {
          if (!evidence.has(requestId)) evidence.set(requestId, { requestId, actionId, status, ambiguousRequestId: true });
          continue;
        }
        const onCurrentNavigation = !review.refusedBeforeExecution && entry.actionKind === 'check' && entry.navigationGenerationBefore === generation
          && entry.navigationGenerationAfter === generation;
        evidence.set(requestId, { ...review, timelineEntryId: entry.timelineEntryId,
          ...(onCurrentNavigation ? { onCurrentNavigation: true } : {}) });
      }
      return [...evidence.values()];
    },
    getSupportedOperations: () => input.adapter.supportedOperations ?? null,
    subscribeActionChapters(view, listener) {
      const key = browserViewKey(view);
      const listeners = chapterListenersByView.get(key) ?? new Set();
      chapterListenersByView.set(key, listeners);
      listeners.add(listener);
      return () => {
        if (listeners.delete(listener) && listeners.size === 0) chapterListenersByView.delete(key);
      };
    },
    subscribeBrowserEvents(listener) { eventListeners.add(listener); return () => { eventListeners.delete(listener); }; },
  };
}
