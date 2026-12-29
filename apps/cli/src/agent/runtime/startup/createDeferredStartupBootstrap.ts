import type { SessionAttachMetadataIdentityPolicy } from '@happier-dev/protocol';

import type { ApiClient } from '@/api/api';
import type { AgentState, MachineMetadata, Metadata } from '@/api/types';
import type {
    ApiSessionClient,
    ApiSessionClientOptions,
} from '@/api/session/sessionClient';
import { initializeBackendApiContext } from '@/agent/runtime/initializeBackendApiContext';
import {
    BackendRunSessionUnavailableError,
    initializeBackendRunSession,
    type InitializeBackendRunSessionOptions,
} from '@/agent/runtime/initializeBackendRunSession';
import type { StoredCredentials } from '@/persistence';
import type { SessionAttachSecret } from '@/agent/runtime/sessionAttach';
import { configuration } from '@/configuration';
import { DeferredApiSessionClient } from './DeferredApiSessionClient';
import type {
    DeferredStartupBootstrapResult,
    DeferredStartupPushSender,
    DeferredStartupRegisteredStateMutationFactory,
    DeferredStartupStartOptions,
} from './deferredStartupTypes';
import type { StartupTiming } from './startupSpec';

type DeferredStartupBootstrapDeps = Readonly<{
    initializeBackendApiContextFn?: typeof initializeBackendApiContext;
    initializeBackendRunSessionFn?: typeof initializeBackendRunSession;
}>;

export type DeferredStartupSessionClientOptions = Pick<
    ApiSessionClientOptions,
    | 'workingDirectory'
    | 'initialRegisteredSessionStateFieldMutations'
    | 'durableMutationDeliveryInitiallyActive'
    | 'transformSessionInputBeforeCommit'
    | 'afterComposerAttachmentMessageAccepted'
    | 'pendingMessageComposerAdmissionControls'
    | 'machineAdmissionTransport'
>;

export type DeferredStartupBackendApi = Readonly<{
    push: () => ReturnType<ApiClient['push']> | null;
    sessionSyncClient: (
        session: Parameters<ApiClient['sessionSyncClient']>[0],
        options?: DeferredStartupSessionClientOptions,
    ) => ApiSessionClient | Promise<ApiSessionClient>;
}>;

export type DeferredStartupBackendApiContextInitializer = (
    params: Readonly<{
        credentials: StoredCredentials;
        machineMetadata: MachineMetadata;
        missingMachineIdMessage?: string;
        skipMachineRegistration?: boolean;
        admittedMachineId?: string;
    }>,
) => Promise<Readonly<{
    api: DeferredStartupBackendApi;
    machineId: string;
}>>;

class DeferredStartupAuthorityAttachFailure extends Error {
    readonly failure: unknown;

    constructor(failure: unknown) {
        super('Deferred startup session authority attachment failed');
        this.name = 'DeferredStartupAuthorityAttachFailure';
        this.failure = failure;
    }
}

class DeferredStartupCancelled extends Error {
    constructor() {
        super('Deferred startup cancelled');
        this.name = 'DeferredStartupCancelled';
    }
}

