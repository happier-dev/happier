import { ProjectDefinitionDetectionV1Schema } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';
import {
    PluginProjectNativeCommandResultV1Schema,
    PluginProjectNativeToolchainResultV1Schema,
    type PluginProjectNativeAdapterContributionV1,
    type ProjectNativeAdapterRoleV1,
} from '@happier-dev/protocol/plugins/contributions/projectNativeAdapters';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { PluginProjectNativeAdapterRuntimeV1, PluginProjectNativeInspectionV1, PluginProjectNativeCommandRequestV1, PluginProjectNativeToolchainRequestV1, PluginProjectNativeCommandResultV1, PluginProjectNativeToolchainResultV1, PluginProjectNativeFailureV1 } from '@happier-dev/plugin-sdk';
import type { PluginCancellationOptions, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ManagedServiceNativeInstanceV1, ManagedServiceNativeLifecycleV1, ManagedServiceNativeLogReadV1,
    ManagedServiceNativeLogWatchV1, ManagedServiceNativeLogResultV1 } from '@happier-dev/plugin-sdk/managed-services';
import type { Disposable } from '@happier-dev/plugin-sdk';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { ActivatedPluginRuntimeRegistry } from '../manager';
import type { ResolvedActivationTarget } from '../../../projection/registry/types';
import { authorizePluginExecLaunchForHost, readPluginExecProcessCustodyForHost, type HostAuthorizedPluginExecLaunch,
    type PluginExecProcessCustodyForHost } from '../../invocation/services/exec';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { isProjectNativeProcessUncertain } from '../../exec/errors';
import { captureNativeComposeDefinition, type NativeComposeDefinitionCapture } from '@/daemon/local/services/launch/nativeComposeImport';
import { bindDockerServiceCommandForHost } from '@/daemon/local/services/launch/serviceCommand';
import type { ListenerInventory } from '@happier-dev/plugins-machine-services/manifest';

export { isProjectNativeProcessUncertain };

