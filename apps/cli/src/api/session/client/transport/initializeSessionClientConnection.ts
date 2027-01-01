import { readSessionHostHomeFeatures } from '@/features/sessionHostHomeFeatures';
import { Socket } from 'socket.io-client';
import { applyCliActionAutomationUpdateV1, reconnectCliActionAutomationsV1 } from '@/api/actionAutomations';

import {
    createManagedConnectionSupervisor,
    DEFAULT_MANAGED_CONNECTION_POLICY,
    type ManagedConnectionState,
    type ManagedConnectionSupervisor,
    type ManagedProbeReportScope,
} from '@happier-dev/connection-supervisor';
import { withoutSessionStartHomeWaits } from '@/api/client/silentHomeWait';
import { closeIdleHomeConnections } from '@/utils/proxy/resolveHomeTransportForUrl';
import { createLoopbackReadinessProbe, isInstalledAccountAuthRefusal } from '@/api/connection/createLoopbackReadinessProbe';
import { describeConnectionState } from '@/api/connection/describeConnectionState';
import { readHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';
import { connectionState } from '@/api/offline/serverConnectionErrors';
import type { AccountUpdatesSocket, SessionClientTransport } from './sessionClientTransport';
import type { ClientToServerEvents, ServerToClientEvents, Update } from '../../../types';
import { logger } from '@/ui/logger';
import { serializeAxiosErrorForLog } from '../../../client/serializeAxiosErrorForLog';
import type { SessionSnapshotRefreshReason } from '../../sessionSnapshotRefreshReason';
import {
    createSessionSyncPendingInputServerContractController,
    supportsRuntimeActivityV2,
    supportsSessionSyncPendingInputV1,
} from '@/api/clientCompatibility/sessionSyncPendingInputServerContract';
import {
    composeInvalidatedSessionClientConnectionContract,
    resolveSessionClientConnectionContract,
    type SessionClientConnectionContractResult,
} from './sessionClientConnectionContract';

function normalizeMachineId(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

export function initializeSessionClientConnection(
    params: Readonly<{
        token: string;
        transport: SessionClientTransport;
        sessionId: string;
        sessionBirthReady?: Promise<boolean>;
        localMachineId?: string | null;
        /**
         * Account-wide user-scoped updates. A restricted Session-runtime
         * composition (shared-editor authority) has no Account room to join, so
         * it never opens that socket.
         */
        userScopedAccountUpdates: boolean;
        getMetadataSnapshot: () => unknown;
        setSessionSocket: (socket: Socket<ServerToClientEvents, ClientToServerEvents>) => void;
        rpcHandlerManager: {
            onSocketConnect: (socket: Socket<ServerToClientEvents, ClientToServerEvents>, options?: Readonly<{ offerRegistrationBatch: true }>) => void;
            onSocketDisconnect: () => void;
        };
        onUserSocketReconnect?: () => void;
        handleUserScopedUpdate: (
            data: Update,
            socket: AccountUpdatesSocket,
        ) => void;
        installSessionSocketEventHandlers: (socket: Socket<ServerToClientEvents, ClientToServerEvents>) => void;
        classifyTransportErrorToProbeResult: Parameters<typeof createManagedConnectionSupervisor>[0]['classifyTransportErrorToProbeResult'];
        onStateChange: (state: ManagedConnectionState) => void;
        shouldKeepUserSocketConnected: () => boolean;
        kickUserSocketConnect: () => void;
        syncChangesOnConnect: (opts: { reason: 'connect' | 'reconnect' }) => Promise<false | void>;
        shouldSyncSessionSnapshotOnConnect: () => boolean;
        syncSessionSnapshotFromServer: (opts: { reason: SessionSnapshotRefreshReason }) => Promise<void>;
        flushDurableSessionMutationsOnReconnect: () => Promise<void>;
        replayLatestSessionPresenceOnReconnect?: () => void;
        reofferAcceptedProviderInputSettlementsAfterConnection?: () => void;
        recoverAppliedPermissionCompletions?: () => Promise<void>;
        markConnected: () => Readonly<{ reason: 'connect' | 'reconnect'; epoch: number }> | 'connect' | 'reconnect';
        setSessionSyncPendingInputServerContractResult?: (
            result: SessionClientConnectionContractResult | null,
        ) => Promise<void> | void;
        prepareSessionSyncPendingInputServerContractResult?: (
            result: SessionClientConnectionContractResult,
        ) => Promise<void> | void;
        waitForRuntimeActivityPublisherReadiness?: (
            signal: AbortSignal,
        ) => Promise<boolean>;
        /** Content-free hint only; the destination reconciler re-observes durable authority. */
        onSessionFollowInvalidated?: (workflowOriginMayHaveChanged?: boolean) => void;
        onAccountCatalogInvalidated?: (wake: Update) => Promise<void>;
    }>,
): Readonly<{
    userSocket: AccountUpdatesSocket | null;
    sessionConnectionSupervisor: ManagedConnectionSupervisor;
    getExecutionHomeIdentity: ReturnType<typeof createSessionSyncPendingInputServerContractController>['getExecutionHomeIdentity'];
    getServerFeaturesSnapshot: ReturnType<typeof createSessionSyncPendingInputServerContractController>['getServerFeaturesSnapshot'];
}> {
    const onInstalledAccountAuthRefusal = readHostedSessionScope()?.onInstalledAccountAuthRefusal;
    const userSocket = params.userScopedAccountUpdates
        ? params.transport.createAccountUpdatesSocket?.() ?? null
        : null;
    userSocket?.on('update', (data: Update) => {
        applyCliActionAutomationUpdateV1({ token: params.token, serverHttpBaseUrl: params.transport.serverUrl, body: data.body });
        // AccountChange carries no Session identity. The existing changes-feed
        // owner determines whether this destination's context was invalidated.
        if (data.body?.t === 'account-change') {
            void params.onAccountCatalogInvalidated?.(data).catch(() => {
                logger.debug('[API] Captured Account catalog refresh unavailable');
            });
        }
        params.handleUserScopedUpdate(data, userSocket);
    });
    userSocket?.on('session', () => {});
    userSocket?.on('reconnect', () => {
        params.onUserSocketReconnect?.();
        reconnectCliActionAutomationsV1({ token: params.token, serverHttpBaseUrl: params.transport.serverUrl });
        void params.syncChangesOnConnect({ reason: 'reconnect' }).catch((error) => {
            logger.debug('[API] Account changes sync on reconnect failed (non-fatal)', {
                error: serializeAxiosErrorForLog(error),
            });
        });
    });

    let currentTransportSocket: Socket<ServerToClientEvents, ClientToServerEvents> | null = null;
    let currentTransportMachineId: string | undefined;
    let publisherReadinessAbortController: AbortController | null = null;
    const serverContractController = createSessionSyncPendingInputServerContractController({
        serverUrl: params.transport.serverUrl,
        token: params.token,
        readHomeFeaturesSnapshot: () => readSessionHostHomeFeatures(params.transport.serverUrl),
    });
    const invalidateSessionConnection = async (): Promise<void> => {
        publisherReadinessAbortController?.abort();
        publisherReadinessAbortController = null;
        const invalidated = serverContractController.invalidate({
            socket: currentTransportSocket ?? undefined,
        });
        // Retire this transport synchronously. Compatibility invalidation can
        // yield while a new connection publishes and acknowledges its handlers.
        params.rpcHandlerManager.onSocketDisconnect();
        try {
            userSocket?.disconnect();
        } catch {
            // ignore
        }
        await params.setSessionSyncPendingInputServerContractResult?.(
            invalidated ? composeInvalidatedSessionClientConnectionContract(invalidated) : null,
        );
    };
    const checkHomeReadiness = createLoopbackReadinessProbe({
        serverUrl: params.transport.serverUrl,
        token: params.token,
    });
    const probeReadiness = () => withoutSessionStartHomeWaits(checkHomeReadiness);
    let signInCheck: ReturnType<typeof probeReadiness> | null = null;
    /**
     * One request's 401 or 403 can come from a proxy or concern that request only, and a refused sign-in ends the
     * Session's process. So the readiness check decides here too, as on every reconnect. True when the Home refused.
     */
    const reportSignInRefusal = async (scope: ManagedProbeReportScope | undefined): Promise<boolean> => {
        signInCheck ??= probeReadiness().finally(() => { signInCheck = null; });
        const answer = await signInCheck;
        if (answer.status !== 'auth_failed') return false;
        sessionConnectionSupervisor.reportProbeResult?.(answer, scope);
        return true;
    };
    const sessionConnectionSupervisor = createManagedConnectionSupervisor({
        ...DEFAULT_MANAGED_CONNECTION_POLICY,
        createTransport: () => {
            const machineId = (() => {
                const localMachineId = normalizeMachineId(params.localMachineId);
                if (localMachineId) {
                    return localMachineId;
                }
                const metadata = params.getMetadataSnapshot();
                if (!(metadata && typeof metadata === 'object')) {
                    return undefined;
                }
                return normalizeMachineId((metadata as { machineId?: unknown }).machineId);
            })();
            const { socket, transport } = params.transport.createSessionSocketTransport({
                sessionId: params.sessionId,
                machineId,
            });
            currentTransportSocket = socket;
            currentTransportMachineId = machineId;
            params.setSessionSocket(socket);
            params.installSessionSocketEventHandlers(socket);
            return transport;
        },
        classifyTransportErrorToProbeResult: params.classifyTransportErrorToProbeResult,
        probeReadiness,
        onStateChange: (state) => {
            logger.infoFile('[API] Session socket connection state', describeConnectionState(state));
            params.onStateChange(state);
        },
        onConnected: async () => {
            logger.debug('Socket connected successfully');
            connectionState.recover();
            if (!currentTransportSocket) {
                return;
            }
            params.rpcHandlerManager.onSocketConnect(currentTransportSocket, { offerRegistrationBatch: true });
            const markedConnected = params.markConnected();
            const connected = typeof markedConnected === 'string'
                ? { reason: markedConnected, epoch: 0 }
                : markedConnected;
            if (connected.reason === 'reconnect') reconnectCliActionAutomationsV1({ token: params.token,
                serverHttpBaseUrl: params.transport.serverUrl });
            await params.recoverAppliedPermissionCompletions?.().catch(() => {
                logger.infoFile('[API] session_permission_completion_recovery_failed', { operation: 'update-state' });
            });
            const probeScope = sessionConnectionSupervisor.captureProbeReportScope?.();
            const contractProbe = {
                sessionConnectionEpoch: connected.epoch,
                socket: currentTransportSocket,
                machineId: currentTransportMachineId,
            };
            publisherReadinessAbortController?.abort();
            const connectionPublisherReadiness = new AbortController();
            publisherReadinessAbortController = connectionPublisherReadiness;
            let flushedDurableMutations = false;
            for (let attempt = 0; attempt < 2; attempt += 1) {
                const serverContractResult = await serverContractController.resolve(contractProbe);
                if (
                    serverContractResult.sessionConnectionEpoch !== connected.epoch
                    || serverContractResult.socket !== currentTransportSocket
                    || currentTransportSocket.connected !== true
                ) {
                    return;
                }
                const contractResult = await resolveSessionClientConnectionContract({
                    signal: connectionPublisherReadiness.signal,
                    serverContract: serverContractResult,
                    sessionId: params.sessionId,
                    socket: currentTransportSocket,
                });
                if (
                    contractResult.sessionConnectionEpoch !== connected.epoch
                    || contractResult.socket !== currentTransportSocket
                    || currentTransportSocket.connected !== true
                ) {
                    return;
                }
                await params.prepareSessionSyncPendingInputServerContractResult?.(contractResult);
                if (contractResult.mode === 'auth_failed') {
                    await params.setSessionSyncPendingInputServerContractResult?.(contractResult);
                    if (!await reportSignInRefusal(probeScope)) sessionConnectionSupervisor.reportProbeResult?.({
                        status: 'retry_later',
                        reason: 'probe_failed',
                        errorMessage: 'Session compatibility was refused while the sign-in is valid',
                    }, probeScope);
                    return;
                }
                const requiresPublisherReadiness = supportsRuntimeActivityV2(contractResult)
                    && supportsSessionSyncPendingInputV1(contractResult);
                if (requiresPublisherReadiness) {
                    await params.flushDurableSessionMutationsOnReconnect().catch((error) => {
                        logger.debug('[API] Failed to flush durable session mutations on reconnect', {
                            error: serializeAxiosErrorForLog(error),
                        });
                    });
                    flushedDurableMutations = true;
                    const ready = await params.waitForRuntimeActivityPublisherReadiness?.(
                        connectionPublisherReadiness.signal,
                    ) ?? true;
                    if (!ready) return;
                    if (
                        connectionPublisherReadiness.signal.aborted
                        || contractResult.sessionConnectionEpoch !== connected.epoch
                        || contractResult.socket !== currentTransportSocket
                        || currentTransportSocket.connected !== true
                    ) {
                        return;
                    }
                }
                await params.setSessionSyncPendingInputServerContractResult?.(contractResult);
                if (
                    contractResult.runtimeActivity !== 'indeterminate'
                    || contractResult.pendingInput !== 'indeterminate'
                    || contractResult.publisherAuthority !== 'indeterminate'
                ) {
                    break;
                }
                if (attempt === 1) {
                    sessionConnectionSupervisor.reportProbeResult?.({
                        status: 'retry_later',
                        reason: 'probe_failed',
                        errorMessage: 'Session compatibility remained indeterminate after bounded probes',
                    }, probeScope);
                    return;
                }
            }
            if (params.shouldKeepUserSocketConnected()) {
                params.kickUserSocketConnect();
            }
            params.reofferAcceptedProviderInputSettlementsAfterConnection?.();
            params.replayLatestSessionPresenceOnReconnect?.();
            const invalidateWorkflowOrigin = await params.syncChangesOnConnect({ reason: connected.reason }).catch((error) => {
                logger.debug('[API] Session changes sync on connect failed (non-fatal)', {
                    error: serializeAxiosErrorForLog(error),
                });
                return undefined;
            });
            if (params.shouldSyncSessionSnapshotOnConnect()) {
                void params.syncSessionSnapshotFromServer({ reason: 'connect' }).catch((error) => {
                    logger.debug('[API] Session snapshot sync on connect failed (non-fatal)', {
                        error: serializeAxiosErrorForLog(error),
                    });
                });
            }
            if (!flushedDurableMutations) {
                await params.flushDurableSessionMutationsOnReconnect().catch((error) => {
                    logger.debug('[API] Failed to flush durable session mutations on reconnect', {
                        error: serializeAxiosErrorForLog(error),
                    });
                });
            }
            params.onSessionFollowInvalidated?.(invalidateWorkflowOrigin !== false);
        },
        onDisconnected: async ({ event }) => {
            if (!event.intentional) closeIdleHomeConnections(params.transport.serverUrl);
            logger.debug('[API] Socket disconnected:', event.reason ?? 'unknown');
            await invalidateSessionConnection();
        },
        onAuthFailed: ({ probe }) => {
            if (isInstalledAccountAuthRefusal(probe)) onInstalledAccountAuthRefusal?.(probe, params.token);
            return invalidateSessionConnection();
        },
    });

    return {
        userSocket,
        sessionConnectionSupervisor: {
            ...sessionConnectionSupervisor,
            ...(params.sessionBirthReady ? {
                start: async () => {
                    if (await params.sessionBirthReady) await sessionConnectionSupervisor.start();
                },
            } : {}),
            reportProbeResult: (probe, scope) => {
                if (probe.status === 'auth_failed') void reportSignInRefusal(scope);
                else sessionConnectionSupervisor.reportProbeResult?.(probe, scope);
            },
        },
        getExecutionHomeIdentity: serverContractController.getExecutionHomeIdentity,
        getServerFeaturesSnapshot: serverContractController.getServerFeaturesSnapshot,
    };
}
