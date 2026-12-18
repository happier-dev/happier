/**
 * OpenCode CLI Entry Point
 *
 * Runs the OpenCode agent through Happier CLI using the selected server-native or ACP backend.
 */

import type { PermissionMode } from '@/api/types';
import { logger } from '@/ui/logger';
import type { Credentials } from '@/persistence';
import { initialMachineMetadata } from '@/daemon/machine/metadata';
import { formatProviderPromptErrorMessage } from '@/agent/runtime/formatProviderPromptErrorMessage';
import {
  buildInFlightSteerCapabilityFields,
  publishInFlightSteerCapability,
} from '@/agent/runtime/publishInFlightSteerCapability';
import { runStandardAcpProvider, type StandardAcpProviderConfig, type StandardAcpProviderRunOptions } from '@/agent/runtime/runStandardAcpProvider';
import { updateAgentStateBestEffort } from '@/api/session/sessionWritesBestEffort';

import { maybeUpdateOpenCodeSessionIdMetadata, type OpenCodeSessionMetadataPublicationState } from './utils/opencodeSessionIdMetadata';
import { createOpenCodeAcpRuntime } from './acp/runtime';
import {
  isLoopbackManagedOpenCodeBaseUrl,
  readSharedManagedOpenCodeServerStateBestEffort,
} from './server/sharedManagedServer';
import { createOpenCodeServerRuntime } from './server/runtime';
import { createOpenCodeSharedLocalControl } from './localControl/createOpenCodeSharedLocalControl';
import { resolveOpenCodeLocalControlSupport } from './localControl/resolveOpenCodeLocalControlSupport';
import { resolveOpenCodeBackendModeFromEnv } from './backendMode';
import { hasHostedAttachedTerminalPresentation } from '@/agent/localControl/createAttachedTerminalSupervisor';

type OpenCodeRunOptions = StandardAcpProviderRunOptions & {
  credentials: Credentials;
  permissionMode?: PermissionMode;
  startingMode?: 'local' | 'remote';
};

export async function runOpenCode(opts: OpenCodeRunOptions): Promise<void> {
  await runStandardAcpProvider(opts, createOpenCodeProviderConfig(opts));
}

