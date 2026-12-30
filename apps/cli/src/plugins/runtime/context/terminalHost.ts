import type {
    AgentSessionHostServices,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import { resolveNativeAgentRootExitGraceMs } from '@/subprocess/supervision/terminationPolicy';
import { PluginTerminalHostError } from './errors';
export { PluginTerminalHostError, type PluginTerminalHostErrorCode } from './errors';
import type {
    TerminalHostHandle,
    TerminalHostPreference,
    TerminalInputInjectionResult,
    TerminalPromptInput,
} from '@happier-dev/agents';
import {
    prepareTerminalPromptTextForInjection,
    resolveTerminalPromptWriteTimeoutMs,
} from '@happier-dev/agents';

import type { CatalogAgentLookupId } from '@/agent/catalog/ids';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { resolveTerminalHost } from '@/integrations/terminal/host/resolveTerminalHost';
import type {
    ResolveTerminalHostParams, TerminalHostAdapter, TerminalHostNativeLaunch, TerminalHostResolution,
} from '@/integrations/terminal/host/_types';
import {
    authorizeResolvedAgentNativeExecLaunchForHost,
    captureAgentNativeLaunchAuthorityForHost,
    requireAgentNativeLaunchAuthorityForHost,
    type HostAuthorizedPluginExecLaunch,
} from '@/plugins/runtime/invocation/services/exec';
import { readHostProcessOwnerTag, withHostProcessOwnerEnvironment } from '@/processes/ownerTag';
import { TERMINAL_ENV_PASSTHROUGH_KEYS, createTerminalLaunchSpec, type TerminalLaunchSpec } from '@/terminal/host/launchSpec';
import { createNativeProcessExitObserver } from '@/terminal/host/nativeProcessExit';
import { matchesTerminalClientInvocation } from '@/terminal/host/terminalClientCustody';
import { assertTerminalPreambleTransport, resolveTerminalHostCreationFailure, TerminalHostCreationError, TerminalPreambleTransportUnsupportedError } from '@/integrations/terminal/host/errors';
import { createDefaultTerminalHostAdapterInventory } from '@/integrations/terminal/host/defaultAdapters';
import { createPtyTerminalHostAdapter } from '@/terminal/pty/hostAdapter';
import { resolveSessionProcessPtyTarget } from '@/subprocess/supervision/sessionHolder';
import {
    readTerminalHostAttachmentInfo,
    readTerminalHostAttachmentState,
    terminalMetadataMatchesHostHandle,
    writeTerminalHostAttachmentInfo,
} from '@/terminal/attachment/terminalAttachmentInfo';
import {
    executeTerminalHostDisposition,
    resolveRuntimeTerminalHostDispositionIntent,
} from '@/terminal/attachment/terminalHostDisposition';
import type { TerminalPromptSubmitVerificationPolicy } from '@/integrations/terminalHost/promptSubmitVerification';
import {
    requireAgentCliLaunchSpec,
    type AgentCliLaunchSpec,
} from '@/packagedRuntime/managedTools/requireAgentCliLaunchSpec';
import { buildScopedProcessEnv } from '@/utils/processEnv/buildScopedProcessEnv';
import { finalizeSessionChildEnvironment } from '@/session/runtime/control/finalizeSessionChildEnvironment';
import { selectTrustedSessionControlEnvironment } from '@/session/runtime/control/sessionControlEnvironment';
import {
    launchBorrowedTerminalProcess,
    type BorrowedTerminalProcess,
} from '@/terminal/host/borrowedTerminalProcess';
import {
    buildActiveTerminalHostHandleFromMetadata,
    resolveExistingTerminalHostLifecycle,
    type CurrentTerminalMetadata,
} from '@/terminal/runtime/terminalMetadata';
import type { Metadata } from '@/api/types';
import { logger } from '@/ui/logger';
import { readSessionRunnerLockStatus } from '@/daemon/sessionRunnerLock';
import { probeTerminalHostForRecovery } from '@/integrations/terminal/host/recoveryLiveness';
import type { TerminalRuntimeFlags } from '@/terminal/runtime/terminalRuntimeFlags';
import { resolveHerdrTerminalContext } from '@/terminal/runtime/prepareHerdrTerminalContext';

type AgentTerminalHostService = NonNullable<AgentSessionHostServices['terminalHost']>;
type AgentTerminalHostCreateOrAttachRequest =
    Parameters<AgentTerminalHostService['createOrAttachHost']>[0];
type AgentTerminalHostDisposeIntent = Parameters<AgentTerminalHostService['dispose']>[1];
type AgentTerminalHostLaunchInput = AgentTerminalHostCreateOrAttachRequest['launch'];
type AgentTerminalHostResolveResult = Awaited<ReturnType<AgentTerminalHostService['resolve']>>;
type AgentNativeLaunchQualifier = NonNullable<NonNullable<Parameters<ExecService['spawn']>[1]>['nativeLaunch']>;
type AgentTerminalLaunchBinding = Readonly<{
    transform(environment: Readonly<Record<string, string>>): Readonly<Record<string, string>>;
    exec?: ExecService;
    nativeLaunch?: AgentNativeLaunchQualifier;
    signal?: AbortSignal;
}>;
const AGENT_CHILD_LAUNCH_BINDINGS = new WeakMap<AgentTerminalHostService, AgentTerminalLaunchBinding>();

export function installAgentChildLaunchEnvironmentTransformerForTerminalHost(
    service: AgentTerminalHostService,
    transform: (
        environment: Readonly<Record<string, string>>,
    ) => Readonly<Record<string, string>>,
    options?: Readonly<{ exec: ExecService; nativeLaunch?: AgentNativeLaunchQualifier; signal?: AbortSignal }>,
): Readonly<{ dispose(): void }> {
    if (AGENT_CHILD_LAUNCH_BINDINGS.has(service)) {
        throw new Error(
            'Agent child launch environment transformer is already installed',
        );
    }
    const binding = { transform, ...options };
    AGENT_CHILD_LAUNCH_BINDINGS.set(service, binding);
    return Object.freeze({
        dispose() {
            if (
                AGENT_CHILD_LAUNCH_BINDINGS.get(service)
                === binding
            ) {
                AGENT_CHILD_LAUNCH_BINDINGS.delete(service);
            }
        },
    });
}

export type CreatePluginTerminalHostServiceParams = Readonly<{
    /** Host-owned child invocation identity; never a Happier Session identity. */
    executionRunId?: string;
    hasCapability: (capability: string) => boolean;
    resolveTerminalHost: (preference: ResolveTerminalHostParams['preference']) => TerminalHostResolution | Promise<TerminalHostResolution>;
    resolveAgentCliLaunch: (launch: AgentTerminalHostLaunchInput) => Pick<AgentCliLaunchSpec, 'command' | 'args' | 'providerExitOwnership'> & Readonly<{
        env?: Readonly<Record<string, string>>;
    }>;
    resolveCurrentHost?: () => Readonly<{
        handle: TerminalHostHandle;
        lifecycle: 'owned' | 'borrowed';
    }> | null | Promise<Readonly<{
        handle: TerminalHostHandle;
        lifecycle: 'owned' | 'borrowed';
    }> | null>;
    launchCurrentHostProcess?: typeof launchBorrowedTerminalProcess;
    resolveExistingHostForAdoption?: () => Promise<Readonly<{
        handle: TerminalHostHandle;
        adapter: TerminalHostAdapter;
        lifecycle: 'owned';
    }> | null>;
    onHostCreated?: (handle: TerminalHostHandle, lifecycle: 'owned' | 'borrowed') => Promise<TerminalHostHandle | void> | TerminalHostHandle | void;
    disposeHost: (input: Readonly<{
        handle: TerminalHostHandle;
        adapter: TerminalHostAdapter;
        intent: AgentTerminalHostDisposeIntent;
        lifecycle: 'owned' | 'borrowed';
    }>) => Promise<void> | void;
}>;

export type CreateDefaultPluginTerminalHostServiceParams = Readonly<{
    happyHomeDir: string;
    executionRunId?: string;
    hasCapability: (capability: string) => boolean;
    readSessionId?: () => string | null;
    readSessionMetadata?: () => Readonly<Pick<Metadata, 'terminal' | 'startedBy'>> | null;
    currentTerminalMetadata?: CurrentTerminalMetadata;
    herdrRuntime?: Readonly<Pick<TerminalRuntimeFlags, 'herdrSessionName' | 'herdrSocketPath'>>;
    resolvePromptSubmitVerification?: (() => Promise<TerminalPromptSubmitVerificationPolicy | null>) | undefined;
    platform?: NodeJS.Platform;
    arch?: NodeJS.Architecture;
}>;

type TerminalHostExit = Parameters<Parameters<NonNullable<AgentTerminalHostService['subscribeExit']>>[1]>[0];

type ActiveTerminalHost = Readonly<{
    adapter: TerminalHostAdapter;
    handle: TerminalHostHandle;
    lifecycle: 'owned' | 'borrowed';
    currentHostProcess?: BorrowedTerminalProcess;
    exitState?: {
        exited: boolean;
        result?: TerminalHostExit;
        listeners: Set<(exit: TerminalHostExit) => void | Promise<void>>;
        observer?: ReturnType<typeof createNativeProcessExitObserver>;
    };
    launch?: TerminalLaunchSpec;
    physicalDisposition?: Promise<void>;
    rollbackCreation?(): Promise<void>;
    releaseNativeLaunch?: HostAuthorizedPluginExecLaunch['release'];
}>;

export type PreparedTerminalHostRequest = Readonly<{
    preference: TerminalHostPreference;
    sessionName: string;
    label?: string;
    workingDirectory: string;
    spawnArgv: readonly string[];
    spawnEnv: Readonly<Record<string, string>>;
    windowsVerbatimArguments?: boolean;
    signal?: AbortSignal;
    beforeSpawn?(): void;
    /**
     * When supplied, this request already contains the finalized native export.
     * Recheck the same captured custody and return its identical held tuple/release;
     * this is not a late tuple transformer. The host owns physical release while
     * its prepared startup wrapper continues to execute that export unchanged.
     */
    finalizeNativeLaunch?(): Promise<HostAuthorizedPluginExecLaunch>;
}>;

export type PreparedTerminalHostOwner = Readonly<{
    service: AgentTerminalHostService;
    createPreparedHost(request: PreparedTerminalHostRequest): Promise<Readonly<{
        handle: TerminalHostHandle;
        launch: TerminalLaunchSpec;
    }>>;
    dispose(handle: TerminalHostHandle, intent: AgentTerminalHostDisposeIntent): Promise<void>;
    disposePending(): Promise<void>;
}>;

const TERMINAL_HOST_CAPABILITY = 'terminalHost';

function assertCapability(params: CreatePluginTerminalHostServiceParams): void {
    if (!params.hasCapability(TERMINAL_HOST_CAPABILITY)) {
        throw new PluginTerminalHostError(
            'PLUGIN_TERMINAL_HOST_CAPABILITY_REQUIRED',
            `ctx.terminalHost requires the manifest-derived '${TERMINAL_HOST_CAPABILITY}' runtime capability`,
        );
    }
}

function toPublicResolution(resolution: TerminalHostResolution): AgentTerminalHostResolveResult {
    if (resolution.status === 'disabled') {
        return {
            status: 'disabled',
            reason: resolution.reason,
            message: resolution.message,
        };
    }
    return {
        status: 'resolved',
        hostKind: resolution.adapter.kind,
        reason: resolution.reason,
    };
}

function mergeLaunchEnv(
    hostEnv: Readonly<Record<string, string>> | undefined,
    pluginEnv: AgentTerminalHostLaunchInput['env'],
    unsetEnvKeys: AgentTerminalHostLaunchInput['unsetEnvKeys'],
): Readonly<Record<string, string>> {
    return Object.freeze(finalizeSessionChildEnvironment({
        environment: buildScopedProcessEnv({
            baseEnv: hostEnv ?? {},
            explicitEnv: pluginEnv,
            unsetEnvKeys,
        }),
        explicitEnvironment: pluginEnv,
        canonicalSessionControlEnvironment: selectTrustedSessionControlEnvironment(hostEnv ?? {}),
        stackProcessKind: null,
    }) as Record<string, string>);
}

function resolveActiveHost(
    activeHosts: ReadonlyMap<TerminalHostHandle, ActiveTerminalHost>,
    handle: TerminalHostHandle,
): ActiveTerminalHost {
    const active = activeHosts.get(handle);
    if (!active) {
        throw new PluginTerminalHostError(
            'PLUGIN_TERMINAL_HOST_HANDLE_NOT_ACTIVE',
            'ctx.terminalHost received a handle that is not active for this plugin runtime',
        );
    }
    if (active.adapter.kind !== handle.kind) {
        throw new PluginTerminalHostError(
            'PLUGIN_TERMINAL_HOST_HANDLE_KIND_MISMATCH',
            'ctx.terminalHost handle kind does not match the resolved terminal host adapter',
        );
    }
    return active;
}

function handleFields(
    handle: TerminalHostHandle,
): Pick<
    Extract<TerminalInputInjectionResult, { status: 'failed' }>,
    'hostKind' | 'hostSessionName' | 'paneId'
> {
    return {
        hostKind: handle.kind,
        hostSessionName: handle.sessionName,
        ...(handle.paneId ? { paneId: handle.paneId } : {}),
    };
}

function invalidPromptTextResult(
    handle: TerminalHostHandle,
    observedAt: number,
): Extract<TerminalInputInjectionResult, { status: 'failed' }> {
    return {
        status: 'failed',
        reason: 'invalid_prompt_text',
        phase: 'before_write',
        duplicateRisk: 'none',
        recoverable: false,
        observedAt,
        ...handleFields(handle),
    };
}

function preparePromptInputForAdapter(input: TerminalPromptInput): TerminalPromptInput | null {
    const prepared = prepareTerminalPromptTextForInjection(input.text);
    if (!prepared.ok) return null;
    return {
        ...input,
        text: prepared.text,
        multiline: prepared.multiline,
        scheduling: {
            ...input.scheduling,
            timeoutMs: input.scheduling.timeoutMs ?? resolveTerminalPromptWriteTimeoutMs(prepared.text),
        },
    };
}

async function requireResolvedHost(
    params: CreatePluginTerminalHostServiceParams,
    preference: ResolveTerminalHostParams['preference'],
): Promise<Extract<TerminalHostResolution, { status: 'resolved' }>> {
    const resolution = await params.resolveTerminalHost(preference);
    if (resolution.status === 'disabled') {
        throw new PluginTerminalHostError(
            'PLUGIN_TERMINAL_HOST_UNAVAILABLE',
            resolution.message,
        );
    }
    return resolution;
}

export function createPluginTerminalHostService(
    params: CreatePluginTerminalHostServiceParams,
): AgentTerminalHostService {
    return createPluginTerminalHostOwner(params).service;
}

function createPluginTerminalHostOwner(params: CreatePluginTerminalHostServiceParams): Readonly<{
    service: AgentTerminalHostService;
    prepared: PreparedTerminalHostOwner;
}> {
    const activeHosts = new Map<TerminalHostHandle, ActiveTerminalHost>();
    const setActiveHost = (handle: TerminalHostHandle, active: ActiveTerminalHost) => {
        const previous = activeHosts.get(handle);
        if (previous?.exitState !== active.exitState) previous?.exitState?.observer?.stop();
        activeHosts.set(handle, active);
    };
    const publishExit = async (state: NonNullable<ActiveTerminalHost['exitState']>, result: TerminalHostExit) => {
        if (state.exited) return;
        state.exited = true;
        state.result = result;
        state.observer?.stop();
        for (const listener of state.listeners) {
            try { await listener(result); }
            catch { logger.infoFile('[terminal-host] Exit observer failed (terminal_exit_observer_failed)'); }
        }
        state.listeners.clear();
    };
    let retainedLaunch: TerminalLaunchSpec | null = null;
    const uncertainNativeLaunches = new Set<HostAuthorizedPluginExecLaunch>();
    // Public plugin launches and host-private native presentations share the exact
    // adapter, binding, rollback and disposition owner, not a second launch path.
    const createHost = async (request: Readonly<{
        preference: TerminalHostPreference;
        sessionName: string;
        label?: string;
        workingDirectory: string;
        spawnArgv: readonly string[];
        providerExitOwnership?: AgentCliLaunchSpec['providerExitOwnership'];
        gracefulRootExitGraceMs?: number;
        spawnEnv: Readonly<Record<string, string>>;
        unsetEnvKeys?: readonly string[];
        isolatedEnv: boolean;
        preparedLaunch?: TerminalLaunchSpec;
        finalizeNativeLaunch?(): Promise<HostAuthorizedPluginExecLaunch>;
        beforeSpawn?(): void;
        signal?: AbortSignal;
    }>): Promise<TerminalHostHandle> => {
        if (uncertainNativeLaunches.size > 0) throw new PluginTerminalHostError('PLUGIN_TERMINAL_HOST_HANDLE_NOT_ACTIVE',
            'An uncertain native terminal launch requires exact retirement before another can start');
        const current = await params.resolveCurrentHost?.() ?? null;
        const resolution = await requireResolvedHost(params, current?.handle ?? request.preference);
        const currentHandle = current?.handle ?? null;
        if (currentHandle && currentHandle.kind !== resolution.adapter.kind) {
            throw new PluginTerminalHostError('PLUGIN_TERMINAL_HOST_HANDLE_KIND_MISMATCH',
                'Current terminal host kind does not match the resolved terminal host adapter');
        }
        if (currentHandle && request.preparedLaunch) {
            throw new PluginTerminalHostError('PLUGIN_TERMINAL_HOST_UNSUPPORTED_LAUNCH',
                'Prepared optional presentations require a separately owned host');
        }
        const lifecycle = current?.lifecycle ?? 'owned';
        if (currentHandle) await resolution.adapter.validateExistingHostAdmission?.(currentHandle);
        request.signal?.throwIfAborted();
        let nativeLaunch: HostAuthorizedPluginExecLaunch | undefined;
        let finalLaunchPromise: Promise<TerminalHostNativeLaunch> | undefined;
        const prepareLaunch = request.finalizeNativeLaunch ? () => finalLaunchPromise ??= (async () => {
            try {
                nativeLaunch = await request.finalizeNativeLaunch!();
                assertTerminalPreambleTransport(nativeLaunch.stdinPreamble,
                    !request.preparedLaunch && !currentHandle && resolution.adapter.nativePreambleTransport === 'pty');
                try { request.signal?.throwIfAborted(); }
                catch (error) {
                    await nativeLaunch.release();
                    nativeLaunch = undefined;
                    throw error;
                }
                if (request.preparedLaunch) {
                    // The private handoff already contains the final native
                    // export. Recheck its original custody without replacing
                    // the startup launcher/receipt or quoting it as native argv.
                    return { spawnArgv: request.preparedLaunch.argv,
                        workingDirectory: request.workingDirectory, spawnEnv: request.spawnEnv,
                        ...(request.unsetEnvKeys ? { unsetEnvKeys: request.unsetEnvKeys } : {}),
                        isolatedEnv: request.isolatedEnv };
                }
                return {
                    spawnArgv: [nativeLaunch.command, ...nativeLaunch.args],
                    workingDirectory: nativeLaunch.cwd ?? request.workingDirectory,
                    spawnEnv: withHostProcessOwnerEnvironment(nativeLaunch.env, nativeLaunch.processOwnerTag ?? readHostProcessOwnerTag()),
                    // The complete native export already applied removals. Neither a
                    // terminal server nor the runner's ambient env may revive them.
                    unsetEnvKeys: [], isolatedEnv: true,
                    ...(nativeLaunch.stdinPreamble?.byteLength ? { stdinPreamble: nativeLaunch.stdinPreamble } : {}),
                    ...(nativeLaunch.requiredFiles?.length ? { requiredFiles: nativeLaunch.requiredFiles } : {}),
                    ...(nativeLaunch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
                };
            } catch (error) {
                // Public terminal services retain the original typed refusal;
                // only the private prepared owner has a staged handoff to retire.
                if (!request.preparedLaunch || error instanceof TerminalPreambleTransportUnsupportedError) throw error;
                // This exact callback precedes adapter submission. Later create
                // failures still retain their own physical/uncertain disposition.
                throw new TerminalHostCreationError([error], 'Native launch admission failed before terminal creation', {
                    creationDisposition: 'not_created', cleanupIncomplete: false,
                });
            }
        })() : undefined;
        let installedAgentIsDirectChild = false;
        const heldExitState: ActiveTerminalHost['exitState'] = !currentHandle
            && request.providerExitOwnership === 'direct' && resolution.adapter.observesHeldReplacementExit
            ? { exited: false, listeners: new Set() } : undefined;
        let submitted = false;
        let currentHostProcess: BorrowedTerminalProcess | undefined;
        let createdHandle: TerminalHostHandle;
        try {
            const currentLaunch = currentHandle ? await prepareLaunch?.() : undefined;
            request.signal?.throwIfAborted();
            request.beforeSpawn?.();
            submitted = true;
            currentHostProcess = currentHandle
                ? await (params.launchCurrentHostProcess ?? launchBorrowedTerminalProcess)({
                    spawnArgv: request.spawnArgv, workingDirectory: request.workingDirectory, spawnEnv: request.spawnEnv,
                    ...currentLaunch,
                    ...(request.signal ? { signal: request.signal } : {}),
                }) : undefined;
            createdHandle = currentHandle ?? await resolution.adapter.createOrAttachHost({
                sessionName: params.executionRunId && resolution.adapter.kind !== 'herdr'
                    ? `${params.executionRunId}-${request.sessionName}` : request.sessionName,
                ...(request.label !== undefined ? { label: params.executionRunId ? `${params.executionRunId}-${request.label}` : request.label } : {}),
                workingDirectory: request.workingDirectory, spawnArgv: request.spawnArgv, spawnEnv: request.spawnEnv,
                ...(request.unsetEnvKeys ? { unsetEnvKeys: request.unsetEnvKeys } : {}),
                isolatedEnv: request.isolatedEnv,
                gracefulRootExitGraceMs: request.gracefulRootExitGraceMs,
                ...(heldExitState ? { onReplacementExit: async ({ exitCode, signal }) => {
                    if (installedAgentIsDirectChild) await publishExit(heldExitState, {
                        code: exitCode, signal: signal === null ? null : String(signal),
                        nativeExited: true, plannedReplacement: true,
                    });
                } } : {}),
                ...(request.preparedLaunch ? { preparedLaunch: request.preparedLaunch } : {}),
                ...(prepareLaunch ? { prepareLaunch } : {}),
            });
        } catch (error) {
            if (nativeLaunch) {
                if (!submitted || resolveTerminalHostCreationFailure(error).creationDisposition !== 'created_or_uncertain') {
                    await nativeLaunch.release();
                } else uncertainNativeLaunches.add(nativeLaunch);
            }
            throw error;
        }
        // The adapter's cold callback is the disposition evidence. Warm reuse
        // keeps the incumbent handle and its final-launch release custody.
        if (prepareLaunch && !finalLaunchPromise && !currentHostProcess) {
            const incumbent = [...activeHosts.values()].find(active => active.adapter === resolution.adapter
                && active.handle.sessionName === createdHandle.sessionName);
            if (incumbent) return incumbent.handle;
        }
        installedAgentIsDirectChild = request.providerExitOwnership === 'direct'
            && (!nativeLaunch || matchesTerminalClientInvocation(request.spawnArgv, nativeLaunch));
        const exitState: ActiveTerminalHost['exitState'] = currentHostProcess
            || (installedAgentIsDirectChild && resolution.adapter.captureProcessObservations)
            ? { exited: false, listeners: new Set() } : installedAgentIsDirectChild ? heldExitState : undefined;
        const active = {
            adapter: resolution.adapter, handle: createdHandle, lifecycle,
            ...(currentHostProcess ? { currentHostProcess } : {}),
            ...(exitState ? { exitState } : {}),
            ...(request.preparedLaunch ? { launch: request.preparedLaunch } : {}),
            ...(nativeLaunch ? { releaseNativeLaunch: nativeLaunch.release } : {}),
            rollbackCreation: async () => {
                if (currentHostProcess) await currentHostProcess.terminate();
                else await resolution.adapter.dispose(createdHandle);
            },
        };
        // Custody starts on physical creation, before binding can fail.
        setActiveHost(createdHandle, active);
        let handle = createdHandle;
        try {
            handle = await params.onHostCreated?.(createdHandle, lifecycle) ?? createdHandle;
        } catch (error) {
            try {
                await service.dispose(createdHandle, { kind: 'destroy_owned_host', reason: 'session_closed' });
            } catch (cleanupError) {
                logger.warn('[terminal-host] Binding failed and launch rollback could not be confirmed', {
                    hostKind: createdHandle.kind, lifecycle,
                });
                throw new AggregateError([error, cleanupError],
                    'Terminal-host binding and launch rollback failed. Inspect the terminal host before retrying.', { cause: error });
            }
            throw error;
        }
        if (currentHostProcess && exitState) {
            const notifyExit = (result: TerminalHostExit) => {
                // The launcher reports its immediate child's exit. A shell shim's
                // closure does not prove that the selected Agent process stopped.
                const qualifiedResult: TerminalHostExit = {
                    code: result.code, signal: result.signal,
                    ...(result.nativeExited === true && installedAgentIsDirectChild
                        ? { nativeExited: true as const } : {}),
                };
                return publishExit(exitState, qualifiedResult);
            };
            void currentHostProcess.whenExited.then(notifyExit, () => notifyExit({ code: null, signal: null }));
        }
        activeHosts.delete(createdHandle);
        const { rollbackCreation: _rollback, ...bound } = active;
        setActiveHost(handle, { ...bound, handle });
        if (!currentHostProcess && exitState && resolution.adapter.captureProcessObservations) {
            const captureProcessObservations = resolution.adapter.captureProcessObservations.bind(resolution.adapter);
            exitState.observer = createNativeProcessExitObserver({
                invocation: nativeLaunch ?? { command: request.spawnArgv[0]!, args: request.spawnArgv.slice(1) },
                captureProcessObservations: () => captureProcessObservations(handle),
                onExit: () => {
                    if (activeHosts.get(handle)?.exitState === exitState) {
                        void publishExit(exitState, { code: null, signal: null, nativeExited: true });
                    }
                },
            });
        }
        return handle;
    };

    const service: AgentTerminalHostService = Object.freeze({
        ...(params.resolveExistingHostForAdoption ? {
            async adoptExistingHost() {
                assertCapability(params);
                const binding = AGENT_CHILD_LAUNCH_BINDINGS.get(service);
                const authority = binding?.exec ? requireAgentNativeLaunchAuthorityForHost(
                    captureAgentNativeLaunchAuthorityForHost(binding.exec, 'attach', binding.signal)) : null;
                await authority?.admit(binding?.signal);
                const existing = await params.resolveExistingHostForAdoption!();
                if (!existing) return null;
                await authority?.admit(binding?.signal);
                setActiveHost(existing.handle, existing);
                return existing.handle;
            },
        } : {}),
        async resolve(request: Parameters<AgentTerminalHostService['resolve']>[0]) {
            assertCapability(params);
            const current = await params.resolveCurrentHost?.() ?? null;
            return toPublicResolution(await params.resolveTerminalHost(current?.handle ?? request.preference));
        },
        async createOrAttachHost(request: AgentTerminalHostCreateOrAttachRequest) {
            assertCapability(params);
            if (request.launch.kind !== 'agent-cli') {
                throw new PluginTerminalHostError(
                    'PLUGIN_TERMINAL_HOST_UNSUPPORTED_LAUNCH',
                    'ctx.terminalHost can only launch host-resolved agent CLIs',
                );
            }
            const launch = params.resolveAgentCliLaunch(request.launch);
            if (!launch.command || launch.command.trim().length === 0) {
                throw new PluginTerminalHostError(
                    'PLUGIN_TERMINAL_HOST_UNRESOLVED_LAUNCH',
                    'ctx.terminalHost could not resolve an agent CLI launch command',
                );
            }
            const mergedSpawnEnvironment = mergeLaunchEnv(
                launch.env,
                request.launch.env,
                request.launch.unsetEnvKeys,
            );
            const binding = AGENT_CHILD_LAUNCH_BINDINGS.get(service);
            const spawnArgv = [launch.command, ...launch.args, ...(request.launch.args ?? [])];
            const spawnEnv = binding ? binding.transform(mergedSpawnEnvironment) : mergedSpawnEnvironment;
            return await createHost({ ...request, spawnArgv, spawnEnv,
                providerExitOwnership: launch.providerExitOwnership,
                gracefulRootExitGraceMs: resolveNativeAgentRootExitGraceMs(request.launch.agentId),
                ...(binding?.exec ? {
                    finalizeNativeLaunch: () => authorizeResolvedAgentNativeExecLaunchForHost(binding.exec!, {
                        command: launch.command, args: spawnArgv.slice(1), cwd: request.workingDirectory, env: spawnEnv,
                        ...(request.launch.requiredFiles?.length ? { requiredFiles: request.launch.requiredFiles } : {}),
                    }, binding.signal, binding.nativeLaunch, 'terminal'),
                    ...(binding.signal ? { signal: binding.signal } : {}),
                } : {}),
                ...(request.launch.unsetEnvKeys ? { unsetEnvKeys: request.launch.unsetEnvKeys } : {}) });
        },
        async injectUserPrompt(
            handle: Parameters<AgentTerminalHostService['injectUserPrompt']>[0],
            input: Parameters<AgentTerminalHostService['injectUserPrompt']>[1],
        ) {
            const active = resolveActiveHost(activeHosts, handle);
            const preparedInput = preparePromptInputForAdapter(input);
            if (preparedInput === null) {
                return invalidPromptTextResult(active.handle, Date.now());
            }
            return active.adapter.injectUserPrompt(active.handle, preparedInput);
        },
        async interruptTurn(handle: Parameters<AgentTerminalHostService['interruptTurn']>[0]) {
            const active = resolveActiveHost(activeHosts, handle);
            await active.adapter.interruptTurn(active.handle);
        },
        interruptSendsEscape(handle: Parameters<AgentTerminalHostService['interruptSendsEscape']>[0]) {
            return activeHosts.get(handle)?.adapter.interruptSendsEscape === true;
        },
        async evaluateLiveness(handle: Parameters<AgentTerminalHostService['evaluateLiveness']>[0]) {
            const active = resolveActiveHost(activeHosts, handle);
            if (active.currentHostProcess && active.exitState?.exited) {
                return { paneAlive: false, paneDead: true, observedAt: Date.now() };
            }
            return active.adapter.evaluateLiveness(active.handle);
        },
        async subscribeExit(
            handle: Parameters<NonNullable<AgentTerminalHostService['subscribeExit']>>[0],
            listener: (exit: TerminalHostExit) => void | Promise<void>,
        ) {
            const active = resolveActiveHost(activeHosts, handle);
            const state = active.exitState;
            if (!state) return null;
            let disposed = false;
            const notify = (result: TerminalHostExit) => {
                if (!disposed && activeHosts.get(handle)?.exitState === state) return listener(result);
            };
            if (state.result) {
                const result = state.result;
                queueMicrotask(() => {
                    void Promise.resolve().then(() => notify(result)).catch(() => {
                        logger.infoFile('[terminal-host] Exit observer failed (terminal_exit_observer_failed)');
                    });
                });
            } else {
                state.listeners.add(notify);
                if (!active.physicalDisposition) state.observer?.start();
            }
            return { dispose() {
                disposed = true;
                state.listeners.delete(notify);
                if (state.listeners.size === 0) state.observer?.stop();
            } };
        },
        async captureInputState(handle: Parameters<AgentTerminalHostService['captureInputState']>[0]) {
            const active = resolveActiveHost(activeHosts, handle);
            if (!active.adapter.captureInputState) return null;
            return active.adapter.captureInputState(active.handle);
        },
        async controlPort(handle: Parameters<AgentTerminalHostService['controlPort']>[0]) {
            const active = resolveActiveHost(activeHosts, handle);
            if (!active.adapter.createControlPort) return null;
            return active.adapter.createControlPort(active.handle);
        },
        async dispose(
            handle: Parameters<AgentTerminalHostService['dispose']>[0],
            intent: Parameters<AgentTerminalHostService['dispose']>[1],
        ) {
            const active = resolveActiveHost(activeHosts, handle);
            active.exitState?.observer?.stop();
            const physicalDisposition = active.physicalDisposition ?? Promise.resolve().then(async () => {
                if (active.rollbackCreation) await active.rollbackCreation();
                else {
                    await active.currentHostProcess?.terminate();
                    await params.disposeHost({ handle: active.handle, adapter: active.adapter, intent, lifecycle: active.lifecycle });
                }
            });
            setActiveHost(handle, { ...active, physicalDisposition });
            try { await physicalDisposition; }
            catch (error) {
                if (activeHosts.get(handle)?.physicalDisposition === physicalDisposition) {
                    setActiveHost(handle, active);
                    if (active.exitState && !active.exitState.exited && active.exitState.listeners.size > 0) {
                        active.exitState.observer?.start();
                    }
                }
                throw error;
            }
            await active.launch?.discard();
            await active.releaseNativeLaunch?.();
            activeHosts.delete(handle);
            if (active.launch === retainedLaunch) retainedLaunch = null;
        },
    });
    return { service, prepared: {
        service,
        async createPreparedHost(request) {
            if (activeHosts.size > 0 || retainedLaunch) throw new PluginTerminalHostError('PLUGIN_TERMINAL_HOST_HANDLE_NOT_ACTIVE',
                'An owned terminal presentation still requires exact retirement before another can start');
            request.signal?.throwIfAborted();
            const prepared = await createTerminalLaunchSpec({
                workingDirectory: request.workingDirectory, spawnArgv: request.spawnArgv, spawnEnv: request.spawnEnv,
                envPassthroughKeys: TERMINAL_ENV_PASSTHROUGH_KEYS,
                windowsVerbatimArguments: request.windowsVerbatimArguments, reportNativeSpawn: true,
            });
            const launch: TerminalLaunchSpec = { ...prepared, async discard() {
                await prepared.discard();
                if (retainedLaunch === launch) retainedLaunch = null;
            } };
            retainedLaunch = launch;
            let submitted = false;
            try {
                const handle = await createHost({ ...request, spawnArgv: launch.argv, preparedLaunch: launch, isolatedEnv: true,
                    beforeSpawn() { request.beforeSpawn?.(); submitted = true; } });
                return { handle, launch };
            } catch (error) {
                // An ambiguous create or retained handle owns the handoff until exact retirement.
                if (activeHosts.size === 0 && (!submitted || resolveTerminalHostCreationFailure(error).creationDisposition !== 'created_or_uncertain')) {
                    try { await launch.discard(); }
                    catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Native presentation cleanup failed', { cause: error }); }
                }
                throw error;
            }
        },
        dispose: service.dispose,
        async disposePending() {
            for (const handle of activeHosts.keys()) await service.dispose(handle, { kind: 'destroy_owned_host', reason: 'session_closed' });
            if (uncertainNativeLaunches.size > 0) throw new PluginTerminalHostError('PLUGIN_TERMINAL_HOST_HANDLE_NOT_ACTIVE',
                'An uncertain native terminal launch still requires exact physical retirement before launch resources can be released');
            if (retainedLaunch) throw new PluginTerminalHostError('PLUGIN_TERMINAL_HOST_HANDLE_NOT_ACTIVE',
                'An uncertain terminal launch still requires exact physical retirement before private inputs can be removed');
        },
    } };
}

async function resolveDefaultTerminalHost(
    params: CreateDefaultPluginTerminalHostServiceParams,
    selection: ResolveTerminalHostParams['preference'],
): Promise<TerminalHostResolution> {
    const platform = params.platform ?? process.platform;
    const preference = typeof selection === 'string' ? selection : selection.kind;
    const promptSubmitVerification = await params.resolvePromptSubmitVerification?.() ?? null;
    const sessionId = params.executionRunId ? '' : params.readSessionId?.()?.trim() ?? '';
    const herdrContext = preference === 'herdr'
        ? await resolveHerdrTerminalContext({ happyHomeDir: params.happyHomeDir, existingSessionId: sessionId,
            sessionName: params.herdrRuntime?.herdrSessionName ?? 'default', socketPath: params.herdrRuntime?.herdrSocketPath })
        : undefined;
    if (herdrContext === null) {
        throw new PluginTerminalHostError('PLUGIN_TERMINAL_HOST_UNAVAILABLE',
            'The recorded Herdr attachment could not be verified before server admission');
    }
    const inventory = await createDefaultTerminalHostAdapterInventory({
        happyHomeDir: params.happyHomeDir,
        preference,
        platform,
        arch: params.arch,
        ...(herdrContext ? { herdrSessionName: herdrContext.sessionName, herdrSocketPath: herdrContext.socketPath } : {}),
        ...(promptSubmitVerification ? { promptSubmitVerification } : {}),
    });

    return resolveTerminalHost({
        preference: selection,
        platform: {
            os: platform,
            arch: params.arch ?? process.arch,
        },
        adapters: inventory.adapters,
        tmuxAvailable: inventory.tmuxAvailable,
        zellijAvailable: inventory.zellijAvailable,
        zellijUnavailableMessage: inventory.zellijUnavailableMessage,
    });
}

function buildProviderCliProcessEnv(input: AgentTerminalHostLaunchInput): NodeJS.ProcessEnv {
    return buildScopedProcessEnv({
        baseEnv: sessionProcessEnvironment(),
        explicitEnv: input.env,
        unsetEnvKeys: input.unsetEnvKeys,
    });
}

export function createDefaultPluginTerminalHostService(
    params: CreateDefaultPluginTerminalHostServiceParams,
): AgentTerminalHostService {
    return createDefaultTerminalHostOwner(params).service;
}

/** Consumed only by the host's admitted provider-attach runtime, never by plugins. */
export function createDefaultPreparedTerminalHostOwner(
    params: Omit<CreateDefaultPluginTerminalHostServiceParams, 'hasCapability' | 'currentTerminalMetadata'>,
): PreparedTerminalHostOwner {
    return createDefaultTerminalHostOwner({ ...params, hasCapability: () => false }).prepared;
}

function createDefaultTerminalHostOwner(params: CreateDefaultPluginTerminalHostServiceParams) {
    const sessionTarget = resolveSessionProcessPtyTarget();
    const targetAdapter = sessionTarget ? createPtyTerminalHostAdapter({ sessionTarget }) : null;
    return createPluginTerminalHostOwner({
        ...(params.executionRunId ? { executionRunId: params.executionRunId } : {}),
        hasCapability: params.hasCapability,
        resolveTerminalHost: (preference) => targetAdapter
            ? resolveTerminalHost({
                preference, managedTarget: true, adapters: { pty: targetAdapter },
                platform: { os: params.platform ?? process.platform, arch: params.arch ?? process.arch },
                tmuxAvailable: false, zellijAvailable: false,
            })
            : resolveDefaultTerminalHost(params, preference),
        resolveAgentCliLaunch: (launch) => requireAgentCliLaunchSpec(launch.agentId as CatalogAgentLookupId, {
            processEnv: buildProviderCliProcessEnv(launch),
        }),
        resolveCurrentHost: async () => {
            if (sessionTarget || params.executionRunId) return null;
            const metadata = params.currentTerminalMetadata;
            const handle = metadata?.terminal
                ? buildActiveTerminalHostHandleFromMetadata(metadata.terminal)
                : null;
            if (!handle) return null;
            const sessionId = params.readSessionId?.()?.trim() ?? '';
            const attachmentInfo = sessionId
                ? await readTerminalHostAttachmentInfo({ happyHomeDir: params.happyHomeDir, sessionId })
                : null;
            return {
                handle,
                lifecycle: resolveExistingTerminalHostLifecycle(metadata, attachmentInfo) ?? 'owned',
            };
        },
        resolveExistingHostForAdoption: async () => {
            if (sessionTarget || params.executionRunId) return null;
            // A foreground launch in a user's current terminal takes the existing
            // borrowing path, never historical owned-host adoption.
            if (params.currentTerminalMetadata?.terminal
                && buildActiveTerminalHostHandleFromMetadata(params.currentTerminalMetadata.terminal)) return null;
            const sessionId = params.readSessionId?.()?.trim() ?? '';
            if (!sessionId) return null;
            const attachmentState = await readTerminalHostAttachmentState({ happyHomeDir: params.happyHomeDir, sessionId });
            if (attachmentState.status === 'absent') return null;
            const reject = (): never => {
                throw new PluginTerminalHostError('PLUGIN_TERMINAL_HOST_UNAVAILABLE',
                    'Retained terminal-host recovery could not confirm current owned host and runner custody');
            };
            if (attachmentState.status !== 'present') return reject();
            const attachment = attachmentState.info;
            if (attachment.version === 3) return null;
            if (attachment.version !== 2) return reject();
            const terminal = params.readSessionMetadata?.()?.terminal;
            if (!terminal || terminal.controlServiceabilityV1?.attachmentId !== attachment.attachmentId
                || !terminalMetadataMatchesHostHandle(terminal, attachment.handle)) return reject();
            const ownership = await readSessionRunnerLockStatus({ happyHomeDir: params.happyHomeDir, sessionId });
            if (!ownership.ok || ownership.lock.pid !== process.pid) return reject();
            const resolution = await resolveDefaultTerminalHost(params, attachment.handle);
            if (resolution.status !== 'resolved') return reject();
            await resolution.adapter.validateExistingHostAdmission?.(attachment.handle);
            const probe = await probeTerminalHostForRecovery({ adapter: resolution.adapter, handle: attachment.handle });
            if (probe.status !== 'alive') return reject();
            const current = await readTerminalHostAttachmentState({ happyHomeDir: params.happyHomeDir, sessionId });
            const currentTerminal = params.readSessionMetadata?.()?.terminal;
            const currentOwnership = await readSessionRunnerLockStatus({ happyHomeDir: params.happyHomeDir, sessionId });
            if (params.readSessionId?.()?.trim() !== sessionId
                || current.status !== 'present' || current.info.version !== 2
                || current.info.attachmentId !== attachment.attachmentId
                || !terminalMetadataMatchesHostHandle(terminal, current.info.handle)
                || !currentTerminal || currentTerminal.controlServiceabilityV1?.attachmentId !== attachment.attachmentId
                || !terminalMetadataMatchesHostHandle(currentTerminal, attachment.handle)
                || !currentOwnership.ok || currentOwnership.lock.pid !== ownership.lock.pid
                || currentOwnership.lock.acquiredAtMs !== ownership.lock.acquiredAtMs) return reject();
            return { handle: attachment.handle, adapter: resolution.adapter, lifecycle: 'owned' };
        },
        onHostCreated: async (handle, lifecycle) => {
            if (params.executionRunId) return;
            const sessionId = params.readSessionId?.()?.trim() ?? '';
            if (!sessionId) return;
            const attachmentInfo = await writeTerminalHostAttachmentInfo({
                happyHomeDir: params.happyHomeDir,
                sessionId,
                handle,
                lifecycle,
            });
            return attachmentInfo.handle;
        },
        disposeHost: async ({ handle, adapter, intent, lifecycle }) => {
            if (params.executionRunId) {
                // Invocation hosts have no retained Session attachment to recover.
                await adapter.dispose(handle);
                return;
            }
            const sessionId = params.readSessionId?.()?.trim() ?? '';
            const attachmentId = handle.attachmentId;
            const mustDestroyExactHost = intent.kind === 'destroy_owned_host';
            if (!sessionId || !attachmentId) {
                if (mustDestroyExactHost) {
                    throw new Error('Exact terminal-host disposal requires persisted session and attachment identity');
                }
                return;
            }
            const attachmentInfo = await readTerminalHostAttachmentInfo({
                happyHomeDir: params.happyHomeDir,
                sessionId,
            });
            if (!attachmentInfo || attachmentInfo.version === 1 || attachmentInfo.attachmentId !== attachmentId) {
                if (mustDestroyExactHost) {
                    throw new Error('Exact terminal-host disposal could not confirm the current attachment identity');
                }
                return;
            }
            const disposition = await executeTerminalHostDisposition({
                happyHomeDir: params.happyHomeDir,
                sessionId,
                expectedAttachmentId: attachmentId,
                intent: lifecycle === 'borrowed'
                    ? { kind: 'release_borrowed_host', reason: intent.kind === 'destroy_owned_host' ? 'explicit_user_stop' : 'wrapper_exit' }
                    : resolveRuntimeTerminalHostDispositionIntent(intent),
                adapter,
            });
            const expectedStatus = lifecycle === 'borrowed' ? 'retired' : 'destroyed';
            if ((mustDestroyExactHost || lifecycle === 'borrowed') && disposition.status !== expectedStatus) {
                const failure = disposition.status === 'parked' ? disposition.reason : disposition.status;
                throw Object.assign(new Error(`Exact terminal-host disposal did not complete: ${failure}`), { failureCause: disposition.failureCause });
            }
        },
    });
}