function awaitStartupAbortable<T>(
    promise: Promise<T>,
    signal: AbortSignal,
    onCancelledValue?: (value: T) => void | Promise<void>,
): Promise<T> {
    if (signal.aborted) {
        return Promise.reject(new DeferredStartupCancelled());
    }
    return new Promise<T>((resolve, reject) => {
        let settled = false;
        const settle = (callback: () => void) => {
            if (settled) return;
            settled = true;
            signal.removeEventListener('abort', onAbort);
            callback();
        };
        const onAbort = () => {
            settle(() => reject(new DeferredStartupCancelled()));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        void promise.then(
            (value) => {
                if (settled) {
                    void Promise.resolve(onCancelledValue?.(value)).catch(() => undefined);
                    return;
                }
                settle(() => resolve(value));
            },
            (error: unknown) => settle(() => reject(error)),
        );
    });
}

function timeStartupStage<T>(timing: StartupTiming | undefined, id: string, run: () => Promise<T>): Promise<T> {
    if (!timing?.enabled) return run();
    const end = timing.startSpan(id);
    try {
        return run().finally(end);
    } catch (error) {
        end();
        throw error;
    }
}

export async function createDeferredStartupBootstrap(params: Readonly<{
    credentials: StoredCredentials;
    startedBy: 'terminal' | 'daemon';
    initialMachineId: string;
    admittedMachineId?: string;
    machineMetadata: MachineMetadata;
    missingMachineIdMessage?: string;
    existingSessionId?: string;
    sessionAttachFilePath?: string;
    sessionAttachSecret?: SessionAttachSecret;
    attachMetadataIdentityPolicy?: SessionAttachMetadataIdentityPolicy | null;
    initialMetadata: Metadata;
    createInitializedSessionMetadata: (machineId: string) => Readonly<{
        metadata: Metadata;
        state: AgentState;
    }>;
    uiLogPrefix: string;
    startupMetadataOverrides: InitializeBackendRunSessionOptions['startupMetadataOverrides'];
    startupSideEffectsOrder?: InitializeBackendRunSessionOptions['startupSideEffectsOrder'];
    retainedTerminalRecovery?: InitializeBackendRunSessionOptions['retainedTerminalRecovery'];
    terminalHostOwner?: InitializeBackendRunSessionOptions['terminalHostOwner'];
    onBackgroundStartFailure?: (error: unknown) => void | Promise<void>;
    onSessionAttached?: (params: Readonly<{
        session: ApiSessionClient;
        machineId: string;
    }>) => void | Promise<void>;
    onPushSenderReady?: ((pushSender: DeferredStartupPushSender) => void | Promise<void>) | null;
    createInitialRegisteredSessionStateFieldMutations?: DeferredStartupRegisteredStateMutationFactory;
    transformSessionInputBeforeCommit?: ApiSessionClientOptions['transformSessionInputBeforeCommit'];
    afterComposerAttachmentMessageAccepted?: ApiSessionClientOptions['afterComposerAttachmentMessageAccepted'];
    createPendingMessageComposerAdmissionControls?: (sessionId: string) => ApiSessionClientOptions['pendingMessageComposerAdmissionControls'];
    machineAdmissionTransport?: ApiSessionClientOptions['machineAdmissionTransport'];
    /**
     * Alternate admitted API context for a runtime that must not initialize an
     * Account client (for example, a materialized ephemeral Runner).
     */
    initializeBackendApiContext?: DeferredStartupBackendApiContextInitializer;
    deps?: DeferredStartupBootstrapDeps;
}>, timing?: StartupTiming): Promise<DeferredStartupBootstrapResult> {
    const initializeBackendApiContextFn = params.initializeBackendApiContext
        ?? params.deps?.initializeBackendApiContextFn
        ?? initializeBackendApiContext;
    const initializeBackendRunSessionFn = params.deps?.initializeBackendRunSessionFn ?? initializeBackendRunSession;
    const backgroundController = new AbortController();
    const initialMetadata = {
        ...params.initialMetadata,
        machineId: params.initialMachineId,
    } satisfies Metadata;
    const deferredSession = new DeferredApiSessionClient({
        placeholderSessionId: `PID-${process.pid}`,
        limits: {
            maxEntries: configuration.startupDeferredSessionBufferMaxEntries,
            maxBytes: configuration.startupDeferredSessionBufferMaxBytes,
        },
    });
    const pushSenderRef = { current: null as DeferredStartupPushSender | null };
    const reconnectionHandleRef = { current: null as { cancel: () => void } | null };
    let started = false;

    const attachServerSession = async (args: Readonly<{
        session: ApiSessionClient;
        machineId: string;
        publishDeferredOwnerStartupMetadata?: () => Promise<void>;
    }>, startOptions?: DeferredStartupStartOptions): Promise<void> => {
        try {
            await deferredSession.attach(
                args.session as Parameters<DeferredApiSessionClient['attach']>[0],
                {
                    beforeBufferedDrain: async () => {
                        await startOptions?.prepareSession?.(args.session, args.publishDeferredOwnerStartupMetadata);
                    },
                },
            );
        } catch (error) {
            try {
                args.session.deactivateDurableMutationDelivery();
            } catch {
                // Preserve the authority-preparation failure as the startup rejection.
            }
            await args.session.close().catch(() => undefined);
            throw new DeferredStartupAuthorityAttachFailure(error);
        }
        if (backgroundController.signal.aborted) return;
        await params.onSessionAttached?.(args);
        const pushSender = pushSenderRef.current;
        if (pushSender) {
            await params.onPushSenderReady?.(pushSender);
        }
    };

    const start = async (
        startOptions: DeferredStartupStartOptions = {},
    ): Promise<void> => {
        if (started) return;
        started = true;

        if (backgroundController.signal.aborted) {
            return;
        }

        try {
            const initializedApiContext = await timeStartupStage(timing, 'initialize_backend_api_context', () => awaitStartupAbortable(
                initializeBackendApiContextFn({
                    credentials: params.credentials,
                    machineMetadata: params.machineMetadata,
                    missingMachineIdMessage: params.missingMachineIdMessage,
                    skipMachineRegistration: params.startedBy === 'daemon',
                    admittedMachineId: params.admittedMachineId,
                }),
                backgroundController.signal,
            ));
            if (backgroundController.signal.aborted) {
                return;
            }
            pushSenderRef.current = initializedApiContext.api.push();
            const runtimeSessionApi: Pick<DeferredStartupBackendApi, 'sessionSyncClient'> = {
                sessionSyncClient: (sessionRow, options) =>
                    initializedApiContext.api.sessionSyncClient(sessionRow, {
                        ...options,
                        initialRegisteredSessionStateFieldMutations:
                            params.createInitialRegisteredSessionStateFieldMutations?.(
                                sessionRow.id,
                            ) ?? [],
                        durableMutationDeliveryInitiallyActive: false,
                        transformSessionInputBeforeCommit:
                            params.transformSessionInputBeforeCommit,
                        afterComposerAttachmentMessageAccepted:
                            params.afterComposerAttachmentMessageAccepted,
                        pendingMessageComposerAdmissionControls:
                            params.createPendingMessageComposerAdmissionControls?.(sessionRow.id),
                        machineAdmissionTransport:
                            params.machineAdmissionTransport,
                    }),
            };

            const initializedSessionMetadata = params.createInitializedSessionMetadata(initializedApiContext.machineId);
            const initializedSession = await timeStartupStage(timing, 'initialize_backend_run_session', () => awaitStartupAbortable(
                initializeBackendRunSessionFn({
                    api: runtimeSessionApi,
                    credentials: params.credentials,
                    metadata: initializedSessionMetadata.metadata,
                    state: initializedSessionMetadata.state,
                    existingSessionId: params.existingSessionId,
                    ...(params.sessionAttachFilePath
                        ? { sessionAttachFilePath: params.sessionAttachFilePath }
                        : {}),
                    ...(params.sessionAttachSecret
                        ? { sessionAttachSecret: params.sessionAttachSecret }
                        : {}),
                    attachMetadataIdentityPolicy: params.attachMetadataIdentityPolicy,
                    uiLogPrefix: params.uiLogPrefix,
                    startupMetadataOverrides: params.startupMetadataOverrides,
                    startupSideEffectsOrder: params.startupSideEffectsOrder,
                    retainedTerminalRecovery: params.retainedTerminalRecovery,
                    terminalHostOwner: params.terminalHostOwner,
                    deferOwnerStartupMetadata: startOptions.deferOwnerStartupMetadata,
                    signal: backgroundController.signal,
                    onSessionSwap: async (nextSession) => {
                        await attachServerSession({
                            session: nextSession,
                            machineId: initializedApiContext.machineId,
                        }, startOptions);
                    },
                }),
                backgroundController.signal,
                async (initializedSession) => {
                    try {
                        initializedSession.reconnectionHandle?.cancel();
                    } catch {
                        // A late cancelled startup result has no active owner; still close its session.
                    }
                    await initializedSession.session.close().catch(() => undefined);
                },
            ));
            reconnectionHandleRef.current = initializedSession.reconnectionHandle;

            if (backgroundController.signal.aborted) {
                initializedSession.reconnectionHandle?.cancel();
                return;
            }

            if (!initializedSession.reportedSessionId) {
                initializedSession.reconnectionHandle?.cancel();
                await initializedSession.session.close().catch(() => undefined);
                throw new BackendRunSessionUnavailableError();
            }

            await attachServerSession({
                session: initializedSession.session,
                machineId: initializedApiContext.machineId,
                publishDeferredOwnerStartupMetadata: initializedSession.publishDeferredOwnerStartupMetadata,
            }, startOptions);
        } catch (error) {
            if (error instanceof DeferredStartupCancelled) {
                return;
            }
            if (error instanceof DeferredStartupAuthorityAttachFailure) {
                throw error.failure;
            }
            try {
                await params.onBackgroundStartFailure?.(error);
            } catch {
                // ignore
            }
            throw error;
        }
    };

    const cancel = () => {
        backgroundController.abort();
        reconnectionHandleRef.current?.cancel();
        deferredSession.cancel();
    };

    return {
        api: {
            // Return the admitted sender truthfully: null until the backend
            // context initializes, the real sender for ordinary runtimes, and
            // null forever for sender-less runtimes such as the Runner.
            push: () => pushSenderRef.current,
        },
        session: deferredSession as unknown as ApiSessionClient,
        machineId: params.initialMachineId,
        metadata: initialMetadata,
        attachedToExistingSession: Boolean(params.existingSessionId),
        reconnectionHandle: {
            cancel: () => {
                reconnectionHandleRef.current?.cancel();
            },
        },
        start,
        cancel,
        cleanup: async () => {
            cancel();
        },
    };
}
