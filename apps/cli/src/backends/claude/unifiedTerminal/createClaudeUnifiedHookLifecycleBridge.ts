import {
  createLocalTurnLifecycleController,
  type LocalTurnLifecycleController,
  type LocalTurnLifecycleEvent,
  type LocalTurnTerminalReason,
} from '@/agent/localControl/turnLifecycle';
import { TERMINAL_INPUT_QUIET_PERIOD_MS } from '@/agent/runtime/terminal/injection/arbiter';

import {
  createClaudeLocalLifecycleTracker,
  isClaudeTaskNotificationUserPromptHook,
} from '../localControl/claudeLocalLifecycleTracker';
import {
  isClaudeMainChainCompactBoundary,
  isClaudeSidechainTranscriptMessage,
  readCompactBoundaryTrigger,
} from '../localControl/readClaudeTranscriptTurnSignal';
import {
  type createClaudeProviderActivityLedger,
} from '../providerActivity/createClaudeProviderActivityLedger';
import type { createClaudeProviderRuntimeActivityAdapter } from '../providerActivity/createClaudeProviderRuntimeActivityAdapter';
import { isClaudeRuntimeAuthFailureEvidence } from '../connectedServices/classifyClaudeConnectedServiceRuntimeAuthFailure';
import { containsDefinitiveClaudeOAuthRevocationEvidence } from '../connectedServices/surfaceClaudeRuntimeIssues';
import {
  mapClaudeProviderFailureToUsageDetails,
  mapClaudeRateLimitEventToQuotaEvidence,
  mapClaudeStopFailureHookToUsageDetails,
  type NormalizedProviderUsageLimitDetailsV1,
} from '../connectedServices/mapClaudeRateLimitEventToUsageDetails';
import type { RawJSONLines } from '../types';
import type { SessionHookData } from '../utils/startHookServer';
import { isLivePrimaryClaudeProviderHook, isSidechainSessionHook } from '../utils/sessionHookAttribution';
import type {
  ClaudeUnifiedInputArbiter,
  ClaudeUnifiedPromptBatch,
  ClaudeUnifiedStartableDisposable,
} from './_types';
import { logger } from '@/ui/logger';
import { readNonBlankOpaqueIdentifier } from '@/utils/opaqueIdentifiers';
import { isClaudeUnifiedTrustedHookActivationEvidence } from './claudeUnifiedHookActivation';
import { normalizeClaudeUnifiedPromptIdentityText } from './promptIdentity';
import type { TerminalInputState } from '@/integrations/terminalHost/_types';
import { isClaudeScreenShowingRewoundPrompt, parseClaudeScreenState, type ClaudeScreenState } from './tuiControls/screenState';

export type ClaudeUnifiedSessionHookSubscription = (
  callback: (data: SessionHookData, observation?: Readonly<{ observedAt?: number; startupReplay?: true }>) => void,
) => (() => void) | null | undefined;

export type ClaudeUnifiedHookLifecycleBridge = ClaudeUnifiedStartableDisposable & Readonly<{
  observeTranscript(message: RawJSONLines): void;
  observeLiveProviderActivityRow(message: unknown, expectedSessionId: string): void;
  handleProviderActivityObservationLoss(reason: string): void;
  observeProcessExit(): void;
  settleAttemptLocalCommandCompleted(): Promise<void>;
  settleAttemptLocalCommandAborted(source: string): boolean;
}>;

export type ClaudeUnifiedPromptTurnTerminalEvent = Readonly<{
  reason: LocalTurnTerminalReason;
  source: string;
  detail?: string | undefined;
  providerAcceptanceFailureObserved?: boolean | undefined;
}>;

export type ClaudeUnifiedSessionEndEvent = Readonly<{
  reason: string | null;
  source: string;
}>;

/**
 * Result of a single dialog screen probe shot. `resolved` means the screen is clear or a dialog was
 * surfaced/answered (episode complete — stop the tail). `pending` means a dialog is still visible but
 * not yet surfaced, or the probe could not run (keep re-arming through the bounded tail, then escalate
 * once). A `void`/`undefined` return is treated as `pending`.
 */
export type ClaudeUnifiedDialogProbeOutcome = 'resolved' | 'pending';

export type ClaudeUnifiedTurnStallScreenProbe = Readonly<{
  quietMs: number;
  maxAttempts?: number | undefined;
  capture?: (() => Promise<TerminalInputState>) | undefined;
  onRewoundPrompt?: ((prompt: string) => void) | undefined;
  onStalled: (screen?: ClaudeScreenState) => ClaudeUnifiedDialogProbeOutcome | void | Promise<ClaudeUnifiedDialogProbeOutcome | void>;
  /**
   * Fired ONCE per stall episode when the bounded `maxAttempts` budget exhausts while the turn is
   * still active and the last probe reported `pending` (e.g. an API-retry loop that never reaches
   * turn-terminal with a dialog the probe could not evaluate). Without it the mid-turn window went
   * silently blind after the last attempt, so a dialog that surfaced late in the stuck turn (Fable
   * safeguard chooser, incident cmr3dpuka) was never made user-visible. This is the mid-turn analog of
   * the turn-end tail's one-shot `onStarvation` — same escalation discipline. A `resolved` last probe
   * means the turn is merely quiet (long tool call, subagent, long generation) and stops the window
   * without escalating. A genuine progress event re-arms the window and clears the latch.
   */
  onStarvation?: (() => void) | undefined;
}>;

