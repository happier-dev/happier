import type { RpcHandler, RpcHandlerRegistrar } from '@/api/rpc/types';
import type { Metadata } from '@/api/types';
import { resolveSocketRpcSessionAuthorization } from '@happier-dev/protocol/socketRpc';
import { configuration } from '@/configuration';
import { TransferSessionStore } from '@happier-dev/transfers/node';
import { registerTransferUploadRpcHandlers } from '@/transfers/rpc/registerTransferUploadRpcHandlers';
import { registerTransferDownloadRpcHandlers } from '@/transfers/rpc/registerTransferDownloadRpcHandlers';
import { createTransferPathAllowanceRegistry } from '@/transfers/targets/createTransferPathAllowanceRegistry';
import { resolveServerRoutedTransferMaxBytes } from '@/transfers/policy/serverRoutedTransferPolicy';
export { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/sessions/creation/spawnSessionErrorCode';
export type { SpawnSessionErrorCode, SpawnSessionErrorDetail } from '@happier-dev/protocol';
export type { SpawnSessionOptions, SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { registerCapabilitiesHandlers } from './capabilities';
import type { AgentProviderCatalogObservationService } from '@/providers/probe/agentCatalogObservation';
import { registerPreviewEnvHandler } from './previewEnv';
import { registerBashHandler } from './bash';
import { registerWorkspaceFileListHandler } from './workspaceFileList';
import { registerWorkspaceFileSearchHandler } from './workspaceFileSearch';
import { registerWorkspaceFileReplaceHandlers, unavailableWorkspaceFileActionExecutor } from './workspaceFileReplace';
import { registerDifftasticHandler } from './difftastic';
import { registerSessionUserMessageSendHandler } from './sessionUserMessageSend';
import { registerSessionControlHandlers, type SessionRuntimeControls } from './sessionControls';
import { registerSessionAgentTerminalHandlers } from './sessionAgentTerminal';
import { registerSessionPermissionRpcHandlers } from './sessionPermissions';
import {
    registerDaemonContributionRegistryProjectionHandler,
    type DaemonContributionRegistryProjectionRegistrationOptions,
} from './daemonContributionRegistryProjection';
import {
    registerDaemonPluginInvocationLogReadHandler,
    type DaemonPluginInvocationLogReadHandlerOptions,
} from './daemonPluginInvocationLogs';
import { registerDaemonLocalServicePreviewSnapshotHandler } from './daemonLocalServicePreviewSnapshot';
import { registerDaemonBrowserControlHandler } from './daemonBrowserControl';
import { registerDaemonBrowserDiagnosticsSnapshotHandler } from './daemonBrowserDiagnosticsSnapshot';
import { registerDaemonSimulatorPreviewHandlers } from './daemonSimulatorPreview';
import type { RpcActionExecutor } from './_actionDispatchAdapter';
import { SESSION_TRANSCRIPT_RPC_SCOPES } from './actionSpecRpcRegistration';
import { registerActionSpecRpcHandlers } from './registerActionSpecRpcHandlers';
import type { FilesystemAccessPolicy } from './fileSystem/accessPolicy/filesystemAccessPolicy';
import { createFilesystemEffectAdmission, createFilesystemEffectRpcRegistrar, type FilesystemEffectAdmission } from './fileSystem/accessPolicy/filesystemEffectAdmission';
import { resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { createSessionAttachmentNativeRegistrar, type SessionAttachmentRuntime, type SessionAttachmentRequester } from './fileSystem/sessionAttachmentIntake';
import type { LocalServicePreviewRoutes } from '@/daemon/local/services/preview/routes';
import type { SimulatorPreviewRoutes } from '@/daemon/devices/simulator/previewRoutes.types';
import type { BrowserDaemonControlRoutes } from '@/daemon/browser/control/routes';
import type { BrowserDiagnosticsRoutes } from '@/daemon/browser/diagnostics/routes';
import { readStoredCredentials } from '@/persistence';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import type { sendSessionMessage } from '@/session/services/sendSessionMessage';
import type { SessionStructuredInputAdmissionPolicyV1 } from '@/session/services/admitSessionStructuredInputV1';
import type { ExecutionBudgetRegistry } from '@/daemon/executionBudget/ExecutionBudgetRegistry';
import type { DaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
export {
    readCanonicalSpawnRuntimeSelection,
    readSpawnRuntimeDescriptorV1,
    type CanonicalSpawnRuntimeSelection,
} from './spawnRuntimeSelection';

type RpcRegistrar = Readonly<{
    registerHandler(method: string, handler: (input: unknown) => Promise<unknown>): void;
}>;

function createAuthorizedSessionRpcRegistrar(
    delegate: RpcHandlerRegistrar,
    sessionId: string | null,
): RpcHandlerRegistrar {
    return {
        registerHandler: <TRequest, TResponse>(
            method: string,
            handler: RpcHandler<TRequest, TResponse>,
        ): void => {
            const authorization = resolveSocketRpcSessionAuthorization(method);
            if (!authorization) {
                throw new Error(`unclassified_session_rpc_method:${method}`);
            }
            // Protocol owns routing scope as well as authority. A Machine client has
            // no bound Session and must not publish Session-owned handlers under its id.
            if (!sessionId && authorization.routeToSessionOwnerDaemon) {
                return;
            }
            delegate.registerHandler(method, handler);
        },
    };
}

export function registerSessionTranscriptRpcHandlers(params: Readonly<{
    rpcHandlerManager: RpcRegistrar;
    actionExecutor?: RpcActionExecutor;
    resolveActionExecutor?: () => RpcActionExecutor | Promise<RpcActionExecutor>;
}>): void {
    registerActionSpecRpcHandlers({
        rpcHandlerManager: params.rpcHandlerManager,
        actionExecutor: params.actionExecutor,
        resolveActionExecutor: params.resolveActionExecutor,
        scopes: SESSION_TRANSCRIPT_RPC_SCOPES,
    });
}

async function resolveProductionTranscriptActionExecutor(params: Readonly<{
    workingDirectory: string;
    accessPolicy: FilesystemAccessPolicy;
    machineAdmissionTransport?: NonNullable<
        Parameters<typeof sendSessionMessage>[0]['machineAdmissionTransport']
    >;
}>): Promise<RpcActionExecutor> {
    const credentials = await readStoredCredentials().catch(() => null);
    if (!credentials) {
        return {
            execute: async () => ({
                ok: false,
                errorCode: 'not_authenticated',
                error: 'not_authenticated',
            }),
        };
    }
    return createCliActionExecutorFromCredentials({
        credentials,
        readCredentials: async () => await readStoredCredentials().catch(() => null),
        sessionLogAccess: {
            workingDirectory: params.workingDirectory,
            accessPolicy: params.accessPolicy,
        },
        ...(params.machineAdmissionTransport
            ? { machineAdmissionTransport: params.machineAdmissionTransport }
            : {}),
    });
}

/**
 * Register common Machine/Session RPCs and, for a bound Session, its authorized RPCs.
 */
export function registerSessionHandlers(
    rpcHandlerManager: RpcHandlerRegistrar,
    workingDirectory: string,
    opts?: Readonly<{
        sessionId?: string | null;
        getSessionMetadata?: () => Metadata | null;
        goalConditionWriter?: Parameters<typeof registerSessionControlHandlers>[1]['goalConditionWriter'];
        readGoalReviewRound?: Parameters<typeof registerSessionControlHandlers>[1]['readGoalReviewRound'];
        isUsageLimitRecoveryEnabled?: (() => Promise<boolean> | boolean) | null;
        checkRuntimeAuthUsageLimitRecovery?: import('@/session/usageLimitRecoveryControls/runtimeAuthUsageLimitRecoveryControl').CheckRuntimeAuthUsageLimitRecovery | null;
        forwardUsageLimitWaitToDaemon?: import('@/session/usageLimitRecoveryControls/runtimeAuthUsageLimitRecoveryControl').ForwardUsageLimitWaitToDaemon | null;
        controlScopedRuntimeAuthUsageLimitWait?: Parameters<typeof registerSessionControlHandlers>[1]['controlScopedRuntimeAuthUsageLimitWait'];
        readCurrentUsageLimitRecoveryIssue?: import('@/session/usageLimitRecoveryControls/runtimeAuthUsageLimitRecoveryControl').ReadCurrentUsageLimitRecoveryIssue | null;
        enqueueSessionUserMessage?: ((request: {
            callerInputAuthorization?: import('@happier-dev/protocol').ExternalActionExecutionAuthorizationV1;
            text: string;
            localId?: string;
            meta: Record<string, unknown>;
            structuredInputAdmissionPolicy?: SessionStructuredInputAdmissionPolicyV1;
        }) => Promise<void> | void) | null;
        sessionRuntimeControls?: SessionRuntimeControls | null;
        revalidateExplicitUserRequest?: Parameters<typeof registerSessionUserMessageSendHandler>[1]['revalidateExplicitUserRequest'];
        waitForSessionRuntimeControls?: (signal?: AbortSignal) => Promise<boolean>;
        accessPolicy?: FilesystemAccessPolicy;
        readKnownProjectRoots?: (context?: import('@/api/rpc/types').RpcHandlerContext) => readonly string[];
        filesystemEffectAdmission?: FilesystemEffectAdmission;
        readSessionAttachmentNativeRuntime?: () => SessionAttachmentRuntime | null | undefined;
        executionBudgetRegistry?: ExecutionBudgetRegistry;
        admissionDrain?: DaemonAdmissionDrain;
        nativeOperationRuntime?: NonNullable<Parameters<typeof registerBashHandler>[2]>['nativeOperationRuntime'];
        readAgentIsolation?: NonNullable<Parameters<typeof registerBashHandler>[2]>['readAgentIsolation'];
        resolveHostHomeServerIdentityId?: (signal?: AbortSignal) => Promise<string | null>;
        transcriptActionExecutor?: RpcActionExecutor | null;
        workspaceFileReplaceActionExecutor?: RpcActionExecutor;
        resolveWorkspaceFileReplaceActionExecutor?: () => RpcActionExecutor | null;
        workspaceFileReplaceMachineId?: string;
        localServicesPreview?: LocalServicePreviewRoutes | null;
        browserControl?: BrowserDaemonControlRoutes | null;
        browserDiagnostics?: BrowserDiagnosticsRoutes | null;
        simulatorPreview?: SimulatorPreviewRoutes | null;
        /**
         * `false` on the Machine transport: there the `devices` Machine role registers the browser,
         * diagnostics and simulator families as its own owned set (and none while off).
         */
        registerDeviceFamilies?: boolean;
        daemonContributionRegistryProjection?: DaemonContributionRegistryProjectionRegistrationOptions;
        daemonPluginInvocationLogs?: DaemonPluginInvocationLogReadHandlerOptions;
        machineAdmissionTransport?: NonNullable<
            Parameters<typeof sendSessionMessage>[0]['machineAdmissionTransport']
        >;
        getAgentCatalogObservation?: () => Readonly<{
            machineId: string;
            service: AgentProviderCatalogObservationService;
        }> | null;
        createCapabilitiesApiClient?: NonNullable<
            Parameters<typeof registerCapabilitiesHandlers>[1]
        >['createApiClient'];
        activateCapabilitiesPurposeBindings?: NonNullable<
            Parameters<typeof registerCapabilitiesHandlers>[1]
        >['activatePurposeBindings'];
    }>,
): Readonly<{
    dispose: () => Promise<void>;
    readSessionAttachmentRequester: (method: string, actorAccountId?: string) => SessionAttachmentRequester | null | undefined;
    resolveSessionAttachment: (handle: import('@happier-dev/protocol').SessionAttachmentHandleV1) => ReturnType<TransferSessionStore['getIssuedAttachment']>;
}> {
    const accessPolicy = opts?.accessPolicy ?? { kind: 'osUser' };
    const filesystemServerProfileId = configuration.activeServerId;
    const filesystemEffectAdmission = opts?.filesystemEffectAdmission ?? createFilesystemEffectAdmission({
        resolveHomeServerIdentityId: () => resolveServerProfileHomeIdentityId(filesystemServerProfileId),
    });
    const authorizedSessionRpcHandlerManager = createAuthorizedSessionRpcRegistrar(
        rpcHandlerManager,
        opts?.sessionId ?? null,
    );
    // Remote mediation is routed to the Session process that owns the live
    // permission handler, not the Machine registrar. Install generic routes
    // before specialized Session controls/permission handlers replace theirs.
    if (opts?.sessionId) registerSessionPermissionRpcHandlers({
        rpcHandlerManager: authorizedSessionRpcHandlerManager,
        // ApiSessionClient supplies its Home-bound shared Action executor here.
        ...(opts.transcriptActionExecutor ? { actionExecutor: opts.transcriptActionExecutor } : {}),
    });
    const sessionAttachmentStore = opts?.sessionId
        ? new TransferSessionStore({ ttlMs: configuration.filesTransferSessionTtlMs, expiryTrigger: 'self' })
        : null;
    let nativeAttachments: ReturnType<typeof createSessionAttachmentNativeRegistrar> | undefined;
    if (sessionAttachmentStore && opts?.sessionId) {
        const sessionId = opts.sessionId;
        const pathAllowanceRegistry = createTransferPathAllowanceRegistry();
        const sessionRpcTransferMaxBytes = resolveServerRoutedTransferMaxBytes();
        nativeAttachments = createSessionAttachmentNativeRegistrar({
            delegate: authorizedSessionRpcHandlerManager,
            readRuntime: opts.readSessionAttachmentNativeRuntime,
            store: sessionAttachmentStore,
            configuration: { sessionAttachment: { sessionId }, sessionRpcTransferMaxBytes },
        });
        // The Session transport admits this start's own person, or somebody who may use all of this computer; the Agent already runs as this process's user.
        const initialRuntime = opts.readSessionAttachmentNativeRuntime?.();
        const takesFilesItself = !!initialRuntime && !initialRuntime.prepareFilesystemEffect;
        const attachmentAccessPolicy: FilesystemAccessPolicy = takesFilesItself ? { kind: 'restrictedRoots', roots: [workingDirectory] } : accessPolicy;
        const attachmentRpcHandlerManager = takesFilesItself ? nativeAttachments.registrar
            : createFilesystemEffectRpcRegistrar(nativeAttachments.registrar, filesystemEffectAdmission);
        registerTransferUploadRpcHandlers(attachmentRpcHandlerManager, {
            workingDirectory,
            accessPolicy: attachmentAccessPolicy,
            store: sessionAttachmentStore,
            sessionRpcTransferMaxBytes,
            sessionAttachment: { sessionId },
            attachmentUpload: {
                pathAllowanceRegistry,
                resolveSessionWorkingDirectory: async (requestedSessionId) => requestedSessionId === sessionId ? workingDirectory : null,
            },
        });
        registerTransferDownloadRpcHandlers(attachmentRpcHandlerManager, {
            workingDirectory,
            accessPolicy: attachmentAccessPolicy,
            store: sessionAttachmentStore,
            sessionRpcTransferMaxBytes,
            sessionAttachment: { sessionId },
            getAdditionalAllowedReadDirs: () => pathAllowanceRegistry.getAdditionalAllowedReadDirs(),
        });
    }

    registerBashHandler(rpcHandlerManager, workingDirectory, { accessPolicy, executionBudgetRegistry: opts?.executionBudgetRegistry, admissionDrain: opts?.admissionDrain,
        nativeOperationRuntime: opts?.nativeOperationRuntime,
        readAgentIsolation: opts?.readAgentIsolation,
        resolveHostHomeServerIdentityId: opts?.resolveHostHomeServerIdentityId });
    // Checklist-based machine capability registry (replaces legacy detect-cli / detect-capabilities / dep-status).
    registerCapabilitiesHandlers(rpcHandlerManager, {
        filesystemEffectAdmission,
        ...(opts?.getAgentCatalogObservation
            ? { getAgentCatalogObservation: opts.getAgentCatalogObservation }
            : {}),
        ...(opts?.createCapabilitiesApiClient
            ? { createApiClient: opts.createCapabilitiesApiClient }
            : {}),
        ...(opts?.activateCapabilitiesPurposeBindings
            ? { activatePurposeBindings: opts.activateCapabilitiesPurposeBindings }
            : {}),
    });
    registerDaemonContributionRegistryProjectionHandler(
        rpcHandlerManager,
        opts?.daemonContributionRegistryProjection,
    );
    registerDaemonPluginInvocationLogReadHandler(
        rpcHandlerManager,
        opts?.daemonPluginInvocationLogs ?? {
            resolveCurrentTarget: async () => null,
        },
    );
    registerDaemonLocalServicePreviewSnapshotHandler(rpcHandlerManager, {
        localServicesPreview: opts?.localServicesPreview ?? null,
    });
    if (opts?.registerDeviceFamilies !== false) {
        registerDaemonBrowserControlHandler(rpcHandlerManager, {
            browserControl: opts?.browserControl ?? null,
        });
        registerDaemonBrowserDiagnosticsSnapshotHandler(rpcHandlerManager, {
            browserDiagnostics: opts?.browserDiagnostics ?? null, resolveBrowserControl: () => opts?.browserControl ?? null,
        });
        registerDaemonSimulatorPreviewHandlers(rpcHandlerManager, {
            simulatorPreview: opts?.simulatorPreview ?? null,
        });
    }
    registerPreviewEnvHandler(rpcHandlerManager);
    registerWorkspaceFileListHandler(createFilesystemEffectRpcRegistrar(rpcHandlerManager, filesystemEffectAdmission,
        failure => ({ ok: false, errorCode: failure.errorCode, details: failure.details })), workingDirectory, { accessPolicy });
    registerWorkspaceFileSearchHandler(createFilesystemEffectRpcRegistrar(rpcHandlerManager, filesystemEffectAdmission,
        failure => ({ ok: false, code: failure.errorCode, message: failure.error, details: failure.details })), workingDirectory, {
        accessPolicy,
        ...(opts?.readKnownProjectRoots ? { readKnownProjectRoots: opts.readKnownProjectRoots } : {}),
    });
    registerWorkspaceFileReplaceHandlers(createFilesystemEffectRpcRegistrar(rpcHandlerManager, filesystemEffectAdmission,
        failure => ({ ok: false, code: failure.errorCode, details: failure.details })), workingDirectory, { accessPolicy,
        actionExecutor: opts?.workspaceFileReplaceActionExecutor,
        resolveActionExecutor: opts?.resolveWorkspaceFileReplaceActionExecutor,
        machineId: opts?.workspaceFileReplaceMachineId,
    });
    const resolveWorkspaceFileActionExecutor = opts?.resolveWorkspaceFileReplaceActionExecutor;
    if (opts?.workspaceFileReplaceMachineId && resolveWorkspaceFileActionExecutor) {
        registerActionSpecRpcHandlers({
            rpcHandlerManager,
            actionIds: ['workspace.files.exec'],
            targetMachineId: opts.workspaceFileReplaceMachineId,
            defaultMachineTarget: true,
            resolveActionExecutor: () => resolveWorkspaceFileActionExecutor() ?? unavailableWorkspaceFileActionExecutor,
            mapRequestForMethod: ({ input }) => {
                if (!input || typeof input !== 'object' || Array.isArray(input)) return { accepted: true, input };
                if ('kind' in input && input.kind === 'targeted_action_rpc') return { accepted: true, input };
                return { accepted: true, input: { ...input, machineId: opts.workspaceFileReplaceMachineId } };
            },
        });
    }
    registerDifftasticHandler(createFilesystemEffectRpcRegistrar(rpcHandlerManager, filesystemEffectAdmission), workingDirectory, { accessPolicy });
    registerSessionUserMessageSendHandler(authorizedSessionRpcHandlerManager, {
        workingDirectory,
        sessionId: opts?.sessionId ?? null,
        getSessionMetadata: opts?.getSessionMetadata ?? null,
        enqueueSessionUserMessage: opts?.enqueueSessionUserMessage ?? null,
        sessionRuntimeControls: opts?.sessionRuntimeControls ?? null,
        revalidateExplicitUserRequest: opts?.revalidateExplicitUserRequest,
    });
    registerSessionControlHandlers(authorizedSessionRpcHandlerManager, {
        sessionId: opts?.sessionId ?? undefined,
        getSessionMetadata: opts?.getSessionMetadata ?? null,
        goalConditionWriter: opts?.goalConditionWriter,
        readGoalReviewRound: opts?.readGoalReviewRound,
        isUsageLimitRecoveryEnabled: opts?.isUsageLimitRecoveryEnabled ?? null,
        checkRuntimeAuthUsageLimitRecovery: opts?.checkRuntimeAuthUsageLimitRecovery ?? null,
        forwardUsageLimitWaitToDaemon: opts?.forwardUsageLimitWaitToDaemon ?? null,
        controlScopedRuntimeAuthUsageLimitWait: opts?.controlScopedRuntimeAuthUsageLimitWait,
        readCurrentUsageLimitRecoveryIssue: opts?.readCurrentUsageLimitRecoveryIssue ?? null,
        sessionRuntimeControls: opts?.sessionRuntimeControls ?? null,
        waitForSessionRuntimeControls: opts?.waitForSessionRuntimeControls,
    });
    if (opts?.sessionId) registerSessionAgentTerminalHandlers(authorizedSessionRpcHandlerManager, {
        sessionId: opts.sessionId,
        sessionRuntimeControls: opts.sessionRuntimeControls,
        waitForSessionRuntimeControls: opts.waitForSessionRuntimeControls,
    });
    registerSessionTranscriptRpcHandlers({
        rpcHandlerManager: authorizedSessionRpcHandlerManager,
        ...(opts?.transcriptActionExecutor ? { actionExecutor: opts.transcriptActionExecutor } : {}),
        resolveActionExecutor: () => resolveProductionTranscriptActionExecutor({
            workingDirectory,
            accessPolicy,
            ...(opts?.machineAdmissionTransport
                ? { machineAdmissionTransport: opts.machineAdmissionTransport }
                : {}),
        }),
    });
    return {
        readSessionAttachmentRequester: (method, actorAccountId) => nativeAttachments?.readRequester(method, actorAccountId),
        resolveSessionAttachment: handle => handle.sessionId === opts?.sessionId
            ? sessionAttachmentStore?.getIssuedAttachment(handle) ?? null
            : null,
        dispose: async () => {
            try { await nativeAttachments?.dispose(); }
            finally { await sessionAttachmentStore?.dispose(); }
        },
    };
}
