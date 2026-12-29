/** @moduleRealm daemon */
/** Read local GitHub CLI credentials through the shared system/managed tool resolver. */
export { resolveGhNativeToken } from '@happier-dev/cli-common/agents/gh';
/** @realm any */
export type {
    PluginSystemToolContributionV1 as SystemToolContribution,
} from '@happier-dev/protocol';
export type { ExecSpawnRequest } from './managed-services/contract.js';
import type { ManagedExecutableRef } from '@happier-dev/protocol';
import type {
    PluginAgentCliReadinessRequest,
    PluginAgentCliReadinessResult,
    PluginExecSpawnRequest,
    PluginProcessHandle,
    PluginProcessResult,
    ProtocolClientsService,
} from './services/io.js';

declare const agentNativeLaunchQualifier: unique symbol;

/** Host-issued cold launch intent for this exact Exec service; grants no Project permission. */
export type AgentNativeLaunchQualifier = Readonly<{
    [agentNativeLaunchQualifier]: true;
    /** This held launch receives its native environment under another OS user. */
    separateNativeIdentity?: true;
}>;

export type {
    DeploymentExecEnvAttachmentV1,
    DeploymentExecEnvPortV1,
    PluginExecSpawnRequest,
    PluginProcessHandle,
    PluginProcessObservedTermination,
    PluginProcessOutput,
    PluginProcessResult,
    PluginProcessTerminationRequest,
} from './services/io.js';

export interface AgentCliReadinessService {
    checkReadiness(request: PluginAgentCliReadinessRequest): Promise<PluginAgentCliReadinessResult>;
}

export type SystemToolResolveRequest = Readonly<{
    toolId: string;
    purpose: string;
    cwd?: string;
    preferredPath?: string | null;
    signal?: AbortSignal;
}>;

export type SystemToolDiagnostic = Readonly<{
    code: string;
    detail?: Readonly<Record<string, string | number>>;
}>;

export type ResolvedSystemTool = Readonly<{
    /** The observed root process exit is the provider exit only for a direct launch. */
    providerExitOwnership?: 'direct';
    executable: ManagedExecutableRef;
    executablePath: string;
    diagnostics?: readonly SystemToolDiagnostic[];
}>;

export interface SystemToolsService {
    resolve(request: SystemToolResolveRequest): Promise<ResolvedSystemTool>;
}

export interface ExecService {
    /** Whether this host can send Ctrl-C through an Exec process's launch handle. */
    readonly supportsProcessInterrupt?: true;
    readonly agentCli: AgentCliReadinessService;
    readonly systemTools: SystemToolsService;
    /** Read selected inherited values from this invocation's captured Session
     * environment. Launch values and explicit unsets remain Agent-owned overlays;
     * this does not widen the environment automatically inherited by children.
     */
    readEnvironment?(keys: readonly string[]): Readonly<Record<string, string>>;
    /** Prepare the managed Chrome executable on the Machine running this invocation. */
    prepareManagedBrowser?(options?: Readonly<{ signal?: AbortSignal }>): Promise<string>;
    /** Prepare one transient Unix transport leaf for this held native identity.
     * The returned qualifier prepares its native-owned alias parent on server
     * launch; clients retain their original qualifier and use nativeProxy.
     */
    prepareNativeSocketDirectory(options?: Readonly<{
        nativeLaunch?: AgentNativeLaunchQualifier;
    }>): Promise<Readonly<{
        path: string;
        nativeProxy: boolean;
        nativeLaunch?: AgentNativeLaunchQualifier;
        dispose(): Promise<void>;
    }>>;
    /** Run admission under the launch's cancellation signal after preparation
     * and immediately before each scoped process is spawned. Existing protocol
     * connections keep their lifecycle.
     */
    withSpawnAdmission<TResult>(
        admit: (signal: AbortSignal) => Promise<void>,
        effect: (exec: ExecService) => Promise<TResult>,
    ): Promise<TResult>;
    run(
        request: PluginExecSpawnRequest & { timeoutMs?: number },
        options?: {
            signal?: AbortSignal;
            nativeLaunch?: AgentNativeLaunchQualifier;
            /** Leave daemonized descendants to the native tool after an unrequested
             * root exit with code zero. Cancellation, timeout, early disposal and
             * failed exit still request tree cleanup. A completed nonzero exit
             * is reported even if Exec must retain descendant custody. Default: terminate.
             */
            descendantDisposition?: 'terminate' | 'preserve-on-success';
            /** Select the process carrying an admitted invocation's live output.
             * Without a host-private observer this remains ordinary captured output.
             */
            outputDelivery?: 'captured' | 'invocation';
        },
    ): Promise<PluginProcessResult>;
    spawn(
        request: PluginExecSpawnRequest,
        options?: {
            signal?: AbortSignal;
            nativeLaunch?: AgentNativeLaunchQualifier;
            /** Same successful native descendant handoff as run; no managed-service custody transfer. */
            descendantDisposition?: 'terminate' | 'preserve-on-success';
            /** Select the process carrying an admitted invocation's live channel (a
             * provisioner `stream` role): the host feeds its stdin and observes its output.
             * Without a host-private channel this is an ordinary spawn.
             */
            outputDelivery?: 'captured' | 'invocation';
        },
    ): Promise<PluginProcessHandle>;
    readonly clients: ProtocolClientsService;
}

export type { GhCommandDeps, GhCommandParams, GhCommandResult, GhNativeTokenResult } from '@happier-dev/cli-common/agents/gh';
