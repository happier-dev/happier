import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { isSessionRetiredForServer } from '@/sync/store/domains/sessions';
import { resolveVoiceAgentRunBackendId } from '@happier-dev/protocol/voice/voiceAgentRunMetadataV1';
import type { VoiceAgentHandle } from '@/voice/agent/types';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { isVoiceAgentNotFoundError } from '@/voice/agent/voiceAgentErrorGuards';
import { readPersistedVoiceConversationRuntimeState } from '@/voice/binding/voiceConversationBindingPersistence';
import { readPersistentVoiceTranscriptEpoch } from '@/voice/persistence/voiceTranscriptMemory';
import {
  sessionExecutionRunGet,
  sessionExecutionRunList,
  sessionExecutionRunStop,
} from '@/sync/ops/sessionExecutionRuns';
import { normalizeNonEmptyString } from '@/voice/shared/normalizeNonEmptyString';
import { createAbortRacer } from '@/voice/agent/voiceAgentAbort';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createRpcCallError, readRpcErrorCode } from '@/sync/runtime/rpcErrors';
import { readRefusedVoiceRunEnd, observeVoiceRunEnd, readVoiceRunState, VoiceRunStopUnconfirmedError } from './voiceRunStopReconciliation';
import {
  clearVoiceAgentRunMetadata,
  persistVoiceAgentRunMetadata,
} from '@/voice/agent/voiceAgentRunState';