/**
 * Idle-time dialog evaluation trigger (incident cmr377jsr). A queued control (e.g. `/effort`) can pop
 * a dialog AFTER the turn goes terminal, into an idle session with no further screen observations: the
 * turn-stall probe stops at turn-terminal and the startup readiness loop is long dead. Without a
 * turn-end trigger nothing re-evaluates the dialog registry and the session sits idle with a hidden
 * blocking dialog.
 *
 * `onProbe` fires at each `delaysMs` offset (from turn settle) as a bounded idle re-arm: the first two
 * shots catch a queued-command dialog that renders a beat after Stop, and the backoff tail keeps
 * re-evaluating for ~a minute so a dialog rendering several seconds late is still surfaced (S1-F1 —
 * the earlier two-shot window had no re-arm and a late dialog recurred the silent hang). The tail is
 * strictly bounded: once a shot reports `resolved` the remaining shots are cancelled, and if the final
 * shot is still `pending` `onStarvation` fires exactly once (no infinite polling). Pending shots are
 * cancelled when the next turn starts, on compaction start, and on dispose.
 */
export type ClaudeUnifiedTurnEndScreenProbe = Readonly<{
  onProbe: () => ClaudeUnifiedDialogProbeOutcome | void | Promise<ClaudeUnifiedDialogProbeOutcome | void>;
  delaysMs: readonly number[];
  /**
   * Fired once per turn-end episode when the bounded re-arm tail exhausts with a dialog still
   * unresolved — a residual silent-hang that must be observable rather than silent (mirrors the
   * injector's one-shot starvation escalation, not a second escalation mechanism).
   */
  onStarvation?: (() => void) | undefined;
}>;

function disposeSubscription(dispose: (() => void) | null): void {
  if (!dispose) return;
  dispose();
}

function readHookEventName(data: SessionHookData): string {
  const raw = data.hook_event_name ?? data.hookEventName ?? data.eventName;
  return typeof raw === 'string' ? raw : '';
}

function readHookString(data: SessionHookData, key: string): string {
  return readNonBlankOpaqueIdentifier(data[key]) ?? '';
}

function readHookRequestId(data: SessionHookData): string {
  return readHookString(data, 'tool_use_id')
    || readHookString(data, 'toolUseId')
    || readHookString(data, 'request_id')
    || readHookString(data, 'requestId')
    || readHookString(data, 'id');
}

