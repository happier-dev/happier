import { randomUUID } from 'node:crypto';

import type {
    PluginActionContributionV2,
    ParsedPluginEventContributionV1,
    PluginSystemToolContributionV1,
} from '@happier-dev/protocol';
import type { RequesterWorkAttributionV1 } from '@happier-dev/protocol/machines/requesterWorkAttributionV1';
import { DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1 } from '@happier-dev/protocol/machines/roles/machineRolesV1';
import { derivePluginDaemonContributionRegistrationRights } from '@happier-dev/protocol/plugins/contributions/catalog';

import type { PluginCompatibilityDiagnostic } from '../../validation/diagnostics/types';
import type {
    ResolvedContributionRegistry,
    ResolvedActionContribution,
    ResolvedContributionProvenance,
    ResolvedContributionSource,
} from '../../projection/registry/types';

import type { ContributionRuntimeRegistration } from '../api/registrationRightsHost';
import type {
    PluginDisposable,
    PluginApiScmBackendRegistration,
    PluginApiScmHostingProviderRegistration,
} from '../api/types';
import type { PluginActivationSource, ValidatedAgentSessionRunnerFactoryFactV1 } from '../activationSources';
import { classifyPluginModuleFailure, readPluginModuleFailureCause, type PluginModuleFailureCause } from '../moduleFailure';
import {
    createPluginRuntimeOccurrenceId,
    type PluginRuntimeOccurrenceId,
} from '../runtimeSlots';
import {
    resolvePluginSourceCustody,
    type PluginSourceCustody,
} from '../sourceAuthority';
import { createPluginDisposableRegistry } from './disposables';
import { logger } from '@/ui/logger';
import { subscribeActiveAccountLifetimeChanges } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type {
    PluginDaemonModuleNamespace,
    ResolvedPluginHookHandler,
} from '../types';

import {
    appendDiagnostic,
    appendDiagnostics,
    normalizePositiveTimeoutMs,
    projectPluginFailureText,
    runWithOptionalTimeout,
    mapDaemonModuleLoadErrorToDiagnostic,
} from './utils';
import {
    type ActivationTarget,
    type PluginContributionActivationDemand,
    collectActivationTargets,
    shouldActivateTargetAtForegroundAdmission,
    shouldActivateTargetAtStartup,
    isAutomaticActivationSuppressedByMachineRoles,
    activationTargetMatchesContributionDemand,
} from './activation/targets';
import { loadDaemonPluginActivationModule, resolveActivationSource } from './activation/source';
import { activateContributionModule } from './activation/activateContributionModule';
import {
    buildActivationPolicy,
} from './activation/policy';
import {
    createTargetHookHandlerRegistry,
    type TargetInvocationServiceOwner,
} from './contributions/targetHooks';
import { createTargetScmRuntimeEntries } from './contributions/targetScm';
import {
    createTargetRequestInterceptorBindings,
    type TargetRequestInterceptorBinding,
} from './contributions/targetRequestInterceptors';
import {
    type PluginTargetActivationFact,
    projectPluginTargetActivationRegistrationFacts,
} from './activation/facts';
import { mapPluginSourceToDiagnosticSource } from '@/plugins/projection/introspection/source';
import {
    createTargetAgentRuntimeRegistry,
    type AgentRuntimeRegistrationLease,
} from './contributions/targetAgents';
import { createBackgroundServiceRunnerHost, type BackgroundServiceDemandTarget } from './contributions/backgroundServices';
import type { BackgroundServiceContext, BackgroundServiceDemandHandle } from '@happier-dev/plugin-sdk/background-services';
import { createBackgroundServiceProcessExecution } from './contributions/backgroundServiceProcessExecution';
import { projectAdmittedBackgroundServicePlugin } from './contributions/backgroundServiceProcessSource';
import type { PreparedBackgroundServiceProcessLocalServices } from './contributions/backgroundServiceProcessServices';
import {
    projectRequiredManifestEnvironmentNames,
    projectRequiredManifestWorkspaceFilesystemReadPaths,
    resolveManifestHostAccessRequests,
} from '../hostAccess/manifestRequests';
import { createPluginInvocationPresentation } from '../invocation/services/interactions';
import { createPluginInvocationLifetime } from '../invocation/lifetime';
import type { PluginInvocationServicesSeed } from '../invocation/services/types';

/**
 * Orchestration entrypoint for the plugin runtime activation/deactivation
 * lifecycle. The individual responsibilities (contribution reading,
 * permission-scope normalization, activation-target/source/policy
 * resolution, ACP auto-registration, contribution resolution) live in the
 * sibling `contributions/`, `permissions/`, and `activation/` modules; this
 * file wires them together and owns the activated-registry shape, disposal,
 * and lazy (on-demand) activation.
 */

export type PluginActivationDemandResult = Readonly<{
    pluginId: string;
    diagnostics: readonly PluginCompatibilityDiagnostic[];
}>;

type PluginActivationWork = Readonly<{
    registrationsReady: Promise<void>;
    result: Promise<PluginActivationDemandResult>;
}>;

type PluginRuntimeDisposalPhase = 'target_activation' | 'runtime_disposables' | 'registered_disposables';
type PluginRuntimeDisposalOptions = Readonly<{
    timeoutMs?: number;
    onError?: (event: Readonly<{
        pluginId: string;
        phase: PluginRuntimeDisposalPhase;
        error: unknown;
    }>) => void;
}>;

type ActivatedHandlerRegistry = Readonly<{
    hookHandlersByHookId: ReadonlyMap<string, readonly ResolvedPluginHookHandler[]>;
}>;

type ActivatedTargetRegistration = Readonly<{
    pluginId: string;
    occurrenceId: PluginRuntimeOccurrenceId;
    manifestAuthority: NonNullable<Parameters<typeof activateContributionModule>[0]['manifestAuthority']>;
    registration: ContributionRuntimeRegistration;
    agentSessionRunnerFactory?: ValidatedAgentSessionRunnerFactoryFactV1;
}>;

export type ActivatedPluginRuntimeRegistry = ActivatedHandlerRegistry & Readonly<{
    generation: number;
    readPluginOccurrenceId(pluginId: string): PluginRuntimeOccurrenceId | null;
    isPluginOccurrenceCurrent(
        pluginId: string,
        occurrenceId: PluginRuntimeOccurrenceId,
    ): boolean;
    readPluginSourceCustody(pluginId: string): PluginSourceCustody | null;
    targetRegistrations: readonly ActivatedTargetRegistration[];
    targetActivationFacts: readonly PluginTargetActivationFact[];
    agentRuntimesByAgentId: ReadonlyMap<string, AgentRuntimeRegistrationLease>;
    scmHostingProvidersById: ReadonlyMap<string, Readonly<{
        pluginId: string;
        occurrenceId: string;
        registration: PluginApiScmHostingProviderRegistration;
    }>>;
    scmBackendsById: ReadonlyMap<string, Readonly<{
        pluginId: string;
        occurrenceId: string;
        registration: PluginApiScmBackendRegistration;
    }>>;
    scmBackendRegistrations: readonly Readonly<{
        pluginId: string;
        occurrenceId: string;
        registration: PluginApiScmBackendRegistration;
    }>[];
    requestInterceptors: readonly TargetRequestInterceptorBinding[];
    systemToolDefinitionsByPluginId: ReadonlyMap<string, readonly PluginSystemToolContributionV1[]>;
    envAllowedNamesByPluginId: ReadonlyMap<string, ReadonlySet<string>>;
    filesystemReadAllowedPathsByPluginId: ReadonlyMap<string, ReadonlySet<string>>;
    runtimeCapabilitiesByPluginId: ReadonlyMap<string, ReadonlySet<string>>;
    eventDeclarationsByPluginId: ReadonlyMap<string, readonly ParsedPluginEventContributionV1[]>;
    actions: readonly ResolvedActionContribution[];
    pluginDiagnosticsByPluginId: Readonly<Record<string, readonly PluginCompatibilityDiagnostic[]>>;
    activatedPluginIds: ReadonlySet<string>;
    failedActivationPluginIds: ReadonlySet<string>;
    retryableActivationPreparationPluginIds: ReadonlySet<string>;
    activateContributionsOnDemand: (
        demands: readonly PluginContributionActivationDemand[],
    ) => Promise<readonly PluginActivationDemandResult[]>;
    activatePluginsForValidation: (
        pluginIds: readonly string[],
    ) => Promise<readonly PluginActivationDemandResult[]>;
    retainActivatedComponent(registry: ActivatedPluginRuntimeRegistry): void;
    pendingPluginActivations: ReadonlyMap<string, PluginActivationWork>;
    joinPendingPluginActivation(
        pluginId: string,
        retain: (registrationsReady: () => void) => Promise<ActivatedPluginRuntimeRegistry | undefined>,
    ): Promise<PluginActivationDemandResult>;
    /**
     * Records a host-owned terminal availability failure that arrives after
     * this plugin's activation fact was produced, such as readiness rejection.
     * The plugin leaves the activated set, its one activation fact becomes `unavailable`,
     * and the reason uses the existing activation diagnostic owner.
     */
    recordPluginActivationFailure: (pluginId: string, failure: string | PluginCompatibilityDiagnostic) => void;
    startAdoptedBackgroundServices: () => void;
    demandBackgroundService(target: Extract<BackgroundServiceDemandTarget, { pluginId: string }>): BackgroundServiceDemandHandle;
    retireBackgroundServices: (pluginIds: readonly string[]) => void;
    settleRetiredBackgroundServices: (pluginIds: readonly string[]) => Promise<void>;
    addRuntimeDisposable: (pluginId: string, disposable: PluginDisposable) => PluginDisposable;
    dispose: (params?: PluginRuntimeDisposalOptions) => Promise<void>;
}>;