export type ProjectNativeAdapterLeaseV1 = Readonly<{
    declaration: PluginProjectNativeAdapterContributionV1;
    pluginVersion: string;
    occurrenceId: string;
    runtime: Pick<PluginProjectNativeAdapterRuntimeV1, 'detect'>;
    /** Captured once by managed service admission; only its exact resource may settle after retirement. */
    captureNativeServiceLifecycle(instance: ManagedServiceNativeInstanceV1 | null, input: ProjectNativeServiceLifecycleInputV1): ProjectNativeServiceLifecycleCaptureV1;
    /** Retained by host final-launch custody, never supplied by a plugin Action. */
    acquireProduction(input: ProjectNativeAdapterProductionInputV1): ProjectNativeAdapterProductionResultV1;
    isCurrent(): boolean;
}>;
export type ProjectNativeAdapterProductionInputV1 = Readonly<{
    root: string;
    machine?: never;
    environment?: Readonly<Record<string, string>>;
    signal?: AbortSignal;
    /** Host-issued only after person/requester/root admission; never an SDK operand. */
    executionKind?: 'person_break_glass';
    requesterIdentity?: import('@/daemon/agentIsolation/agentIsolationLaunchPolicy').HostRequesterExecutionIdentity;
    /** Reuses the containing operation's admission at the actual helper effect. */
    assertLaunchCurrent?: (signal: AbortSignal) => Promise<void>;
}>;
export type ProjectNativeServiceLifecycleInputV1 = ProjectNativeAdapterProductionInputV1 | Readonly<{
    /** Exact host-admitted Machine, without a Project or Workspace root. */
    machine: Readonly<{ serverId: string; machineId: string }>;
    listenerInventory?: ListenerInventory;
    root?: never;
    environment?: Readonly<Record<string, string>>;
    signal?: AbortSignal;
    executionKind?: never;
    requesterIdentity?: never;
    assertLaunchCurrent?: (signal: AbortSignal) => Promise<void>;
}>;
export type ProjectNativeAdapterProductionV1 = Readonly<{
    /** Selected installed plugin provenance, not an installed native-tool version. */
    pluginVersion: string;
    exec: PluginInvocationContext['services']['exec'];
    /** Host-private capture; plugins receive this only as an admitted callback argument. */
    invocationContext: PluginInvocationContext;
    resolveCommand(request: PluginProjectNativeCommandRequestV1, options?: PluginCancellationOptions): Promise<PluginProjectNativeCommandResultV1>;
    prepareToolchain(request: PluginProjectNativeToolchainRequestV1, options?: PluginCancellationOptions): Promise<PluginProjectNativeToolchainResultV1>;
    isCurrent(): boolean;
    /** Operates only on resources already captured by this selected invocation. */
    requestStop(): Promise<void>;
    waitForSettlement(): Promise<void>;
    onOutcomeUncertain(listener: (error: unknown) => void): () => void;
    /** Call only after no-launch or actual process settlement; uncertainty retains it. */
    release(): Promise<void>;
}>;
export type ProjectNativeAdapterProductionResultV1 = Readonly<{
    kind: 'ready'; production: ProjectNativeAdapterProductionV1;
}> | PluginProjectNativeFailureV1;
export type ProjectNativeServiceLifecycleCaptureV1 = Readonly<{ kind: 'ready'; lifecycle: ManagedServiceNativeLifecycleV1;
    observe?: import('../../invocation/services/managedProcessSupervisor').ProjectBuiltinNativeLifecycle['observe'];
    /** Explicit adoption, bound to this exact retained watch and invocation. */
    captureComposeDefinition?(profiles: readonly string[], options?: PluginCancellationOptions): Promise<NativeComposeDefinitionCapture>;
    /** The plugin's exec/shell launch for this exact retained resource, authorized by its own invocation Exec. */
    launchServiceExec?(request: Parameters<NonNullable<ManagedServiceNativeLifecycleV1['serviceExec']>>[1],
        options?: PluginCancellationOptions & Readonly<{ operationId?: string }>): Promise<HostAuthorizedPluginExecLaunch>;
    release(): Promise<void> }> | Readonly<{
    kind: 'refused';
    code: 'native_adapter_retired' | 'native_adapter_unsupported' | 'native_adapter_reference_mismatch';
}>;
export type ProjectNativeAdapterInvocationContextFactoryV1 = (input: ProjectNativeServiceLifecycleInputV1 & Readonly<{
    occurrenceId: string;
    isCurrent(): boolean;
}>) => Readonly<{ context: PluginInvocationContext; complete(): void }>;
export type ProjectNativeAdapterResolutionV1 = Readonly<{ kind: 'ready'; lease: ProjectNativeAdapterLeaseV1 }> | Readonly<{
    kind: 'refused';
    code: 'native_adapter_unavailable' | 'native_adapter_unsupported' | 'native_adapter_retired' | 'native_adapter_activation_failed';
}>;

export class ProjectNativeAdapterInvocationError extends Error {
    constructor(readonly code: PluginProjectNativeFailureV1['code']) {
        super(code);
    }
}

export function preserveUnconfirmedNativeProcess(error: unknown): void {
    if (isProjectNativeProcessUncertain(error)) {
        // Invocation retirement/cancellation cannot settle an owned native process.
        // Its environment producer translates this process-owner fact safely.
        throw error;
    }
}

