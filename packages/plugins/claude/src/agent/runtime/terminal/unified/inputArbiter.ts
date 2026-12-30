import type {
  TerminalInputInjectionResult,
  TerminalInputReadinessV1,
  TerminalPromptInput,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { classifyClaudeUnifiedInjectionFailure } from './injectionFailurePolicy.js';
import { normalizeClaudeUnifiedPromptIdentityText } from './promptIdentity.js';
import type { ClaudeEndedTranscript, ClaudeTranscriptPromptEvidence } from './providerTranscript.js';

export type ClaudeUnifiedInputState =
  | 'queued'
  | 'waiting_for_readiness'
  | 'injecting'
  | 'awaiting_provider_acceptance'
  | 'submitted'
  | 'failed_retryable'
  | 'failed_ambiguous'
  | 'failed_terminal';

export type ClaudeUnifiedPromptAcceptance = Readonly<{
  acceptedAs: 'new_turn' | 'in_flight_steer';
  readinessAtInjection: TerminalInputReadinessV1;
  source?: ClaudeUnifiedProviderAcceptanceEvidence['source'];
  agentTurnId?: string;
  acceptanceEvidenceId?: string;
}>;

export type ClaudeUnifiedProviderAcceptanceEvidence = Readonly<{
  source?: 'prompt_submit' | 'transcript';
  promptText?: string;
  agentTurnId?: string | null;
  acceptanceEvidenceId?: string;
}>;

export type ClaudeUnifiedPromptInjectionFailure = Readonly<{
  input: TerminalPromptInput;
  result: Extract<TerminalInputInjectionResult, { status: 'failed' }>;
  failureState: Extract<ClaudeUnifiedInputState, 'failed_ambiguous' | 'failed_terminal'>;
}>;

export type ClaudeUnifiedPromptDeliveryBlockedReason =
  | 'provider_rejected_before_acceptance'
  | 'provider_unavailable_before_acceptance'
  | 'capture_style_unavailable'
  | 'runtime_config_blocked'
  | 'resume_identity_mismatch'
  | 'terminal_host_unreachable'
  | 'ambiguous_terminal_delivery';

export function isClaudeUnifiedPromptDeliveryBlockReversible(
  reason: ClaudeUnifiedPromptDeliveryBlockedReason,
): boolean {
  return reason === 'runtime_config_blocked'
    || reason === 'provider_unavailable_before_acceptance';
}

export type ClaudeUnifiedPromptTerminalRejection = Readonly<{
  deliveryBlockedReason?: ClaudeUnifiedPromptDeliveryBlockedReason;
}>;

export type ClaudeUnifiedHeadDeliveryBlocker = Readonly<{
  reason: ClaudeUnifiedPromptDeliveryBlockedReason | 'terminal_composer_draft';
}>;

export type ClaudeUnifiedInputArbiterSnapshot = Readonly<{
  queuedCount: number;
  pendingInjectionCount: number;
  terminalCustodyCount: number;
  providerAcceptancePendingCount: number;
  disposed: boolean;
  headInputState: ClaudeUnifiedInputState | null;
  headDeliveryBlocker: ClaudeUnifiedHeadDeliveryBlocker | null;
  lastDeferredReason: string | null;
  lastFailureReason: string | null;
}>;

export type ClaudeUnifiedInputArbiter = Readonly<{
  enqueue(input: TerminalPromptInput): void;
  /**
   * Enqueue a terminal-local control whose successful terminal write is its final acceptance
   * boundary. The returned promise settles only when that write succeeds or the control becomes
   * terminally undeliverable; provider-turn evidence is neither expected nor consumed.
   */
  enqueueTurnNeutralControl(input: TerminalPromptInput): Promise<void>;
  observeReadiness(readiness: TerminalInputReadinessV1): void;
  observeCompaction(event: Readonly<{ phase: 'started' | 'completed' }>): void;
  drain(): Promise<void>;
  hasPromptWriteInFlight(): boolean;
  retirePendingInputs(localIds: readonly string[]): readonly TerminalPromptInput[];
  confirmProviderAcceptance(evidence?: ClaudeUnifiedProviderAcceptanceEvidence): Promise<boolean>;
  hasPendingProviderPrompt(promptText: string): boolean;
  observeTerminalPromptCustody(input: TerminalPromptInput): Promise<boolean>;
  readPendingInputInterruptAndRunLocalId(): string | null;
  claimPendingInputInterruptAndRun(localId: string): boolean;
  observePendingProviderAcceptanceTerminalFailure(
    rejection?: ClaudeUnifiedPromptTerminalRejection,
    retainSubmittedSteers?: boolean,
  ): boolean;
  observeTranscriptPromptEvidence(evidence: ClaudeTranscriptPromptEvidence): void;
  blockHeadBeforeProvider(rejection: Required<ClaudeUnifiedPromptTerminalRejection>): boolean;
  clearHeadBeforeProviderBlock(reason: ClaudeUnifiedPromptDeliveryBlockedReason): boolean;
  rejectHeadBeforeProvider(rejection: Required<ClaudeUnifiedPromptTerminalRejection>): boolean;
  /**
   * User-authorized terminal composer clear wake: the terminal owner has verified that the
   * composer is empty and supplies the fresh writable readiness. The arbiter owns the queued
   * prompt retry scheduling, so the UI never needs a polling loop.
   */
  notifyTerminalComposerCleared(readinessAfterClear: TerminalInputReadinessV1): void;
  snapshot(): ClaudeUnifiedInputArbiterSnapshot;
  retireAfterNativeExit(transcript?: ClaudeEndedTranscript): readonly Readonly<{
    input: TerminalPromptInput;
    type: 'provider_accepted' | 'steer_not_received' | 'rejected_before_write' | 'possible_write';
  }>[];
  dispose(): void;
}>;

type TerminalWakeReason = 'readiness' | 'stale_turn' | 'dialog' | 'retry' | 'mode';

/** Multiplex the terminal's demand-driven wakeups onto the earliest pending deadline. */
export function createClaudeUnifiedTerminalWake() {
  const pending = new Map<TerminalWakeReason, { at: number; run: () => void }>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let armedAt: number | undefined;

  function arm(): void {
    let nextAt: number | undefined;
    for (const { at } of pending.values()) {
      if (nextAt === undefined || at < nextAt) nextAt = at;
    }
    if (nextAt === armedAt) return;
    clearTimeout(timer);
    armedAt = nextAt;
    timer = nextAt === undefined ? undefined : setTimeout(runDue, nextAt - Date.now());
    timer?.unref?.();
  }

  function runDue(): void {
    armedAt = undefined;
    timer = undefined;
    const now = Date.now();
    const due = [...pending].filter(([, job]) => job.at <= now);
    for (const [reason, job] of due) {
      // A prior callback can retire or reschedule the next job.
      if (pending.get(reason) !== job) continue;
      pending.delete(reason);
      job.run();
    }
    arm();
  }

  return {
    has: (reason: TerminalWakeReason): boolean => pending.has(reason),
    schedule(reason: TerminalWakeReason, delayMs: number, run: () => void): void {
      pending.set(reason, { at: Date.now() + delayMs, run });
      arm();
    },
    cancel(reason: TerminalWakeReason): void {
      if (pending.delete(reason)) arm();
    },
  };
}

export type ClaudeUnifiedInputArbiterOptions = Readonly<{
  wake?: ReturnType<typeof createClaudeUnifiedTerminalWake>;
  onPromptDeferred?: (retryAfterMs: number | undefined) => void;
  /** Settle prompt-dependent work while this head is still unwritten. */
  preparePromptWrite?: () => boolean | Promise<boolean>;
  injectPrompt(input: TerminalPromptInput, delivery?: Readonly<{
    resolveDeliveryState: NonNullable<TerminalPromptInput['resolveDeliveryState']>;
  }>): Promise<TerminalInputInjectionResult>;
  onPromptInjected?: (
    input: TerminalPromptInput,
    acceptance: ClaudeUnifiedPromptAcceptance,
    result: Extract<TerminalInputInjectionResult, { status: 'injected' }>,
  ) => void | Promise<void>;
  onPromptAccepted?: (
    input: TerminalPromptInput,
    acceptance: ClaudeUnifiedPromptAcceptance,
  ) => void | Promise<void>;
  onPendingDeliveryDelayed?: (input: TerminalPromptInput) => void;
  onPromptTerminallyRejectedBeforeProvider?: (
    input: TerminalPromptInput,
    result: Extract<TerminalInputInjectionResult, { status: 'failed' }>,
    rejection?: ClaudeUnifiedPromptTerminalRejection,
  ) => void | Promise<void>;
  resolvePromptTerminalRejection?: (
    input: TerminalPromptInput,
    result: Extract<TerminalInputInjectionResult, { status: 'failed' }>,
  ) => ClaudeUnifiedPromptTerminalRejection | null | undefined;
  onInjectionFailure?: (failure: ClaudeUnifiedPromptInjectionFailure) => void;
  /**
   * Undeliverable-input handback (ported HF-2 / F-1): inputs still queued when the arbiter is
   * disposed — including a failed head and the awaiting-provider-acceptance head (duplicate-attempt
   * direction; dedupe absorbs, silent loss does not) — and inputs enqueued after dispose are handed
   * back in FIFO order instead of being dropped. The caller re-pends them (e.g. message queue
   * unshift) so a respawn/relaunch can deliver them.
   */
  onUndeliverableInputs?: (inputs: readonly TerminalPromptInput[]) => void;
  onPendingInputInterruptAndRunLocalIdChange?: (localId: string | null) => void;
}>;

type PendingProviderAcceptance = {
  input: TerminalPromptInput;
  acceptance: ClaudeUnifiedPromptAcceptance;
  writeStartedAt: number;
  transcriptEvidence?: {
    binding: ClaudeTranscriptPromptEvidence['binding'];
    enqueues: number;
    accepted: boolean;
  };
};

const PENDING_DELIVERY_NOTICE_MS = 120_000;
const DEFAULT_INJECTION_RETRY_BASE_DELAY_MS = 250;

function isDeferredReadiness(status: TerminalInputReadinessV1['status']): boolean {
  return status !== 'writable'
    && status !== 'failed_retryable'
    && status !== 'failed_ambiguous'
    && status !== 'failed_terminal';
}

function buildProviderAcceptanceTimeoutResult(
  readiness: TerminalInputReadinessV1 | null,
): Extract<TerminalInputInjectionResult, { status: 'failed' }> {
  return {
    status: 'failed',
    reason: 'ambiguous_provider_acceptance',
    phase: 'after_enter_unknown',
    recoverable: true,
    duplicateRisk: 'likely',
    observedAt: Date.now(),
    ...(readiness?.hostKind ? { hostKind: readiness.hostKind } : {}),
    ...(readiness?.hostSessionName ? { hostSessionName: readiness.hostSessionName } : {}),
    ...(readiness?.paneId ? { paneId: readiness.paneId } : {}),
  };
}

function promptTextMatchesQueuedInput(
  input: TerminalPromptInput,
  normalizedEvidence: string | undefined,
): boolean {
  if (normalizedEvidence === undefined) return true;
  if (normalizedEvidence.length === 0) return false;
  return normalizeClaudeUnifiedPromptIdentityText(input.text) === normalizedEvidence;
}

export function hasCanonicalPendingOwner(input: TerminalPromptInput): boolean {
  if (input.origin.kind !== 'ui_pending') return false;
  if (input.origin.localIds?.some((localId) => (
    typeof localId === 'string' && localId.trim().length > 0
  )) === true) {
    return true;
  }
  if (
    typeof input.origin.userMessageSeq === 'number' &&
    Number.isInteger(input.origin.userMessageSeq) &&
    input.origin.userMessageSeq >= 0
  ) {
    return true;
  }
  return input.origin.userMessageSeqs?.some((seq) => (
    Number.isInteger(seq) && seq >= 0
  )) === true;
}

function resolveReadinessDeliveryBlocker(
  readiness: TerminalInputReadinessV1 | null,
): ClaudeUnifiedHeadDeliveryBlocker | null {
  if (!readiness) return null;
  if (readiness.status === 'defer_user_typing' && readiness.reason === 'user_draft') {
    return { reason: 'terminal_composer_draft' };
  }
  if (readiness.status === 'defer_provider_starting' && readiness.reason === 'capture_style_unavailable') {
    return { reason: 'capture_style_unavailable' };
  }
  if (readiness.status === 'defer_provider_starting' && readiness.reason === 'provider_unavailable') {
    return { reason: 'provider_unavailable_before_acceptance' };
  }
  return null;
}

function buildTerminalRejectedBeforeProviderResult(
  readiness: TerminalInputReadinessV1 | null,
  rejection: Required<ClaudeUnifiedPromptTerminalRejection>,
): Extract<TerminalInputInjectionResult, { status: 'failed' }> {
  return {
    status: 'failed',
    reason: 'unsupported',
    phase: 'readiness',
    recoverable: false,
    duplicateRisk: 'none',
    observedAt: Date.now(),
    diagnostic: rejection.deliveryBlockedReason,
    ...(readiness?.hostKind ? { hostKind: readiness.hostKind } : {}),
    ...(readiness?.hostSessionName ? { hostSessionName: readiness.hostSessionName } : {}),
    ...(readiness?.paneId ? { paneId: readiness.paneId } : {}),
  };
}

export function createClaudeUnifiedInputArbiter(
  options: ClaudeUnifiedInputArbiterOptions,
): ClaudeUnifiedInputArbiter {
  const queue: TerminalPromptInput[] = [];
  let disposed = false;
  let readiness: TerminalInputReadinessV1 | null = null;
  let headInputState: ClaudeUnifiedInputState | null = null;
  let lastDeferredReason: string | null = null;
  let lastFailureReason: string | null = null;
  let compactionActive = false;
  const wake = options.wake ?? createClaudeUnifiedTerminalWake();
  let pendingDeliveryNoticeTimer: ReturnType<typeof setTimeout> | undefined;
  let drainInFlight: Promise<void> | null = null;
  let pendingProviderAcceptance: PendingProviderAcceptance | null = null;
  let injectingProviderAcceptance: PendingProviderAcceptance | null = null;
  let providerAcceptanceObservedDuringInjection: PendingProviderAcceptance | null = null;
  let retainedHeadDeliveryBlocker: Readonly<{
    input: TerminalPromptInput;
    reason: ClaudeUnifiedPromptDeliveryBlockedReason;
  }> | null = null;
  const providerAcceptanceUnknownTerminalInputs = new Set<TerminalPromptInput>();
  // Closed evidence must outlive retired inputs: durable ambiguous attempts have no expiry.
  const closedAcceptanceEvidenceIds = new Set<string>();
  const terminalCustodyInputs = new Set<TerminalPromptInput>();
  const terminalCustodyAcceptances: PendingProviderAcceptance[] = [];
  // Claude's TUI can retain several in-flight steers before consuming any of them. Keep those
  // submitted inputs correlated in FIFO order while allowing the injection queue to continue.
  const submittedSteerAcceptances: PendingProviderAcceptance[] = [];
  const turnNeutralControlInputs = new WeakSet<TerminalPromptInput>();
  const turnNeutralControlWaiters = new Map<TerminalPromptInput, Readonly<{
    resolve: () => void;
    reject: (error: Error) => void;
  }>>();
  const interruptRequestedInputs = new WeakSet<object>();
  let publishedPendingInputInterruptAndRunLocalId: string | null | undefined;

  function readPendingInputInterruptAndRunLocalId(): string | null {
    if (disposed || !readiness?.activeTurnId) return null;
    const custodyHead = terminalCustodyAcceptances[0];
    if (!custodyHead || custodyHead.acceptance.acceptedAs !== 'in_flight_steer') return null;
    if (interruptRequestedInputs.has(custodyHead.input)) return null;
    const localIds = custodyHead.input.origin.localIds;
    return localIds?.length === 1 && typeof localIds[0] === 'string' && localIds[0].trim().length > 0
      ? localIds[0].trim()
      : null;
  }

  function publishPendingInputInterruptAndRunLocalId(): void {
    const localId = readPendingInputInterruptAndRunLocalId();
    if (publishedPendingInputInterruptAndRunLocalId === localId) return;
    publishedPendingInputInterruptAndRunLocalId = localId;
    options.onPendingInputInterruptAndRunLocalIdChange?.(localId);
  }

  function claimPendingInputInterruptAndRun(localId: string): boolean {
    if (readPendingInputInterruptAndRunLocalId() !== localId) return false;
    const custodyHead = terminalCustodyAcceptances[0];
    if (!custodyHead) return false;
    interruptRequestedInputs.add(custodyHead.input);
    publishPendingInputInterruptAndRunLocalId();
    return true;
  }

  const providerAcceptancePendingCount = (): number =>
    terminalCustodyAcceptances.length +
    submittedSteerAcceptances.length +
    (pendingProviderAcceptance ? 1 : 0);

  const pendingInjectionCount = (): number =>
    queue.reduce((count, input) => {
      if (pendingProviderAcceptance?.input === input) return count;
      if (providerAcceptanceUnknownTerminalInputs.has(input)) return count;
      return count + 1;
    }, 0);

  function snapshot(): ClaudeUnifiedInputArbiterSnapshot {
    return {
      queuedCount: queue.length + terminalCustodyAcceptances.length + submittedSteerAcceptances.length,
      pendingInjectionCount: pendingInjectionCount(),
      terminalCustodyCount: terminalCustodyAcceptances.length,
      providerAcceptancePendingCount: providerAcceptancePendingCount(),
      disposed,
      headInputState,
      headDeliveryBlocker: retainedHeadDeliveryBlocker
        ? { reason: retainedHeadDeliveryBlocker.reason }
        : queue.length > 0 ? resolveReadinessDeliveryBlocker(readiness) : null,
      lastDeferredReason,
      lastFailureReason,
    };
  }

  function clearRetryTimer(): void {
    wake.cancel('retry');
  }

  function settleTurnNeutralControl(input: TerminalPromptInput, error?: Error): void {
    const waiter = turnNeutralControlWaiters.get(input);
    if (!waiter) return;
    turnNeutralControlWaiters.delete(input);
    if (error) waiter.reject(error);
    else waiter.resolve();
  }

  function turnNeutralControlFailure(result: Extract<TerminalInputInjectionResult, { status: 'failed' }>): Error {
    return new Error(`claude_unified_terminal_control_injection_failed: ${result.reason}`);
  }

  function scheduleRetry(retryAfterMs: number): void {
    wake.schedule('retry', retryAfterMs, () => {
      void drain().catch(() => undefined);
    });
  }

  function clearInjectionAcceptanceForInput(input: TerminalPromptInput): void {
    if (injectingProviderAcceptance?.input === input) {
      injectingProviderAcceptance = null;
    }
    if (providerAcceptanceObservedDuringInjection?.input === input) {
      providerAcceptanceObservedDuringInjection = null;
    }
  }

  function removeTerminalCustodyAcceptance(input: TerminalPromptInput): PendingProviderAcceptance | null {
    const index = terminalCustodyAcceptances.findIndex((pending) => pending.input === input);
    if (index < 0) return null;
    const [pending] = terminalCustodyAcceptances.splice(index, 1);
    return pending ?? null;
  }

  function removeSubmittedSteerAcceptance(input: TerminalPromptInput): PendingProviderAcceptance | null {
    const index = submittedSteerAcceptances.findIndex((pending) => pending.input === input);
    if (index < 0) return null;
    const [pending] = submittedSteerAcceptances.splice(index, 1);
    return pending ?? null;
  }

  function notifyPromptTerminallyRejectedBeforeProvider(
    input: TerminalPromptInput,
    result: Extract<TerminalInputInjectionResult, { status: 'failed' }>,
    rejection: ClaudeUnifiedPromptTerminalRejection | undefined,
  ): void {
    if (!rejection?.deliveryBlockedReason) return;
    try {
      const notification = options.onPromptTerminallyRejectedBeforeProvider?.(input, result, rejection);
      void Promise.resolve(notification).catch(() => undefined);
    } catch {
      // Rejection notification is best-effort and must never mask the terminal failure.
    }
  }

  async function terminalizeUnwrittenInput(
    input: TerminalPromptInput,
    result: Extract<TerminalInputInjectionResult, { status: 'failed' }>,
    rejection?: ClaudeUnifiedPromptTerminalRejection,
  ): Promise<void> {
    queue.shift();
    lastDeferredReason = null;
    headInputState = queue.length > 0 ? 'queued' : null;
    if (!turnNeutralControlInputs.has(input)) {
      await options.onPromptTerminallyRejectedBeforeProvider?.(input, result, rejection);
    }
    settleTurnNeutralControl(input, turnNeutralControlFailure(result));
    if (!turnNeutralControlInputs.has(input)) {
      options.onInjectionFailure?.({ input, result, failureState: 'failed_terminal' });
    }
  }

  function resolvePromptTerminalRejection(
    input: TerminalPromptInput,
    result: Extract<TerminalInputInjectionResult, { status: 'failed' }>,
    explicitRejection: ClaudeUnifiedPromptTerminalRejection | undefined,
  ): ClaudeUnifiedPromptTerminalRejection | undefined {
    if (explicitRejection?.deliveryBlockedReason) return explicitRejection;
    const resolved = options.resolvePromptTerminalRejection?.(input, result) ?? undefined;
    return resolved?.deliveryBlockedReason ? resolved : undefined;
  }

  function terminalizeTerminalCustodyAcceptance(
    input: TerminalPromptInput,
    result: Extract<TerminalInputInjectionResult, { status: 'failed' }>,
    rejection?: ClaudeUnifiedPromptTerminalRejection,
  ): void {
    const pending = removeTerminalCustodyAcceptance(input);
    if (!pending) return;
    terminalCustodyInputs.delete(input);
    providerAcceptanceUnknownTerminalInputs.add(input);
    lastFailureReason = result.reason;
    headInputState = 'failed_terminal';
    notifyPromptTerminallyRejectedBeforeProvider(
      input,
      result,
      resolvePromptTerminalRejection(input, result, rejection),
    );
    options.onInjectionFailure?.({
      input,
      result,
      failureState: 'failed_terminal',
    });
  }

  function createPromptAcceptance(): ClaudeUnifiedPromptAcceptance {
    return {
      acceptedAs: readiness?.activeTurnId ? 'in_flight_steer' : 'new_turn',
      readinessAtInjection: readiness ?? {
        status: 'defer_host_not_ready',
        observedAt: Date.now(),
      },
    };
  }

  function withProviderEvidence(
    acceptance: ClaudeUnifiedPromptAcceptance,
    evidence: ClaudeUnifiedProviderAcceptanceEvidence | undefined,
  ): ClaudeUnifiedPromptAcceptance {
    const agentTurnId = evidence?.agentTurnId?.trim();
    return {
      ...acceptance,
      ...(evidence?.source ? { source: evidence.source } : {}),
      ...(agentTurnId ? { agentTurnId } : {}),
      ...(evidence?.acceptanceEvidenceId ? { acceptanceEvidenceId: evidence.acceptanceEvidenceId } : {}),
    };
  }

  function readProviderAcceptanceHolders(): readonly PendingProviderAcceptance[] {
    const activeWrite = pendingProviderAcceptance
      ?? (injectingProviderAcceptance?.input === queue[0] ? injectingProviderAcceptance : null);
    return [
      ...terminalCustodyAcceptances,
      ...submittedSteerAcceptances,
      ...(activeWrite && !turnNeutralControlInputs.has(activeWrite.input) ? [activeWrite] : []),
    ];
  }

  function observeTranscriptPromptEvidence(evidence: ClaudeTranscriptPromptEvidence): void {
    const text = normalizeClaudeUnifiedPromptIdentityText(evidence.text);
    const matches = readProviderAcceptanceHolders().filter(({ input }) => promptTextMatchesQueuedInput(input, text));
    if (matches.length !== 1) return;
    const [holder] = matches;
    if (holder.acceptance.acceptedAs !== 'in_flight_steer' || evidence.observedAtMs < holder.writeStartedAt) return;
    if (holder.transcriptEvidence?.binding !== evidence.binding) {
      holder.transcriptEvidence = { binding: evidence.binding, enqueues: 0, accepted: false };
    }
    if (evidence.type === 'enqueue') holder.transcriptEvidence.enqueues += 1;
    else holder.transcriptEvidence.accepted = true;
  }

  async function acceptHeadPrompt(evidence?: ClaudeUnifiedProviderAcceptanceEvidence): Promise<boolean> {
    const evidenceId = evidence?.acceptanceEvidenceId;
    if (evidenceId && closedAcceptanceEvidenceIds.has(evidenceId)) return false;
    const closeEvidence = () => {
      if (evidenceId) closedAcceptanceEvidenceIds.add(evidenceId);
    };
    const normalizedEvidence = typeof evidence?.promptText === 'string'
      ? normalizeClaudeUnifiedPromptIdentityText(evidence.promptText)
      : undefined;
    if (normalizedEvidence !== undefined) {
      const matchingInputs = new Set<TerminalPromptInput>();
      for (const { input } of readProviderAcceptanceHolders()) {
        if (promptTextMatchesQueuedInput(input, normalizedEvidence)) matchingInputs.add(input);
      }
      // Native prompt_submitted evidence has text/turn identity but no Pending localId. More than
      // one text match is therefore ambiguous: FIFO selection could settle a neighbor on duplicate
      // evidence. A later exact identity source may still resolve either input.
      if (matchingInputs.size !== 1) {
        // An unknown prompt can arrive before registration. Only ambiguity closes its proof.
        if (matchingInputs.size > 1) closeEvidence();
        return false;
      }
    }
    const terminalCustodyAcceptance = terminalCustodyAcceptances[0];
    if (terminalCustodyAcceptance) {
      if (evidence?.source === 'prompt_submit' && terminalCustodyAcceptance.acceptance.acceptedAs === 'in_flight_steer') return false;
      if (!promptTextMatchesQueuedInput(terminalCustodyAcceptance.input, normalizedEvidence)) return false;
      closeEvidence();
      terminalCustodyAcceptances.shift();
      await acceptPrompt({
        ...terminalCustodyAcceptance,
        acceptance: withProviderEvidence(terminalCustodyAcceptance.acceptance, evidence),
      });
      return true;
    }

    const submittedSteerAcceptance = submittedSteerAcceptances[0];
    if (submittedSteerAcceptance) {
      if (evidence?.source === 'prompt_submit' && submittedSteerAcceptance.acceptance.acceptedAs === 'in_flight_steer') return false;
      if (!promptTextMatchesQueuedInput(submittedSteerAcceptance.input, normalizedEvidence)) return false;
      closeEvidence();
      submittedSteerAcceptances.shift();
      await acceptPrompt({
        ...submittedSteerAcceptance,
        acceptance: withProviderEvidence(submittedSteerAcceptance.acceptance, evidence),
      });
      return true;
    }

    const pending = pendingProviderAcceptance;
    if (!pending) {
      const injecting = injectingProviderAcceptance;
      if (!injecting || turnNeutralControlInputs.has(injecting.input) || queue[0] !== injecting.input) return false;
      if (evidence?.source === 'prompt_submit' && injecting.acceptance.acceptedAs === 'in_flight_steer') return false;
      if (!promptTextMatchesQueuedInput(injecting.input, normalizedEvidence)) return false;
      closeEvidence();
      providerAcceptanceObservedDuringInjection = {
        ...injecting,
        acceptance: withProviderEvidence(injecting.acceptance, evidence),
      };
      // Native acceptance is authoritative even before the OS write returns.
      // Publish it now so subsequent native terminal evidence follows turn-start;
      // retaining the witness also lets the in-flight writer observe acceptance.
      queue.shift();
      await acceptPrompt(providerAcceptanceObservedDuringInjection);
      return true;
    }
    if (queue[0] !== pending.input) return false;
    if (evidence?.source === 'prompt_submit' && pending.acceptance.acceptedAs === 'in_flight_steer') return false;
    if (!promptTextMatchesQueuedInput(pending.input, normalizedEvidence)) return false;

    closeEvidence();
    queue.shift();
    await acceptPrompt({
      ...pending,
      acceptance: withProviderEvidence(pending.acceptance, evidence),
    });
    return true;
  }

  async function acceptPrompt(pending: PendingProviderAcceptance): Promise<void> {
    const redriveMatchingPrompt = lastDeferredReason === 'matching_prompt_awaiting_provider_acceptance';
    if (pendingProviderAcceptance?.input === pending.input) {
      pendingProviderAcceptance = null;
    }
    providerAcceptanceUnknownTerminalInputs.delete(pending.input);
    terminalCustodyInputs.delete(pending.input);
    removeSubmittedSteerAcceptance(pending.input);
    removeTerminalCustodyAcceptance(pending.input);
    lastDeferredReason = null;
    lastFailureReason = null;
    headInputState = 'submitted';
    await options.onPromptAccepted?.(pending.input, pending.acceptance);
    if (pendingProviderAcceptance || submittedSteerAcceptances.length > 0) {
      headInputState = 'awaiting_provider_acceptance';
    } else if (queue.length > 0) {
      headInputState = 'queued';
    }
    if (redriveMatchingPrompt && !disposed && queue.length > 0) scheduleRetry(0);
  }

  async function observeTerminalPromptCustody(input: TerminalPromptInput): Promise<boolean> {
    if (disposed) return false;
    const currentAcceptance = pendingProviderAcceptance?.input === input
      ? pendingProviderAcceptance
      : submittedSteerAcceptances.find((pending) => pending.input === input) ?? null;
    if (!currentAcceptance) return false;

    if (pendingProviderAcceptance?.input === input) {
      if (queue[0] !== input) return false;
      queue.shift();
      pendingProviderAcceptance = null;
    } else {
      removeSubmittedSteerAcceptance(input);
    }
    terminalCustodyInputs.add(input);
    terminalCustodyAcceptances.push(currentAcceptance);
    lastFailureReason = null;
    headInputState = 'awaiting_provider_acceptance';
    if (queue.length > 0) scheduleRetry(0);
    return true;
  }

  function observePendingProviderAcceptanceTerminalFailure(
    rejection?: ClaudeUnifiedPromptTerminalRejection,
    retainSubmittedSteers = false,
  ): boolean {
    if (disposed) return false;
    if (submittedSteerAcceptances.length > 0) {
      const submitted = submittedSteerAcceptances.splice(0, submittedSteerAcceptances.length);
      for (const acceptance of submitted) {
        terminalCustodyInputs.add(acceptance.input);
        terminalCustodyAcceptances.push(acceptance);
      }
    }
    const terminalCustodyAcceptance = terminalCustodyAcceptances.find(
      ({ acceptance }) => !retainSubmittedSteers || acceptance.acceptedAs !== 'in_flight_steer',
    );
    if (terminalCustodyAcceptance) {
      const result = buildProviderAcceptanceTimeoutResult(readiness);
      const resolvedRejection = resolvePromptTerminalRejection(
        terminalCustodyAcceptance.input,
        result,
        rejection,
      );
      if (resolvedRejection?.deliveryBlockedReason
        && resolvedRejection.deliveryBlockedReason !== 'ambiguous_terminal_delivery') {
        terminalizeTerminalCustodyAcceptance(
          terminalCustodyAcceptance.input,
          result,
          resolvedRejection,
        );
        return true;
      }
      lastFailureReason = result.reason;
      headInputState = 'awaiting_provider_acceptance';
      options.onInjectionFailure?.({
        input: terminalCustodyAcceptance.input,
        result,
        failureState: 'failed_ambiguous',
      });
      return true;
    }
    const pending = pendingProviderAcceptance;
    if (!pending || queue[0] !== pending.input
      || (retainSubmittedSteers && pending.acceptance.acceptedAs === 'in_flight_steer')) return false;

    const { input } = pending;
    const result = buildProviderAcceptanceTimeoutResult(readiness);
    const resolvedRejection = resolvePromptTerminalRejection(input, result, rejection);
    if (!resolvedRejection?.deliveryBlockedReason
      || resolvedRejection.deliveryBlockedReason === 'ambiguous_terminal_delivery') {
      queue.shift();
      if (pendingProviderAcceptance?.input === input) {
        pendingProviderAcceptance = null;
      }
      terminalCustodyInputs.add(input);
      terminalCustodyAcceptances.push(pending);
      lastFailureReason = result.reason;
      headInputState = queue.length > 0 ? 'queued' : 'awaiting_provider_acceptance';
      options.onInjectionFailure?.({
        input,
        result,
        failureState: 'failed_ambiguous',
      });
      if (queue.length > 0) scheduleRetry(0);
      return true;
    }
    if (pendingProviderAcceptance?.input === input) {
      pendingProviderAcceptance = null;
    }
    providerAcceptanceUnknownTerminalInputs.add(input);
    lastFailureReason = result.reason;
    headInputState = 'failed_terminal';
    notifyPromptTerminallyRejectedBeforeProvider(
      input,
      result,
      resolvedRejection,
    );
    options.onInjectionFailure?.({
      input,
      result,
      failureState: 'failed_terminal',
    });
    return true;
  }

  function rejectHeadBeforeProvider(
    rejection: Required<ClaudeUnifiedPromptTerminalRejection>,
  ): boolean {
    if (disposed) return false;
    const input = queue[0];
    if (!input) return false;
    if (!hasCanonicalPendingOwner(input)) return false;
    if (pendingProviderAcceptance?.input === input || injectingProviderAcceptance?.input === input) return false;
    if (retainedHeadDeliveryBlocker?.input === input) return false;

    queue.shift();
    clearRetryTimer();
    lastDeferredReason = null;
    lastFailureReason = rejection.deliveryBlockedReason;
    headInputState = queue.length > 0 ? 'queued' : 'failed_terminal';
    notifyPromptTerminallyRejectedBeforeProvider(
      input,
      buildTerminalRejectedBeforeProviderResult(readiness, rejection),
      rejection,
    );
    if (queue.length > 0) scheduleRetry(0);
    return true;
  }

  function blockHeadBeforeProvider(
    rejection: Required<ClaudeUnifiedPromptTerminalRejection>,
  ): boolean {
    if (disposed) return false;
    if (!isClaudeUnifiedPromptDeliveryBlockReversible(rejection.deliveryBlockedReason)) return false;
    const input = queue[0];
    if (!input || !hasCanonicalPendingOwner(input)) return false;
    if (pendingProviderAcceptance?.input === input || injectingProviderAcceptance?.input === input) return false;
    if (retainedHeadDeliveryBlocker?.input === input) return false;

    clearRetryTimer();
    retainedHeadDeliveryBlocker = { input, reason: rejection.deliveryBlockedReason };
    lastFailureReason = rejection.deliveryBlockedReason;
    headInputState = 'waiting_for_readiness';
    notifyPromptTerminallyRejectedBeforeProvider(
      input,
      buildTerminalRejectedBeforeProviderResult(readiness, rejection),
      rejection,
    );
    return true;
  }

  function clearHeadBeforeProviderBlock(reason: ClaudeUnifiedPromptDeliveryBlockedReason): boolean {
    if (disposed) return false;
    const retained = retainedHeadDeliveryBlocker;
    if (!retained || retained.reason !== reason || queue[0] !== retained.input) return false;

    retainedHeadDeliveryBlocker = null;
    lastDeferredReason = null;
    lastFailureReason = null;
    headInputState = 'queued';
    if (!pendingProviderAcceptance) scheduleRetry(0);
    return true;
  }

  function retirePendingInputs(localIds: readonly string[]): readonly TerminalPromptInput[] {
    if (disposed) return [];
    const retiredIds = new Set(localIds);
    const candidates = new Set([
      ...queue,
      ...terminalCustodyAcceptances.map(({ input }) => input),
      ...submittedSteerAcceptances.map(({ input }) => input),
    ]);
    const retired: TerminalPromptInput[] = [];
    for (const input of candidates) {
      if (input.origin.kind !== 'ui_pending' || !input.origin.localIds?.length) continue;
      if (!input.origin.localIds.every((localId) => retiredIds.has(localId))) continue;
      const index = queue.indexOf(input);
      if (index >= 0) queue.splice(index, 1);
      if (pendingProviderAcceptance?.input === input) pendingProviderAcceptance = null;
      if (retainedHeadDeliveryBlocker?.input === input) retainedHeadDeliveryBlocker = null;
      removeTerminalCustodyAcceptance(input);
      removeSubmittedSteerAcceptance(input);
      terminalCustodyInputs.delete(input);
      providerAcceptanceUnknownTerminalInputs.delete(input);
      retired.push(input);
    }
    if (retired.length > 0) {
      lastFailureReason = null;
      lastDeferredReason = null;
      headInputState = queue.length > 0 ? 'queued' : null;
      publishPendingInputInterruptAndRunLocalId();
      if (queue.length > 0) scheduleRetry(0);
    }
    return retired;
  }

  async function drainQueue(): Promise<void> {
    clearRetryTimer();
    while (!disposed && queue.length > 0) {
      if (pendingProviderAcceptance) {
        headInputState = 'awaiting_provider_acceptance';
        return;
      }
      if (retainedHeadDeliveryBlocker?.input === queue[0]) {
        headInputState = 'waiting_for_readiness';
        return;
      }
      if (compactionActive) {
        lastDeferredReason = 'compaction';
        headInputState = 'waiting_for_readiness';
        return;
      }
      if (headInputState === 'failed_ambiguous' || headInputState === 'failed_terminal') {
        return;
      }

      const currentReadiness = readiness;
      if (!currentReadiness || isDeferredReadiness(currentReadiness.status)) {
        lastDeferredReason = currentReadiness?.status ?? 'defer_host_not_ready';
        headInputState = 'waiting_for_readiness';
        return;
      }
      if (currentReadiness.status === 'failed_ambiguous') {
        headInputState = 'failed_ambiguous';
        lastFailureReason = currentReadiness.reason ?? currentReadiness.status;
        return;
      }
      if (currentReadiness.status === 'failed_terminal') {
        lastFailureReason = currentReadiness.reason ?? currentReadiness.status;
        const rejection = {
          deliveryBlockedReason: currentReadiness.reason === 'resume_identity_mismatch'
            ? 'resume_identity_mismatch'
            : currentReadiness.reason?.startsWith('provider_refused_start:')
              ? 'provider_rejected_before_acceptance'
              : 'terminal_host_unreachable',
        } satisfies Required<ClaudeUnifiedPromptTerminalRejection>;
        // No terminal write has begun. Reuse the same rejection/settlement owner as
        // deterministic pre-write injection failure, including turn-neutral controls.
        await terminalizeUnwrittenInput(queue[0], {
          ...buildTerminalRejectedBeforeProviderResult(currentReadiness, rejection),
          reason: currentReadiness.reason === 'pane_dead' ? 'pane_dead' : 'unsupported',
          observedAt: currentReadiness.observedAt,
          diagnostic: lastFailureReason,
        }, rejection);
        if (queue.length > 0) continue;
        return;
      }
      if (currentReadiness.status === 'failed_retryable') {
        headInputState = 'failed_retryable';
        lastFailureReason = currentReadiness.reason ?? currentReadiness.status;
        return;
      }

      const input = queue[0];
      if (!turnNeutralControlInputs.has(input)
        && (terminalCustodyAcceptances.length > 0 || submittedSteerAcceptances.length > 0)) {
        // Plain native user rows provide text and a provider identity, but no Pending localId.
        // Keep equal prompts distinguishable by leaving the next one unwritten until acceptance.
        const promptText = normalizeClaudeUnifiedPromptIdentityText(input.text);
        if (promptText && readProviderAcceptanceHolders().some(({ input: holder }) => (
          normalizeClaudeUnifiedPromptIdentityText(holder.text) === promptText
        ))) {
          lastDeferredReason = 'matching_prompt_awaiting_provider_acceptance';
          lastFailureReason = null;
          headInputState = 'waiting_for_readiness';
          return;
        }
      }
      const preparation = turnNeutralControlInputs.has(input) ? true : options.preparePromptWrite?.() ?? true;
      if (preparation !== true) {
        const mayWrite = preparation === false ? false : await preparation;
        if (disposed || queue[0] !== input || retainedHeadDeliveryBlocker?.input === input) continue;
        if (!mayWrite || readiness?.status !== 'writable') {
          headInputState = 'waiting_for_readiness';
          return;
        }
      }
      const acceptance = createPromptAcceptance();
      const injectionAcceptance: PendingProviderAcceptance = { input, acceptance, writeStartedAt: Date.now() };
      headInputState = 'injecting';
      injectingProviderAcceptance = injectionAcceptance;
      clearTimeout(pendingDeliveryNoticeTimer);
      if (options.onPendingDeliveryDelayed && hasCanonicalPendingOwner(input) && acceptance.acceptedAs === 'new_turn') {
        // The terminal write itself may be waiting for a redraw. A notice must never
        // convert that wait into permission to submit or replay uncertain input.
        pendingDeliveryNoticeTimer = setTimeout(() => {
          if (providerAcceptanceObservedDuringInjection?.input === input) return;
          if (injectingProviderAcceptance !== injectionAcceptance && pendingProviderAcceptance !== injectionAcceptance) return;
          options.onPendingDeliveryDelayed?.(input);
        }, PENDING_DELIVERY_NOTICE_MS);
        pendingDeliveryNoticeTimer.unref?.();
      }
      let result: TerminalInputInjectionResult;
      try {
        result = await options.injectPrompt(input, {
          resolveDeliveryState: () => {
            if (providerAcceptanceObservedDuringInjection?.input === input) return 'accepted';
            if (disposed || !queue.includes(input)) return 'retired';
            return null;
          },
        });
      } catch (error) {
        clearInjectionAcceptanceForInput(input);
        throw error;
      }
      if (injectingProviderAcceptance?.input === input) {
        injectingProviderAcceptance = null;
      }

      // Native acceptance or host retirement can arrive while the terminal write is in flight.
      // Neither leaves terminal custody to recreate from the write result.
      if (!queue.includes(input)) {
        // An empty capture from before a dismissed paste appeared cannot authorize the next
        // write. Let the existing readiness path clear any now-visible own draft first.
        if (result.status === 'failed' && result.phase === 'after_write_before_enter') readiness = null;
        clearInjectionAcceptanceForInput(input);
        continue;
      }

      if (result.status === 'injected') {
        lastDeferredReason = null;
        lastFailureReason = null;
        if (turnNeutralControlInputs.has(input)) {
          queue.shift();
          headInputState = queue.length > 0 ? 'queued' : 'submitted';
          settleTurnNeutralControl(input);
          if (queue.length > 0) continue;
          return;
        }
        pendingProviderAcceptance = injectionAcceptance;
        headInputState = 'awaiting_provider_acceptance';
        await options.onPromptInjected?.(input, acceptance, result);
        if (acceptance.acceptedAs === 'in_flight_steer') {
          // The callback can replay provider evidence that already removed this prompt, or move
          // it into terminal custody. In either case the current queue head belongs to someone else.
          if (pendingProviderAcceptance !== injectionAcceptance) continue;
          queue.shift();
          pendingProviderAcceptance = null;
          submittedSteerAcceptances.push(injectionAcceptance);
          headInputState = queue.length > 0 ? 'queued' : 'awaiting_provider_acceptance';
          if (queue.length > 0) continue;
        }
        return;
      }

      clearInjectionAcceptanceForInput(input);
      if (result.status === 'deferred') {
        // The terminal found the pre-write capture stale. Only a new observation can admit this write.
        readiness = null;
        lastDeferredReason = result.reason;
        headInputState = 'waiting_for_readiness';
        options.onPromptDeferred?.(result.retryAfterMs);
        return;
      }

      lastFailureReason = result.reason;
      const action = classifyClaudeUnifiedInjectionFailure(result);

      if (action.kind === 'retry') {
        headInputState = 'failed_retryable';
        // Only the transport's recoverable, no-duplicate-risk failures reach this branch.
        // Keep the input until it succeeds or its owner retires/disposes it; attempt count
        // cannot turn a no-write failure into a terminal one.
        scheduleRetry(DEFAULT_INJECTION_RETRY_BASE_DELAY_MS);
        return;
      }
      if (action.kind === 'await_provider_confirmation') {
        if (turnNeutralControlInputs.has(input)) {
          queue.shift();
          clearInjectionAcceptanceForInput(input);
          headInputState = queue.length > 0 ? 'queued' : 'failed_ambiguous';
          settleTurnNeutralControl(input, turnNeutralControlFailure(result));
          if (queue.length > 0) continue;
          return;
        }
        pendingProviderAcceptance = injectionAcceptance;
        providerAcceptanceUnknownTerminalInputs.add(input);
        headInputState = 'awaiting_provider_acceptance';
        return;
      }
      if (action.kind === 'handoff_ambiguous_failure') {
        queue.shift();
        // A failed paste can now be visible even if the earlier readiness capture was empty.
        if (queue.length > 0 && result.phase === 'after_write_before_enter') readiness = null;
        lastDeferredReason = null;
        headInputState = queue.length > 0 ? 'queued' : null;
        if (!turnNeutralControlInputs.has(input)) {
          options.onInjectionFailure?.({
            input,
            result,
            failureState: 'failed_ambiguous',
          });
        }
        settleTurnNeutralControl(input, turnNeutralControlFailure(result));
        if (queue.length > 0) continue;
        return;
      }

      const paneWasAlreadyClosed = result.phase === 'liveness' && result.reason === 'pane_dead';
      const rejectedBeforeWrite = result.phase === 'before_write' && (
        result.reason === 'invalid_prompt_text' || result.reason === 'unsupported' || turnNeutralControlInputs.has(input)
      );
      if (result.duplicateRisk === 'none' && (paneWasAlreadyClosed || rejectedBeforeWrite)) {
        if (result.reason === 'invalid_prompt_text') lastFailureReason = null;
        await terminalizeUnwrittenInput(input, result);
        if (queue.length > 0) {
          headInputState = 'queued';
          continue;
        }
        return;
      }

      if (turnNeutralControlInputs.has(input)) {
        queue.shift();
        headInputState = queue.length > 0 ? 'queued' : 'failed_terminal';
        settleTurnNeutralControl(input, turnNeutralControlFailure(result));
      } else {
        headInputState = 'failed_terminal';
      }
      if (!turnNeutralControlInputs.has(input)) {
        options.onInjectionFailure?.({
          input,
          result,
          failureState: 'failed_terminal',
        });
      }
      if (queue.length > 0) continue;
      return;
    }
  }

  async function drain(): Promise<void> {
    if (drainInFlight) {
      await drainInFlight;
      return;
    }
    const run = drainQueue();
    drainInFlight = run;
    try {
      await run;
    } finally {
      if (drainInFlight === run) drainInFlight = null;
    }
  }

  function handBackUndeliverableInputs(inputs: readonly TerminalPromptInput[]): void {
    if (inputs.length === 0) return;
    try {
      options.onUndeliverableInputs?.(inputs);
    } catch {
      // Handback is best-effort; it must never mask disposal.
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearTimeout(pendingDeliveryNoticeTimer);
    publishPendingInputInterruptAndRunLocalId();
    clearRetryTimer();
    const retainedInput = retainedHeadDeliveryBlocker?.input ?? null;
    const unconsumed = queue.splice(0, queue.length);
    handBackUndeliverableInputs(
      unconsumed.filter((input) => (
        !providerAcceptanceUnknownTerminalInputs.has(input)
        && input !== retainedInput
        && !turnNeutralControlInputs.has(input)
      )),
    );
    for (const input of unconsumed) {
      if (turnNeutralControlInputs.has(input)) {
        settleTurnNeutralControl(
          input,
          new Error('claude_unified_terminal_control_arbiter_disposed'),
        );
      }
    }
    retainedHeadDeliveryBlocker = null;
    pendingProviderAcceptance = null;
    injectingProviderAcceptance = null;
    providerAcceptanceObservedDuringInjection = null;
    providerAcceptanceUnknownTerminalInputs.clear();
    closedAcceptanceEvidenceIds.clear();
    terminalCustodyInputs.clear();
    terminalCustodyAcceptances.length = 0;
    submittedSteerAcceptances.length = 0;
  }

  return {
    enqueue(input) {
      if (disposed) {
        handBackUndeliverableInputs([input]);
        return;
      }
      queue.push(input);
      if (!headInputState) headInputState = 'queued';
    },
    enqueueTurnNeutralControl(input) {
      if (disposed) {
        return Promise.reject(new Error('claude_unified_terminal_control_arbiter_disposed'));
      }
      turnNeutralControlInputs.add(input);
      const completion = new Promise<void>((resolve, reject) => {
        turnNeutralControlWaiters.set(input, { resolve, reject });
      });
      queue.push(input);
      if (!headInputState) headInputState = 'queued';
      void drain().catch((error: unknown) => {
        settleTurnNeutralControl(
          input,
          error instanceof Error ? error : new Error('claude_unified_terminal_control_injection_failed'),
        );
      });
      return completion;
    },
    observeReadiness(nextReadiness) {
      readiness = nextReadiness;
      publishPendingInputInterruptAndRunLocalId();
      if (
        queue.length > 0
        && !pendingProviderAcceptance
        && !retainedHeadDeliveryBlocker
        && !isDeferredReadiness(nextReadiness.status)
      ) {
        void drain().catch(() => undefined);
      }
    },
    observeCompaction(event) {
      compactionActive = event.phase === 'started';
      if (event.phase === 'started') {
        lastDeferredReason = 'compaction';
      }
    },
    drain,
    hasPromptWriteInFlight: () => injectingProviderAcceptance !== null,
    retirePendingInputs,
    async confirmProviderAcceptance(evidence) {
      try {
        return await acceptHeadPrompt(evidence);
      } finally {
        publishPendingInputInterruptAndRunLocalId();
      }
    },
    hasPendingProviderPrompt(promptText) {
      const normalizedEvidence = normalizeClaudeUnifiedPromptIdentityText(promptText);
      return readProviderAcceptanceHolders().some(({ input }) => promptTextMatchesQueuedInput(input, normalizedEvidence));
    },
    async observeTerminalPromptCustody(input) {
      try {
        return await observeTerminalPromptCustody(input);
      } finally {
        publishPendingInputInterruptAndRunLocalId();
      }
    },
    readPendingInputInterruptAndRunLocalId,
    claimPendingInputInterruptAndRun,
    observePendingProviderAcceptanceTerminalFailure,
    observeTranscriptPromptEvidence,
    blockHeadBeforeProvider,
    clearHeadBeforeProviderBlock,
    rejectHeadBeforeProvider,
    notifyTerminalComposerCleared(readinessAfterClear) {
      if (disposed) return;
      readiness = readinessAfterClear;
      if (headInputState === 'waiting_for_readiness') {
        lastDeferredReason = null;
      }
      if (queue.length > 0 && !pendingProviderAcceptance) {
        scheduleRetry(0);
      }
    },
    snapshot,
    retireAfterNativeExit(transcript) {
      const holders = readProviderAcceptanceHolders();
      const possibleWrites = new Set([...providerAcceptanceUnknownTerminalInputs, ...holders.map(({ input }) => input)]);
      const pending = new Set([...queue, ...possibleWrites]);
      const outcomes = [...pending].filter((input) => !turnNeutralControlInputs.has(input)).map((input) => {
        if (!possibleWrites.has(input)) return { input, type: 'rejected_before_write' as const };
        const evidence = holders.find((holder) => holder.input === input)?.transcriptEvidence;
        if (transcript && evidence?.binding === transcript.binding && evidence.enqueues <= 1) {
          const text = normalizeClaudeUnifiedPromptIdentityText(input.text);
          if (![...pending].some((other) => other !== input && promptTextMatchesQueuedInput(other, text))) {
            if (evidence.accepted) return { input, type: 'provider_accepted' as const };
            if (transcript.complete && evidence.enqueues === 1) return { input, type: 'steer_not_received' as const };
          }
        }
        return { input, type: 'possible_write' as const };
      });
      if (transcript) {
        // The retirement outcomes now own anything that might have been written.
        // Disposal may still hand back items that never left the queue.
        for (const input of possibleWrites) providerAcceptanceUnknownTerminalInputs.add(input);
      }
      dispose();
      return outcomes;
    },
    dispose,
  };
}