async function runPluginDisposalStep(params: Readonly<{
    pluginId: string;
    phase: PluginRuntimeDisposalPhase;
    options: PluginRuntimeDisposalOptions;
    operation: () => Promise<void>;
}>): Promise<boolean> {
    const timeoutMs = normalizePositiveTimeoutMs(params.options.timeoutMs);
    try {
        await runWithOptionalTimeout(
            timeoutMs,
            params.operation,
            () => new Error(`Plugin '${params.pluginId}' ${params.phase} timed out after ${timeoutMs}ms`),
        );
        return true;
    } catch (error) {
        try {
            params.options.onError?.({
                pluginId: params.pluginId,
                phase: params.phase,
                error,
            });
        } catch (observerError) {
            logger.warn('[PLUGIN RUNTIME] Plugin cleanup diagnostic observer failed during disposal', {
                pluginId: params.pluginId,
                phase: params.phase,
                error: projectPluginFailureText(observerError),
            });
        }
        logger.warn('[PLUGIN RUNTIME] Plugin cleanup step failed during disposal', {
            pluginId: params.pluginId,
            phase: params.phase,
            error: projectPluginFailureText(error),
        });
        return false;
    }
}

function resolveLocalDevelopmentDiagnosticSourceRoot(
    target: ActivationTarget,
    source: PluginActivationSource<PluginDaemonModuleNamespace>,
): string | undefined {
    if (source.sourceAuthority?.kind === 'development') {
        return source.sourceAuthority.canonicalRoot;
    }
    if (
        source.kind !== 'file_backed'
        || source.useDevelopmentEntry !== true
        || !source.committedAuthorization
        || target.sourceSpec.kind !== 'path'
        || target.sourceSpec.devWatch !== true
    ) {
        return undefined;
    }
    return target.sourceSpec.locator;
}

function projectAdmissionFailure(pluginId: string, failure: Readonly<{
    immutableGenerationId: string;
    message: string;
    cause?: PluginModuleFailureCause;
}>): PluginCompatibilityDiagnostic {
    return {
        code: 'plugin_daemon_module_load_failed',
        message: projectPluginFailureText(new Error(
            `Committed plugin generation admission failed for '${pluginId}' (${failure.immutableGenerationId}): ${failure.message}`,
        )),
        details: { cause: failure.cause ?? classifyPluginModuleFailure(undefined, 'resolve') },
    };
}

function logTargetActivationRefusal(target: ActivationTarget, fact: PluginTargetActivationFact): void {
    // Fault data can contain credentials. Log declaration identity and the
    // activation owner's closed diagnostic codes, without exception text.
    logger.warnLocalFile('[PLUGIN RUNTIME] Activation refused', {
        pluginId: fact.pluginId,
        pluginVersion: fact.pluginVersion,
        occurrenceId: fact.occurrenceId,
        source: fact.source,
        target: target.account ? { realm: 'account', ...target.account } : { realm: 'daemon' },
        required: fact.required,
        bound: fact.bound,
        diagnostics: fact.diagnostics.map(({ code, details }) => {
            const cause = readPluginModuleFailureCause(details);
            return {
                code,
                ...(cause ? { cause: { code: cause.code, phase: cause.phase, retryable: cause.retryable } } : {}),
            };
        }),
    });
}

let registryCompositionMutationVersion = 0;
const managedRuntimeRegistries = new WeakSet<ActivatedPluginRuntimeRegistry>();
const runtimeRegistryPluginIds = new WeakMap<ActivatedPluginRuntimeRegistry, () => Iterable<string>>();

