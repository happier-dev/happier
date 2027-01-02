import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { PluginExecSpawnRequest } from '@happier-dev/plugin-sdk/exec';
import { join } from 'node:path';
import type { ApiMachineClient } from '@/api/apiMachine';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { isHostRequesterUnrestrictedOwner, resolveHostRequesterAgentExecutionIdentity,
    resolveHostRequesterAgentPlacementForHost, type HostAgentIsolationLaunchContext,
    type HostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { resolveAgentLaunchNativeEnvironment } from '@/daemon/agentIsolation/agentLaunchRuntime';
import { selectRequiredAgentLaunchFiles } from '@/daemon/agentIsolation/requiredLaunchFiles';
import type { AgentLaunchMaterialization, AgentLaunchOperationMaterialization } from '@/daemon/agentIsolation/agentLaunchMaterials';
import type { ConnectedServiceStateSharingDescriptor } from '@/agent/catalog/types';
import type { CatalogAgentId } from '@/agent/catalog/ids';
import type { RunnerPreparedExecutionRunProviderLaunch } from './runnerExecutionRunProviderLaunch';
import { createAgentIsolationOperationContext } from '@/daemon/agentIsolation/agentIsolationSessionContext';
import { resolveAgentLaunchNativeHome } from '@/daemon/agentIsolation/agentLaunchNativeHome';
import { resolveConnectedServiceMaterializedRootDir } from '@/daemon/connectedServices/materialize/resolveConnectedServiceMaterializedRootDir';
import { projectMemberProviderNativeHome } from '@/daemon/connectedServices/materialize/materializeConnectedServicesForSpawn';
import { stripUnsetEnvironmentVariables } from '@/utils/processEnv/buildScopedProcessEnv';
import { logger } from '@/ui/logger';

type SelectedMemberRunLaunch = Readonly<{
    connectedAccount?: AgentLaunchMaterialization;
    provider?: Pick<RunnerPreparedExecutionRunProviderLaunch, 'environment' | 'memberNativeConfig'> & Readonly<{
        descriptor?: ConnectedServiceStateSharingDescriptor | null;
        unsetEnvKeys?: readonly string[];
        environmentKeys?: readonly string[];
    }>;
}>;

type PreparedNativeOperation = Awaited<ReturnType<ApiMachineClient['prepareNativeOperation']>>;
/** Direct placement retains requester custody without inventing OS material. */
export type ExecutionRunNativeOperation = Readonly<{
    signal: AbortSignal;
    requesterBeforePlacement?: HostRequesterExecutionIdentity;
    admittedProviderEnvironment?: Readonly<Record<string, string>>;
    selectMemberLaunchMaterial?(selected: SelectedMemberRunLaunch): void;
}> & (PreparedNativeOperation
    | (Pick<PreparedNativeOperation, 'requesterIdentity' | 'agentIsolation' | 'workingDirectory' | 'dispose'>
        & Readonly<{ memberIdentity?: undefined; materialTarget?: undefined }>));

/** The launch facts Run Provider admission reads; `hostPolicyEnvKeys` is the composing Agent's declaration. */
export type ExecutionRunLaunchInput = Pick<PluginExecSpawnRequest, 'env' | 'hostPolicyEnvKeys'> & Readonly<{
    /** Names in `env` that hold their Session's own value: set for its person, or exported on their computer. */
    sessionEnvironmentKeys?: readonly string[];
}>;

export type ExecutionRunNativeOperationOwner = {
    prepareNativeOperation(cwd: string, signal: AbortSignal, correlationId: string,
        launch?: ExecutionRunLaunchInput): Promise<ExecutionRunNativeOperation | undefined>;
    disposeNativeOperation(): Promise<void>;
};

/** The captured Run owns one native operation; its Account attribution remains with the Run. */
export function createExecutionRunNativeOperationOwner(input: Readonly<{
    machine: Pick<ApiMachineClient, 'prepareNativeOperation' | 'readMemberFolderOwner'>;
    agentIsolation: HostAgentIsolationLaunchContext;
    ingress: RpcHandlerContext;
    resolveRequesterIdentity(): Promise<HostRequesterExecutionIdentity>;
    providerEnvironmentKeys?: readonly string[];
    /** Saved Secrets picked for this Run; its start read them for the person who started it. */
    pickedSecretNames?: readonly string[];
    /** The person whose launch values this Run's Session holds. */
    sessionAccountId?: string | null;
    providerLaunch?: Readonly<{
        agentId: CatalogAgentId;
        descriptor?: ConnectedServiceStateSharingDescriptor;
        read(): Promise<Pick<RunnerPreparedExecutionRunProviderLaunch,
            'providerAccountId' | 'environment' | 'memberNativeConfig' | 'providerBinding'> | undefined>;
    }>;
}>): ExecutionRunNativeOperationOwner {
    const lifetime = new AbortController();
    let pending: Promise<ExecutionRunNativeOperation | undefined> | undefined;
    let disposePrepared: (() => Promise<void>) | undefined;
    return {
        async prepareNativeOperation(cwd: string, signal: AbortSignal, correlationId: string,
            launch: ExecutionRunLaunchInput = {}) {
            signal.throwIfAborted();
            lifetime.signal.throwIfAborted();
            const provider = await input.providerLaunch?.read();
            const config = provider?.providerBinding?.materialization;
            const declaredPaths = config?.kind === 'configFile'
                ? [config.rootPath, ...config.relativePaths.map(path => join(config.rootPath, path))] : [];
            // Key names belong to the Agent adapter; values and generated
            // config belong to this Run's already-admitted preparation.
            // Runtime-derived pointers may select only its declared paths.
            let usesSessionValue = false;
            const admittedProviderEnvironment: Record<string, string> = {};
            for (const key of input.providerEnvironmentKeys ?? []) {
                const value = launch.env?.[key];
                if (value === undefined || provider?.environment[key] !== undefined
                    || launch.hostPolicyEnvKeys?.includes(key)) continue;
                // A picked Saved Secret replaces the Session's value of the same name.
                if (!provider && input.pickedSecretNames?.includes(key)) {
                    admittedProviderEnvironment[key] = value;
                    continue;
                }
                if (!provider && launch.sessionEnvironmentKeys?.includes(key)) {
                    admittedProviderEnvironment[key] = value;
                    usesSessionValue = true;
                    continue;
                }
                if (!provider || !declaredPaths.includes(value)) {
                    logger.warn('execution_run_provider_input_unprepared', {
                        environmentKey: key,
                        inHostPolicy: launch.hostPolicyEnvKeys?.includes(key) ?? false,
                        inSessionEnvironment: launch.sessionEnvironmentKeys?.includes(key) ?? false,
                        hasProviderPreparation: provider !== undefined,
                    });
                    throw new PluginError({
                        code: 'credential_scope_denied', retryable: false,
                        message: 'Run Provider input has no matching host preparation',
                    });
                }
            }
            // A Session's own value reaches only its person's Runs.
            if (usesSessionValue) {
                const identity = resolveHostRequesterAgentExecutionIdentity(await input.resolveRequesterIdentity());
                if (identity.kind !== 'isolated' || !input.sessionAccountId
                    || identity.requester.accountId !== input.sessionAccountId) throw new PluginError({
                    code: 'credential_scope_denied', retryable: false,
                    message: "A Run cannot launch with another person's Session values" });
            }
            const operation = await (pending ??= (async () => {
                const cancelPreparation = () => lifetime.abort(signal.reason);
                signal.addEventListener('abort', cancelPreparation, { once: true });
                try {
                    const requester = await input.resolveRequesterIdentity();
                    let identity = resolveHostRequesterAgentExecutionIdentity(requester);
                    if (identity.kind !== 'isolated') throw new PluginError({ code: 'agent_isolation_unavailable',
                        message: 'Run native execution identity is unavailable' });
                    if (provider && provider.providerAccountId !== identity.requester.accountId) {
                        throw new PluginError({ code: 'credential_scope_denied', retryable: false,
                            message: "A Run cannot launch with another Account's Provider credentials" });
                    }
                    const placement = resolveHostRequesterAgentPlacementForHost({ identity, snapshot: input.agentIsolation.read() });
                    if (placement === 'daemon') return {
                        requesterIdentity: identity, requesterBeforePlacement: requester, workingDirectory: cwd, signal: lifetime.signal,
                        agentIsolation: { ...input.agentIsolation, requesterIdentity: identity, resolveRequesterIdentity: undefined },
                        async dispose() {},
                    };
                    if (isHostRequesterUnrestrictedOwner(requester)) {
                        const folderOwner = await input.machine.readMemberFolderOwner(cwd);
                        // The launch carries the requester's own secrets; under another person's
                        // OS account that person could read them. Their folder runs only as them.
                        if (folderOwner && (folderOwner.requester.serverId !== identity.requester.serverId
                            || folderOwner.requester.accountId !== identity.requester.accountId)) {
                            throw new PluginError({ code: 'credential_scope_denied', retryable: false,
                                message: "A Run cannot use your credentials in another person's member folder" });
                        }
                        identity = folderOwner ?? identity;
                    }
                    signal.throwIfAborted();
                    let material: AgentLaunchOperationMaterialization | undefined;
                    const prepared = await input.machine.prepareNativeOperation({ requesterIdentity: identity,
                        ingress: { ...input.ingress, signal: lifetime.signal }, signal: lifetime.signal,
                        allowMemberPreparation: false,
                        providerEnvironmentKeys: input.providerEnvironmentKeys,
                        readMaterial: native => material ??= ({ materializationKey: correlationId,
                            environment: { ...resolveAgentLaunchNativeEnvironment(native.home), ...provider?.environment }, selectedMaterials: [] }),
                    });
                    // Projection can fail after native admission. Keep the
                    // admitted cleanup even when the pending result rejects.
                    disposePrepared = () => prepared.dispose();
                    lifetime.signal.throwIfAborted();
                    const member = prepared.memberIdentity;
                    if (member && provider?.memberNativeConfig?.length && input.providerLaunch) {
                        const runtimeHome = resolveConnectedServiceMaterializedRootDir({ baseDir: member.home,
                            agentId: input.providerLaunch.agentId, materializationKey: correlationId });
                        if (resolveAgentLaunchNativeHome(runtimeHome, input.providerLaunch.descriptor, 'provider_binding')) {
                            const selected = projectMemberProviderNativeHome({ descriptor: input.providerLaunch.descriptor,
                                memberNativeConfig: provider.memberNativeConfig,
                                material: { runtimeHome, memberIdentity: member,
                                    environment: { ...resolveAgentLaunchNativeEnvironment(member.home), ...provider.environment }, selectedMaterials: [] } });
                            const selectedOperation = { materializationKey: correlationId,
                                environment: selected.environment, selectedMaterials: selected.selectedMaterials };
                            const managedHappierBinaryPath = prepared.agentIsolation.managedHappierBinaryPath;
                            if (!managedHappierBinaryPath) throw new PluginError({ code: 'agent_isolation_unavailable',
                                message: 'Run native executable is unavailable', retryable: false });
                            return { ...prepared, requesterBeforePlacement: requester, signal: lifetime.signal,
                                agentIsolation: createAgentIsolationOperationContext({
                                    machine: { ...input.agentIsolation, read: () => prepared.agentIsolation.read() },
                                    managedHappierBinaryPath,
                                    requesterIdentity: { ...prepared.requesterIdentity, homeServerIdentityId: member.homeServerIdentityId },
                                    memberIdentity: member, signal: lifetime.signal, providerEnvironmentKeys: input.providerEnvironmentKeys,
                                    readTarget: () => selected, readMaterial: () => selectedOperation,
                                }) };
                        }
                    }
                    const initial = prepared.agentIsolation.read()?.launch;
                    if (config?.kind === 'configFile' && initial) {
                        const paths = config.relativePaths.map(path => join(config.rootPath, path));
                        const selected = await selectRequiredAgentLaunchFiles({ runtimeHome: prepared.materialTarget.runtimeHome,
                            args: paths, environment: initial.environment ?? {}, selectedMaterials: [], requiredFiles: paths,
                            signal: lifetime.signal });
                        material = { materializationKey: correlationId, environment: selected.environment, selectedMaterials: selected.selectedMaterials };
                    }
                    return { ...prepared, requesterBeforePlacement: requester, signal: lifetime.signal,
                        ...(member ? { selectMemberLaunchMaterial({ connectedAccount, provider }: SelectedMemberRunLaunch) {
                            lifetime.signal.throwIfAborted();
                            const target = prepared.materialTarget;
                            const base = connectedAccount ?? { ...target, environment: {}, selectedMaterials: [] };
                            const selected = projectMemberProviderNativeHome({ descriptor: provider?.descriptor,
                                memberNativeConfig: provider?.memberNativeConfig,
                                material: { ...base, environment: {
                                    ...resolveAgentLaunchNativeEnvironment(member.home),
                                    ...stripUnsetEnvironmentVariables(base.environment, provider?.unsetEnvKeys ?? []),
                                    ...provider?.environment,
                                } } });
                            if (provider?.memberNativeConfig?.length && selected.selectedMaterials === base.selectedMaterials) {
                                throw new PluginError({ code: 'agent_isolation_unavailable', retryable: false,
                                    message: 'Run Provider native home is unavailable' });
                            }
                            material = { materializationKey: correlationId, environment: selected.environment,
                                selectedMaterials: selected.selectedMaterials, accountSettingsApplication: selected.accountSettingsApplication,
                                providerEnvironmentKeys: provider?.environmentKeys };
                        } } : {}) };
                } finally { signal.removeEventListener('abort', cancelPreparation); }
            })());
            return operation ? { ...operation, admittedProviderEnvironment } : undefined;
        },
        async disposeNativeOperation() {
            lifetime.abort();
            if (!pending) return;
            // A projection refusal can follow successful native admission.
            // Its original typed refusal remains with the launch caller.
            try { await pending.catch(() => undefined); await disposePrepared?.(); }
            finally { pending = undefined; disposePrepared = undefined; }
        },
    };
}