/** Uses the admitted catalog and existing lifecycle; saved refs never become occurrence ids. */
export async function resolveProjectNativeAdapter(params: Readonly<{
    reference: PluginContributionIdentityV1;
    role: ProjectNativeAdapterRoleV1;
    targets: readonly ResolvedActivationTarget[];
    registry: Pick<ActivatedPluginRuntimeRegistry, 'activateContributionsOnDemand' | 'targetRegistrations' | 'readPluginOccurrenceId' | 'isPluginOccurrenceCurrent'>
        & Partial<Pick<ActivatedPluginRuntimeRegistry, 'failedActivationPluginIds'>>;
    isAdmitted?: () => boolean;
    createInvocationContext?: ProjectNativeAdapterInvocationContextFactoryV1;
}>): Promise<ProjectNativeAdapterResolutionV1> {
    const { reference, registry } = params;
    const target = params.targets.find(candidate => candidate.pluginId === reference.pluginId);
    const declaration = target?.manifest.contributes.projectNativeAdapters.find(candidate => candidate.id === reference.localId);
    if (!declaration) return { kind: 'refused', code: 'native_adapter_unavailable' };
    if (!declaration.roles.includes(params.role)) return { kind: 'refused', code: 'native_adapter_unsupported' };
    const activationFailed = () => registry.failedActivationPluginIds?.has(reference.pluginId) === true;
    if (activationFailed()) return { kind: 'refused', code: 'native_adapter_activation_failed' };
    if (params.isAdmitted && !params.isAdmitted()) return { kind: 'refused', code: 'native_adapter_retired' };
    const initialOccurrenceId = registry.readPluginOccurrenceId(reference.pluginId);
    if (initialOccurrenceId !== null && !registry.isPluginOccurrenceCurrent(reference.pluginId, initialOccurrenceId)) {
        return { kind: 'refused', code: 'native_adapter_retired' };
    }
    let machineServices: typeof import('@happier-dev/plugins-machine-services/manifest') | undefined;
    try {
        await registry.activateContributionsOnDemand([{ ...reference, family: 'projectNativeAdapters' }]);
        if (reference.pluginId === HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 && target?.source.kind === 'bundled') {
            machineServices = await import('@happier-dev/plugins-machine-services/manifest');
        }
    } catch {
        if (activationFailed()) return { kind: 'refused', code: 'native_adapter_activation_failed' };
        const retired = (params.isAdmitted && !params.isAdmitted())
            || (initialOccurrenceId !== null && !registry.isPluginOccurrenceCurrent(reference.pluginId, initialOccurrenceId));
        return { kind: 'refused', code: retired ? 'native_adapter_retired' : 'native_adapter_activation_failed' };
    }
    if (activationFailed()) return { kind: 'refused', code: 'native_adapter_activation_failed' };
    const occurrenceId = initialOccurrenceId ?? registry.readPluginOccurrenceId(reference.pluginId);
    if (occurrenceId === null) {
        return { kind: 'refused', code: params.isAdmitted && !params.isAdmitted() ? 'native_adapter_retired' : 'native_adapter_activation_failed' };
    }
    const isCurrent = () => registry.isPluginOccurrenceCurrent(reference.pluginId, occurrenceId)
        && (params.isAdmitted?.() ?? true);
    if (!isCurrent()) return { kind: 'refused', code: 'native_adapter_retired' };
    const registration = registry.targetRegistrations.find(entry => entry.pluginId === reference.pluginId
        && entry.occurrenceId === occurrenceId && entry.registration.family === 'projectNativeAdapters'
        && entry.registration.localId === reference.localId);
    if (!registration || registration.registration.family !== 'projectNativeAdapters') return { kind: 'refused', code: 'native_adapter_activation_failed' };
    const current = () => isCurrent() && registry.targetRegistrations.includes(registration);
    const registered = registration.registration.value;
    const matches = (identity: PluginContributionIdentityV1) => identity.pluginId === reference.pluginId && identity.localId === reference.localId;
    const matchesContext = (context: PluginInvocationContext) => context.plugin.id === reference.pluginId
        && context.contribution.id === reference.localId
        && context.contribution.qualifiedId === `${reference.pluginId}/projectNativeAdapters/${reference.localId}`;
    const runtime: PluginProjectNativeAdapterRuntimeV1 = Object.freeze({
        ...(registered.detect ? { async detect(request: PluginProjectNativeInspectionV1, options?: PluginCancellationOptions) {
            if (!current()) throw new ProjectNativeAdapterInvocationError('native_adapter_retired');
            if (options?.signal?.aborted) throw new ProjectNativeAdapterInvocationError('native_adapter_cancelled');
            if (!matches(request.adapter)) throw new ProjectNativeAdapterInvocationError('native_adapter_reference_mismatch');
            let result: unknown;
            try { result = await registered.detect!(request, options); }
            finally { if (!current()) throw new ProjectNativeAdapterInvocationError('native_adapter_retired'); }
            if (options?.signal?.aborted) throw new ProjectNativeAdapterInvocationError('native_adapter_cancelled');
            const admitted = ProjectDefinitionDetectionV1Schema.safeParse(result);
            if (!admitted.success) throw new ProjectNativeAdapterInvocationError('native_adapter_result_invalid');
            const parsed = admitted.data;
            const references = [...parsed.entries.map(entry => entry.source), ...parsed.toolchains];
            if (references.some(ref => ('adapter' in ref) && !matches(ref.adapter))) throw new ProjectNativeAdapterInvocationError('native_adapter_reference_mismatch');
            return parsed;
        } } : {}),
        ...(registered.resolveCommand ? { async resolveCommand(request: PluginProjectNativeCommandRequestV1, context: PluginInvocationContext, options?: PluginCancellationOptions) {
            if (!current()) return { kind: 'unavailable' as const, code: 'native_adapter_retired' };
            if (context.signal.aborted || options?.signal?.aborted) return { kind: 'cancelled' as const, code: 'native_adapter_cancelled' };
            if (!matchesContext(context) || !matches(request.adapter) || !matches(request.source.adapter)) return { kind: 'failed' as const, code: 'native_adapter_reference_mismatch' };
            let result: unknown;
            try { result = await registered.resolveCommand!(request, context, options); }
            catch (error) {
                preserveUnconfirmedNativeProcess(error);
                if (!current()) return { kind: 'unavailable' as const, code: 'native_adapter_retired' };
                return context.signal.aborted || options?.signal?.aborted
                    ? { kind: 'cancelled' as const, code: 'native_adapter_cancelled' }
                    : { kind: 'failed' as const, code: 'native_adapter_failed' };
            }
            if (!current()) return { kind: 'unavailable' as const, code: 'native_adapter_retired' };
            if (context.signal.aborted || options?.signal?.aborted) return { kind: 'cancelled' as const, code: 'native_adapter_cancelled' };
            const admitted = PluginProjectNativeCommandResultV1Schema.safeParse(result);
            if (!admitted.success) return { kind: 'failed' as const, code: 'native_adapter_result_invalid' };
            if (admitted.data.kind === 'resolved' && admitted.data.nativeInstance) {
                if (!matches(admitted.data.nativeInstance.adapter)) return { kind: 'failed' as const, code: 'native_adapter_reference_mismatch' };
                if (!declaration.roles.includes('nativeServiceLifecycle') || !registered.nativeServiceLifecycle) return { kind: 'unsupported' as const, code: 'native_adapter_unsupported' };
            }
            return admitted.data;
        } } : {}),
        ...(registered.prepareToolchain ? { async prepareToolchain(request: PluginProjectNativeToolchainRequestV1, context: PluginInvocationContext, options?: PluginCancellationOptions) {
            if (!current()) return { kind: 'unavailable' as const, code: 'native_adapter_retired' };
            if (context.signal.aborted || options?.signal?.aborted) return { kind: 'cancelled' as const, code: 'native_adapter_cancelled' };
            if (!matchesContext(context) || !matches(request.adapter) || !matches(request.selection.adapter)) return { kind: 'failed' as const, code: 'native_adapter_reference_mismatch' };
            let result: unknown;
            try { result = await registered.prepareToolchain!(request, context, options); }
            catch (error) {
                preserveUnconfirmedNativeProcess(error);
                if (!current()) return { kind: 'unavailable' as const, code: 'native_adapter_retired' };
                return context.signal.aborted || options?.signal?.aborted
                    ? { kind: 'cancelled' as const, code: 'native_adapter_cancelled' }
                    : { kind: 'failed' as const, code: 'native_adapter_failed' };
            }
            if (!current()) return { kind: 'unavailable' as const, code: 'native_adapter_retired' };
            if (context.signal.aborted || options?.signal?.aborted) return { kind: 'cancelled' as const, code: 'native_adapter_cancelled' };
            const admitted = PluginProjectNativeToolchainResultV1Schema.safeParse(result);
            return admitted.success ? admitted.data : { kind: 'failed' as const, code: 'native_adapter_result_invalid' };
        } } : {}),
    });
    const acquireInvocation = (input: ProjectNativeServiceLifecycleInputV1): ProjectNativeAdapterProductionResultV1 => {
        const root = input.root;
        if (!current()) return { kind: 'unavailable', code: 'native_adapter_retired' };
        if (input.signal?.aborted) return { kind: 'cancelled', code: 'native_adapter_cancelled' };
        if (!params.createInvocationContext) return { kind: 'unavailable', code: 'native_adapter_invocation_unavailable' };
        let invocation: ReturnType<ProjectNativeAdapterInvocationContextFactoryV1>;
        try {
            invocation = params.createInvocationContext({ ...input, occurrenceId: occurrenceId!, isCurrent: current });
        } catch {
            return !current() ? { kind: 'unavailable', code: 'native_adapter_retired' }
                : input.signal?.aborted ? { kind: 'cancelled', code: 'native_adapter_cancelled' }
                : { kind: 'unavailable', code: 'native_adapter_invocation_unavailable' };
        }
        if (!matchesContext(invocation.context) || invocation.context.plugin.version !== target!.manifest.version) {
            invocation.complete();
            return { kind: 'failed', code: 'native_adapter_reference_mismatch' };
        }
        if (!current() || invocation.context.signal.aborted) {
            invocation.complete();
            return !current() ? { kind: 'unavailable', code: 'native_adapter_retired' }
                : { kind: 'cancelled', code: 'native_adapter_cancelled' };
        }
        let custody: PluginExecProcessCustodyForHost;
        try { custody = readPluginExecProcessCustodyForHost(invocation.context.services.exec); }
        catch { invocation.complete(); return { kind: 'unavailable', code: 'native_adapter_invocation_unavailable' }; }
        let released = false;
        let stopRequested = false;
        let releasePromise: Promise<void> | undefined;
        const invoke = async <Request extends PluginProjectNativeInspectionV1, Result extends PluginProjectNativeCommandResultV1 | PluginProjectNativeToolchainResultV1>(
            request: Request,
            handler: ((request: Request, context: PluginInvocationContext, options?: PluginCancellationOptions) => Promise<Result>) | undefined,
            options?: PluginCancellationOptions,
        ): Promise<Result | PluginProjectNativeFailureV1> => {
            if (released || !current()) return { kind: 'unavailable', code: 'native_adapter_retired' };
            if (stopRequested || invocation.context.signal.aborted || options?.signal?.aborted) return { kind: 'cancelled', code: 'native_adapter_cancelled' };
            if (request.root !== root) return { kind: 'failed', code: 'native_adapter_reference_mismatch' };
            if (!handler) return { kind: 'unsupported', code: 'native_adapter_unsupported' };
            // The validated callback's native process uncertainty propagates;
            // only the host process owner can decide when to release this capture.
            try { return await handler(request, invocation.context, options); }
            catch (error) {
                if (!isProjectNativeProcessUncertain(error)) throw error;
                // Keep the original preparation pending and observable. Public
                // Stop retries the same Exec resources; root exit is not proof.
                await custody.waitForSettlement();
                return stopRequested || invocation.context.signal.aborted || options?.signal?.aborted
                    ? { kind: 'cancelled', code: 'native_adapter_cancelled' }
                    : { kind: 'failed', code: 'native_adapter_failed' };
            }
        };
        return { kind: 'ready', production: Object.freeze({
            pluginVersion: target!.manifest.version,
            exec: invocation.context.services.exec,
            invocationContext: invocation.context,
            resolveCommand: (request: PluginProjectNativeCommandRequestV1, options?: PluginCancellationOptions) => invoke(request, runtime.resolveCommand, options),
            prepareToolchain: (request: PluginProjectNativeToolchainRequestV1, options?: PluginCancellationOptions) => invoke(request, runtime.prepareToolchain, options),
            isCurrent: () => !released && !stopRequested && !invocation.context.signal.aborted && current(),
            requestStop() { stopRequested = true; return custody.requestStop(); },
            waitForSettlement: custody.waitForSettlement,
            onOutcomeUncertain: custody.onOutcomeUncertain,
            release() {
                if (releasePromise) return releasePromise;
                released = true;
                if (!custody.hasUnsettledProcesses()) {
                    invocation.complete();
                    releasePromise = Promise.resolve();
                } else {
                    releasePromise = (async () => {
                        await custody.requestStop();
                        await custody.waitForSettlement();
                        invocation.complete();
                    })();
                    const attempt = releasePromise;
                    void attempt.catch(() => { if (releasePromise === attempt) releasePromise = undefined; });
                }
                return releasePromise;
            },
        }) };
    };
    const acquireProduction = (input: ProjectNativeAdapterProductionInputV1) => acquireInvocation(input);
    const passiveRuntime = Object.freeze({ ...(runtime.detect ? { detect: runtime.detect } : {}) });
    return { kind: 'ready', lease: Object.freeze({ declaration, pluginVersion: target!.manifest.version, occurrenceId: occurrenceId!, runtime: passiveRuntime, isCurrent: current, acquireProduction,
        captureNativeServiceLifecycle(instance: ManagedServiceNativeInstanceV1 | null, input: ProjectNativeServiceLifecycleInputV1): ProjectNativeServiceLifecycleCaptureV1 {
            if (!current()) return { kind: 'refused', code: 'native_adapter_retired' };
            if (instance ? !matches(instance.adapter) : !input.machine) return { kind: 'refused', code: 'native_adapter_reference_mismatch' };
            const availableLifecycle = registered.nativeServiceLifecycle;
            if (!availableLifecycle) return { kind: 'refused', code: 'native_adapter_unsupported' };
            const lifecycle = availableLifecycle;
            const retained = instance ? Object.freeze({ adapter: Object.freeze({ ...instance.adapter }), nativeResourceId: instance.nativeResourceId }) : null;
            const admittedInput: ProjectNativeServiceLifecycleInputV1 = input.machine
                ? { ...input, machine: Object.freeze({ ...input.machine }) } : input;
            const machine = admittedInput.machine;
            const listenerServices = machineServices?.isListenerAdapter(reference) ? machineServices : undefined;
            const listenerInventory = machineServices && admittedInput.machine ? admittedInput.listenerInventory : undefined;
            const matchesInstance = (candidate: ManagedServiceNativeInstanceV1) => retained !== null && matches(candidate.adapter) && candidate.nativeResourceId === retained.nativeResourceId;
            let production: ProjectNativeAdapterProductionV1 | undefined;
            let released = false;
            const assertAvailable = (options?: PluginCancellationOptions) => {
                if (released || !current()) throw new ProjectNativeAdapterInvocationError('native_adapter_retired');
                if (input.signal?.aborted || options?.signal?.aborted) throw new ProjectNativeAdapterInvocationError('native_adapter_cancelled');
            };
            const context = () => {
                if (!production) {
                    // The lifecycle role alone can acquire its own admitted services.
                    // Recovery never runs resolveCommand or the native starter again.
                    const acquired = acquireInvocation(admittedInput);
                    if (acquired.kind !== 'ready') throw new PluginError({ code: acquired.code, details: { kind: acquired.kind } });
                    production = acquired.production;
                }
                if (!listenerInventory) return production.invocationContext;
                return listenerServices ? { ...production.invocationContext, listenerInventory }
                    : { ...production.invocationContext, correlateListeners: true };
            };
            const exactInstance = (candidate: ManagedServiceNativeInstanceV1) => {
                if (!matchesInstance(candidate)) throw new ProjectNativeAdapterInvocationError('native_adapter_reference_mismatch');
                return retained!;
            };
            const captureControl = (control: NonNullable<ManagedServiceNativeLifecycleV1['start']>) =>
                async (candidate: ManagedServiceNativeInstanceV1, options?: PluginCancellationOptions) => {
                    assertAvailable(options);
                    const selected = exactInstance(candidate);
                    const result = await control.call(lifecycle, selected, options, context());
                    return result;
                };
            function capturedLogs(candidate: ManagedServiceNativeInstanceV1, request: ManagedServiceNativeLogReadV1): Promise<ManagedServiceNativeLogResultV1>;
            function capturedLogs(candidate: ManagedServiceNativeInstanceV1, request: ManagedServiceNativeLogWatchV1): Promise<Disposable>;
            async function capturedLogs(candidate: ManagedServiceNativeInstanceV1,
                request: ManagedServiceNativeLogReadV1 | ManagedServiceNativeLogWatchV1): Promise<ManagedServiceNativeLogResultV1 | Disposable> {
                assertAvailable(request);
                const selected = exactInstance(candidate);
                if (request.kind === 'read') {
                    const result = await lifecycle.logs!(selected, request, context());
                    assertAvailable(request);
                    return result;
                }
                const subscription = await lifecycle.logs!(selected, { ...request, emit(result) {
                    if (!released && current() && !input.signal?.aborted && !request.signal?.aborted) request.emit(result);
                } }, context());
                try { assertAvailable(request); }
                catch (error) { await subscription.dispose(); throw error; }
                return subscription;
            }
            return { kind: 'ready', release: async () => { released = true; await production?.release(); },
                ...(retained && listenerServices ? { async observe(emit, options) {
                    assertAvailable(options);
                    return listenerServices.observeListener(retained, emit, listenerInventory, options?.signal);
                } } : {}),
                ...(lifecycle.composeSource && retained ? { async captureComposeDefinition(profiles: readonly string[], options?: PluginCancellationOptions) {
                    assertAvailable(options);
                    const invocation = context();
                    const captured = await lifecycle.composeSource!(retained, options, invocation);
                    if (captured.kind !== 'ready') throw new PluginError({ code: captured.code });
                    const result = await captureNativeComposeDefinition({ exec: invocation.services.exec, source: captured.source, profiles,
                        options: { signal: options?.signal ? AbortSignal.any([invocation.signal, options.signal]) : invocation.signal } });
                    assertAvailable(options);
                    return result;
                } } : {}),
                ...(lifecycle.serviceExec && retained ? { async launchServiceExec(request: Parameters<NonNullable<ManagedServiceNativeLifecycleV1['serviceExec']>>[1],
                    options?: PluginCancellationOptions & Readonly<{ operationId?: string }>) {
                    assertAvailable(options);
                    const invocation = context();
                    const result = await lifecycle.serviceExec!(retained, request, options, invocation);
                    assertAvailable(options);
                    if (result.kind !== 'ready') throw new PluginError({ code: result.code, details: { kind: result.kind } });
                    // Machine watches have no Workspace root. Pin the native
                    // client's inherited host cwd before authorization so PTY
                    // consumers receive the same complete launch as commands.
                    const launch = machine && !result.launch.cwd
                        ? { ...result.launch, cwd: process.cwd() } : result.launch;
                    const authorized = await authorizePluginExecLaunchForHost(invocation.services.exec, launch,
                        { agentIsolation: null, ...(options?.signal ? { signal: options.signal } : {}) });
                    // A watched resource Happier never deployed receives no service
                    // secrets; keep the ordinary output pipeline and lease lifetime.
                    const redaction = authorized.secretRedactionLease ?? createProviderRedactionLease({ values: [] });
                    const retainedLaunch = authorized.secretRedactionLease ? authorized : {
                        ...authorized, secretRedactionLease: redaction, async release() {
                            try { await authorized.release(); } finally { redaction.close(); }
                        },
                    };
                    if (reference.localId === machineServices?.composeAdapterLocalId && request.kind === 'command' && options?.operationId) {
                        // Only the bundled Compose adapter lends this exact Docker exec member.
                        const [verb, container] = result.launch.args ?? [];
                        if (verb === 'exec' && container) return bindDockerServiceCommandForHost(retainedLaunch, {
                            operationId: options.operationId, prefix: [], container, argv: request.argv,
                        });
                    }
                    return retainedLaunch;
                } } : {}), lifecycle: Object.freeze({
                ...(lifecycle.discover ? { async discover(candidate: Readonly<{ serverId: string; machineId: string }>, options?: PluginCancellationOptions) {
                    assertAvailable(options);
                    if (!machine || machine.serverId !== candidate.serverId || machine.machineId !== candidate.machineId) {
                        throw new ProjectNativeAdapterInvocationError('native_adapter_reference_mismatch');
                    }
                    const result = await lifecycle.discover!(machine, options, context());
                    assertAvailable(options);
                    if ((result.kind === 'ready' || result.kind === 'partial') && result.candidates.some(candidate => !matches(candidate.instance.adapter))) {
                        throw new ProjectNativeAdapterInvocationError('native_adapter_reference_mismatch');
                    }
                    return result;
                } } : {}),
                ...(lifecycle.controls ? { controls: (candidate: ManagedServiceNativeInstanceV1) => lifecycle.controls!(exactInstance(candidate)) } : {}),
                ...(lifecycle.start ? { start: captureControl(lifecycle.start) } : {}),
                ...(lifecycle.restart ? { restart: captureControl(lifecycle.restart) } : {}),
                ...(lifecycle.accounting ? { async accounting(candidates: readonly ManagedServiceNativeInstanceV1[], options?: PluginCancellationOptions) {
                    assertAvailable(options);
                    if (candidates.some(candidate => retained ? !matchesInstance(candidate) : !matches(candidate.adapter))) {
                        throw new ProjectNativeAdapterInvocationError('native_adapter_reference_mismatch');
                    }
                    const selected = candidates.map(candidate => retained ?? Object.freeze({ ...candidate, adapter: Object.freeze({ ...candidate.adapter }) }));
                    const selectedIds = new Set(selected.map(candidate => candidate.nativeResourceId));
                    const result = await lifecycle.accounting!(selected, options, context());
                    assertAvailable(options);
                    if (result.kind === 'sample' && result.samples.some(sample => !matches(sample.instance.adapter) || !selectedIds.has(sample.instance.nativeResourceId))) {
                        throw new ProjectNativeAdapterInvocationError('native_adapter_reference_mismatch');
                    }
                    return result;
                } } : {}),
                ...(lifecycle.logs ? { logs: capturedLogs } : {}),
                async inspect(candidate: ManagedServiceNativeInstanceV1, options?: PluginCancellationOptions) {
                    assertAvailable(options);
                    const result = await lifecycle.inspect(exactInstance(candidate), options, context());
                    assertAvailable(options);
                    return result;
                },
                async stop(candidate: ManagedServiceNativeInstanceV1, options?: PluginCancellationOptions) {
                    if (released) throw new ProjectNativeAdapterInvocationError('native_adapter_retired');
                    const selected = exactInstance(candidate);
                    // The incumbent service supervisor owns settlement, not adapter currentness.
                    return await lifecycle.stop(selected, options, context());
                },
            }) };
        },
    }) };
}