export async function activatePluginRuntimeRegistry(params: Readonly<{
    contributes: ResolvedContributionRegistry;
    generation: number;
    accountActivationTargets?: readonly ActivationTarget[];
    /** A daemon-admitted child loads registrations without starting sibling services. */
    serviceHost?: true;
    serviceHostCreateAgentInvocationServices?: import('../invocation/services/types').CreateAgentInvocationServices;
    /** The child asks the daemon to read an Agent's own server; it cannot start one itself. */
    serviceHostManagedEndpointRead?: import('@/session/external/agentExternalSessionsInvocation').AgentExternalSessionsManagedEndpointReadHost;
    happyHomeDir?: string;
    pluginIds?: readonly string[];
    initialActivation?: 'foreground';
    retainedRegistries?: readonly ActivatedPluginRuntimeRegistry[];
    occurrenceIdsByPluginId?: ReadonlyMap<string, PluginRuntimeOccurrenceId>;
    admittedPluginSourceCustodiesByPluginId?: ReadonlyMap<string, PluginSourceCustody>;
    immutableGenerationIdsByPluginId?: ReadonlyMap<string, string>;
    activationAdmissionFailuresByPluginId?: ReadonlyMap<string, Readonly<{
        immutableGenerationId: string;
        message: string;
        cause?: PluginModuleFailureCause;
    }>>;
    resolveActivationSource?: (target: ActivationTarget) => PluginActivationSource<PluginDaemonModuleNamespace> | null;
    invocationServices?: TargetInvocationServiceOwner;
    /** Authenticated Home of the daemon collector's assignment connection, when present. */
    readDeploymentTelemetryAssignmentHomeId?: () => string | undefined;
    readBackgroundServiceRequester?: () => RequesterWorkAttributionV1 | undefined;
    retryFailedPreparation?: boolean;
    nowMs?: () => number;
    isActivationCurrent?: () => boolean;
    /** Explicit candidate-validation scopes execute activate() even without eager declarations. */
    forceActivation?: boolean;
    adoptActivationComponent?: (component: Readonly<{
        pluginId: string;
        registry: ActivatedPluginRuntimeRegistry;
    }>) => void;
    /** Capture serving custody before activation, then prepare consumers before service start. */
    captureActivatedPluginConsumerPreparation?: (pluginId: string) => (() => Promise<boolean>) | undefined;
    /** Same-generation lazy activation became terminally unavailable. */
    onTerminalActivationFailure?: (pluginId: string) => void;
    /** Internal recursion guard for the canonical per-plugin component composer. */
    activationComponentMode?: boolean;
}>): Promise<ActivatedPluginRuntimeRegistry> {
    // Retained components already own activation for this exact occurrence.
    // A repeated validation/admission scope must not invoke the module again;
    // a replacement occurrence still needs its own activation.
    const retainedOccurrencePluginIds = new Set<string>();
    for (const registry of params.retainedRegistries ?? []) {
        for (const pluginId of registry.activatedPluginIds) {
            const occurrenceId = params.occurrenceIdsByPluginId?.get(pluginId);
            if (occurrenceId && registry.readPluginOccurrenceId(pluginId) === occurrenceId) {
                retainedOccurrencePluginIds.add(pluginId);
            }
        }
    }
    const shouldActivateInitially = params.initialActivation === 'foreground'
        ? shouldActivateTargetAtForegroundAdmission
        : shouldActivateTargetAtStartup;
    if (params.adoptActivationComponent && !params.activationComponentMode) {
        const startupTargets = params.accountActivationTargets ?? collectActivationTargets(params.contributes);
        const requestedPluginIds = params.pluginIds === undefined
            ? [
                ...startupTargets
                    .filter(shouldActivateInitially)
                    .map((target) => target.pluginId),
                ...(params.activationAdmissionFailuresByPluginId?.keys() ?? []),
            ]
            // A changed plugin is re-activated on reload unless its only automatic work is off.
            : params.pluginIds.filter(pluginId => !startupTargets.some(target => (
                target.pluginId === pluginId && isAutomaticActivationSuppressedByMachineRoles(target))));
        const componentRegistries: ActivatedPluginRuntimeRegistry[] = [];
        for (const pluginId of [...new Set(requestedPluginIds)].sort()) {
            if (retainedOccurrencePluginIds.has(pluginId)) continue;
            const registry = await activatePluginRuntimeRegistry({
                ...params,
                pluginIds: Object.freeze([pluginId]),
                // A retained component owns this plugin only. Carrying peer
                // occurrence ids would resurrect them after replacement/removal.
                occurrenceIdsByPluginId: params.occurrenceIdsByPluginId
                    ? new Map([...params.occurrenceIdsByPluginId].filter(([id]) => id === pluginId))
                    : undefined,
                retainedRegistries: undefined,
                adoptActivationComponent: undefined,
                activationComponentMode: true,
            });
            params.adoptActivationComponent(Object.freeze({ pluginId, registry }));
            componentRegistries.push(registry);
        }
        return await activatePluginRuntimeRegistry({
            ...params,
            pluginIds: Object.freeze([]),
            retainedRegistries: Object.freeze([
                ...(params.retainedRegistries ?? []),
                ...componentRegistries,
            ]),
            activationComponentMode: true,
        });
    }
    const diagnosticsByPluginId: Record<string, PluginCompatibilityDiagnostic[]> = {};
    const activatedPluginSourceCustodies: Array<readonly [string, PluginSourceCustody]> = [];
    const allowedPluginIds = params.pluginIds ? new Set(params.pluginIds) : null;
    const activationTargets = params.accountActivationTargets ?? collectActivationTargets(params.contributes);
    const targetRegistrations: ActivatedTargetRegistration[] = [];
    const occurrenceIdsByPluginId = new Map(params.occurrenceIdsByPluginId ?? []);
    const readOrCreateOccurrenceId = (pluginId: string): PluginRuntimeOccurrenceId => {
        const existing = occurrenceIdsByPluginId.get(pluginId);
        if (existing) return existing;
        const created = createPluginRuntimeOccurrenceId(pluginId);
        occurrenceIdsByPluginId.set(pluginId, created);
        return created;
    };
    const targetActivationFacts: PluginTargetActivationFact[] = [];
    const targetActivationDisposers: Array<Readonly<{
        pluginId: string;
        dispose(): Promise<void>;
    }>> = [];
    const retryableActivationPreparationPluginIds = new Set<string>();
    const reportedAdmissionFailurePluginIds = new Set<string>();
    let targetOccurrenceCurrent = true;
    const runtimeDisposableRegistriesByPluginId = new Map<string, ReturnType<typeof createPluginDisposableRegistry>>();
    const runtimeDisposableRetirementPromisesByPluginId = new Map<string, Promise<void>>();
    const retiredRuntimeDisposablePluginIds = new Set<string>();
    const nowMs = params.nowMs ?? Date.now;
    const isActivationCurrent = params.isActivationCurrent ?? (() => true);

    for (const target of activationTargets) {
        if (retainedOccurrencePluginIds.has(target.pluginId)) continue;
        if (allowedPluginIds && !allowedPluginIds.has(target.pluginId)) {
            continue;
        }
        if (!allowedPluginIds && !shouldActivateInitially(target)) {
            continue;
        }
        diagnosticsByPluginId[target.pluginId] = diagnosticsByPluginId[target.pluginId] ?? [];
        const targetOccurrenceId = readOrCreateOccurrenceId(target.pluginId);

        const targetFactMetadata = Object.freeze({
            pluginId: target.pluginId,
            pluginVersion: target.manifest.version,
            source: mapPluginSourceToDiagnosticSource(target.sourceSpec),
            occurrenceId: targetOccurrenceId,
            host: 'daemon' as const,
            platform: process.platform,
        });
        const requiredRegistrationFacts = projectPluginTargetActivationRegistrationFacts(
            target.registrationRights,
        );
        const publishTargetFact = (fact: PluginTargetActivationFact): void => {
            targetActivationFacts.push(Object.freeze(fact));
            if (fact.status === 'unavailable') logTargetActivationRefusal(target, fact);
        };
        const admissionFailure = params.activationAdmissionFailuresByPluginId?.get(target.pluginId);
        if (admissionFailure) {
            const diagnostic = projectAdmissionFailure(target.pluginId, admissionFailure);
            appendDiagnostic(diagnosticsByPluginId, target.pluginId, diagnostic);
            publishTargetFact({
                ...targetFactMetadata,
                occurredAtMs: nowMs(),
                status: 'unavailable',
                required: requiredRegistrationFacts,
                bound: Object.freeze([]),
                diagnostics: Object.freeze([diagnostic]),
            });
            reportedAdmissionFailurePluginIds.add(target.pluginId);
            continue;
        }
        let activationSource: PluginActivationSource<PluginDaemonModuleNamespace>;
        try {
            activationSource = resolveActivationSource(target, params.resolveActivationSource);
        } catch (error) {
            const diagnostic = mapDaemonModuleLoadErrorToDiagnostic(error);
            appendDiagnostic(diagnosticsByPluginId, target.pluginId, diagnostic);
            publishTargetFact({
                ...targetFactMetadata,
                occurredAtMs: Date.now(),
                status: 'unavailable',
                required: requiredRegistrationFacts,
                bound: Object.freeze([]),
                diagnostics: Object.freeze([diagnostic]),
            });
            continue;
        }
        if (!isActivationCurrent()) {
            continue;
        }
        const localDevelopmentSourceRoot = resolveLocalDevelopmentDiagnosticSourceRoot(
            target,
            activationSource,
        );
        let moduleNamespace: PluginDaemonModuleNamespace;
        if (activationSource.kind === 'bundled' && activationSource.prepare) {
            const prepareSource = activationSource.prepare;
            try {
                await prepareSource();
            } catch (error) {
                if (!isActivationCurrent()) {
                    continue;
                }
                const diagnostic = mapDaemonModuleLoadErrorToDiagnostic(error);
                appendDiagnostic(diagnosticsByPluginId, target.pluginId, diagnostic);
                publishTargetFact({
                    ...targetFactMetadata,
                    occurredAtMs: Date.now(),
                    status: 'unavailable',
                    required: requiredRegistrationFacts,
                    bound: Object.freeze([]),
                    diagnostics: Object.freeze([diagnostic]),
                });
                if (params.retryFailedPreparation === true
                    && readPluginModuleFailureCause(diagnostic.details)?.retryable !== false) {
                    retryableActivationPreparationPluginIds.add(target.pluginId);
                }
                continue;
            }
        }
        if (!isActivationCurrent()) {
            continue;
        }
        try {
            moduleNamespace = await loadDaemonPluginActivationModule({
                source: activationSource,
                pluginId: target.pluginId,
                generation: params.generation,
                immutableGenerationId: params.immutableGenerationIdsByPluginId?.get(target.pluginId),
                accountArtifactId: target.account?.artifactId,
            });
        } catch (error) {
            if (!isActivationCurrent()) {
                continue;
            }
            const diagnostic = mapDaemonModuleLoadErrorToDiagnostic(
                error,
                localDevelopmentSourceRoot
                    ? { localDevelopmentSourceRoot }
                    : undefined,
            );
            appendDiagnostic(diagnosticsByPluginId, target.pluginId, diagnostic);
            publishTargetFact({
                ...targetFactMetadata,
                occurredAtMs: Date.now(),
                status: 'unavailable',
                required: requiredRegistrationFacts,
                bound: Object.freeze([]),
                diagnostics: Object.freeze([diagnostic]),
            });
            continue;
        }
        if (!isActivationCurrent()) {
            continue;
        }

        {
            const manifestAuthority = target.provenance === 'first_party' && target.source.kind === 'bundled'
                ? 'bundled_first_party'
                : 'external';
            const activated = await activateContributionModule({
                pluginId: target.pluginId,
                manifestAuthority,
                occurrenceId: targetOccurrenceId,
                manifest: target.manifest,
                ...(target.account ? {
                    target: { realm: 'account' as const, ...target.account },
                    registrationRights: target.registrationRights,
                } : {}),
                moduleNamespace,
                isOccurrenceCurrent: () => targetOccurrenceCurrent && isActivationCurrent(),
                forceActivation: target.activationEvents?.includes('startup') === true
                    || (params.forceActivation ?? params.pluginIds !== undefined),
                ...(localDevelopmentSourceRoot
                    ? { localDevelopmentSourceRoot }
                    : {}),
                ...(activationSource.resolveRelativeModule
                    ? { resolveRelativeModule: activationSource.resolveRelativeModule }
                    : {}),
                ...(activationSource.persistValidatedAgentSessionRunnerFactories
                    ? {
                        persistValidatedAgentSessionRunnerFactories:
                            activationSource.persistValidatedAgentSessionRunnerFactories,
                    }
                    : {}),
            });
            appendDiagnostics(diagnosticsByPluginId, target.pluginId, activated.diagnostics);
            publishTargetFact({
                ...targetFactMetadata,
                occurredAtMs: Date.now(),
                status: activated.status,
                required: requiredRegistrationFacts,
                bound: projectPluginTargetActivationRegistrationFacts(activated.registrations),
                diagnostics: activated.diagnostics,
            });
            if (activated.status === 'active') {
                if (activationSource.sourceAuthority) {
                    activatedPluginSourceCustodies.push([
                        target.pluginId,
                        resolvePluginSourceCustody(activationSource.sourceAuthority),
                    ] as const);
                }
                const runnerFactoriesByAgentId = new Map(
                    activated.validatedAgentSessionRunnerFactories.map((fact) => [fact.localAgentId, fact] as const),
                );
                targetRegistrations.push(...activated.registrations.map((registration) => Object.freeze({
                    pluginId: target.pluginId,
                    occurrenceId: targetOccurrenceId,
                    manifestAuthority,
                    registration,
                    ...(registration.family === 'agents'
                        ? { agentSessionRunnerFactory: runnerFactoriesByAgentId.get(registration.localId) }
                        : {}),
                })));
                targetActivationDisposers.push(Object.freeze({
                    pluginId: target.pluginId,
                    dispose: activated.dispose,
                }));
            }
            continue;
        }

    }

    for (const [pluginId, admissionFailure] of params.activationAdmissionFailuresByPluginId ?? []) {
        if (
            reportedAdmissionFailurePluginIds.has(pluginId)
            || (allowedPluginIds && !allowedPluginIds.has(pluginId))
        ) continue;
        const diagnostic = projectAdmissionFailure(pluginId, admissionFailure);
        appendDiagnostic(diagnosticsByPluginId, pluginId, diagnostic);
    }

    const activatedTargetMetadataEntries = [] as Array<Readonly<{
        pluginId: string;
        manifest: ActivationTarget['manifest'];
        runtimeCapabilities: readonly string[];
        systemTools: readonly PluginSystemToolContributionV1[];
    }>>;
    for (const target of activationTargets) {
        const active = targetActivationFacts.some((fact) => (
            fact.pluginId === target.pluginId
            && fact.occurrenceId === readOrCreateOccurrenceId(target.pluginId)
            && fact.status === 'active'
        ));
        if (!active) continue;
        const policy = buildActivationPolicy(target.manifest);
        activatedTargetMetadataEntries.push(Object.freeze({
            pluginId: target.pluginId,
            manifest: target.manifest,
            runtimeCapabilities: policy.runtimeCapabilities,
            systemTools: policy.systemTools,
        }));
    }

    let lifecycleState: 'active' | 'disposing' | 'disposed' = 'active';
    let disposalPromise: Promise<void> | null = null;
    const agentExternalSessionsRetirement = new AbortController();
    const activatedPluginIds = new Set(
        targetActivationFacts.flatMap((fact) => fact.status === 'active' ? [fact.pluginId] : []),
    );
    const admittedPluginIds = new Set([
        ...activatedPluginIds,
        ...(params.occurrenceIdsByPluginId?.keys() ?? []),
    ]);
    const occurrencesByPluginId = new Map(
        [...admittedPluginIds].flatMap((pluginId) => {
            const sourceCustody = activatedPluginSourceCustodies.find(
                ([candidatePluginId]) => candidatePluginId === pluginId,
            )?.[1] ?? params.admittedPluginSourceCustodiesByPluginId?.get(pluginId) ?? null;
            return [[
                pluginId,
                Object.freeze({
                    occurrenceId: readOrCreateOccurrenceId(pluginId),
                    sourceCustody,
                }),
            ] as const];
        }),
    );
    const processPreparations = new WeakMap<BackgroundServiceContext, PreparedBackgroundServiceProcessLocalServices>();
    const backgroundServiceRegistrations = targetRegistrations.flatMap((entry) => {
        if (entry.registration.family !== 'backgroundServices' || params.serviceHost) return [];
        if (occurrencesByPluginId.get(entry.pluginId)?.occurrenceId !== entry.occurrenceId) {
            throw new Error(
                `Background service '${entry.pluginId}/backgroundServices/${entry.registration.localId}' was published for a retired occurrence`,
            );
        }
        const target = activationTargets.find((candidate) => candidate.pluginId === entry.pluginId);
        // Machine roles (P03-MACHINE-ROLES §4.2): a service of a role that is off on this Machine
        // never runs; the rest of the plugin (Actions, notifications) keeps serving.
        if (target?.inactiveRoleBackgroundServiceIds.has(entry.registration.localId)) return [];
        const declaration = target?.manifest.contributes.backgroundServices.find((service) => (
            service.id === entry.registration.localId
        ));
        if (!target || !declaration) {
            throw new Error(
                `Background service registration '${entry.pluginId}/backgroundServices/${entry.registration.localId}' has no matching manifest declaration`,
            );
        }
        return [Object.freeze({
            pluginId: entry.pluginId,
            pluginVersion: target.manifest.version,
            occurrenceId: entry.occurrenceId,
            localId: entry.registration.localId,
            runner: entry.registration.value,
            placement: declaration.placement,
            activation: declaration.activation,
            refreshOnAccountLifetimeChange: declaration.placement !== 'process'
                && declaration.activation !== 'demand'
                && resolveManifestHostAccessRequests({
                    manifest: target.manifest,
                    pluginId: target.pluginId,
                    contribution: { family: 'backgroundServices', localId: declaration.id },
                }).some(({ request }) => request.capability === 'storage.account'),
            ...(declaration.placement === 'process' ? {
                createExecution: () => {
                    const sourceCustody = occurrencesByPluginId.get(entry.pluginId)?.sourceCustody;
                    if (!sourceCustody) throw new Error('background_service_process_source_custody_unavailable');
                    const source = resolveActivationSource(target, params.resolveActivationSource);
                    return createBackgroundServiceProcessExecution({
                        serviceId: `${entry.pluginId}/backgroundServices/${entry.registration.localId}`,
                        pluginId: entry.pluginId,
                        bootstrap: {
                            entry: 'plugin', payload: {
                                pluginId: entry.pluginId, localId: entry.registration.localId,
                                generation: params.generation,
                                plugins: [projectAdmittedBackgroundServicePlugin({
                                    target, occurrenceId: entry.occurrenceId, sourceCustody, source,
                                })],
                            },
                        },
                        prepareRun(context) {
                            const prepared = processPreparations.get(context as BackgroundServiceContext);
                            processPreparations.delete(context as BackgroundServiceContext);
                            if (!prepared) throw new Error('background_service_process_policy_unavailable');
                            return { localServicesPolicy: prepared.localPolicy, additionalServices: prepared.services };
                        },
                    });
                },
            } : {}),
        })];
    });
    if (!params.invocationServices) {
        for (const pluginId of new Set(backgroundServiceRegistrations.map(({ pluginId }) => pluginId))) {
            appendDiagnostic(diagnosticsByPluginId, pluginId, {
                code: 'plugin_activation_failed',
                message: `Plugin '${pluginId}' background services cannot start because the daemon invocation-service owner is unavailable`,
            });
        }
    }
    const backgroundServiceRunnerHost = createBackgroundServiceRunnerHost({
        registrations: params.invocationServices ? backgroundServiceRegistrations : Object.freeze([]),
        createContext(input) {
            if (!params.invocationServices) {
                throw new Error('Background service invocation requires the daemon invocation-service owner');
            }
            const lifetime = createPluginInvocationLifetime(input.signal);
            const requesterWorkAttributionV1 = params.readBackgroundServiceRequester?.();
            const seed: PluginInvocationServicesSeed = Object.freeze<PluginInvocationServicesSeed>({
                plugin: Object.freeze({ id: input.pluginId, version: input.pluginVersion }),
                contribution: Object.freeze({
                    id: input.localId,
                    qualifiedId: `${input.pluginId}/backgroundServices/${input.localId}`,
                }),
                occurrenceId: input.occurrenceId,
                sourceCustody: occurrencesByPluginId.get(input.pluginId)?.sourceCustody ?? undefined,
                correlationId: randomUUID(),
                surface: 'background',
                ...(requesterWorkAttributionV1 ? { approvalContext: { requesterWorkAttributionV1 } } : {}),
                signal: lifetime.signal,
                redactionLifetimeSignal: lifetime.redactionLifetimeSignal,
                isOccurrenceCurrent: input.isOccurrenceCurrent,
                demandBackgroundService: (localId, reason) => demandBackgroundService({
                    pluginId: input.pluginId, occurrenceId: input.occurrenceId, localId, reason,
                }),
            });
            try {
                const target = activationTargets.find((candidate) => candidate.pluginId === input.pluginId);
                const declaration = target?.manifest.contributes.backgroundServices.find((service) => (
                    service.id === input.localId
                ));
                if (!target || !declaration) {
                    throw new Error(
                        `Background service '${seed.contribution.qualifiedId}' has no matching manifest declaration`,
                    );
                }
                const hostAccessRequests = resolveManifestHostAccessRequests({
                    manifest: target.manifest,
                    pluginId: target.pluginId,
                    contribution: {
                        family: 'backgroundServices',
                        localId: declaration.id,
                    },
                });
                const hostAccessPolicy = hostAccessRequests.length === 0
                    ? undefined
                    : params.invocationServices.resolveInvocationHostPolicy?.({
                        pluginId: seed.plugin.id,
                        occurrenceId: seed.occurrenceId,
                        qualifiedId: seed.contribution.qualifiedId,
                    }, {
                        hostAccessRequests,
                        surface: seed.surface,
                        signal: seed.signal,
                        ...(input.placement === 'process' ? { executionRealm: 'background-service-process' as const } : {}),
                    });
                const serviceBinding = hostAccessPolicy?.serviceBinding
                        ?? params.invocationServices.createOrdinaryServiceBinding(
                            seed.occurrenceId,
                            `${seed.contribution.qualifiedId}:${seed.correlationId}:binding`,
                        );
                const services = params.invocationServices.createServices(seed, serviceBinding);
                const materialization = params.invocationServices.resolveCurrentPluginMaterializationRef?.(input.pluginId);
                const collectorHomeId = input.placement === 'daemon' && target.manifest.contributes.machineRoles?.some(role =>
                    `${target.pluginId}/${role.id}` === DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1
                    && role.backgroundServices?.includes(input.localId))
                    ? params.readDeploymentTelemetryAssignmentHomeId?.()
                    : undefined;
                const telemetry = services.deploymentTelemetry;
                const context: BackgroundServiceContext = Object.freeze({
                        plugin: seed.plugin,
                        contribution: seed.contribution,
                        ...(requesterWorkAttributionV1 ? { requesterAccount: { accountId: requesterWorkAttributionV1.accountId } } : {}),
                        ...(materialization ? { materialization } : {}),
                        surface: 'background' as const,
                        invokedAtMs: lifetime.invokedAtMs,
                        signal: seed.signal,
                        services: collectorHomeId === undefined ? services : Object.freeze({
                            ...services,
                            deploymentTelemetry: Object.freeze({
                                serverId: collectorHomeId,
                                get deployedAppPort() { return telemetry.deployedAppPort; },
                                readAssignments: telemetry.readAssignments,
                                subscribeAssignmentsChanged: telemetry.subscribeAssignmentsChanged,
                                ...(telemetry.readPublicPageFile ? { readPublicPageFile: telemetry.readPublicPageFile } : {}),
                                ...(telemetry.databaseBindings ? { databaseBindings: telemetry.databaseBindings } : {}),
                                reportReceiverStartupFailure: telemetry.reportReceiverStartupFailure,
                                exposeEndpoint: telemetry.exposeEndpoint,
                            }),
                        }),
                        ui: createPluginInvocationPresentation({
                            currentSession: null,
                            signal: seed.signal,
                            isOccurrenceCurrent: seed.isOccurrenceCurrent,
                        }),
                });
                const created = () => Object.freeze({
                    context,
                    complete() { processPreparations.delete(context); return lifetime.complete(); },
                });
                if (input.placement === 'process') {
                    const prepare = params.invocationServices.prepareBackgroundServiceProcessLocalPolicy;
                    if (!prepare) {
                        lifetime.complete();
                        return { unavailable: { code: 'background_service_process_policy_unavailable', hostAccessId: hostAccessRequests[0]?.request.id ?? 'process-placement', status: 'unavailable' as const } };
                    }
                    return prepare(seed, serviceBinding).then((prepared) => {
                        processPreparations.set(context, prepared);
                        return created();
                    }, (error: unknown) => { lifetime.complete(); throw error; });
                }
                return created();
            } catch (error) {
                lifetime.complete();
                throw error;
            }
        },
        onDiagnostic(event) {
            logger.warn('[PLUGIN RUNTIME] Background service lifecycle diagnostic', {
                code: event.code,
                ...('pluginId' in event ? { pluginId: event.pluginId } : { owner: event.owner }),
                occurrenceId: event.occurrenceId,
                localId: event.localId,
                ...(event.code === 'background_service_failed' && event.error !== undefined
                    ? { error: projectPluginFailureText(event.error) }
                    : {}),
                ...(event.code === 'background_service_unavailable' ? { reason: event.reason } : {}),
            });
        },
    });
    let backgroundServicesStarted = false;
    let unsubscribeBackgroundAccountLifetime: (() => void) | undefined;
    const targetHookHandlers = createTargetHookHandlerRegistry({
        activationTargets,
        targetRegistrations,
        isOccurrenceCurrent: () => lifecycleState === 'active',
        readPluginOccurrenceId: (pluginId) => occurrencesByPluginId.get(pluginId)?.occurrenceId ?? null,
        readPluginSourceCustody: (pluginId) => occurrencesByPluginId.get(pluginId)?.sourceCustody ?? null,
        ...(params.invocationServices ? { invocationServices: params.invocationServices } : {}),
    });
    const targetHookHandlersByHookId = targetHookHandlers.handlersByHookId;
    for (const [pluginId, diagnostics] of Object.entries(targetHookHandlers.diagnosticsByPluginId)) {
        appendDiagnostics(diagnosticsByPluginId, pluginId, diagnostics);
    }
    const targetScmRuntimeEntries = createTargetScmRuntimeEntries({
        activationTargets,
        targetRegistrations,
        isOccurrenceCurrent: () => lifecycleState === 'active',
    });
    const targetRequestInterceptorBindings = createTargetRequestInterceptorBindings({
        activationTargets,
        targetRegistrations,
        isOccurrenceCurrent: () => lifecycleState === 'active',
    });
    const agentRuntimesByAgentId = new Map(createTargetAgentRuntimeRegistry({
        agents: params.contributes.agents,
        activationTargets,
        targetRegistrations,
        immutableGenerationIdsByPluginId: params.immutableGenerationIdsByPluginId,
        readPluginOccurrenceId: (pluginId) => occurrencesByPluginId.get(pluginId)?.occurrenceId ?? null,
        readPluginSourceCustody: (pluginId) => occurrencesByPluginId.get(pluginId)?.sourceCustody ?? null,
        isOccurrenceCurrent: () => lifecycleState === 'active',
        ...(params.serviceHost && params.serviceHostCreateAgentInvocationServices
            ? { createAgentInvocationServices: params.serviceHostCreateAgentInvocationServices }
            : {}),
        ...(params.serviceHost && params.serviceHostManagedEndpointRead
            ? { daemonManagedEndpointRead: params.serviceHostManagedEndpointRead }
            : {}),
        retirementSignal: agentExternalSessionsRetirement.signal,
        onDuplicate: ({ agentId, firstPluginId, secondPluginId }) => {
            for (const [pluginId, otherPluginId] of [
                [firstPluginId, secondPluginId],
                [secondPluginId, firstPluginId],
            ] as const) {
                appendDiagnostic(diagnosticsByPluginId, pluginId, {
                    code: 'plugin_agent_runtime_duplicate_agent_id',
                    message: `Plugin '${pluginId}' registered an agent runtime for '${agentId}', but it is also registered by plugin '${otherPluginId}'`,
                });
            }
        },
    }));
    const scmHostingProvidersById = new Map<string, Readonly<{
        pluginId: string;
        occurrenceId: string;
        registration: PluginApiScmHostingProviderRegistration;
    }>>();
    const scmBackendsById = new Map<string, Readonly<{
        pluginId: string;
        occurrenceId: string;
        registration: PluginApiScmBackendRegistration;
    }>>();
    const scmBackendRegistrations: Readonly<{
        pluginId: string;
        occurrenceId: string;
        registration: PluginApiScmBackendRegistration;
    }>[] = [];

    for (const entry of targetScmRuntimeEntries.hostingProviders) {
        const qualifiedId = `${entry.pluginId}/${entry.registration.id}`;
        scmHostingProvidersById.set(qualifiedId, entry);
    }
    for (const entry of targetScmRuntimeEntries.backends) {
        const qualifiedId = `${entry.pluginId}/${entry.registration.id}`;
        scmBackendsById.set(qualifiedId, entry);
        scmBackendRegistrations.push(entry);
    }

    const envAllowedNamesByPluginId = new Map(activatedTargetMetadataEntries.flatMap((entry) => {
        const names = projectRequiredManifestEnvironmentNames(entry.manifest);
        return names.length > 0 ? [[entry.pluginId, new Set(names)] as const] : [];
    }));
    const filesystemReadAllowedPathsByPluginId = new Map(activatedTargetMetadataEntries.flatMap((entry) => {
        const paths = projectRequiredManifestWorkspaceFilesystemReadPaths(entry.manifest);
        return paths.length > 0 ? [[entry.pluginId, new Set(paths)] as const] : [];
    }));
    const hookHandlersByHookId = new Map(targetHookHandlersByHookId);
    const requestInterceptors: TargetRequestInterceptorBinding[] = [...targetRequestInterceptorBindings];
    const systemToolDefinitionsByPluginId = new Map(activatedTargetMetadataEntries.map((entry) => [
        entry.pluginId,
        Object.freeze([...entry.systemTools]),
    ]));
    const runtimeCapabilitiesByPluginId = new Map(activatedTargetMetadataEntries.map((entry) => [
        entry.pluginId,
        new Set(entry.runtimeCapabilities),
    ]));
    // Publishers are declared independently of execution. The Event owner
    // still checks activePluginIds for emission and subscription authority.
    const eventDeclarationsByPluginId = new Map(activationTargets.map((target) => [
        target.pluginId,
        Object.freeze([...target.manifest.contributes.events]),
    ]));
    const actions: ResolvedActionContribution[] = [];
    const failedActivationPluginIds = new Set(
        targetActivationFacts.flatMap((fact) => fact.status === 'unavailable' ? [fact.pluginId] : []),
    );
    const pendingPluginActivations = new Map<string, PluginActivationWork>();
    const lazyActivatedRegistries: ActivatedPluginRuntimeRegistry[] = [];
    const projectedActivatedRegistries: ActivatedPluginRuntimeRegistry[] = [];
    let cachedComponentRegistries: readonly ActivatedPluginRuntimeRegistry[] | null = null;
    let allComponentsManaged = (params.retainedRegistries ?? []).every((registry) => managedRuntimeRegistries.has(registry));
    let componentPluginIndexVersion = -1;
    const componentRegistriesByPluginId = new Map<string, ActivatedPluginRuntimeRegistry[]>();
    let cachedTargetActivationFactsVersion = -1;
    let cachedTargetActivationFacts: readonly PluginTargetActivationFact[] = Object.freeze([]);
    let cachedFailedActivationPluginIdsVersion = -1;
    let cachedFailedActivationPluginIds: ReadonlySet<string> = new Set();
    let cachedActivatedPluginIdsVersion = -1;
    let cachedActivatedPluginIds: ReadonlySet<string> = new Set();

    const componentRegistries = (): readonly ActivatedPluginRuntimeRegistry[] => {
        if (cachedComponentRegistries === null) {
            cachedComponentRegistries = Object.freeze([
                ...(params.retainedRegistries ?? []),
                ...projectedActivatedRegistries,
            ]);
        }
        return cachedComponentRegistries;
    };
    const ensureComponentPluginIndex = (): void => {
        if (componentPluginIndexVersion === registryCompositionMutationVersion) return;
        componentRegistriesByPluginId.clear();
        for (const registry of componentRegistries()) {
            const readPluginIds = runtimeRegistryPluginIds.get(registry);
            if (!readPluginIds) continue;
            for (const pluginId of readPluginIds()) {
                let list = componentRegistriesByPluginId.get(pluginId);
                if (!list) {
                    list = [];
                    componentRegistriesByPluginId.set(pluginId, list);
                }
                if (!list.includes(registry)) list.push(registry);
            }
        }
        componentPluginIndexVersion = registryCompositionMutationVersion;
    };
    // Adopted lazy components also exist before initial serving publication.
    // Service traversal follows the same complete component census as facts;
    // lazyActivatedRegistries below controls disposal ownership only.
    const backgroundServiceRegistries = componentRegistries;

    // A host-owned failure after the activation loop — such as readiness
    // preparation — can invalidate a plugin the loop already reported as active.
    // It is represented exactly
    // like an activation-time failure so every reader keeps one meaning of
    // "ready": one `unavailable` fact carrying one typed diagnostic.
    function recordPluginActivationFailure(pluginId: string, failure: string | PluginCompatibilityDiagnostic): void {
        const target = activationTargets.find((candidate) => candidate.pluginId === pluginId);
        if (!target && !params.contributes.pluginDeclarations?.some(declaration => declaration.pluginId === pluginId)) {
            throw new Error(`Plugin '${pluginId}' is not an activation target of this runtime registry`);
        }
        const localIndex = targetActivationFacts.findIndex((fact) => fact.pluginId === pluginId);
        // A prepared registry may borrow this component from the still-serving
        // incumbent. Exclusion belongs to this composition, never its donor.
        const existing = localIndex < 0
            ? componentRegistries().flatMap(registry => registry.targetActivationFacts)
                .find(fact => fact.pluginId === pluginId) ?? null
            : targetActivationFacts[localIndex]!;
        const diagnostic: PluginCompatibilityDiagnostic = typeof failure === 'string'
            ? { code: 'plugin_activation_failed', message: failure }
            : failure;
        appendDiagnostic(diagnosticsByPluginId, pluginId, diagnostic);
        activatedPluginIds.delete(pluginId);
        failedActivationPluginIds.add(pluginId);
        // Declaration-only plugins have no daemon activation fact. Their existing
        // diagnostic projection still carries the dependency refusal.
        if (!target) return;
        // Exactly one fact per plugin, and an inactive target may never keep
        // publishing bound contributions.
        const fact: PluginTargetActivationFact = Object.freeze({
            pluginId,
            pluginVersion: existing?.pluginVersion ?? target.manifest.version,
            source: existing?.source ?? mapPluginSourceToDiagnosticSource(target.sourceSpec),
            occurrenceId: existing?.occurrenceId ?? readOrCreateOccurrenceId(pluginId),
            host: existing?.host ?? 'daemon',
            platform: existing?.platform ?? process.platform,
            occurredAtMs: nowMs(),
            status: 'unavailable',
            required: existing?.required ?? projectPluginTargetActivationRegistrationFacts(
                derivePluginDaemonContributionRegistrationRights(
                    target.manifest.contributes as unknown as Readonly<Record<string, unknown>>,
                ),
            ),
            bound: Object.freeze([]),
            diagnostics: Object.freeze([...(existing?.diagnostics ?? []), diagnostic]),
        });
        if (localIndex < 0) targetActivationFacts.push(fact);
        else targetActivationFacts[localIndex] = fact;
        registryCompositionMutationVersion += 1;
    }

    const addRuntimeDisposable = (pluginId: string, disposable: PluginDisposable): PluginDisposable => {
        if (lifecycleState !== 'active' || retiredRuntimeDisposablePluginIds.has(pluginId)) {
            throw new Error(
                `Plugin '${pluginId}' runtime disposable registration rejected because its lifecycle is retired`,
            );
        }
        const registry = runtimeDisposableRegistriesByPluginId.get(pluginId) ?? createPluginDisposableRegistry();
        runtimeDisposableRegistriesByPluginId.set(pluginId, registry);
        return registry.add(disposable);
    };

    function mergeHandlerMaps(registry: ActivatedHandlerRegistry): void {
        for (const [hookId, handlers] of registry.hookHandlersByHookId.entries()) {
            const existing = hookHandlersByHookId.get(hookId) ?? [];
            hookHandlersByHookId.set(
                hookId,
                Object.freeze([...existing, ...handlers].sort((left, right) => (
                    left.priority - right.priority
                    || left.pluginId.localeCompare(right.pluginId)
                    || left.registrationIndex - right.registrationIndex
                    || left.manifestPath.localeCompare(right.manifestPath)
                    || (left.localId ?? '').localeCompare(right.localId ?? '')
                    || left.daemonEntryPath.localeCompare(right.daemonEntryPath)
                ))),
            );
        }
    }

    function mergeMapEntries<TKey, TValue>(target: Map<TKey, TValue>, source: ReadonlyMap<TKey, TValue>): void {
        for (const [key, value] of source.entries()) {
            target.set(key, value);
        }
    }

    function mergeSetEntries<TValue>(target: Set<TValue>, source: ReadonlySet<TValue>): void {
        for (const value of source) {
            target.add(value);
        }
    }

    function mergeDiagnosticsFromRegistry(registry: ActivatedPluginRuntimeRegistry, pluginId: string): void {
        const diagnostics = registry.pluginDiagnosticsByPluginId[pluginId] ?? [];
        diagnosticsByPluginId[pluginId] = diagnosticsByPluginId[pluginId] ?? [];
        for (const diagnostic of diagnostics) {
            if (!diagnosticsByPluginId[pluginId].some((existing) => (
                existing.code === diagnostic.code && existing.message === diagnostic.message
            ))) {
                diagnosticsByPluginId[pluginId].push(diagnostic);
            }
        }
    }

    function appendLazyActivationUnavailableDiagnostic(pluginId: string): void {
        const message = `Plugin '${pluginId}' activation skipped because the plugin runtime registry is disposed`;
        if (!diagnosticsByPluginId[pluginId]?.some((diagnostic) => (
            diagnostic.code === 'plugin_activation_failed' && diagnostic.message === message
        ))) {
            appendDiagnostic(diagnosticsByPluginId, pluginId, {
                code: 'plugin_activation_failed',
                message,
            });
        }
        failedActivationPluginIds.add(pluginId);
        registryCompositionMutationVersion += 1;
    }

    async function mergeActivatedRegistry(
        registry: ActivatedPluginRuntimeRegistry,
        pluginId: string,
        prepareConsumers: (() => Promise<boolean>) | undefined,
        registrationsReady: () => void,
    ): Promise<void> {
        const activated = registry.activatedPluginIds.has(pluginId);
        if (activated) {
            params.adoptActivationComponent?.(Object.freeze({ pluginId, registry }));
        }
        retainActivatedComponent(registry);
        if (activated) {
            registrationsReady();
            if (await prepareConsumers?.() !== false) startActivatedComponent(pluginId, registry);
            if (!params.adoptActivationComponent) {
                lazyActivatedRegistries.push(registry);
            }
        } else {
            failedActivationPluginIds.add(pluginId);
            registryCompositionMutationVersion += 1;
        }
    }

    function startActivatedComponent(pluginId: string, registry: ActivatedPluginRuntimeRegistry): void {
        if (backgroundServicesStarted && lifecycleState === 'active' && activatedPluginIds.has(pluginId)) {
            registry.startAdoptedBackgroundServices();
        }
    }

    function mergeRetainedRegistry(registry: ActivatedPluginRuntimeRegistry): void {
        targetRegistrations.push(...registry.targetRegistrations);
        mergeHandlerMaps(registry);
        mergeMapEntries(agentRuntimesByAgentId, registry.agentRuntimesByAgentId);
        mergeMapEntries(scmHostingProvidersById, registry.scmHostingProvidersById);
        mergeMapEntries(scmBackendsById, registry.scmBackendsById);
        scmBackendRegistrations.push(...registry.scmBackendRegistrations);
        requestInterceptors.push(...registry.requestInterceptors);
        mergeMapEntries(systemToolDefinitionsByPluginId, registry.systemToolDefinitionsByPluginId);
        mergeMapEntries(envAllowedNamesByPluginId, registry.envAllowedNamesByPluginId);
        mergeMapEntries(filesystemReadAllowedPathsByPluginId, registry.filesystemReadAllowedPathsByPluginId);
        mergeMapEntries(runtimeCapabilitiesByPluginId, registry.runtimeCapabilitiesByPluginId);
        actions.push(...registry.actions);
        for (const pluginId of Object.keys(registry.pluginDiagnosticsByPluginId)) {
            mergeDiagnosticsFromRegistry(registry, pluginId);
        }
        mergeSetEntries(activatedPluginIds, registry.activatedPluginIds);
        mergeSetEntries(failedActivationPluginIds, registry.failedActivationPluginIds);
        mergeSetEntries(retryableActivationPreparationPluginIds, registry.retryableActivationPreparationPluginIds);
    }

    function retainActivatedComponent(registry: ActivatedPluginRuntimeRegistry): void {
        projectedActivatedRegistries.push(registry);
        if (!managedRuntimeRegistries.has(registry)) allComponentsManaged = false;
        cachedComponentRegistries = null;
        mergeRetainedRegistry(registry);
        registryCompositionMutationVersion += 1;
    }

    async function activatePluginIdForDemand(pluginId: string): Promise<PluginActivationDemandResult> {
        if (lifecycleState !== 'active') {
            appendLazyActivationUnavailableDiagnostic(pluginId);
            return {
                pluginId,
                diagnostics: Object.freeze([...(diagnosticsByPluginId[pluginId] ?? [])]),
            };
        }
        const existing = pendingPluginActivations.get(pluginId);
        if (existing) {
            return await existing.result;
        }
        if (activatedPluginIds.has(pluginId) || failedActivationPluginIds.has(pluginId)) {
            return {
                pluginId,
                diagnostics: Object.freeze([...(diagnosticsByPluginId[pluginId] ?? [])]),
            };
        }
        return await trackPluginActivation(pluginId, async (registrationsReady) => {
            const prepareConsumers = params.captureActivatedPluginConsumerPreparation?.(pluginId);
            const registry = await activatePluginRuntimeRegistry({
                contributes: params.contributes,
                generation: params.generation,
                accountActivationTargets: params.accountActivationTargets,
                happyHomeDir: params.happyHomeDir,
                pluginIds: [pluginId],
                // A lazy component has the same single-plugin ownership as an
                // initial component; it must not claim peer occurrences on retention.
                occurrenceIdsByPluginId: params.occurrenceIdsByPluginId
                    ? new Map([...params.occurrenceIdsByPluginId].filter(([id]) => id === pluginId))
                    : undefined,
                admittedPluginSourceCustodiesByPluginId:
                    params.admittedPluginSourceCustodiesByPluginId,
                immutableGenerationIdsByPluginId: params.immutableGenerationIdsByPluginId,
                activationAdmissionFailuresByPluginId:
                    params.activationAdmissionFailuresByPluginId,
                resolveActivationSource: params.resolveActivationSource,
                retryFailedPreparation: true,
                forceActivation: false,
                nowMs,
                isActivationCurrent: () => lifecycleState === 'active',
                ...(params.invocationServices ? { invocationServices: params.invocationServices } : {}),
                ...(params.readBackgroundServiceRequester ? { readBackgroundServiceRequester: params.readBackgroundServiceRequester } : {}),
            });
            if (registry.retryableActivationPreparationPluginIds.has(pluginId)) {
                const diagnostics = Object.freeze([
                    ...(registry.pluginDiagnosticsByPluginId[pluginId] ?? []),
                ]);
                await registry.dispose().catch((error: unknown) => {
                    logger.warn('[PLUGIN RUNTIME] Failed to dispose retryable lazy activation preparation', {
                        pluginId,
                        error: projectPluginFailureText(error),
                    });
                });
                return { pluginId, diagnostics };
            }
            if (lifecycleState !== 'active') {
                appendLazyActivationUnavailableDiagnostic(pluginId);
                await registry.dispose().catch((error: unknown) => {
                    logger.warn('[PLUGIN RUNTIME] Failed to dispose late lazy activation after registry disposal', {
                        pluginId,
                        error: projectPluginFailureText(error),
                    });
                });
                return {
                    pluginId,
                    diagnostics: Object.freeze([...(diagnosticsByPluginId[pluginId] ?? [])]),
                };
            }
            await mergeActivatedRegistry(registry, pluginId, prepareConsumers, registrationsReady);
            if (registry.failedActivationPluginIds.has(pluginId)) {
                params.onTerminalActivationFailure?.(pluginId);
            }
            return {
                pluginId,
                diagnostics: Object.freeze([...(diagnosticsByPluginId[pluginId] ?? [])]),
            };
        });
    }

    function trackPluginActivation(
        pluginId: string,
        run: (registrationsReady: () => void) => Promise<PluginActivationDemandResult>,
    ): Promise<PluginActivationDemandResult> {
        const registrations = Promise.withResolvers<void>();
        const result = run(registrations.resolve).finally(() => {
            registrations.resolve();
            pendingPluginActivations.delete(pluginId);
        });
        pendingPluginActivations.set(pluginId, { registrationsReady: registrations.promise, result });
        return result;
    }

    async function activateContributionsOnDemand(
        demands: readonly PluginContributionActivationDemand[],
    ): Promise<readonly PluginActivationDemandResult[]> {
        const pluginIds = [...new Set(
            activationTargets
                .filter((target) => (
                    // Declarations remain global, but executable demand cannot
                    // admit a plugin outside the composition owner's occurrences.
                    (!params.occurrenceIdsByPluginId || params.occurrenceIdsByPluginId.has(target.pluginId))
                    && demands.some((demand) => (
                        activationTargetMatchesContributionDemand(target, demand)
                    ))
                ))
                .map((target) => target.pluginId),
        )].sort();
        return Object.freeze(await Promise.all(pluginIds.map((pluginId) => activatePluginIdForDemand(pluginId))));
    }

    async function activatePluginsForValidation(
        pluginIds: readonly string[],
    ): Promise<readonly PluginActivationDemandResult[]> {
        const executablePluginIds = new Set(activationTargets.map((target) => target.pluginId));
        const selected = [...new Set(pluginIds.map((pluginId) => pluginId.trim()).filter((pluginId) => (
            pluginId.length > 0 && executablePluginIds.has(pluginId)
            && (!params.occurrenceIdsByPluginId || params.occurrenceIdsByPluginId.has(pluginId))
        )))].sort();
        return Object.freeze(await Promise.all(selected.map((pluginId) => activatePluginIdForDemand(pluginId))));
    }

    for (const retained of params.retainedRegistries ?? []) {
        mergeRetainedRegistry(retained);
    }

    const readCurrentTargetActivationFacts = (): readonly PluginTargetActivationFact[] => {
        if (allComponentsManaged && cachedTargetActivationFactsVersion === registryCompositionMutationVersion) {
            return cachedTargetActivationFacts;
        }
        const localPluginIds = new Set(targetActivationFacts.map(fact => fact.pluginId));
        const next = Object.freeze([
            ...targetActivationFacts,
            ...componentRegistries().flatMap(registry => registry.targetActivationFacts)
                .filter(fact => !localPluginIds.has(fact.pluginId)),
        ]);
        if (allComponentsManaged) {
            cachedTargetActivationFacts = next;
            cachedTargetActivationFactsVersion = registryCompositionMutationVersion;
        }
        return next;
    };
    const readCurrentFailedActivationPluginIds = (): ReadonlySet<string> => {
        if (allComponentsManaged && cachedFailedActivationPluginIdsVersion === registryCompositionMutationVersion) {
            return cachedFailedActivationPluginIds;
        }
        const components = componentRegistries();
        const next = components.length === 0
            ? new Set(failedActivationPluginIds)
            : new Set([
                ...failedActivationPluginIds,
                ...components.flatMap((registry) => [...registry.failedActivationPluginIds]),
            ]);
        if (allComponentsManaged) {
            cachedFailedActivationPluginIds = next;
            cachedFailedActivationPluginIdsVersion = registryCompositionMutationVersion;
        }
        return next;
    };
    const readCurrentActivatedPluginIds = (): ReadonlySet<string> => {
        if (allComponentsManaged && cachedActivatedPluginIdsVersion === registryCompositionMutationVersion) {
            return cachedActivatedPluginIds;
        }
        const failed = readCurrentFailedActivationPluginIds();
        const components = componentRegistries();
        const next = new Set([
            ...activatedPluginIds,
            ...components.flatMap((registry) => [...registry.activatedPluginIds]),
        ].filter((pluginId) => !failed.has(pluginId)));
        if (allComponentsManaged) {
            cachedActivatedPluginIds = next;
            cachedActivatedPluginIdsVersion = registryCompositionMutationVersion;
        }
        return next;
    };
    const readPluginOccurrenceId = (pluginId: string): PluginRuntimeOccurrenceId | null => {
        const local = occurrencesByPluginId.get(pluginId);
        if (
            local
            && lifecycleState === 'active'
            && targetOccurrenceCurrent
        ) {
            return local.occurrenceId;
        }
        if (allComponentsManaged) {
            ensureComponentPluginIndex();
            const candidates = componentRegistriesByPluginId.get(pluginId);
            if (!candidates) return null;
            for (const registry of candidates) {
                const occurrenceId = registry.readPluginOccurrenceId(pluginId);
                if (occurrenceId) return occurrenceId;
            }
            return null;
        }
        for (const registry of componentRegistries()) {
            const occurrenceId = registry.readPluginOccurrenceId(pluginId);
            if (occurrenceId) return occurrenceId;
        }
        return null;
    };
    const readPluginSourceCustody = (pluginId: string): PluginSourceCustody | null => {
        const local = occurrencesByPluginId.get(pluginId);
        if (
            local
            && local.sourceCustody
            && lifecycleState === 'active'
            && targetOccurrenceCurrent
        ) {
            return local.sourceCustody;
        }
        if (allComponentsManaged) {
            ensureComponentPluginIndex();
            const candidates = componentRegistriesByPluginId.get(pluginId);
            if (!candidates) return null;
            for (const registry of candidates) {
                const custody = registry.readPluginSourceCustody(pluginId);
                if (custody) return custody;
            }
            return null;
        }
        for (const registry of componentRegistries()) {
            const custody = registry.readPluginSourceCustody(pluginId);
            if (custody) return custody;
        }
        return null;
    };

    function startAdoptedBackgroundServices(): void {
        if (backgroundServicesStarted || lifecycleState !== 'active') return;
        backgroundServicesStarted = true;
        if (params.invocationServices && backgroundServiceRegistrations.some(({ refreshOnAccountLifetimeChange }) => refreshOnAccountLifetimeChange)) {
            unsubscribeBackgroundAccountLifetime = subscribeActiveAccountLifetimeChanges(() => {
                backgroundServiceRunnerHost.refreshAccountContexts();
            });
        }
        backgroundServiceRunnerHost.start();
        for (const registry of backgroundServiceRegistries()) {
            registry.startAdoptedBackgroundServices();
        }
    }

    function demandBackgroundService(target: Extract<BackgroundServiceDemandTarget, { pluginId: string }>): BackgroundServiceDemandHandle {
        let cancelled = false;
        let inner: BackgroundServiceDemandHandle | undefined;
        let rejectCancellation!: (error: unknown) => void;
        const cancellation = new Promise<never>((_resolve, reject) => { rejectCancellation = reject; });
        const operation = Promise.resolve().then(async () => {
            if (cancelled || lifecycleState !== 'active') throw new Error('Background service demand is no longer current');
            await activateContributionsOnDemand([{ pluginId: target.pluginId, family: 'backgroundServices', localId: target.localId }]);
            if (cancelled || lifecycleState !== 'active') throw new Error('Background service demand is no longer current');
            const local = backgroundServiceRegistrations.some((registration) => registration.pluginId === target.pluginId);
            if (local) inner = backgroundServiceRunnerHost.demand(target);
            else {
                const registry = backgroundServiceRegistries().find((candidate) => candidate.readPluginOccurrenceId(target.pluginId) !== null);
                if (!registry) throw new Error('Background service demand targets an unavailable plugin');
                inner = registry.demandBackgroundService(target);
            }
            if (cancelled) inner.cancel();
            await inner.settlement;
        });
        return Object.freeze({ settlement: Promise.race([operation, cancellation]), cancel() {
            if (cancelled) return;
            cancelled = true;
            inner?.cancel();
            const error = new Error('Background service demand was cancelled');
            error.name = 'AbortError';
            rejectCancellation(error);
        } });
    }

    function retireBackgroundServices(pluginIds: readonly string[]): void {
        for (const pluginId of pluginIds) {
            retiredRuntimeDisposablePluginIds.add(pluginId);
        }
        backgroundServiceRunnerHost.retire(pluginIds);
        // Failed borrowed components retain their donor's lifetime. Releasing
        // this composition's lease, rather than retiring the shared component,
        // settles it when its last real owner releases custody.
        const retainedPluginIds = pluginIds.filter(pluginId => !failedActivationPluginIds.has(pluginId));
        for (const registry of backgroundServiceRegistries()) {
            registry.retireBackgroundServices(retainedPluginIds);
        }
    }

    async function settleRetiredBackgroundServices(pluginIds: readonly string[]): Promise<void> {
        for (const pluginId of pluginIds) {
            retiredRuntimeDisposablePluginIds.add(pluginId);
        }
        const runtimeDisposableRetirements = [...new Set(pluginIds)].flatMap((pluginId) => {
            const pending = runtimeDisposableRetirementPromisesByPluginId.get(pluginId);
            if (pending) return [pending];
            const registry = runtimeDisposableRegistriesByPluginId.get(pluginId);
            if (!registry) return [];
            runtimeDisposableRegistriesByPluginId.delete(pluginId);
            const retirement = registry.dispose();
            runtimeDisposableRetirementPromisesByPluginId.set(pluginId, retirement);
            retirement.then(
                () => {
                    if (runtimeDisposableRetirementPromisesByPluginId.get(pluginId) === retirement) {
                        runtimeDisposableRetirementPromisesByPluginId.delete(pluginId);
                    }
                },
                () => {
                    if (runtimeDisposableRetirementPromisesByPluginId.get(pluginId) === retirement) {
                        runtimeDisposableRetirementPromisesByPluginId.delete(pluginId);
                    }
                },
            );
            return [retirement];
        });
        const retainedPluginIds = pluginIds.filter(pluginId => !failedActivationPluginIds.has(pluginId));
        await Promise.all([
            backgroundServiceRunnerHost.settle(pluginIds),
            ...backgroundServiceRegistries().map(async (registry) => {
                await registry.settleRetiredBackgroundServices(retainedPluginIds);
            }),
            ...runtimeDisposableRetirements,
        ]);
    }

    const activatedRegistry: ActivatedPluginRuntimeRegistry = {
        generation: params.generation,
        readPluginOccurrenceId,
        isPluginOccurrenceCurrent(pluginId, occurrenceId) {
            return readPluginOccurrenceId(pluginId) === occurrenceId;
        },
        readPluginSourceCustody,
        targetRegistrations,
        // Component registries retain the lifecycle owner for their required
        // contributions. Read their current facts instead of copying a startup
        // snapshot that would keep advertising a component after its registry
        // is retired. Ordinary finite runner settlement is diagnostic-only.
        get targetActivationFacts() {
            return readCurrentTargetActivationFacts();
        },
        agentRuntimesByAgentId,
        scmHostingProvidersById,
        scmBackendsById,
        scmBackendRegistrations,
        requestInterceptors,
        systemToolDefinitionsByPluginId,
        envAllowedNamesByPluginId,
        filesystemReadAllowedPathsByPluginId,
        runtimeCapabilitiesByPluginId,
        eventDeclarationsByPluginId,
        actions,
        hookHandlersByHookId,
        pluginDiagnosticsByPluginId: diagnosticsByPluginId,
        get activatedPluginIds() {
            return readCurrentActivatedPluginIds();
        },
        get failedActivationPluginIds() {
            return readCurrentFailedActivationPluginIds();
        },
        retryableActivationPreparationPluginIds,
        activateContributionsOnDemand,
        activatePluginsForValidation,
        retainActivatedComponent,
        pendingPluginActivations,
        joinPendingPluginActivation(pluginId, retain) {
            return trackPluginActivation(pluginId, async (registrationsReady) => {
                const registry = await retain(registrationsReady);
                if (registry) startActivatedComponent(pluginId, registry);
                return { pluginId, diagnostics: Object.freeze([...(diagnosticsByPluginId[pluginId] ?? [])]) };
            });
        },
        recordPluginActivationFailure,
        startAdoptedBackgroundServices,
        demandBackgroundService,
        retireBackgroundServices,
        settleRetiredBackgroundServices,
        addRuntimeDisposable,
        dispose(disposeOptions = {}) {
            if (disposalPromise) return disposalPromise;
            disposalPromise = (async () => {
                lifecycleState = 'disposing';
                unsubscribeBackgroundAccountLifetime?.();
                agentExternalSessionsRetirement.abort();
                targetOccurrenceCurrent = false;
                try {
                    try {
                        await backgroundServiceRunnerHost.dispose();
                    } catch (error) {
                        // Admission remains disposed. A later definitive Stop
                        // retries retained child custody before plugin cleanup.
                        disposalPromise = null;
                        throw error;
                    }
                    for (const target of [...targetActivationDisposers].reverse()) {
                        await runPluginDisposalStep({
                            pluginId: target.pluginId,
                            phase: 'target_activation',
                            options: disposeOptions,
                            operation: target.dispose,
                        });
                    }
                    targetRegistrations.length = 0;
                    for (const registry of [...lazyActivatedRegistries].reverse()) {
                        await registry.dispose(disposeOptions);
                    }
                    for (const [pluginId, retirement] of [...runtimeDisposableRetirementPromisesByPluginId.entries()].reverse()) {
                        await runPluginDisposalStep({
                            pluginId,
                            phase: 'runtime_disposables',
                            options: disposeOptions,
                            operation: async () => await retirement,
                        });
                    }
                    runtimeDisposableRetirementPromisesByPluginId.clear();
                    for (const [pluginId, registry] of [...runtimeDisposableRegistriesByPluginId.entries()].reverse()) {
                        await runPluginDisposalStep({
                            pluginId,
                            phase: 'runtime_disposables',
                            options: disposeOptions,
                            operation: registry.dispose,
                        });
                    }
                    runtimeDisposableRegistriesByPluginId.clear();
                } finally {
                    targetRegistrations.length = 0;
                    lifecycleState = 'disposed';
                }
            })();
            return disposalPromise;
        },
    };
    managedRuntimeRegistries.add(activatedRegistry);
    runtimeRegistryPluginIds.set(activatedRegistry, () => {
        const ids = new Set<string>(occurrencesByPluginId.keys());
        for (const component of componentRegistries()) {
            const readChildIds = runtimeRegistryPluginIds.get(component);
            if (!readChildIds) continue;
            for (const id of readChildIds()) ids.add(id);
        }
        return ids;
    });
    return activatedRegistry;
}