export function createVoiceRunRecovery(
  args: Readonly<{
    createHandle: (sessionId: string) => Promise<VoiceAgentHandle>;
    voiceAgentBySessionId: Map<string, VoiceAgentHandle>;
    voiceAgentInitBySessionId: Map<string, Promise<VoiceAgentHandle>>;
    voiceAttemptExplicitContextBySessionId: Map<string, string[]>;
    deferredTargetSessionContextBySessionId: Map<string, (() => string) | null>;
    latestAutomaticUiContextBySessionId: Map<string, string>;
    onHandleChanged?: (sessionId: string, handle: VoiceAgentHandle | undefined) => void;
  }>,
): Readonly<{
  appendAttemptContextUpdate: (sessionId: string, update: string) => void;
  appendAutomaticUiContextUpdate: (sessionId: string, update: string) => void;
  commit: (sessionId: string) => Promise<string>;
  ensureRunning: (sessionId: string) => Promise<void>;
  reconcileRunForRetry: (sessionId: string) => Promise<void>;
  getVoiceAgentHandle: (sessionId: string) => Promise<VoiceAgentHandle>;
  isActive: (sessionId: string) => boolean;
  resetCachedHandle: (sessionId: string) => void;
  releaseCachedState: (sessionId: string) => void;
  prepareStop: (
    sessionId: string,
    beforeStop?: () => Promise<void>,
    reason?: 'continued_elsewhere',
  ) => Readonly<{
    accountLifetime: ServerAccountScopeLifetime | null;
    run: (signal?: AbortSignal) => Promise<void>;
  }>;
}> {
  const getVoiceAgentHandle = async (
    sessionId: string,
  ): Promise<VoiceAgentHandle> => {
    const existing = args.voiceAgentBySessionId.get(sessionId);
    if (existing) return existing;
    const pending = args.voiceAgentInitBySessionId.get(sessionId);
    if (pending) return await pending;

    const init = args.createHandle(sessionId);
    args.voiceAgentInitBySessionId.set(sessionId, init);
    try {
      const handle = await init;
      if (
        args.voiceAgentInitBySessionId.get(sessionId) === init &&
        handle.accountLifetime.isCurrent()
      ) {
        args.voiceAgentBySessionId.set(sessionId, handle);
        args.onHandleChanged?.(sessionId, handle);
      }
      return handle;
    } finally {
      if (args.voiceAgentInitBySessionId.get(sessionId) === init)
        args.voiceAgentInitBySessionId.delete(sessionId);
    }
  };

  const resetCachedHandle = (sessionId: string): void => {
    args.voiceAgentBySessionId.delete(sessionId);
    args.onHandleChanged?.(sessionId, undefined);
  };

  const reconcileRunForRetry = async (sessionId: string): Promise<void> => {
    const handle = args.voiceAgentBySessionId.get(sessionId);
    if (!handle) return;
    const { accountLifetime, signal } = handle;
    const [transcriptEpoch, state] = await Promise.all([
      readPersistentVoiceTranscriptEpoch({ accountLifetime, signal }),
      readVoiceRunState({ accountLifetime, signal, rpcSessionId: handle.rpcSessionId, runId: handle.voiceAgentId }),
    ]);
    if (transcriptEpoch === handle.transcriptEpoch && state === 'running') return;
    if (args.voiceAgentBySessionId.get(sessionId) !== handle) return;
    resetCachedHandle(sessionId);
    await getVoiceAgentHandle(sessionId);
  };

  const releaseCachedState = (sessionId: string): void => {
    args.voiceAgentInitBySessionId.delete(sessionId);
    resetCachedHandle(sessionId);
    args.voiceAttemptExplicitContextBySessionId.delete(sessionId);
    args.deferredTargetSessionContextBySessionId.delete(sessionId);
    args.latestAutomaticUiContextBySessionId.delete(sessionId);
  };

  const commit = async (sessionId: string): Promise<string> => {
    let lastHandle: VoiceAgentHandle | null = null;
    const commitWithHandle = async () => {
      const handle = await getVoiceAgentHandle(sessionId);
      lastHandle = handle;
      const response = await handle.client.commit({
        sessionId: handle.rpcSessionId,
        voiceAgentId: handle.voiceAgentId,
        kind: 'session_instruction',
      });

      if (handle.backend === 'daemon') {
        const metadataSessionId = handle.metadataSessionId;
        if (metadataSessionId) {
          try {
            const getRes = await sessionExecutionRunGet(
              handle.rpcSessionId,
              {
                runId: handle.voiceAgentId,
                includeStructured: false,
              },
              { scope: handle.accountLifetime.scope, signal: handle.signal },
            );
            if ('run' in getRes) {
              await persistVoiceAgentRunMetadata(metadataSessionId, {
                runId: handle.voiceAgentId,
                backendTarget: getRes.run.backendTarget,
                resumeHandle: getRes.run.resumeHandle ?? null,
                accountLifetime: handle.accountLifetime,
              });
            }
          } catch {
            // best-effort only
          }
        }
      }
      return response.commitText;
    };

    try {
      return await commitWithHandle();
    } catch (error) {
      if (await readRefusedVoiceRunEnd(error, lastHandle) !== 'gone') throw error;
      resetCachedHandle(sessionId);
      return await commitWithHandle();
    }
  };

  const prepareStop = (
    sessionId: string,
    beforeStop?: () => Promise<void>,
    reason?: 'continued_elsewhere',
  ) => {
    const admittedLifetime = captureActiveServerAccountScopeLifetime();
    const existingHandle = args.voiceAgentBySessionId.get(sessionId) ?? null;
    const persistedRuntimeState = readPersistedVoiceConversationRuntimeState({
      managedSessionId: sessionId,
      conversationSessionId: existingHandle?.rpcSessionId,
    });
    const metadataSessionId = persistedRuntimeState?.metadataSessionId ?? null;
    const persistedRunMeta = persistedRuntimeState?.runMetadata ?? null;
    const pendingInit = args.voiceAgentInitBySessionId.get(sessionId) ?? null;
    releaseCachedState(sessionId);
    const run = async (signal?: AbortSignal): Promise<void> => {
      const caller = createAbortRacer(signal);
      caller.throwIfAborted();
      await caller.race(Promise.resolve(beforeStop?.()));

      const handle = existingHandle
        ? existingHandle
        : pendingInit
          ? await caller.race(pendingInit.catch(() => null))
          : null;

      // A connected continuation retires this client's custody only. The
      // same carrier/run now serves the arriving client; neither the old
      // handle nor a metadata fallback authorizes stopping it or clearing it.
      if (reason === 'continued_elsewhere') return;

      const accountLifetime = handle?.accountLifetime ?? admittedLifetime;
      if (!accountLifetime) return;
      // Authoritative Session retirement removed this client's exact carrier.
      // Settle local custody without reopening its encrypted RPC.
      const carrierSessionId = handle?.rpcSessionId ?? metadataSessionId ?? sessionId;
      if (accountLifetime.isCurrent() && isSessionRetiredForServer(
        storage.getState().deletedSessionIds, carrierSessionId, accountLifetime.scope.serverId,
      )) return;
      const runOptions = { scope: accountLifetime.scope, signal };
      let unconfirmedStop: VoiceRunStopUnconfirmedError | null = null;
      // Unavailability must retain its exact recovery fact even for an
      // unobserved cleanup. Other ordered failures still own their barrier.
      const cleanupFailure = (error: unknown): undefined => {
        if ((signal || readRpcErrorCode(error) === 'target_unavailable') && !isVoiceAgentNotFoundError(error)) throw error;
        return undefined;
      };
      const reconcileStopFailure = async (error: unknown, rpcSessionId: string, runId: string): Promise<void> => {
        if (readRpcErrorCode(error) === 'target_unavailable') {
          const target = await observeVoiceRunEnd({ accountLifetime, rpcSessionId, runId, signal });
          if (target === 'unreachable') unconfirmedStop ??= new VoiceRunStopUnconfirmedError(rpcSessionId, runId, error);
          return;
        }
        if (readRpcErrorCode(error) === 'execution_run_not_allowed') {
          // Stop rejects an already-terminal Run. Only its current exact
          // Account/Run observation, never the refusal code alone, settles
          // this client's retirement barrier. Host resource cleanup remains
          // with the execution owner.
          if (await observeVoiceRunEnd({ accountLifetime, rpcSessionId, runId, signal }) !== 'unreachable') return;
        }
        cleanupFailure(error);
      };
      const stopRun = async (
        rpcSessionId: string,
        runId: string,
      ): Promise<void> => {
        try {
          const stopped = await sessionExecutionRunStop(rpcSessionId, { runId }, runOptions);
          if (stopped.ok === false) throw createRpcCallError({ error: stopped.error, errorCode: stopped.errorCode });
        } catch (error) {
          await reconcileStopFailure(error, rpcSessionId, runId);
        }
      };
      const cleanupMetadataSessionId = handle
        ? handle.metadataSessionId
        : metadataSessionId;

      const fallbackRpcSessionId =
        sessionId === VOICE_AGENT_GLOBAL_SESSION_ID
          ? (metadataSessionId ?? sessionId)
          : sessionId;
      const daemonRpcSessionId =
        handle?.backend === 'daemon'
          ? handle.rpcSessionId
          : fallbackRpcSessionId;
      const daemonBackendId = normalizeNonEmptyString(
        handle?.backend === 'daemon'
          ? handle.agentBackendId
          : (persistedRunMeta?.backendId ?? null),
      );

      const stopPrimaryRun = async (): Promise<void> => {
        if (handle) {
          try {
            await handle.client.stop({
              sessionId: handle.rpcSessionId,
              voiceAgentId: handle.voiceAgentId,
              signal,
            });
          } catch (error) {
            await reconcileStopFailure(error, handle.rpcSessionId, handle.voiceAgentId);
          }
        } else if (persistedRunMeta?.runId) {
          await stopRun(fallbackRpcSessionId, persistedRunMeta.runId);
        }
      };
      const cleanupOtherRuns = async (): Promise<void> => {
        if (daemonBackendId) {
          // The exact primary Run owns the Stop result. Other matching Runs are
          // best-effort cleanup; a failed sweep does not undo that result.
          const inventoryFailure = (error: unknown): undefined => {
            caller.throwIfAborted();
            console.warn('[voiceRunRecovery] Additional Voice Run cleanup could not be confirmed', {
              errorCode: readRpcErrorCode(error),
            });
            return undefined;
          };
          const listed = await sessionExecutionRunList(daemonRpcSessionId, {}, runOptions).catch(inventoryFailure);
          if (listed && !('runs' in listed)) {
            inventoryFailure(createRpcCallError({ error: listed.error, errorCode: listed.errorCode }));
          }
          const runs = listed && 'runs' in listed ? listed.runs : [];
          const matchingRunIds: string[] = Array.from(
            new Set(
              runs
                .filter(
                  (run) =>
                    run.intent === 'voice_agent' &&
                    run.status === 'running' &&
                    // The exact primary Stop is reconciled separately; this
                    // sweep stops only other Runs, never retries the primary.
                    run.runId !== (handle?.voiceAgentId ?? persistedRunMeta?.runId) &&
                    resolveVoiceAgentRunBackendId(run.backendTarget) ===
                      daemonBackendId,
                )
                .map((run) => run.runId),
            ),
          );
          for (const runId of matchingRunIds) {
            const stopped = await sessionExecutionRunStop(daemonRpcSessionId, { runId }, runOptions).catch(inventoryFailure);
            if (stopped?.ok === false) inventoryFailure(createRpcCallError({ error: stopped.error, errorCode: stopped.errorCode }));
          }
        }
      };
      // Inventory excludes the exact primary Run, so its request need not
      // wait for that Stop acknowledgment. Join both before final settlement;
      // an early rejection must neither detach cleanup nor go unobserved.
      const [primaryStop, otherRunsCleanup] = await Promise.allSettled([stopPrimaryRun(), cleanupOtherRuns()]);
      if (primaryStop.status === 'rejected') throw primaryStop.reason;
      if (otherRunsCleanup.status === 'rejected') throw otherRunsCleanup.reason;
      // One unresolved Stop never prevents cleanup of the other observed Runs.
      // Preserve the exact retained pointer and report uncertainty after the sweep.
      if (unconfirmedStop) throw unconfirmedStop;

      await clearVoiceAgentRunMetadata(
        cleanupMetadataSessionId,
        accountLifetime,
      ).catch(() => {});
    };
    return {
      accountLifetime: existingHandle?.accountLifetime ?? admittedLifetime,
      run,
    };
  };

  const appendAttemptContextUpdate = (
    sessionId: string,
    update: string,
  ): void => {
    const text = update.trim();
    if (!text) return;

    const existing =
      args.voiceAttemptExplicitContextBySessionId.get(sessionId) ?? [];
    args.voiceAttemptExplicitContextBySessionId.set(sessionId, [
      ...existing,
      text,
    ]);
  };

  const appendAutomaticUiContextUpdate = (
    sessionId: string,
    update: string,
  ): void => {
    const text = update.trim();
    if (!text) return;
    args.latestAutomaticUiContextBySessionId.set(sessionId, text);
  };

  return {
    appendAttemptContextUpdate,
    appendAutomaticUiContextUpdate,
    commit,
    ensureRunning: async (sessionId: string) => {
      await getVoiceAgentHandle(sessionId);
    },
    reconcileRunForRetry,
    getVoiceAgentHandle,
    isActive: (sessionId: string) => args.voiceAgentBySessionId.has(sessionId),
    resetCachedHandle,
    releaseCachedState,
    prepareStop,
  };
}
