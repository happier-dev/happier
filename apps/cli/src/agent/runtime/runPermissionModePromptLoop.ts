import type { ApiSessionClient, SessionProviderInputOutcomeObserver } from '@/api/session/sessionClient';
import type { PermissionMode } from '@/api/types';
import { parseSpecialCommand } from '@/cli/parsers/specialCommands';
import { describeProviderAccountSlashCommand } from '@/agent/runtime/providerAccountSlashCommands';
import type { ProviderEnforcedPermissionHandler } from '@/agent/permissions/ProviderEnforcedPermissionHandler';
import type { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { makeHappierAuthoredPromptTextInertForSession } from '@/agent/runtime/prompt/happierAuthoredPromptText';
import { resolveAppendSystemPromptBaseOverride, resolveAppendSystemPromptQueueKeyValue } from '@/agent/runtime/permission/appendSystemPromptField';
import {
  initializePermissionModeStateSync,
} from '@/agent/runtime/permission/permissionModeStateSync';
import { waitForNextPermissionModeMessage } from '@/agent/runtime/waitForNextPermissionModeMessage';
import type { SessionProviderInputConsumer } from '@/agent/runtime/sessionInput/types';
import type { MessageBuffer } from '@/ui/ink/messageBuffer';
import type { PermissionModeQueuedPrompt } from '@/agent/runtime/permission/permissionModeQueuedPrompt';
import type { InFlightSteerController } from '@/agent/runtime/permission/bindPermissionModeQueue';
import { resolveProviderPromptForDispatch } from '@/agent/runtime/prompt/resolveProviderPromptForDispatch';
import { normalizePendingDeliveryLocalIds } from '@/agent/runtime/session/pendingDelivery/undeliverableProviderPrompt';
import { isAbortLikeError } from '@/agent/executionRuns/runtime/turnDelivery';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { isAgentNativeResumeIdentityMismatchError, resolveFailedResumeNoticeAction } from '@/session/agentTransition/agentNativeReturn';
import { readNonBlankOpaqueIdentifier } from '@/utils/opaqueIdentifiers';
import { readPendingLocalId } from '@happier-dev/protocol';
import { readNewestSessionModelsMetadataStateV1 } from '@happier-dev/agents';
import {
  resolveProviderPromptFailureDeliveryReason,
  type ProviderPromptTurnOwner,
  type ProviderPromptWithMeta,
  type ProviderTurnCompletionResult,
} from '@/agent/runtime/providerPromptSubmission';

type PromptRuntime = {
  promptTurnOwner?: ProviderPromptTurnOwner;
  beginTurn: () => void;
  startOrLoad: (opts: { resumeId?: string; importHistory?: boolean; deferPendingDrain?: boolean }) => Promise<unknown>;
  drainPendingAfterStartOrLoad?: () => Promise<void>;
  sendPrompt: (message: string) => Promise<void>;
  sendPromptWithMeta?: (params: ProviderPromptWithMeta) => Promise<void>;
  // Read at dispatch to reconstruct provider context for composer references (INV-9).
  listVendorPlugins?: () => Promise<unknown>;
  listSkills?: () => Promise<unknown>;
  isProviderNativeCommand?: InFlightSteerController['isProviderNativeCommand'];
  compactContext?: (command: string) => Promise<void>;
  failTurn?: (error: unknown) => void | boolean | Promise<void | boolean>;
  flushTurn: () => void | ProviderTurnCompletionResult | Promise<void | ProviderTurnCompletionResult>;
  reset: () => Promise<void>;
  getSessionId: () => string | null;
  shouldResumeAfterPermissionModeChange?: () => boolean;
  /** Apply the session's current permission mode to the running provider session; false means it needs a restart. */
  applyPermissionModeInPlace?: () => Promise<boolean>;
};

type OverrideSynchronizer = {
  syncFromMetadata: () => void;
  flushPendingAfterStart: () => Promise<void | boolean>;
};

export type ProviderStartupControls = Readonly<{
  initialControlsApplied: boolean;
  prepareLocalAttachment: () => Promise<boolean>;
}>;

type QueuedPermissionModeMessage = {
  message: PermissionModeQueuedPrompt;
  mode: { permissionMode: PermissionMode; appendSystemPrompt?: string | null };
  hash: string;
  maxUserMessageSeq: number | null;
  userMessageLocalIds: readonly string[];
  providerPromptMeta?: unknown;
};

export type ReadyNotificationTurnContext = Readonly<{
  turnToken: string | null;
  startSeqExclusive: number | null;
  turnResult?: ProviderTurnCompletionResult;
}>;

class StrictInitialResumeError extends Error {
  public readonly cause: unknown;
  constructor(message: string, cause: unknown) {
    super(message);
    this.name = 'StrictInitialResumeError';
    this.cause = cause;
  }
}

class ResumeFailClosedError extends Error {
  public readonly cause: unknown;
  constructor(message: string, cause: unknown) {
    super(message);
    this.name = 'ResumeFailClosedError';
    this.cause = cause;
  }
}

function normalizePositiveSeq(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.trunc(value)
    : null;
}

async function waitForCommittedUserPromptBoundary(
  session: ApiSessionClient,
  localId: string | null,
): Promise<number | null> {
  const exactLocalId = readPendingLocalId(localId);
  if (!exactLocalId) return null;

  const syncSeq = normalizePositiveSeq(session.getCommittedUserMessageSeq?.(exactLocalId));
  if (syncSeq !== null) return syncSeq;

  return normalizePositiveSeq(await session.waitForCommittedUserMessageSeq?.(exactLocalId, {
    timeoutMs: configuration.promptLoopUserMessageSeqWaitTimeoutMs,
  }));
}

export type DescribeUnavailableRuntimeReset = (cause: 'clear' | 'permission_change' | 'settings_change') => string;

export async function runPermissionModePromptLoop(opts: {
  providerName: string;
  providerId?: string;
  agentMessageType: Parameters<ApiSessionClient['sendAgentMessage']>[0];
  explicitPermissionMode: PermissionMode | undefined;
  session: ApiSessionClient;
  providerInputOutcomeObserver?: SessionProviderInputOutcomeObserver | null;
  messageQueue: MessageQueue2<{ permissionMode: PermissionMode; appendSystemPrompt?: string | null }, PermissionModeQueuedPrompt>;
  inputConsumer?: SessionProviderInputConsumer<{ permissionMode: PermissionMode; appendSystemPrompt?: string | null }, PermissionModeQueuedPrompt>;
  permissionHandler: ProviderEnforcedPermissionHandler;
  runtime: PromptRuntime;
  createOverrideSynchronizer: (isStarted: () => boolean) => OverrideSynchronizer;
  messageBuffer: MessageBuffer;
  shouldExit: () => boolean;
  getAbortSignal: () => AbortSignal;
  waitForPendingAbort?: () => Promise<void> | null;
  keepAlive: () => void;
  setThinking: (value: boolean) => void;
  sendReady: (context?: ReadyNotificationTurnContext) => void;
  currentPermissionModeUpdatedAt: number;
  getCurrentPermissionMode?: () => PermissionMode;
  setCurrentPermissionMode: (mode: PermissionMode) => void;
  guardPermissionModeRequests?: (accept: (mode: PermissionMode) => boolean) => void;
  setCurrentPermissionModeUpdatedAt: (updatedAt: number) => void;
  initialResumeId?: string;
  strictInitialResume?: boolean;
  /**
   * The host removes a failed requested native identity before a later
   * departure capture can treat it as a successful return.
   */
  onStrictInitialResumeFailure?: ((params: Readonly<{
    resumeId: string;
    error: unknown;
  }>) => void | Promise<void>) | null;
  failClosedOnResumeFailure?: boolean;
  startRuntimeBeforeFirstPrompt?: boolean;
  onAfterStart?: ((controls: ProviderStartupControls) => void | Promise<void>) | null;
  onAfterReset?: (() => void | Promise<void>) | null;
  resolveFreshSessionSystemPrompt?: (args: {
    baseOverride?: string | null;
  }) => Promise<string | null | undefined>;
  formatPromptErrorMessage: (error: unknown) => string;
  /**
   * Present when this runtime cannot be reset (its provider process is the user's own terminal):
   * returns the notice shown instead of `/clear` or of a restart for changed queue settings.
   */
  describeUnavailableRuntimeReset?: DescribeUnavailableRuntimeReset | null;
}): Promise<void> {
  let wasStarted = false;
  let currentModeHash: string | null = null;
  let currentMode: QueuedPermissionModeMessage['mode'] | null = null;
  let liveModeApply: Promise<void> = Promise.resolve();
  let openedPermissionMode: PermissionMode | null = null;
  let launchPermissionMode: PermissionMode | null = null;
  let lastRequestedPermissionMode: PermissionMode | null = null;
  let previousAppendSystemPrompt: ReturnType<typeof resolveAppendSystemPromptQueueKeyValue> | undefined;
  let pending: QueuedPermissionModeMessage | null = null;
  let storedSessionIdForResume: { value: string; origin: 'initial' | 'restart' } | null = null;
  let didReplaySeedBootstrap = false;
  let turnInFlight = false;
  let pendingFreshSessionSystemPrompt = false;
  let snapshotFreshForNextPromptBoundary = false;

  const normalizedResumeId = readNonBlankOpaqueIdentifier(opts.initialResumeId) ?? '';
  if (normalizedResumeId) {
    storedSessionIdForResume = { value: normalizedResumeId, origin: 'initial' };
  }

  // A reset runtime has forgotten the chosen mode, model and options; a new synchronizer applies them again.
  const createOverrideSync = () => opts.createOverrideSynchronizer(() => wasStarted);
  let overrideSync = createOverrideSync();
  const shouldDeferPostStartPendingDrain = () => typeof opts.runtime.drainPendingAfterStartOrLoad === 'function';
  const buildStartOrLoadOptions = (
    base: { resumeId?: string; importHistory?: boolean } = {},
  ): { resumeId?: string; importHistory?: boolean; deferPendingDrain?: boolean } => ({
    ...base,
    ...(shouldDeferPostStartPendingDrain() ? { deferPendingDrain: true } : {}),
  });

  const permissionModeStateSync = await initializePermissionModeStateSync({
    explicitPermissionMode: opts.explicitPermissionMode,
    session: opts.session,
    currentPermissionModeUpdatedAt: opts.currentPermissionModeUpdatedAt,
    take: 50,
    applyMode: ({ mode, updatedAt }) => {
      if (launchPermissionMode !== null) {
        acceptPermissionMode(mode);
        return;
      }
      opts.setCurrentPermissionMode(mode);
      opts.setCurrentPermissionModeUpdatedAt(updatedAt);
      opts.permissionHandler.setPermissionMode(mode);
      applyPermissionModeToRunningProvider(mode);
    },
  });
  opts.setCurrentPermissionModeUpdatedAt(permissionModeStateSync.permissionModeUpdatedAt);

  const syncPermissionModeFromMetadata = () => {
    const updatedAt = permissionModeStateSync.syncFromMetadata(opts.session.getMetadataSnapshot());
    opts.setCurrentPermissionModeUpdatedAt(updatedAt);
  };

  const refreshSessionSnapshotBeforeTurnBestEffort = async (): Promise<void> => {
    if (typeof opts.session.refreshSessionSnapshotFromServerBestEffort === 'function') {
      try {
        await opts.session.refreshSessionSnapshotFromServerBestEffort({ reason: 'waitForMetadataUpdate' });
        snapshotFreshForNextPromptBoundary = true;
      } catch {
        // Best-effort only: prompt delivery must not block on snapshot refresh failures.
      }
      return;
    }
    if (typeof opts.session.ensureMetadataSnapshot === 'function') {
      try {
        await opts.session.ensureMetadataSnapshot();
        snapshotFreshForNextPromptBoundary = true;
      } catch {
        // Best-effort only.
      }
    }
  };

  const confirmQueuedUserMessageDeliveredToProvider = (
    message: QueuedPermissionModeMessage,
    appliedModelId?: string | null,
    delivery?: Readonly<{ kind: 'command' | 'terminal_handoff' }>,
  ): void => {
    const localIds = normalizePendingDeliveryLocalIds(message.userMessageLocalIds);
    if (localIds.length !== 1) return;
    const normalizedAppliedModelId = readNonBlankOpaqueIdentifier(appliedModelId);
    opts.providerInputOutcomeObserver?.({
      kind: 'accepted',
      localId: localIds[0],
      ...(delivery ? { delivery } : {}),
      ...(normalizedAppliedModelId ? { appliedModelId: normalizedAppliedModelId } : {}),
    });
  };

  const reportQueuedUserMessageFailureBeforeProviderAcceptance = (
    message: QueuedPermissionModeMessage,
    error: unknown,
    didAttemptProviderSend: boolean,
  ): void => {
    const localIds = normalizePendingDeliveryLocalIds(message.userMessageLocalIds);
    if (localIds.length !== 1) return;
    const reason = resolveProviderPromptFailureDeliveryReason(error, didAttemptProviderSend);
    if (reason === 'ambiguous_terminal_delivery') {
      opts.providerInputOutcomeObserver?.({
        kind: 'effect_may_have_occurred',
        localId: localIds[0],
      });
      return;
    }
    opts.providerInputOutcomeObserver?.({
      kind: 'rejected_before_effect',
      localId: localIds[0],
      reason,
    });
  };

  const postNotice = (message: string): void => {
    opts.messageBuffer.addMessage(message, 'status');
    opts.session.sendAgentMessage(opts.agentMessageType, { type: 'message', message });
  };

  const ensureFreshSessionSnapshotBeforeTurnBestEffort = async (): Promise<void> => {
    if (snapshotFreshForNextPromptBoundary) {
      return;
    }
    await refreshSessionSnapshotBeforeTurnBestEffort();
  };

  overrideSync.syncFromMetadata();

  const prepareLocalAttachment = async (): Promise<boolean> => {
    if (!wasStarted || opts.shouldExit()) return false;
    overrideSync.syncFromMetadata();
    return await overrideSync.flushPendingAfterStart() === true && !opts.shouldExit();
  };

  /**
   * A permission mode chosen in the composer reaches the running provider session as soon as it is observed,
   * idle or mid-turn, instead of waiting for the next prompt. A provider that cannot take it in place keeps
   * the change for the next prompt, which restarts its session.
   */
  function applyPermissionModeToRunningProvider(mode: PermissionMode): void {
    liveModeApply = liveModeApply.then(async () => {
      if (!wasStarted || !currentMode || opts.shouldExit() || opts.describeUnavailableRuntimeReset) return;
      if (typeof opts.runtime.applyPermissionModeInPlace !== 'function') return;
      const next = { ...currentMode, permissionMode: mode };
      const nextHash = opts.messageQueue.modeHasher(next);
      const appliedOver = currentModeHash;
      if (nextHash === appliedOver) return;
      try {
        if (await opts.runtime.applyPermissionModeInPlace() !== true) return;
      } catch (error) {
        logger.warn('[permissionMode] Could not apply the permission mode to the running session; the next prompt applies it', error);
        return;
      }
      if (wasStarted && currentModeHash === appliedOver) {
        currentModeHash = nextHash;
        currentMode = next;
      }
    });
  }

  /** Metadata is otherwise read only between turns; observe composer permission changes while a turn runs. */
  const observePermissionModeWhileTurnRuns = (): (() => void) => {
    const controller = new AbortController();
    if (typeof opts.session.waitForMetadataUpdate !== 'function') return () => {};
    void (async () => {
      while (!controller.signal.aborted && await opts.session.waitForMetadataUpdate(controller.signal)) {
        if (controller.signal.aborted) return;
        syncPermissionModeFromMetadata();
      }
    })().catch((error: unknown) => {
      logger.debug('[permissionMode] Stopped observing permission changes during the turn', error);
    });
    return () => controller.abort();
  };

  function acceptPermissionMode(mode: PermissionMode): boolean {
    if (launchPermissionMode === null) return true;
    const accepted = mode === launchPermissionMode;
    if (!accepted && mode !== lastRequestedPermissionMode) {
      const notice = opts.describeUnavailableRuntimeReset?.('permission_change');
      if (notice) postNotice(notice);
    }
    lastRequestedPermissionMode = mode;
    return accepted;
  }

  const ensureRuntimeStarted = async (): Promise<{ startedFreshSessionForTurn: boolean }> => {
    if (wasStarted) return { startedFreshSessionForTurn: false };

    const resume = storedSessionIdForResume;
    const resumeId = readNonBlankOpaqueIdentifier(resume?.value) ?? '';
    let strictAbort: StrictInitialResumeError | null = null;
    let startedFreshSessionForTurn = false;

    if (resumeId) {
      storedSessionIdForResume = null; // consume once
      opts.messageBuffer.addMessage('Resuming previous context…', 'status');
      try {
        // Avoid importing ACP replay history into Happier on normal resume; Happier transcript is the source of truth.
        await opts.runtime.startOrLoad(buildStartOrLoadOptions({ resumeId, importHistory: false }));
      } catch (error) {
        if (opts.shouldExit()) return { startedFreshSessionForTurn };
        // A requested native id is only disproven by the provider's typed
        // identity-mismatch fact. Ordinary startup failures (quota, overload,
        // auth, transport) retain the normal resume fallback unless this
        // provider independently requires a fail-closed resume contract.
        const strictNativeIdentityMismatch =
          opts.strictInitialResume === true
          && resume?.origin === 'initial'
          && isAgentNativeResumeIdentityMismatchError(error);
        const shouldFailClosed =
          opts.failClosedOnResumeFailure === true ||
          strictNativeIdentityMismatch;
        if (shouldFailClosed) {
          if (strictNativeIdentityMismatch) {
            await opts.onStrictInitialResumeFailure?.({ resumeId, error });
          }
          const formatted = opts.formatPromptErrorMessage(error);
          const notice = `Resume failed; cannot continue: ${formatted}`;
          opts.messageBuffer.addMessage(notice, 'status');
          const noticeAction = resolveFailedResumeNoticeAction(error);
          if (noticeAction.actionV1) {
            opts.session.sendSessionEvent({ type: 'message', message: notice, ...noticeAction });
          } else {
            opts.session.sendAgentMessage(opts.agentMessageType, { type: 'message', message: notice });
          }
          try {
            await opts.runtime.reset();
          } catch {
            // ignore cleanup failure
          }
          if (opts.shouldExit()) return { startedFreshSessionForTurn };
          strictAbort = strictNativeIdentityMismatch
            ? new StrictInitialResumeError('Strict initial resume failed', error)
            : new ResumeFailClosedError('Resume failed closed', error);
        } else {
          opts.messageBuffer.addMessage('Resume failed; starting a new session.', 'status');
          opts.session.sendAgentMessage(opts.agentMessageType, { type: 'message', message: 'Resume failed; starting a new session.' });
          await opts.runtime.reset();
          if (opts.shouldExit()) return { startedFreshSessionForTurn };
          await opts.runtime.startOrLoad(buildStartOrLoadOptions());
          startedFreshSessionForTurn = true;
        }
      }
    } else {
      await opts.runtime.startOrLoad(buildStartOrLoadOptions());
      startedFreshSessionForTurn = true;
    }

    if (opts.shouldExit()) return { startedFreshSessionForTurn };
    if (strictAbort) throw strictAbort;

    wasStarted = true;
    const initialControlsApplied = await overrideSync.flushPendingAfterStart() === true;
    if (opts.shouldExit()) return { startedFreshSessionForTurn };
    // Provider startup can publish metadata after the prompt-boundary refresh, so keep one post-start catch-up.
    await refreshSessionSnapshotBeforeTurnBestEffort();
    if (opts.shouldExit()) return { startedFreshSessionForTurn };
    syncPermissionModeFromMetadata();
    overrideSync.syncFromMetadata();
    const catchUpControlsApplied = await overrideSync.flushPendingAfterStart() === true;
    if (opts.shouldExit()) return { startedFreshSessionForTurn };
    await opts.onAfterStart?.({
      // A settled/rejected command may disappear during catch-up; absence cannot erase its failure.
      initialControlsApplied: initialControlsApplied && catchUpControlsApplied,
      prepareLocalAttachment,
    });
    if (opts.shouldExit()) return { startedFreshSessionForTurn };
    await opts.runtime.drainPendingAfterStartOrLoad?.();
    return { startedFreshSessionForTurn };
  };

  if (opts.startRuntimeBeforeFirstPrompt === true && !wasStarted) {
    await ensureFreshSessionSnapshotBeforeTurnBestEffort();
    if (opts.shouldExit()) return;
    if (opts.describeUnavailableRuntimeReset && opts.getCurrentPermissionMode) {
      syncPermissionModeFromMetadata();
      launchPermissionMode = opts.getCurrentPermissionMode();
      opts.guardPermissionModeRequests?.(acceptPermissionMode);
      opts.permissionHandler.setPermissionMode(launchPermissionMode);
    }
    overrideSync.syncFromMetadata();
    openedPermissionMode = opts.getCurrentPermissionMode?.() ?? null;
    const eagerStart = await ensureRuntimeStarted();
    if (opts.shouldExit()) return;
    pendingFreshSessionSystemPrompt = eagerStart.startedFreshSessionForTurn;
  }

  while (!opts.shouldExit()) {
    // The runner owns replacement of the input signal after provider cancellation.
    // Join that operation before another input wait instead of retrying an aborted signal.
    const pendingAbort = opts.waitForPendingAbort?.();
    if (pendingAbort) {
      await pendingAbort;
      if (opts.shouldExit()) break;
    }
    let message: QueuedPermissionModeMessage | null = pending;
    pending = null;

    if (!message) {
      const next = await waitForNextPermissionModeMessage({
        messageQueue: opts.messageQueue,
        abortSignal: opts.getAbortSignal(),
        session: opts.session,
        inputConsumer: opts.inputConsumer,
        onMetadataUpdate: async () => {
          await refreshSessionSnapshotBeforeTurnBestEffort();
          syncPermissionModeFromMetadata();
          overrideSync.syncFromMetadata();
          if (!turnInFlight) {
            await overrideSync.flushPendingAfterStart();
          }
        },
      });
      if (!next) continue;
      message = {
        message: next.message,
        mode: next.mode,
        hash: next.hash,
        maxUserMessageSeq: next.maxUserMessageSeq ?? null,
        userMessageLocalIds: next.userMessageLocalIds ?? [],
        providerPromptMeta: next.providerPromptMeta,
      };
    }
    if (!message) continue;

    await liveModeApply;
    if (opts.shouldExit()) break;
    const appendSystemPromptKey = resolveAppendSystemPromptQueueKeyValue(message.mode);
    if (launchPermissionMode !== null) {
      // Messages queued before the startup lock can still carry an older request.
      if (message.mode.permissionMode !== launchPermissionMode) acceptPermissionMode(message.mode.permissionMode);
      if (previousAppendSystemPrompt !== undefined && appendSystemPromptKey !== previousAppendSystemPrompt) {
        const notice = opts.describeUnavailableRuntimeReset?.('settings_change');
        if (notice) postNotice(notice);
      }
      currentModeHash = message.hash;
    } else {
      opts.permissionHandler.setPermissionMode(message.mode.permissionMode);
      if (wasStarted && currentModeHash === null && openedPermissionMode !== null) {
        // The session was opened before its first message, in the permission mode chosen then.
        currentModeHash = opts.messageQueue.modeHasher({ ...message.mode, permissionMode: openedPermissionMode });
        previousAppendSystemPrompt = appendSystemPromptKey;
      }
      if (wasStarted && currentModeHash && message.hash !== currentModeHash) {
        if (opts.describeUnavailableRuntimeReset) {
          currentModeHash = message.hash;
          postNotice(opts.describeUnavailableRuntimeReset('settings_change'));
        } else if (appendSystemPromptKey === previousAppendSystemPrompt
          && await opts.runtime.applyPermissionModeInPlace?.() === true) {
          if (opts.shouldExit()) break;
          currentModeHash = message.hash;
        }
      }
    }
    if (wasStarted && currentModeHash && message.hash !== currentModeHash) {
      const resumeId = opts.runtime.getSessionId();
      currentModeHash = message.hash;
      const shouldResumeAfterPermissionModeChange =
        typeof opts.runtime.shouldResumeAfterPermissionModeChange === 'function'
          ? opts.runtime.shouldResumeAfterPermissionModeChange()
          : true;
      if (resumeId && shouldResumeAfterPermissionModeChange) {
        storedSessionIdForResume = { value: resumeId, origin: 'restart' };
      } else {
        storedSessionIdForResume = null;
      }

      opts.messageBuffer.addMessage(`Restarting ${opts.providerName} session (permission settings changed)…`, 'status');
      await opts.runtime.reset();
      if (opts.shouldExit()) break;
      wasStarted = false;
      overrideSync = createOverrideSync();
      // A fresh session that got no message yet still needs its system prompt after this.
      await opts.onAfterReset?.();
      if (opts.shouldExit()) break;
      opts.permissionHandler.reset();
      opts.setThinking(false);
      opts.keepAlive();

      pending = message;
      continue;
    }

    currentModeHash = message.hash;
    currentMode = message.mode;
    previousAppendSystemPrompt = appendSystemPromptKey;
    await ensureFreshSessionSnapshotBeforeTurnBestEffort();
    syncPermissionModeFromMetadata();
    overrideSync.syncFromMetadata();
    await overrideSync.flushPendingAfterStart();
    opts.messageBuffer.addMessage(message.message.text, 'user');

    const providerOwnsPromptTurn = opts.runtime.promptTurnOwner === 'provider';
    const special = parseSpecialCommand(message.message.text);
    const accountCommandNotice = describeProviderAccountSlashCommand(opts.agentMessageType, message.message.text, opts.providerName);
    if (accountCommandNotice) {
      postNotice(accountCommandNotice);
      confirmQueuedUserMessageDeliveredToProvider(message, undefined, { kind: 'command' });
      if (!providerOwnsPromptTurn) opts.sendReady();
      continue;
    }
    if (special.type === 'clear' && opts.describeUnavailableRuntimeReset) {
      postNotice(opts.describeUnavailableRuntimeReset('clear'));
      confirmQueuedUserMessageDeliveredToProvider(message, undefined, { kind: 'command' });
      if (!providerOwnsPromptTurn) opts.sendReady();
      continue;
    }
    if (special.type === 'clear') {
      opts.messageBuffer.addMessage(`Resetting ${opts.providerName} session…`, 'status');
      await opts.runtime.reset();
      confirmQueuedUserMessageDeliveredToProvider(message, undefined, { kind: 'command' });
      wasStarted = false;
      overrideSync = createOverrideSync();
      pendingFreshSessionSystemPrompt = false;
      await opts.onAfterReset?.();
      opts.permissionHandler.reset();
      opts.setThinking(false);
      opts.keepAlive();
      opts.messageBuffer.addMessage('Session reset.', 'status');
      opts.sendReady();
      continue;
    }

    let shouldSendReady = true;
    let suppressFlushTurnFailure = false;
    let didBeginRuntimeTurn = false;
    let readyTurnContext: ReadyNotificationTurnContext | undefined;
    let didAttemptProviderSend = false;
    let didConfirmProviderAccepted = false;
    let appliedModelIdForPrompt: string | null = null;
    // Retiring the replay seed belongs to provider ACCEPTANCE of the prompt the seed
    // was prefixed to — not to that prompt's turn completing. On the ACP seam the
    // prompt call stays pending for the whole turn, so gating retirement on its
    // return let an accepted-then-aborted turn leave the seed live and prefix the
    // entire carry-over context onto the next message.
    let pendingReplaySeedSettlement: (() => Promise<unknown>) | null = null;
    let replaySeedSettlement: Promise<unknown> | null = null;
    const confirmProviderDelivery = (delivery?: Readonly<{ kind: 'terminal_handoff' }>): void => {
      if (didConfirmProviderAccepted) return;
      didConfirmProviderAccepted = true;
      const settle = pendingReplaySeedSettlement;
      pendingReplaySeedSettlement = null;
      // The seed owner reports its own failures and never rejects; the promise is
      // awaited below so retirement is durable before the next prompt resolves.
      if (settle) replaySeedSettlement = settle();
      confirmQueuedUserMessageDeliveredToProvider(message, delivery ? undefined : appliedModelIdForPrompt, delivery);
    };
    const awaitReplaySeedSettlement = async (): Promise<void> => {
      const settlement = replaySeedSettlement;
      if (!settlement) return;
      replaySeedSettlement = null;
      await settlement;
    };
    const stopObservingPermissionMode = observePermissionModeWhileTurnRuns();
    try {
      turnInFlight = true;
      let shouldApplyFreshSessionSystemPrompt = pendingFreshSessionSystemPrompt;
      const localId = typeof message.message.localId === 'string' && message.message.localId ? message.message.localId : null;
      const committedUserMessageSeq = providerOwnsPromptTurn
        ? null
        : await waitForCommittedUserPromptBoundary(opts.session, localId);
      if (opts.shouldExit()) {
        shouldSendReady = false;
        break;
      }
      const lastObservedMessageSeq = typeof opts.session.getLastObservedMessageSeq === 'function'
        ? normalizePositiveSeq(opts.session.getLastObservedMessageSeq())
        : null;
      const startSeqExclusive = committedUserMessageSeq !== null && lastObservedMessageSeq !== null
        ? Math.max(committedUserMessageSeq, lastObservedMessageSeq)
        : committedUserMessageSeq ?? lastObservedMessageSeq;
      if (!providerOwnsPromptTurn && typeof opts.session.beginTurnAssistantTextSnapshot === 'function') {
        const turnToken = opts.session.beginTurnAssistantTextSnapshot({
          startSeqExclusive,
        });
        readyTurnContext = { turnToken, startSeqExclusive };
      }
      if (!providerOwnsPromptTurn) {
        opts.runtime.beginTurn();
        didBeginRuntimeTurn = true;
      }
      if (!wasStarted) {
        const runtimeStart = await ensureRuntimeStarted();
        if (opts.shouldExit()) {
          shouldSendReady = false;
          break;
        }
        shouldApplyFreshSessionSystemPrompt =
          runtimeStart.startedFreshSessionForTurn || shouldApplyFreshSessionSystemPrompt;
      }

      const special = parseSpecialCommand(message.message.text);
      if (special.type === 'compact' && typeof opts.runtime.compactContext === 'function') {
        const compact = async () => {
          await opts.runtime.compactContext!(special.originalMessage ?? message.message.text.trim());
        };
        if (opts.inputConsumer) {
          const outcome = await opts.inputConsumer.runProviderInputDispatch({
            abortSignal: opts.getAbortSignal(),
            dispatch: compact,
          });
          if (outcome.status === 'cancelled') {
            shouldSendReady = false;
            continue;
          }
        } else {
          await compact();
        }
        confirmQueuedUserMessageDeliveredToProvider(message);
        continue;
      }

      const providerNativeCommand = special.type === null
        && typeof opts.runtime.isProviderNativeCommand === 'function'
        && await opts.runtime.isProviderNativeCommand(message.message.text);
      pendingFreshSessionSystemPrompt = providerNativeCommand
        ? shouldApplyFreshSessionSystemPrompt
        : false;

      const nowMs = Date.now();
      const seedResolution = await resolveProviderPromptForDispatch({
        session: opts.session,
        userText: message.message.text,
        allowSeed: special.type === null && !providerNativeCommand,
        localId,
        nowMs,
        refreshMetadataBeforeRead: false,
        meta: message.providerPromptMeta,
        catalogs: {
          ...(typeof opts.runtime.listSkills === 'function'
            ? { listSkills: () => opts.runtime.listSkills!() }
            : {}),
          ...(typeof opts.runtime.listVendorPlugins === 'function'
            ? { listVendorPlugins: () => opts.runtime.listVendorPlugins!() }
            : {}),
        },
      });
      const dispatchMeta = seedResolution.meta;
      if (seedResolution.seedApplied) {
        pendingReplaySeedSettlement = seedResolution.settleReplaySeedOnProviderAcceptance;
      }
      if (opts.shouldExit()) {
        shouldSendReady = false;
        break;
      }
      snapshotFreshForNextPromptBoundary = false;
      didReplaySeedBootstrap = true;
      shouldApplyFreshSessionSystemPrompt = shouldApplyFreshSessionSystemPrompt && !providerNativeCommand;
      const explicitBaseOverride = shouldApplyFreshSessionSystemPrompt
        ? resolveAppendSystemPromptBaseOverride(message.mode)
        : undefined;
      const freshSessionSystemPrompt = shouldApplyFreshSessionSystemPrompt
        ? await opts.resolveFreshSessionSystemPrompt?.({
            baseOverride: explicitBaseOverride,
          })
        : undefined;
      if (opts.shouldExit()) {
        shouldSendReady = false;
        break;
      }
      const effectiveAppendSystemPrompt = typeof freshSessionSystemPrompt === 'string'
        ? freshSessionSystemPrompt.trim()
        : '';
      const providerPrompt =
        shouldApplyFreshSessionSystemPrompt && effectiveAppendSystemPrompt.trim().length > 0
          ? `${makeHappierAuthoredPromptTextInertForSession(effectiveAppendSystemPrompt.trim(), opts.session.getMetadataSnapshot())}\n\n${seedResolution.providerPrompt}`
          : seedResolution.providerPrompt;

      const dispatchProviderPrompt = async () => {
        const modelState = readNewestSessionModelsMetadataStateV1(opts.session.getMetadataSnapshot());
        appliedModelIdForPrompt = (
          !opts.providerId
          || modelState?.provider === opts.providerId
        )
          ? modelState?.currentModelId ?? null
          : null;
        if (typeof opts.runtime.sendPromptWithMeta === 'function') {
          didAttemptProviderSend = true;
          await opts.runtime.sendPromptWithMeta({
            text: providerPrompt,
            localId,
            ...(dispatchMeta ? { meta: dispatchMeta as Record<string, unknown> } : {}),
            onProviderPromptAccepted: () => confirmProviderDelivery(),
            ...(providerOwnsPromptTurn
              ? { onProviderPromptHandedOff: () => confirmProviderDelivery({ kind: 'terminal_handoff' }) }
              : {}),
          });
          if (!providerOwnsPromptTurn) confirmProviderDelivery();
        } else {
          didAttemptProviderSend = true;
          await opts.runtime.sendPrompt(providerPrompt);
          if (!providerOwnsPromptTurn) confirmProviderDelivery();
        }
        // Retirement was already started by the delivery callback. Awaiting it here
        // keeps an ordinary turn's ordering unchanged. An accepted prompt whose turn
        // then fails skips this line, so the `finally` below awaits it instead.
        await awaitReplaySeedSettlement();
      };
      if (opts.inputConsumer) {
        const outcome = await opts.inputConsumer.runProviderInputDispatch({
          abortSignal: opts.getAbortSignal(),
          dispatch: dispatchProviderPrompt,
        });
        if (outcome.status === 'cancelled') {
          shouldSendReady = false;
          continue;
        }
      } else {
        await dispatchProviderPrompt();
      }
    } catch (error) {
      if (!didConfirmProviderAccepted) {
        reportQueuedUserMessageFailureBeforeProviderAcceptance(message, error, didAttemptProviderSend);
      }

      if (error instanceof StrictInitialResumeError || error instanceof ResumeFailClosedError) {
        shouldSendReady = false;
        suppressFlushTurnFailure = true;
        throw error;
      }
      if (!isAbortLikeError(error)) {
        let surfacedStructuredFailure = false;
        if (!providerOwnsPromptTurn && typeof opts.runtime.failTurn === 'function') {
          try {
            const result = await opts.runtime.failTurn(error);
            surfacedStructuredFailure = result !== false;
          } catch {
            surfacedStructuredFailure = false;
          }
        }
        if (!surfacedStructuredFailure) {
          opts.session.sendAgentMessage(opts.agentMessageType, { type: 'message', message: opts.formatPromptErrorMessage(error) });
        }
      }
    } finally {
      stopObservingPermissionMode();
      turnInFlight = false;
      // The provider confirmed delivery but the turn then failed, was cancelled, or
      // the backend was disposed. Retirement is already in flight; drain it here so
      // the next prompt reads a settled seed instead of prefixing it a second time.
      await awaitReplaySeedSettlement();
      let releasedToProviderTurn = false;
      if (didBeginRuntimeTurn && !opts.shouldExit()) {
        if (suppressFlushTurnFailure) {
          try {
            await opts.runtime.flushTurn();
          } catch {}
        } else {
          const turnResult = await opts.runtime.flushTurn();
          if (turnResult?.releasedToProviderTurn === true) {
            releasedToProviderTurn = true;
          } else if (turnResult) {
            readyTurnContext = {
              turnToken: readyTurnContext?.turnToken ?? null,
              startSeqExclusive: readyTurnContext?.startSeqExclusive ?? null,
              turnResult,
            };
          }
        }
      }
      // Metadata updates can arrive while we're mid-turn.
      overrideSync.syncFromMetadata();
      // Once a turn began, the runtime flush owns provider activity, including native work
      // that outlives command callback completion. Setup/exit paths have no runtime flush.
      if (!providerOwnsPromptTurn && (!didBeginRuntimeTurn || opts.shouldExit())) opts.setThinking(false);
      opts.keepAlive();
      if (shouldSendReady && !providerOwnsPromptTurn && !opts.shouldExit() && !releasedToProviderTurn) {
        opts.sendReady(readyTurnContext);
      }
    }
  }
}