export function createClaudeUnifiedHookLifecycleBridge(opts: Readonly<{
  subscribeClaudeSessionHooks: ClaudeUnifiedSessionHookSubscription;
  arbiter: Pick<ClaudeUnifiedInputArbiter, 'observeLifecycle' | 'confirmPromptAcceptedByProvider' | 'drainWhenSafe'>
    & Partial<Pick<ClaudeUnifiedInputArbiter, 'confirmPromptAcceptedByProviderIf'>>
    & Readonly<{
      observePendingProviderAcceptanceTerminalFailure?: ClaudeUnifiedInputArbiter['observePendingProviderAcceptanceTerminalFailure'];
    }>;
  completionQuiescenceMs: number;
  onThinkingChange?: ((thinking: boolean) => void) | undefined;
  onReady?: (() => void | Promise<void>) | undefined;
  isCanonicalTurnActive?: (() => boolean) | undefined;
  onUsageLimitDetails?: ((details: NormalizedProviderUsageLimitDetailsV1) => void | Promise<void>) | undefined;
  onQuotaEvidence?: ((windows: readonly NormalizedProviderUsageLimitDetailsV1[]) => void | Promise<void>) | undefined;
  onRuntimeAuthFailureEvent?: ((error: unknown) => void | Promise<void>) | undefined;
  onProviderPromptStarted?: (() => void | Promise<void>) | undefined;
  /**
   * Provider lifecycle evidence from `UserPromptSubmit` (e.g. the active permission mode). Used by the
   * runtime-control bridge to reconcile the controller's last-verified config — the strongest verification
   * rung. Optional; only the fields Claude includes on the hook are forwarded.
   */
  onProviderPromptSubmitMetadata?: ((metadata: Readonly<{
    permissionMode?: string | undefined;
    model?: string | undefined;
    reasoningEffort?: string | undefined;
  }>) => void) | undefined;
  onProviderSessionStarted?: (() => void) | undefined;
  onAcceptedPromptSubmitEvidence?: ((input: Readonly<{
    batch: ClaudeUnifiedPromptBatch;
    promptId: string;
    sessionId: string;
  }>) => void) | undefined;
  onTrustedHookActivation?: (() => void) | undefined;
  onTrustedProviderProgress?: (() => void) | undefined;
  onProviderEvent?: (() => void) | undefined;
  readProviderSessionId?: (() => string | null) | undefined;
  /**
   * Authenticated primary-session lifecycle evidence that Claude may have changed the visible TUI.
   * The terminal screen controller remains the sole dialog owner; this is only an event-driven
   * observation hint so short-lived nonblocking overlays do not depend on a quiet-period probe.
   */
  onMainSessionScreenMayHaveChanged?: (() => void | Promise<void>) | undefined;
  onPromptTurnTerminal?: ((event: ClaudeUnifiedPromptTurnTerminalEvent) => void | Promise<void>) | undefined;
  onSessionEnd?: ((event: ClaudeUnifiedSessionEndEvent) => void | Promise<void>) | undefined;
  turnStallScreenProbe?: ClaudeUnifiedTurnStallScreenProbe | undefined;
  turnEndScreenProbe?: ClaudeUnifiedTurnEndScreenProbe | undefined;
  runtimeActivityAdapter?: ReturnType<typeof createClaudeProviderRuntimeActivityAdapter> | null | undefined;
  providerActivityLedger?: ReturnType<typeof createClaudeProviderActivityLedger> | undefined;
}>): ClaudeUnifiedHookLifecycleBridge {
  let disposed = false;
  let unsubscribe: (() => void) | null = null;
  let lifecycle: LocalTurnLifecycleController | null = null;
  let tracker: ReturnType<typeof createClaudeLocalLifecycleTracker> | null = null;
  let quietDrainTimer: NodeJS.Timeout | null = null;
  let turnStallTimer: NodeJS.Timeout | null = null;
  let turnStallActive = false;
  let turnStallAttempts = 0;
  let turnStallProbeInFlight = false;
  let turnStallEscalated = false;
  let turnStallLastOutcome: ClaudeUnifiedDialogProbeOutcome = 'pending';
  let turnEndProbeTimer: NodeJS.Timeout | null = null;
  let turnEndProbeEscalated = false;
  // Bumped whenever the tail is cancelled/restarted so an in-flight async probe cannot re-arm or
  // escalate into a superseded episode (next turn start, compaction start, dispose, or resolution).
  let turnEndProbeGeneration = 0;
  let terminalSideEffects: Promise<void> = Promise.resolve();
  let runtimeAuthFailureReports: Promise<void> = Promise.resolve();
  let anonymousPermissionBlockCount = 0;
  let nativeResumeContinuationPending = false;
  let activePromptForRewind: Readonly<{ text: string }> | null = null;
  const permissionBlockCountByRequestId = new Map<string, number>();

  const clearQuietDrainTimer = (): void => {
    if (!quietDrainTimer) return;
    clearTimeout(quietDrainTimer);
    quietDrainTimer = null;
  };

  const clearTurnStallTimer = (): void => {
    if (!turnStallTimer) return;
    clearTimeout(turnStallTimer);
    turnStallTimer = null;
  };

  const turnStallProbeQuietMs = (): number => {
    const raw = opts.turnStallScreenProbe?.quietMs ?? 0;
    return Math.max(0, Math.trunc(raw));
  };

  const turnStallProbeMaxAttempts = (): number => {
    const raw = opts.turnStallScreenProbe?.maxAttempts ?? 1;
    return Math.max(1, Math.trunc(raw));
  };

  const escalateTurnStallStarvation = (): void => {
    const probe = opts.turnStallScreenProbe;
    if (!probe?.onStarvation) return;
    if (!turnStallActive || turnStallEscalated) return;
    if (turnStallAttempts < turnStallProbeMaxAttempts()) return;
    if (turnStallLastOutcome !== 'pending') return;
    turnStallEscalated = true;
    try {
      probe.onStarvation();
    } catch (error) {
      logger.debug('[unified]: Claude unified terminal turn-stall starvation escalation failed', error);
    }
  };

  const settleAttemptLocalCommandAborted = (source: string): boolean => {
    const activeLifecycle = lifecycle;
    if (!activeLifecycle) return false;
    const snapshot = activeLifecycle.snapshot();
    if (!snapshot.active || snapshot.terminal) return false;
    activeLifecycle.observe({ type: 'turn_terminal', providerTurnId: snapshot.providerTurnId, reason: 'aborted', source });
    return true;
  };

  const observeStalledTurnScreen = async (probe: ClaudeUnifiedTurnStallScreenProbe) => {
    const submitted = activePromptForRewind;
    const attempt = turnStallAttempts;
    const capture = submitted ? await probe.capture?.() : null;
    if (disposed || !turnStallActive) return 'resolved';
    const screen = capture?.stable
      ? parseClaudeScreenState(capture.currentInput, { cursor: capture.cursor })
      : undefined;
    if (submitted && submitted === activePromptForRewind && attempt === turnStallAttempts && screen
      && !lifecycle?.snapshot().waitingForQuiescence
      && isClaudeScreenShowingRewoundPrompt(screen, submitted.text)) {
      probe.onRewoundPrompt?.(submitted.text);
      if (settleAttemptLocalCommandAborted('claude_screen_prompt_rewound')) return 'resolved';
    }
    return probe.onStalled(screen);
  };

  const scheduleTurnStallProbe = (): void => {
    const probe = opts.turnStallScreenProbe;
    if (!probe || !turnStallActive || turnStallProbeInFlight) return;
    if (turnStallAttempts >= turnStallProbeMaxAttempts()) {
      // Budget exhausted while the turn is still active. A quiet turn whose last probe found a clear
      // screen (long tool call, subagent, long generation) just stops probing until progress re-arms
      // it. Only a last probe that could not evaluate the screen or still sees an unsurfaced dialog
      // escalates ONCE per stall episode (mid-turn analog of the turn-end tail's one-shot starvation),
      // so a dialog surfacing in a stuck turn is still made user-visible.
      escalateTurnStallStarvation();
      return;
    }
    clearTurnStallTimer();
    turnStallTimer = setTimeout(() => {
      turnStallTimer = null;
      if (disposed || !turnStallActive || turnStallProbeInFlight) return;
      turnStallAttempts += 1;
      turnStallProbeInFlight = true;
      observeStalledTurnScreen(probe)
        .then((outcome) => {
          turnStallLastOutcome = outcome === 'resolved' ? 'resolved' : 'pending';
        })
        .catch((error) => {
          turnStallLastOutcome = 'pending';
          logger.debug('[unified]: Claude unified terminal turn-stall screen probe failed', error);
        })
        .finally(() => {
          turnStallProbeInFlight = false;
          if (!disposed && turnStallActive) scheduleTurnStallProbe();
        });
    }, turnStallProbeQuietMs());
    turnStallTimer.unref?.();
  };

  const noteTurnStallProgress = (): void => {
    if (!opts.turnStallScreenProbe || !turnStallActive) return;
    turnStallAttempts = 0;
    turnStallEscalated = false;
    turnStallLastOutcome = 'pending';
    scheduleTurnStallProbe();
  };

  const startTurnStallProbeWindow = (): void => {
    if (!opts.turnStallScreenProbe) return;
    turnStallActive = true;
    noteTurnStallProgress();
  };

  const stopTurnStallProbeWindow = (): void => {
    turnStallActive = false;
    turnStallAttempts = 0;
    turnStallEscalated = false;
    turnStallLastOutcome = 'pending';
    clearTurnStallTimer();
  };

  const clearTurnEndProbeTimers = (): void => {
    if (turnEndProbeTimer) {
      clearTimeout(turnEndProbeTimer);
      turnEndProbeTimer = null;
    }
    turnEndProbeEscalated = false;
    // Invalidate any probe whose async onProbe is mid-flight so it cannot re-arm or escalate.
    turnEndProbeGeneration += 1;
  };

  const scheduleTurnEndProbeAt = (index: number, generation: number): void => {
    const probe = opts.turnEndScreenProbe;
    if (!probe || disposed || generation !== turnEndProbeGeneration) return;
    const delays = probe.delaysMs;
    if (index >= delays.length) return;
    const prevDelay = index === 0 ? 0 : Math.max(0, Math.trunc(delays[index - 1] ?? 0));
    const thisDelay = Math.max(0, Math.trunc(delays[index] ?? 0));
    const waitMs = Math.max(0, thisDelay - prevDelay);
    turnEndProbeTimer = setTimeout(() => {
      turnEndProbeTimer = null;
      void runTurnEndProbe(index, generation);
    }, waitMs);
    turnEndProbeTimer.unref?.();
  };

  const runTurnEndProbe = async (index: number, generation: number): Promise<void> => {
    const probe = opts.turnEndScreenProbe;
    if (!probe || disposed || generation !== turnEndProbeGeneration) return;
    let outcome: ClaudeUnifiedDialogProbeOutcome = 'pending';
    try {
      outcome = (await probe.onProbe()) === 'resolved' ? 'resolved' : 'pending';
    } catch (error) {
      logger.debug('[unified]: Claude unified terminal turn-end dialog probe failed', error);
    }
    if (disposed || generation !== turnEndProbeGeneration) return;
    if (outcome === 'resolved') {
      // Dialog surfaced/answered or screen clear — the idle re-arm episode is complete; stop the tail.
      clearTurnEndProbeTimers();
      return;
    }
    if (index >= probe.delaysMs.length - 1) {
      // Bounded: the re-arm tail is exhausted with a dialog still unresolved. Escalate ONCE so the
      // residual silent-hang is observable, then stop (no infinite polling).
      if (!turnEndProbeEscalated) {
        turnEndProbeEscalated = true;
        try {
          probe.onStarvation?.();
        } catch (error) {
          logger.debug('[unified]: Claude unified terminal turn-end starvation escalation failed', error);
        }
      }
      return;
    }
    scheduleTurnEndProbeAt(index + 1, generation);
  };

  const scheduleTurnEndProbes = (): void => {
    const probe = opts.turnEndScreenProbe;
    if (!probe || disposed) return;
    clearTurnEndProbeTimers();
    if (probe.delaysMs.length === 0) return;
    scheduleTurnEndProbeAt(0, turnEndProbeGeneration);
  };

  const drainWhenSafe = (): void => {
    void opts.arbiter.drainWhenSafe().catch(() => undefined);
  };

  const chainTerminalSideEffect = (
    label: string,
    effect: (() => void | Promise<void>) | undefined,
  ): void => {
    if (!effect) return;
    terminalSideEffects = terminalSideEffects
      .catch(() => undefined)
      .then(async () => {
        try {
          await effect();
        } catch (error) {
          logger.debug(`[unified]: failed to run Claude unified terminal ${label} side effect`, error);
        }
      });
  };

  const chainTerminalSideEffectResult = (
    label: string,
    result: void | Promise<void>,
  ): void => {
    terminalSideEffects = terminalSideEffects
      .catch(() => undefined)
      .then(async () => {
        try {
          await result;
        } catch (error) {
          logger.debug(`[unified]: failed to run Claude unified terminal ${label} side effect`, error);
        }
      });
  };

  /**
   * Handle a refusal the moment it is seen, never behind an earlier report: the turn it fails and
   * the sign-in it names are the current ones, and a daemon answer can take minutes. Only input
   * after the failed turn waits for the reports.
   */
  const startRuntimeAuthFailureEvent = (evidence: unknown): void => {
    const report = (async () => {
      try {
        await opts.onRuntimeAuthFailureEvent?.(evidence);
      } catch (error) {
        logger.debug('[unified]: failed to run Claude unified terminal runtime-auth side effect', error);
      }
    })();
    runtimeAuthFailureReports = Promise.all([runtimeAuthFailureReports, report]).then(() => undefined);
  };

  const waitForTerminalSideEffects = async (): Promise<void> => {
    await terminalSideEffects.catch(() => undefined);
  };

  const settleIdleAfterTerminalEffects = (): void => {
    if (disposed) return;
    opts.arbiter.observeLifecycle({ type: 'turn_state', state: 'idle' });
    opts.arbiter.observeLifecycle({ type: 'output' });
    drainWhenSafe();
    clearQuietDrainTimer();
    quietDrainTimer = setTimeout(drainWhenSafe, TERMINAL_INPUT_QUIET_PERIOD_MS);
    quietDrainTimer.unref?.();
    scheduleTurnEndProbes();
  };

  const settleCompletedTurn = async (): Promise<void> => {
    stopTurnStallProbeWindow();
    opts.arbiter.observeLifecycle({ type: 'turn_state', state: 'finalizing' });
    opts.onThinkingChange?.(false);
    chainTerminalSideEffect('ready', opts.onReady);
    await waitForTerminalSideEffects();
    settleIdleAfterTerminalEffects();
  };

  const observeCompactionStarted = (): void => {
    clearQuietDrainTimer();
    stopTurnStallProbeWindow();
    clearTurnEndProbeTimers();
    opts.arbiter.observeLifecycle({ type: 'compaction', phase: 'started' });
  };

  const observeCompactionCompleted = (manual = false): void => {
    opts.arbiter.observeLifecycle({ type: 'compaction', phase: 'completed' });
    // A standalone /compact can have a foreground turn from the terminal write but no new
    // UserPromptSubmit. Its live manual boundary settles that turn even after the hook lifecycle
    // became terminal on the previous prompt.
    if (manual && lifecycle?.snapshot().terminal && opts.isCanonicalTurnActive?.()) {
      void settleCompletedTurn();
      return;
    }
    opts.arbiter.observeLifecycle({ type: 'turn_state', state: 'idle' });
    opts.arbiter.observeLifecycle({ type: 'output' });
    drainWhenSafe();
    stopTurnStallProbeWindow();
    clearQuietDrainTimer();
    quietDrainTimer = setTimeout(drainWhenSafe, TERMINAL_INPUT_QUIET_PERIOD_MS);
    quietDrainTimer.unref?.();
    // Compaction completion also transitions to idle; a queued command dialog can pop here too.
    scheduleTurnEndProbes();
  };

  const hasPendingPermissionBlock = (): boolean => (
    anonymousPermissionBlockCount > 0 || permissionBlockCountByRequestId.size > 0
  );

  const observePermissionBlocked = (data: SessionHookData): void => {
    const requestId = readHookRequestId(data);
    if (requestId) {
      permissionBlockCountByRequestId.set(requestId, (permissionBlockCountByRequestId.get(requestId) ?? 0) + 1);
    } else {
      anonymousPermissionBlockCount += 1;
    }
    opts.arbiter.observeLifecycle({ type: 'permission', blocked: true });
  };

  const observePermissionReleased = (
    data: SessionHookData,
    optsOverride?: Readonly<{ redrain?: boolean; releaseAll?: boolean }>,
  ): void => {
    if (optsOverride?.releaseAll === true) {
      anonymousPermissionBlockCount = 0;
      permissionBlockCountByRequestId.clear();
    } else {
      const requestId = readHookRequestId(data);
      if (requestId) {
        const count = permissionBlockCountByRequestId.get(requestId) ?? 0;
        // Each hook transport completes independently; PostToolUse proves the shared provider request ended.
        if (readHookEventName(data) === 'PermissionRequestCompleted' && count > 1) {
          permissionBlockCountByRequestId.set(requestId, count - 1);
        } else {
          permissionBlockCountByRequestId.delete(requestId);
        }
      } else if (anonymousPermissionBlockCount > 0) {
        anonymousPermissionBlockCount -= 1;
      }
    }
    if (hasPendingPermissionBlock()) return;
    opts.arbiter.observeLifecycle({ type: 'permission', blocked: false });
    if (optsOverride?.redrain === false) return;
    drainWhenSafe();
    clearQuietDrainTimer();
    quietDrainTimer = setTimeout(drainWhenSafe, TERMINAL_INPUT_QUIET_PERIOD_MS);
    quietDrainTimer.unref?.();
  };

  const observeStopFailureRuntimeIssue = (data: SessionHookData, sidechain: boolean): void => {
    const details = mapClaudeStopFailureHookToUsageDetails(data);
    if (details) {
      chainTerminalSideEffect('usage-limit', () => opts.onUsageLimitDetails?.(details));
      return;
    }
    // Q2: a StopFailure that carries authentication-failure evidence (not a usage limit) was
    // previously dropped — only the usage-limit mapper ran. Route it into the ONE runtime-auth
    // failure owner (`onRuntimeAuthFailureEvent` → surfaceClaudeRuntimeAuthFailure) so an
    // auth-failed turn triggers the same reactive recovery as transcript auth evidence. A
    // sidechain (subagent, `agent_id`) auth StopFailure describes a subagent request, not the
    // parent session's credentials, and must never drive parent-session recovery/restart
    // (incident 2026-06-12 cmq8171…) — mirrors the transcript-path subagent gating.
    if (sidechain && !containsDefinitiveClaudeOAuthRevocationEvidence(data)) return;
    if (!opts.onRuntimeAuthFailureEvent) return;
    if (!isClaudeRuntimeAuthFailureEvidence(data)) return;
    startRuntimeAuthFailureEvent(data);
  };

  const observeProviderPromptStarted = (): void => {
    if (!opts.onProviderPromptStarted) return;
    try {
      chainTerminalSideEffectResult('provider-prompt-start', opts.onProviderPromptStarted());
    } catch (error) {
      logger.debug('[unified]: failed to run Claude unified terminal provider-prompt-start side effect', error);
    }
  };

  const observeSessionEnd = (data: SessionHookData): void => {
    if (!opts.onSessionEnd) return;
    const reason = readHookString(data, 'reason');
    try {
      void Promise.resolve(opts.onSessionEnd({
        reason: reason || null,
        source: 'claude_hook',
      })).catch((error) => {
        logger.debug('[unified]: failed to run Claude unified terminal session-end side effect', error);
      });
    } catch (error) {
      logger.debug('[unified]: failed to run Claude unified terminal session-end side effect', error);
    }
  };

  const settleTerminalSnapshot = async (
    snapshot: Readonly<{
      terminal: boolean;
      lastTerminalReason: LocalTurnTerminalReason | null;
    }>,
    event: LocalTurnLifecycleEvent,
  ): Promise<void> => {
    if (disposed || !snapshot.terminal) return;
    if (snapshot.lastTerminalReason === 'completed') {
      await settleCompletedTurn();
      return;
    } else {
      stopTurnStallProbeWindow();
      opts.arbiter.observeLifecycle({ type: 'turn_state', state: 'finalizing' });
      // A failed/aborted terminal turn must win over task-completion bookkeeping.
      // Run the terminal projection (which may abort/fail the canonical turn)
      // before clearing the thinking state; otherwise onThinkingChange(false)
      // emits task_complete first and a failed turn is recorded as completed.
      let providerAcceptanceFailureObserved: boolean | undefined;
      if (snapshot.lastTerminalReason !== 'aborted') {
        chainTerminalSideEffect('pending-provider-acceptance-terminal-failure', async () => {
          providerAcceptanceFailureObserved =
            await opts.arbiter.observePendingProviderAcceptanceTerminalFailure?.() === true;
        });
      }
      chainTerminalSideEffect('prompt-turn-terminal', () => opts.onPromptTurnTerminal?.({
        reason: snapshot.lastTerminalReason ?? 'unknown',
        source: event.source,
        ...(event.type === 'turn_terminal' && event.detail ? { detail: event.detail } : {}),
        ...(providerAcceptanceFailureObserved === undefined ? {} : { providerAcceptanceFailureObserved }),
      }));
      chainTerminalSideEffect(
        'thinking-cleared',
        opts.onThinkingChange ? () => { opts.onThinkingChange?.(false); } : undefined,
      );
    }
    await waitForTerminalSideEffects();
    await runtimeAuthFailureReports;
    const current = lifecycle?.snapshot();
    // A turn started while the reports were pending owns the state now.
    if (current?.active && !current.terminal) return;
    settleIdleAfterTerminalEffects();
  };

  return {
    start() {
      if (disposed || unsubscribe) return;
      lifecycle = createLocalTurnLifecycleController({
        completionQuiescenceMs: opts.completionQuiescenceMs,
        onStateChange: (snapshot, event) => {
          if (snapshot.active && !snapshot.terminal) {
            nativeResumeContinuationPending = false;
            // A new turn is active — the turn-stall probe now covers it, so cancel any pending
            // idle turn-end probes scheduled after the previous turn settled.
            clearTurnEndProbeTimers();
            startTurnStallProbeWindow();
            opts.arbiter.observeLifecycle({ type: 'turn_state', state: 'running' });
            opts.onThinkingChange?.(true);
            return;
          }
          if (!snapshot.terminal) return;
          activePromptForRewind = null;
          void settleTerminalSnapshot(snapshot, event);
        },
      });
      tracker = createClaudeLocalLifecycleTracker({
        lifecycle,
        runtimeActivityAdapter: opts.runtimeActivityAdapter ?? null,
        providerActivityLedger: opts.providerActivityLedger,
      });
      unsubscribe = opts.subscribeClaudeSessionHooks((data, observation) => {
        const hookEventName = readHookEventName(data);
        // The workflow source resolves startup native identity and terminal ordering after replay.
        if (hookEventName === 'SubagentStart' && observation?.startupReplay) return;
        // Sidechain (subagent) hooks carry an agent_id attribution. They must not
        // drive main-conversation lifecycle behavior: prompt acceptance, compaction
        // gating, turn-terminal projection, release-all permission unblocking, or
        // session end. Per-request permission accounting and account-level
        // StopFailure usage evidence remain valid from sidechains.
        const sidechain = isSidechainSessionHook(data);
        if (!observation?.startupReplay && isLivePrimaryClaudeProviderHook(data, opts.readProviderSessionId?.())) opts.onProviderEvent?.();
        if (isClaudeUnifiedTrustedHookActivationEvidence(data)) {
          opts.onTrustedHookActivation?.();
        }
        if (hookEventName === 'SessionStart') {
          if (!sidechain) {
            nativeResumeContinuationPending = readHookString(data, 'source') === 'resume';
            opts.onProviderSessionStarted?.();
          }
        } else if (hookEventName === 'PreCompact') {
          if (!sidechain) observeCompactionStarted();
        } else if (hookEventName === 'PostCompact') {
          if (!sidechain) observeCompactionCompleted();
        } else if (hookEventName === 'UserPromptSubmit') {
          const taskNotification = isClaudeTaskNotificationUserPromptHook(data);
          if (!sidechain && nativeResumeContinuationPending && !taskNotification) {
            nativeResumeContinuationPending = false;
            opts.onTrustedProviderProgress?.();
            observeProviderPromptStarted();
          } else if (!sidechain && !taskNotification) {
            nativeResumeContinuationPending = false;
            opts.onTrustedProviderProgress?.();
            observeProviderPromptStarted();
            const submittedPrompt = readHookString(data, 'prompt');
            const normalizedSubmittedPrompt = normalizeClaudeUnifiedPromptIdentityText(submittedPrompt);
            // A second submit while active can be a native queued steer. Without an unambiguous
            // initial prompt, let transcript and hook terminal evidence own completion.
            activePromptForRewind = !observation?.startupReplay && !lifecycle?.snapshot().active && normalizedSubmittedPrompt
              ? { text: normalizedSubmittedPrompt }
              : null;
            if (normalizedSubmittedPrompt && opts.arbiter.confirmPromptAcceptedByProviderIf) {
              // Claude can emit UserPromptSubmit before a steer leaves its native queue. The
              // arbiter preserves that custody until the ordered transcript proves consumption;
              // an exact hook can still accept a prompt injected to start a new turn.
              let matchedBatch: ClaudeUnifiedPromptBatch | null = null;
              void opts.arbiter.confirmPromptAcceptedByProviderIf((batch) => {
                const matches =
                  normalizeClaudeUnifiedPromptIdentityText(batch.message) === normalizedSubmittedPrompt;
                if (matches) matchedBatch = batch;
                return matches;
              }, 'prompt_submit').then((confirmed) => {
                if (!confirmed || !matchedBatch || !opts.onAcceptedPromptSubmitEvidence) return;
                const sessionId = readHookString(data, 'session_id') || readHookString(data, 'sessionId');
                const promptId = readHookString(data, 'prompt_id') || readHookString(data, 'promptId');
                if (!sessionId || !promptId) return;
                opts.onAcceptedPromptSubmitEvidence({
                  batch: matchedBatch,
                  promptId,
                  sessionId,
                });
              }).catch(() => undefined);
            } else {
              // Hooks without prompt identity can retain the legacy non-Pending confirmation only.
              // They are not sufficient to choose a durable Pending localId.
              void opts.arbiter.confirmPromptAcceptedByProvider().catch(() => undefined);
            }
          }
          if (!sidechain && !taskNotification && opts.onProviderPromptSubmitMetadata) {
            const permissionMode = readHookString(data, 'permission_mode') || readHookString(data, 'permissionMode');
            const model = readHookString(data, 'model');
            const reasoningEffort = readHookString(data, 'reasoning_effort') || readHookString(data, 'effort');
            if (permissionMode || model || reasoningEffort) {
              opts.onProviderPromptSubmitMetadata({
                ...(permissionMode ? { permissionMode } : {}),
                ...(model ? { model } : {}),
                ...(reasoningEffort ? { reasoningEffort } : {}),
              });
            }
          }
        } else if (hookEventName === 'PermissionRequest') {
          observePermissionBlocked(data);
          if (!sidechain) {
            void Promise.resolve(opts.onMainSessionScreenMayHaveChanged?.()).catch((error) => {
              logger.infoFile('[unified]: Native permission screen observation failed', error);
            });
          }
        } else if (
          hookEventName === 'PostToolUse'
          || hookEventName === 'PermissionRequestCompleted'
        ) {
          observePermissionReleased(data);
          if (!sidechain && hookEventName === 'PostToolUse') {
            void Promise.resolve(opts.onMainSessionScreenMayHaveChanged?.()).catch((error) => {
              logger.debug('[unified]: Claude unified terminal lifecycle screen observation failed', error);
            });
          }
        } else if (
          !sidechain
          && (
            hookEventName === 'Stop'
            || hookEventName === 'StopFailure'
            || hookEventName === 'SessionEnd'
          )
        ) {
          observePermissionReleased(data, { redrain: false, releaseAll: true });
        }
        if (hookEventName === 'SessionEnd' && !sidechain) {
          observeSessionEnd(data);
        }
        if (hookEventName === 'StopFailure') {
          observeStopFailureRuntimeIssue(data, sidechain);
        }
        if (!sidechain && hookEventName !== 'SessionStart') {
          noteTurnStallProgress();
        }
        tracker?.observeHook(data);
      }) ?? null;
    },
    observeTranscript(message) {
      noteTurnStallProgress();
      if (isClaudeMainChainCompactBoundary(message)) {
        observeCompactionCompleted(readCompactBoundaryTrigger(message) === 'manual');
      }
      // A helper's file is imported whole, old refusals included. Its live StopFailure hook reports them.
      if (!isClaudeSidechainTranscriptMessage(message) && isClaudeRuntimeAuthFailureEvidence(message)) {
        startRuntimeAuthFailureEvent(message);
      }
      const quotaEvidence = mapClaudeRateLimitEventToQuotaEvidence(message);
      if (quotaEvidence.length > 0) {
        chainTerminalSideEffect('quota-evidence', () => opts.onQuotaEvidence?.(quotaEvidence));
      }
      const usageLimitDetails = mapClaudeProviderFailureToUsageDetails(message);
      if (usageLimitDetails) {
        chainTerminalSideEffect('usage-limit', () => opts.onUsageLimitDetails?.(usageLimitDetails));
      }
      tracker?.observeTranscript(message);
    },
    observeLiveProviderActivityRow(message, expectedSessionId) {
      tracker?.observeLiveProviderActivityRow(message, expectedSessionId);
    },
    handleProviderActivityObservationLoss(reason) {
      tracker?.handleProviderActivityObservationLoss(reason);
    },
    observeProcessExit() {
      if (tracker) {
        tracker.observeProcessExit({ providerStopped: true });
      } else {
        // Owned process exit may arrive before observer startup or after lifecycle disposal
        // during teardown. The captured adapter still enforces the session runtime binding.
        void opts.runtimeActivityAdapter?.handleRuntimeLoss('claude_process_exit', { providerStopped: true }).catch((error) => {
          logger.debug('[unified]: Claude process-exit activity observation failed', error);
        });
      }
    },
    settleAttemptLocalCommandCompleted: settleCompletedTurn,
    settleAttemptLocalCommandAborted,
    dispose() {
      if (disposed) return;
      disposed = true;
      clearQuietDrainTimer();
      stopTurnStallProbeWindow();
      clearTurnEndProbeTimers();
      disposeSubscription(unsubscribe);
      unsubscribe = null;
      tracker = null;
      lifecycle?.dispose();
      lifecycle = null;
    },
  };
}