export function createOpenCodeProviderConfig(opts: OpenCodeRunOptions): StandardAcpProviderConfig {
  const lastPublishedOpenCodeSessionMetadata: OpenCodeSessionMetadataPublicationState = {
    sessionId: null as string | null,
    backendMode: null as 'server' | 'acp' | null,
    serverBaseUrl: null as string | null,
    serverBaseUrlExplicit: false,
  };
  const backendMode = resolveOpenCodeBackendModeFromEnv(process.env);
  const hasHostedTerminal = backendMode === 'server' && hasHostedAttachedTerminalPresentation(opts.terminalRuntime);
  let serverRuntime: ReturnType<typeof createOpenCodeServerRuntime> | null = null;
  let currentSession: Parameters<NonNullable<StandardAcpProviderConfig['onAfterStart']>>[0]['session'] | null = null;
  let currentRuntime: Parameters<NonNullable<StandardAcpProviderConfig['onAfterStart']>>[0]['runtime'] | null = null;
  let prepareLocalAttachment: (() => Promise<boolean>) | null = null;
  let unregisterAttachPreparation: (() => void) | null = null;
  let steerCapabilityRecoveryAbort: AbortController | null = null;
  let capabilityLifecycleGeneration = 0;
  let capabilityPublishAttemptId = 0;
  let mountRemoteUi = (): void => undefined;
  let unmountRemoteUi = async (): Promise<void> => undefined;

  const cancelSteerCapabilityRecovery = (): void => {
    const controller = steerCapabilityRecoveryAbort;
    if (!controller) return;
    steerCapabilityRecoveryAbort = null;
    try {
      controller.abort();
    } catch {
      // ignore
    }
  };

  const publishOpenCodeSteerCapabilityWithRecovery = (
    targetSession: NonNullable<typeof currentSession>,
    runtime: NonNullable<typeof serverRuntime>,
    retryAttempt = 0,
  ): void => {
    const generation = capabilityLifecycleGeneration;
    const attemptId = ++capabilityPublishAttemptId;
    cancelSteerCapabilityRecovery();
    void publishInFlightSteerCapability({
      session: targetSession,
      runtime,
      logPrefix: '[opencode]',
      extraCapabilities: { askUserQuestionAnswersInPermission: true },
      isCurrent: () => (
        generation === capabilityLifecycleGeneration
        && (!currentRuntime || currentRuntime === runtime)
        && (!currentSession || currentSession === targetSession)
      ),
    }).then((published) => {
      if (
        published
        || attemptId !== capabilityPublishAttemptId
        || generation !== capabilityLifecycleGeneration
        || (currentRuntime && currentRuntime !== runtime)
        || (currentSession && currentSession !== targetSession)
      ) {
        return;
      }
      runtime.invalidatePublishedInFlightSteerState?.();
      if (steerCapabilityRecoveryAbort) {
        return;
      }
      const controller = new AbortController();
      steerCapabilityRecoveryAbort = controller;
      const triggerRetry = (nextAttempt: number): void => {
        if (steerCapabilityRecoveryAbort === controller) {
          steerCapabilityRecoveryAbort = null;
        }
        if (
          controller.signal.aborted
          || attemptId !== capabilityPublishAttemptId
          || generation !== capabilityLifecycleGeneration
          || (currentRuntime && currentRuntime !== runtime)
          || (currentSession && currentSession !== targetSession)
        ) {
          return;
        }
        publishOpenCodeSteerCapabilityWithRecovery(targetSession, runtime, nextAttempt);
      };

      const isAlreadyOnline = (targetSession as { isSessionSocketOnline?: () => boolean }).isSessionSocketOnline?.() === true;
      if (isAlreadyOnline && retryAttempt < 1) {
        const timer = setTimeout(() => {
          triggerRetry(retryAttempt + 1);
        }, 100);
        timer.unref?.();
        controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
        return;
      }

      const hasMetadataWait = typeof targetSession.waitForMetadataUpdate === 'function';
      const subscribeConnection = (targetSession as {
        subscribeToSessionConnectionState?: (listener: (state: { phase?: string }) => void) => () => void;
      }).subscribeToSessionConnectionState;
      const hasConnectionSub = typeof subscribeConnection === 'function';
      if (!hasMetadataWait && !hasConnectionSub) {
        if (steerCapabilityRecoveryAbort === controller) {
          steerCapabilityRecoveryAbort = null;
        }
        return;
      }

      let settled = false;
      let unsubscribeConnection: (() => void) | null = null;
      const settleRecovery = (shouldRetry: boolean): void => {
        if (settled) return;
        settled = true;
        unsubscribeConnection?.();
        unsubscribeConnection = null;
        const wasSuperseded = controller.signal.aborted || generation !== capabilityLifecycleGeneration || attemptId !== capabilityPublishAttemptId;
        if (!shouldRetry || wasSuperseded) {
          if (steerCapabilityRecoveryAbort === controller) {
            steerCapabilityRecoveryAbort = null;
          }
          return;
        }
        try {
          controller.abort('recovery-triggered');
        } catch {
          // ignore
        }
        if (steerCapabilityRecoveryAbort === controller) {
          steerCapabilityRecoveryAbort = null;
        }
        if (
          (currentRuntime && currentRuntime !== runtime)
          || (currentSession && currentSession !== targetSession)
        ) {
          return;
        }
        publishOpenCodeSteerCapabilityWithRecovery(targetSession, runtime, 0);
      };

      if (hasConnectionSub) {
        const unsubscribe = subscribeConnection.call(targetSession, (state) => {
          if (state?.phase === 'online') {
            settleRecovery(true);
          }
        });
        if (settled) {
          unsubscribe?.();
        } else {
          unsubscribeConnection = unsubscribe;
          controller.signal.addEventListener('abort', () => {
            unsubscribeConnection?.();
            unsubscribeConnection = null;
          }, { once: true });
        }
      }
      if (hasMetadataWait && !settled) {
        void targetSession.waitForMetadataUpdate(controller.signal).then(
          (recovered) => {
            if (recovered) {
              settleRecovery(true);
            } else if (!hasConnectionSub || controller.signal.aborted) {
              settleRecovery(false);
            }
          },
          () => {
            if (!hasConnectionSub || controller.signal.aborted) {
              settleRecovery(false);
            }
          },
        );
      }
    });
  };
  const localControl = createOpenCodeSharedLocalControl({
    support: resolveOpenCodeLocalControlSupport({
      backendMode,
      hasTTY: process.stdout.isTTY && process.stdin.isTTY,
      hasHostedTerminal,
    }),
    startingMode: opts.startingMode ?? (opts.startedBy === 'terminal' && backendMode === 'server' ? 'local' : 'remote'),
    terminalRuntime: opts.terminalRuntime,
    getSession: () => currentSession,
    getSessionId: () => currentRuntime?.getSessionId() ?? null,
    prepareAttachment: async () => prepareLocalAttachment ? await prepareLocalAttachment() : false,
    getDirectory: () => currentSession?.getMetadataSnapshot()?.path ?? process.cwd(),
    getServerTarget: async () => {
      const selected = currentRuntime === serverRuntime ? serverRuntime?.getManagedServerIdentity() : null;
      if (selected) return { baseUrl: selected.baseUrl,
        ...(selected.launchEnvFingerprint ? { managedServerLaunchFingerprint: selected.launchEnvFingerprint } : {}) };
      const raw = typeof process.env.HAPPIER_OPENCODE_SERVER_URL === 'string'
        ? process.env.HAPPIER_OPENCODE_SERVER_URL.trim()
        : '';
      if (raw) return { baseUrl: raw };
      const managed = await readSharedManagedOpenCodeServerStateBestEffort().catch(() => null);
      return managed?.baseUrl && isLoopbackManagedOpenCodeBaseUrl(managed.baseUrl) ? { baseUrl: managed.baseUrl } : null;
    },
    mountRemoteUi: () => mountRemoteUi(),
    unmountRemoteUi: () => unmountRemoteUi(),
  });

  const registerAttachPreparation = (session: NonNullable<typeof currentSession>): void => {
    unregisterAttachPreparation?.();
    unregisterAttachPreparation = backendMode === 'server'
      ? session.registerSessionRuntimeControls?.({ prepareProviderCliAttach: localControl.prepareProviderCliAttach }) ?? null
      : null;
  };

  return {
    flavor: 'opencode',
    backendDisplayName: 'OpenCode',
    uiLogPrefix: '[OpenCode]',
    providerName: 'OpenCode',
    waitingForCommandLabel: 'OpenCode',
    agentMessageType: 'opencode',
    startRuntimeBeforeFirstPrompt: backendMode === 'server',
    machineMetadata: initialMachineMetadata,
    terminalHostOwner: hasHostedTerminal ? 'runtime' : 'startup',
    loadTerminalDisplay: async () => (await import('@/backends/opencode/ui/OpenCodeTerminalDisplay')).OpenCodeTerminalDisplay,
    resolveRuntimeDirectory: ({ session, metadata }) => session.getMetadataSnapshot()?.path ?? metadata.path,
    resolveKeepAliveMode: localControl.resolveKeepAliveMode,
    shouldRenderTerminalDisplay: () => localControl.shouldRenderTerminalDisplay(),
    onTerminalDisplayControllerReady: (controller) => {
      mountRemoteUi = controller.mount;
      unmountRemoteUi = controller.unmount;
    },
    createRuntime: ({ directory, machineId, session, messageBuffer, mcpServers, permissionHandler, setThinking, getPermissionMode, memoryRecallGuidanceEnabled, processEnv, providerInputConsumer }) => {
      if (backendMode === 'acp') {
        return createOpenCodeAcpRuntime({
          directory,
          machineId,
          session,
          messageBuffer,
          mcpServers,
          permissionHandler,
          onThinkingChange: setThinking,
          memoryRecallGuidanceEnabled,
          getPermissionMode,
          processEnv,
          providerInputConsumer,
        });
      }

      serverRuntime = createOpenCodeServerRuntime({
        directory,
        session,
        messageBuffer,
        mcpServers,
        happierMcpAdmission: { kind: 'required' },
        permissionHandler,
        onThinkingChange: setThinking,
        getPermissionMode,
        env: processEnv,
        pendingQueue: {
          drainPending: (drainOpts) => providerInputConsumer.drainPending(drainOpts),
          ...(typeof providerInputConsumer?.pumpPendingWhileActive === 'function'
            ? { pumpPendingWhileActive: (pumpOpts) => providerInputConsumer.pumpPendingWhileActive(pumpOpts) }
            : {}),
          drainAfterStartOrLoad: true,
        },
        onInFlightSteerAvailabilityChange: () => {
          const runtime = serverRuntime;
          const targetSession = currentSession ?? session;
          if (!runtime || !targetSession || (currentRuntime && currentRuntime !== runtime)) return;
          publishOpenCodeSteerCapabilityWithRecovery(targetSession, runtime);
        },
      });
      return serverRuntime;
    },
    onSessionSwap: async ({ session }) => {
      capabilityLifecycleGeneration += 1;
      cancelSteerCapabilityRecovery();
      currentSession = session;
      registerAttachPreparation(session);
      if (serverRuntime && (!currentRuntime || currentRuntime === serverRuntime)) {
        serverRuntime.invalidatePublishedInFlightSteerState?.();
        publishOpenCodeSteerCapabilityWithRecovery(session, serverRuntime);
      }
      await localControl.onSessionSwap(session);
    },
    onAttachMetadataSnapshotError: (error) => {
      logger.debug(`[opencode] Error fetching session metadata snapshot (non-fatal): ${String(error instanceof Error ? error.message : error)}`);
    },
    onAttachMetadataSnapshotMissing: () => {
      logger.debug('[opencode] Failed to fetch session metadata snapshot before attach startup update; continuing without metadata write (non-fatal)');
    },
    onAfterStart: ({ session, runtime, initialControlsApplied, prepareLocalAttachment: prepare }) => {
      capabilityLifecycleGeneration += 1;
      cancelSteerCapabilityRecovery();
      currentSession = session;
      currentRuntime = runtime;
      prepareLocalAttachment = prepare;
      registerAttachPreparation(session);
      if (!initialControlsApplied) logger.infoFile('[opencode] native_attachment_controls_not_applied');
      void localControl.onAfterStart({ canAttach: initialControlsApplied }).catch(() => {
        logger.infoFile('[opencode] native_attachment_start_failed');
      });
      const openCodeSessionId = runtime.getSessionId();
      if (!openCodeSessionId) return;

      // Do not block first prompt or resume metadata publication on capability ACKs; run independently.
      const startGeneration = capabilityLifecycleGeneration;
      const startAttemptId = ++capabilityPublishAttemptId;
      if (backendMode === 'server') {
        void (async () => {
          const capabilityRuntime = {
            supportsInFlightSteer: () => (
              typeof (runtime as { supportsInFlightSteer?: () => boolean }).supportsInFlightSteer === 'function'
                ? (runtime as { supportsInFlightSteer: () => boolean }).supportsInFlightSteer() === true
                : false
            ),
            canSteerPrompt: () => (
              typeof (runtime as { canSteerPrompt?: () => boolean }).canSteerPrompt === 'function'
                ? (runtime as { canSteerPrompt: () => boolean }).canSteerPrompt() === true
                : false
            ),
          };
          try {
            await Promise.resolve(session.updateAgentState((currentState) => {
              if (
                startGeneration !== capabilityLifecycleGeneration
                || currentRuntime !== runtime
                || currentSession !== session
              ) {
                return currentState;
              }
              const steerCapabilityFields = buildInFlightSteerCapabilityFields({
                runtime: capabilityRuntime,
              });
              return {
                ...currentState,
                capabilities: {
                  ...(currentState.capabilities && typeof currentState.capabilities === 'object' ? currentState.capabilities : {}),
                  askUserQuestionAnswersInPermission: true,
                  ...steerCapabilityFields,
                },
              };
            }));
          } catch (error) {
            updateAgentStateBestEffort(
              { updateAgentState: () => Promise.reject(error) },
              (currentState) => currentState,
              '[opencode]',
              'initial_agent_state',
            );
            if (
              serverRuntime
              && runtime === serverRuntime
              && startAttemptId === capabilityPublishAttemptId
              && startGeneration === capabilityLifecycleGeneration
              && currentSession === session
            ) {
              serverRuntime.invalidatePublishedInFlightSteerState?.();
              publishOpenCodeSteerCapabilityWithRecovery(session, serverRuntime);
            }
          }
        })();
      }
      void (async () => {
        // OpenCode resume depends on writing `opencodeSessionId` into Happy session metadata.
        // Ensure we have a decrypted metadata snapshot so the update doesn't silently no-op.
        const snapshot = await session.ensureMetadataSnapshot({ timeoutMs: 60_000 });
        if (!snapshot) {
          logger.debug('[opencode] Unable to fetch session metadata snapshot; skipping opencodeSessionId publish (non-fatal)');
          return;
        }

        // If runtime was reset/restarted while we were waiting for metadata, do not publish stale ids.
        if (runtime.getSessionId() !== openCodeSessionId || currentRuntime !== runtime || currentSession !== session) {
          logger.debug('[opencode] Runtime session changed before opencodeSessionId publish; skipping stale publish (non-fatal)');
          return;
        }

        await maybeUpdateOpenCodeSessionIdMetadata({
          getOpenCodeSessionId: () => openCodeSessionId,
          backendMode,
          serverBaseUrl: process.env.HAPPIER_OPENCODE_SERVER_URL ?? null,
          serverBaseUrlExplicit: process.env.HAPPIER_OPENCODE_SERVER_URL_EXPLICIT ?? null,
          // Only the actual provider factory's selected client owns managed affinity.
          managedServerLaunchFingerprint: runtime === serverRuntime
            ? serverRuntime?.getManagedServerIdentity()?.launchEnvFingerprint ?? null : null,
          transcriptStorage: process.env.HAPPIER_TRANSCRIPT_STORAGE === 'direct' ? 'direct' : 'persisted',
          updateHappySessionMetadata: (updater) => session.updateMetadata(updater),
          lastPublished: lastPublishedOpenCodeSessionMetadata,
        });
      })().catch((error) => {
        logger.debug('[opencode] Failed to publish opencodeSessionId metadata (non-fatal)', error);
      });
    },
    onAfterReset: () => {
      capabilityLifecycleGeneration += 1;
      cancelSteerCapabilityRecovery();
      currentRuntime = null;
      // The runner restarts this same runtime; reset already releases its selected client.
      prepareLocalAttachment = null;
      lastPublishedOpenCodeSessionMetadata.sessionId = null;
      lastPublishedOpenCodeSessionMetadata.backendMode = null;
      lastPublishedOpenCodeSessionMetadata.serverBaseUrl = null;
      lastPublishedOpenCodeSessionMetadata.serverBaseUrlExplicit = false;
      lastPublishedOpenCodeSessionMetadata.managedServerLaunchFingerprint = null;
      if (backendMode === 'server' && currentSession && serverRuntime) {
        serverRuntime.invalidatePublishedInFlightSteerState?.();
        publishOpenCodeSteerCapabilityWithRecovery(currentSession, serverRuntime);
      }
    },
    onDispose: async () => {
      capabilityLifecycleGeneration += 1;
      cancelSteerCapabilityRecovery();
      unregisterAttachPreparation?.();
      unregisterAttachPreparation = null;
      await localControl.dispose();
    },
    formatPromptErrorMessage: formatProviderPromptErrorMessage,
  };
}
