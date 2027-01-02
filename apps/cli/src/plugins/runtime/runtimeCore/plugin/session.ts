import { isDeepStrictEqual } from 'node:util';

import {
    createCatalogHostSessionRuntimeConfig,
    createCatalogHostSessionRuntimePlan,
} from '@/agent/runtime/session/loop/catalogPlan';
import type { HostSessionRuntimeFactoryResult } from '@/agent/runtime/session/loop/factoryResult';
import type {
    HostRuntimeReplacementLifecycle,
    HostSessionRuntimeConfig,
    HostSessionRuntimeFactoryParams,
    HostSessionRuntimeStartupSeed,
    HostSessionRuntimeRunOptions,
} from '@/agent/runtime/session/loop/runHostSessionRuntime';
import { resolveRetainedTeamProviderBindingRevisionV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { repositoryCheckpointPhaseUnavailable } from '@/scm/checkpoints/repositoryCheckpointPhase';
import { resolveSessionModelSelectionFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { SessionTeamCredentialLaunchUnavailableError } from '@/session/services/sessionTeamCredentialLaunchError';
import { readRequiredStartupMachineId } from '@/agent/runtime/startup/readRequiredStartupMachineId';
import { initialMachineMetadata } from '@/daemon/machine/metadata';
import type { HostSessionRuntimePlan } from '@/agent/runtime/session/loop/plan';
import type {
    RuntimeTurnCompletionOptions,
    RuntimeTurnDisposeReason,
    RuntimeTurnConfigUpdate,
    RuntimeTurnMessageHandler,
    RuntimeTurnPromptMeta,
    RuntimeTurnSessionOpenIntent,
    RuntimeRollbackBoundaryObservation,
} from '@happier-dev/agent-session-host/runtimeTurnOperations';
import {
    normalizeBuiltInAgentId,
    resolveContributionCatalogAgentId,
} from '@/plugins/projection/registry/resolveContributionCatalogAgentId';
import type {
    EngineResolutionAgent,
    EngineResolutionBackend,
} from '@/agent/runtime/registry/engineRegistryTypes';
import {
    getAgentResumeConfig,
} from '@happier-dev/agents';
import { applyRuntimeDescriptorSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { buildBackendTargetKeyV2, resolveBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildUnsupportedSessionPendingInputInterruptAndRunResult } from '@happier-dev/protocol/sessions/control/pendingInputInterruptAndRunV1';
import { buildUnsupportedSessionTerminalComposerClearResult } from '@happier-dev/protocol/sessions/control/terminalComposerClearV1';
import { readPendingLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { isSessionModelRefSourceBound, projectSessionModelRefToExecutionModelSelection, readSessionModelSelectionProviderConnectionId, type SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { SessionModelSelectionResolutionError, SessionModelSelectionV1Schema, resolveSessionModelSelectionInputRefV1 } from '@happier-dev/protocol/providers/model-selection';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import { projectAgentSessionModelsSnapshot } from '@happier-dev/plugin-sdk/agents/runtime';
import { resolveBackendTargetFromSessionMetadata } from '@/session/backendTargets/resolveBackendTargetFromSessionMetadata';
import type {
  AgentSessionConfigurationSnapshot,
  AgentSessionHostServices,
  AgentSessionModelsSnapshot,
  AgentSessionModelsSource,
  AgentSessionModesSnapshot,
  AgentSessionModesSource,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { NativeForkSource } from '@/session/shared/spawnSessionContract';
import type { ProviderBindingLaunchHandoffV1 } from '@/plugins/runtime/providerBindings/handoff';
import { logger } from '@/ui/logger';
import { isAbortLikeError } from '@/agent/runtime/lifecycle/classifyAbortLikeError';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { readSessionRuntimeFailureCause } from '@/agent/runtime/session/errors/readSessionRuntimeFailureCause';
import { readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectProviderFailureSourceLocations } from '@/providers/diagnostics';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';
import {
    resolveReleasedCodexStartupOverridesCacheV1Compatibility,
} from '@/agent/runtime/startup/releasedStartupOverridesCacheV1';
import { configuration } from '@/configuration';
import type { PermissionMode } from '@/api/types';

import type {
    PluginRuntimeApplyConfigDeltaInFlight,
    PluginRuntimeClearTerminalComposer,
    PluginRuntimeHookOperations,
    PluginRuntimeInterruptPendingInputAndRun,
    PluginRuntimeInFlightConfigApplyOutcome,
    PluginRuntimePromptAcceptedHandler,
    PluginRuntimePromptDeliveryOutcome,
    SelfStartedTurnLimit,
    TurnTypedInTerminal,
    OnlyOwnerWorked,
    TurnWithoutCause,
} from './sessionRuntimeHooks';
import {
    buildPluginHostSessionRuntimeOptions,
    type PluginSessionBindingInput,
} from './sessionLaunch';

type NativeAgentSessionOpenIntent =
    | Extract<RuntimeTurnSessionOpenIntent, { kind: 'create' }>
    | (Extract<RuntimeTurnSessionOpenIntent, { kind: 'resume' }> & Readonly<{
        strictNativeResumeIdentity?: boolean;
    }>)
    | Readonly<{ kind: 'fork'; source: NativeForkSource }>;

type NativeAgentSessionRuntimeCreation = Readonly<{
    operations: PluginRuntimeHookOperations;
    awaitEagerStartup?: () => Promise<void>;
    runtimeDescriptorV1?: HostSessionRuntimeFactoryResult<PluginRuntimeHookOperations>['runtimeDescriptorV1'];
    daemonOpenIdentityPublication?: HostSessionRuntimeFactoryResult<PluginRuntimeHookOperations>['daemonOpenIdentityPublication'];
    publishOwnerRuntimeFacts?: HostSessionRuntimeFactoryResult<PluginRuntimeHookOperations>['publishOwnerRuntimeFacts'];
    configuration?: AgentSessionConfigurationSnapshot | null;
    runtimeCapabilities?: HostSessionRuntimeFactoryResult<PluginRuntimeHookOperations>['runtimeCapabilities'];
    skillsDelivered?: boolean;
    admittedProviderBindingHandoff?: ProviderBindingLaunchHandoffV1 | null;
}>;

type NativeAgentSessionRuntimeCreate = (
    intent: NativeAgentSessionOpenIntent,
    hostRuntime: HostSessionRuntimeFactoryParams & Readonly<{ launchModelSelection?: SessionModelSelection }>,
    replacementReason?: RuntimeTurnDisposeReason,
    disposePredecessor?: () => Promise<void>,
) => PluginRuntimeHookOperations
    | NativeAgentSessionRuntimeCreation
    | Promise<PluginRuntimeHookOperations | NativeAgentSessionRuntimeCreation>;

async function normalizeNativeAgentSessionRuntimeCreation(
    created: PluginRuntimeHookOperations | NativeAgentSessionRuntimeCreation,
): Promise<NativeAgentSessionRuntimeCreation> {
    const normalized = 'operations' in created ? created : { operations: created };
    if (typeof normalized.operations.setOnPromptDeliveryOutcome !== 'function') {
        await normalized.operations.resetOrDisposeRuntime('runtime_recovery').catch(() => undefined);
        throw new Error(
            'An admitted Agent Session runtime must provide the canonical provider delivery outcome port',
        );
    }
    return normalized;
}

function normalizeNonEmptyString(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

/**
 * The catalog-declared flat `<vendor>SessionId` slot, which exists for bundled
 * Agents only.
 *
 * `null` is the normal answer for a contributed Agent and no longer means its
 * native id is dropped: the identity subscription publishes the id without a
 * flat key and the session-state binding routes it to `nativeResumeIdentityV1`,
 * which is what the resume readers consult once the descriptor attributes the
 * identity to the current Agent.
 *
 * (A previous revision also probed `richDefinition.definition.core.resume`.
 * `richDefinition.definition` is a strict `PluginAgentContributionV2` for both
 * provenances and declares no `core`, so that branch could never fire.)
 */
function resolveNativeAgentVendorResumeIdField(policyAgentId: string): string | null {
    const bundledAgentId = normalizeBuiltInAgentId(policyAgentId);
    if (!bundledAgentId) return null;
    return normalizeNonEmptyString(getAgentResumeConfig(bundledAgentId)?.vendorResumeIdField);
}

function bindReplaceableNativeAgentSessionOperations(params: Readonly<{
    initialRuntime: NativeAgentSessionRuntimeCreation;
    recreateOperations?: (
        intent: RuntimeTurnSessionOpenIntent,
        selection: HostSessionRuntimeFactoryParams['replacementPersonalModelSelection'],
        binding: HostSessionRuntimeFactoryParams['replacementConnectedAccountBinding'],
        requesterProviderConnection: HostSessionRuntimeFactoryParams['replacementRequesterProviderConnection'],
        reason: RuntimeTurnDisposeReason | undefined,
        disposePredecessor: () => Promise<void>,
    ) => Promise<NativeAgentSessionRuntimeCreation>;
}>): PluginRuntimeHookOperations & Readonly<{
    setRuntimeReplacementLifecycle?: (lifecycle: HostRuntimeReplacementLifecycle) => void;
    publishOwnerRuntimeFacts?: NativeAgentSessionRuntimeCreation['publishOwnerRuntimeFacts'];
}> {
    if (!params.recreateOperations) {
        return params.initialRuntime.operations;
    }

    let currentOperations = params.initialRuntime.operations;
    let publishCurrentOwnerRuntimeFacts = params.initialRuntime.publishOwnerRuntimeFacts;
    const hasRollbackConversation = currentOperations.rollbackConversation !== undefined;
    const hasRefreshGoal = currentOperations.refreshGoal !== undefined;
    const hasSetGoal = currentOperations.setGoal !== undefined;
    const hasClearGoal = currentOperations.clearGoal !== undefined;
    const hasListVendorPlugins = currentOperations.listVendorPlugins !== undefined;
    const hasListSkills = currentOperations.listSkills !== undefined;
    const hasCheckUsageLimitRecoveryNow = currentOperations.checkUsageLimitRecoveryNow !== undefined;
    const hasConsumeUsageLimitResetCredit = currentOperations.consumeUsageLimitResetCredit !== undefined;
    const hasInterruptPendingInputAndRun =
        currentOperations.interruptPendingInputAndRun !== undefined;
    const hasPrepareRunTeamCredentialProviderBinding =
        currentOperations.prepareRunTeamCredentialProviderBinding !== undefined;
    const hasManagedProviderRunServices = currentOperations.managedProviderRunServices !== undefined;
    const hasPrepareTerminalPresentation =
        currentOperations.prepareTerminalPresentation !== undefined;
    const hasTerminalExecutionObserver = currentOperations.observeTerminalExecution !== undefined;
    const hasRefreshSkills = currentOperations.refreshSkills !== undefined;
    const hasCloudTranscriptObservation = currentOperations.observeCloudTranscript !== undefined;
    let runtimeClosed = false;
    let runtimeBindingEpoch = 0;
    let stableRuntimeOperations: ReturnType<typeof bindReplaceableNativeAgentSessionOperations> | null = null;
    let replacementLifecycle: HostRuntimeReplacementLifecycle | null = null;
    const pendingGoalControls = new Set<Promise<unknown>>();
    let goalControlReplacement: Promise<void> | null = null;
    const runGoalControl = async (effect: () => unknown): Promise<unknown> => {
        if (goalControlReplacement) await goalControlReplacement;
        const result = Promise.resolve().then(effect);
        pendingGoalControls.add(result);
        try {
            return await result;
        } finally {
            pendingGoalControls.delete(result);
        }
    };
    const runtimeEventHandlers = new Set<RuntimeTurnMessageHandler>();
    let runtimeEventUnsubscribe: (() => void) | null = null;
    let promptDeliveryOutcomeHandler: ((outcome: PluginRuntimePromptDeliveryOutcome) => void) | null = null;
    let promptTerminallyRejectedHandler: PluginRuntimePromptAcceptedHandler | null = null;
    let rollbackBoundaryHandler: ((input: RuntimeRollbackBoundaryObservation) => void) | null = null;
    let settleRollbackTurnTranscript: (() => Promise<void>) | undefined;
    let beforeToolExecutionHandler: ((toolName: string) => Promise<void>) | null = null;
    let selfStartedTurnLimit: SelfStartedTurnLimit | null = null;
    let turnTypedInTerminal: TurnTypedInTerminal | undefined;
    let turnWithoutCause: TurnWithoutCause | undefined;
    let onlyOwnerWorked: OnlyOwnerWorked | undefined;
    // Both native catalogs follow the existing runtime replacement lifetime.
    // Keep their sources stable for host publishers and fence retired callbacks.
    const bindCatalog = <Snapshot,>(readSource: () => Readonly<{
        read(): Snapshot;
        subscribe(handler: (snapshot: Snapshot) => void): Readonly<{ dispose(): void | Promise<void> }>;
    }> | undefined, empty: Snapshot, project: (snapshot: Snapshot) => Snapshot = (next) => Object.freeze({ ...next })) => {
        const emptySnapshot = Object.freeze(empty);
        let snapshot = emptySnapshot;
        const subscribers = new Set<(snapshot: Snapshot) => void>();
        let subscription: Readonly<{ dispose(): void | Promise<void> }> | null = null;
        const publish = (next: Snapshot): void => {
            snapshot = next;
            for (const subscriber of Array.from(subscribers)) subscriber(snapshot);
        };
        const detach = (): void => {
            const previous = subscription;
            subscription = null;
            void previous?.dispose();
        };
        const attach = (): void => {
            detach();
            const source = readSource();
            if (!source) { publish(emptySnapshot); return; }
            const bindingEpoch = runtimeBindingEpoch;
            const apply = (next: Snapshot): void => {
                if (!runtimeClosed && bindingEpoch === runtimeBindingEpoch) publish(project(next));
            };
            apply(source.read());
            subscription = source.subscribe(apply);
        };
        const source = readSource() ? Object.freeze({
            read: () => snapshot,
            subscribe(handler: (snapshot: Snapshot) => void) {
                subscribers.add(handler);
                handler(snapshot);
                return Object.freeze({ dispose: () => { subscribers.delete(handler); } });
            },
        }) : undefined;
        if (source) attach();
        return { source, attach, detach, clear: () => publish(emptySnapshot) };
    };
    const models = bindCatalog<AgentSessionModelsSnapshot>(() => currentOperations.models, { models: null }, projectAgentSessionModelsSnapshot);
    const modes = bindCatalog<AgentSessionModesSnapshot>(() => currentOperations.modes, { modes: null });
    const stableModels: AgentSessionModelsSource | undefined = models.source;
    const stableModes: AgentSessionModesSource | undefined = modes.source;

    const detachRuntimeEvents = (): void => {
        const unsubscribe = runtimeEventUnsubscribe;
        runtimeEventUnsubscribe = null;
        unsubscribe?.();
    };

    const attachRuntimeEvents = (): void => {
        detachRuntimeEvents();
        if (runtimeEventHandlers.size === 0) return;
        const bindingEpoch = runtimeBindingEpoch;
        runtimeEventUnsubscribe = currentOperations.subscribeRuntimeEvents((event) => {
            if (bindingEpoch !== runtimeBindingEpoch) return;
            // Keep results the native host admitted for work already shown in the Session.
            if (runtimeClosed && event.kind !== 'turn-cancelled' && event.kind !== 'tool-result'
                && !(event.kind === 'runtime-activity-snapshot' && event.state !== 'active')) return;
            for (const handler of Array.from(runtimeEventHandlers)) {
                handler(event);
            }
        });
    };

    const detachRuntimeSources = (keepRuntimeEvents = false): void => {
        let firstError: unknown;
        let hasError = false;
        for (const detach of [...(keepRuntimeEvents ? [] : [detachRuntimeEvents]), models.detach, modes.detach]) {
            try {
                detach();
            } catch (error) {
                if (!hasError) firstError = error;
                hasError = true;
            }
        }
        if (hasError) throw firstError;
    };

    const bindProviderInputHandlersToCurrentRuntime = (): void => {
        const bindingEpoch = runtimeBindingEpoch;
        currentOperations.setBeforeToolExecution?.(beforeToolExecutionHandler);
        currentOperations.setSelfStartedTurnLimit?.(selfStartedTurnLimit, turnTypedInTerminal, turnWithoutCause, onlyOwnerWorked);
        const settleTurnTranscript = settleRollbackTurnTranscript;
        currentOperations.setOnRollbackBoundary?.(
            rollbackBoundaryHandler
                ? (input) => {
                    if (runtimeClosed || bindingEpoch !== runtimeBindingEpoch) return;
                    rollbackBoundaryHandler?.(input);
                }
                : null,
            settleTurnTranscript ? async () => {
                if (runtimeClosed || bindingEpoch !== runtimeBindingEpoch) return;
                await settleTurnTranscript();
            } : undefined,
        );
        currentOperations.setOnPromptDeliveryOutcome(promptDeliveryOutcomeHandler
            ? (outcome) => {
                // Retirement itself publishes exact unresolved custody. Keep
                // that path bound until native disposal has finished.
                if (bindingEpoch !== runtimeBindingEpoch) return;
                promptDeliveryOutcomeHandler?.(outcome);
            }
            : null);
        currentOperations.setOnPromptTerminallyRejectedBeforeProvider?.(promptTerminallyRejectedHandler
            ? (info) => {
                if (runtimeClosed || bindingEpoch !== runtimeBindingEpoch) return;
                promptTerminallyRejectedHandler?.(info);
            }
            : null);
    };

    const reapplyRuntimeHandlers = (): void => {
        bindProviderInputHandlersToCurrentRuntime();
    };

    const replaceRuntime = async (
        intent: RuntimeTurnSessionOpenIntent,
        reason: RuntimeTurnDisposeReason | undefined,
        disposePredecessor: () => Promise<void>,
    ): Promise<boolean> => {
        const nextRuntime = await params.recreateOperations?.(
            intent, replacementLifecycle?.readPersonalModelSelection?.(),
            replacementLifecycle?.readConnectedAccountBinding?.(), replacementLifecycle?.readRequesterProviderConnection?.(),
            reason, disposePredecessor,
        );
        if (!nextRuntime) return false;
        const nextOperations = nextRuntime.operations;
        try {
            await nextRuntime.awaitEagerStartup?.();
            if (nextRuntime.admittedProviderBindingHandoff) {
                await replacementLifecycle?.onSuccessorProviderBindingAdmitted?.(
                    nextRuntime.admittedProviderBindingHandoff,
                );
            }
            currentOperations = nextOperations;
            publishCurrentOwnerRuntimeFacts = nextRuntime.publishOwnerRuntimeFacts;
            runtimeBindingEpoch += 1;
            reapplyRuntimeHandlers();
            await replacementLifecycle?.onSuccessorBound();
            runtimeClosed = false;
            if (stableModels) models.attach();
            if (stableModes) modes.attach();
            attachRuntimeEvents();
            return true;
        } catch (error) {
            runtimeBindingEpoch += 1;
            try {
                detachRuntimeSources();
            } catch {
                // Preserve the binding failure while still disposing the rejected successor.
            }
            runtimeClosed = true;
            await nextOperations.resetOrDisposeRuntime().catch(() => undefined);
            throw error;
        }
    };

    stableRuntimeOperations = Object.freeze({
        setRuntimeReplacementLifecycle(lifecycle: HostRuntimeReplacementLifecycle) {
            replacementLifecycle = lifecycle;
        },
        ...(stableModels ? { models: stableModels } : {}),
        ...(stableModes ? { modes: stableModes } : {}),
        readConfigOptions: () => runtimeClosed ? null : currentOperations.readConfigOptions?.() ?? null,
        ...(currentOperations.runtimeAuth ? {
            runtimeAuth: {
                async apply(request) {
                    const auth = runtimeClosed ? undefined : currentOperations.runtimeAuth;
                    return auth ? await auth.apply(request) : {
                        ok: false as const, errorCode: 'unsupported_session_runtime_method',
                        error: 'Native authentication control is unavailable for the current runtime.',
                    };
                },
                async readIdentity(request) {
                    const auth = runtimeClosed ? undefined : currentOperations.runtimeAuth;
                    return auth ? await auth.readIdentity(request) : {
                        ok: false as const, errorCode: 'unsupported_session_runtime_method',
                        error: 'Native authentication control is unavailable for the current runtime.',
                    };
                },
            } satisfies NonNullable<PluginRuntimeHookOperations['runtimeAuth']>,
        } : {}),
        ...(currentOperations.controlNativeSubagent ? {
            async controlNativeSubagent(
                ...args: Parameters<NonNullable<PluginRuntimeHookOperations['controlNativeSubagent']>>
            ) {
                if (runtimeClosed) return { status: 'unavailable' as const };
                return await currentOperations.controlNativeSubagent?.(...args) ?? { status: 'unsupported' as const };
            },
        } : {}),
        ...(currentOperations.manageSessionHooks ? {
            async manageSessionHooks(
                ...args: Parameters<NonNullable<PluginRuntimeHookOperations['manageSessionHooks']>>
            ): ReturnType<NonNullable<PluginRuntimeHookOperations['manageSessionHooks']>> {
                if (runtimeClosed) return { ok: false, diagnostic: { code: 'session_unavailable', retryable: false } };
                return await currentOperations.manageSessionHooks?.(...args)
                    ?? { ok: false, diagnostic: { code: 'unsupported', retryable: false } };
            },
        } : {}),
        readSessionCompactionCapability: () => runtimeClosed
            ? null : currentOperations.readSessionCompactionCapability?.() ?? null,
        get compactContext() {
            if (!currentOperations.compactContext) return undefined;
            return async (command: string) => {
                const compactContext = currentOperations.compactContext;
                if (!compactContext) throw new Error('/compact is not supported by this runtime');
                await compactContext.call(currentOperations, command);
            };
        },
        get compact() {
            if (!currentOperations.compact) return undefined;
            return (...args: Parameters<NonNullable<PluginRuntimeHookOperations['compact']>>) => {
                const compact = currentOperations.compact;
                if (!compact) throw new Error('Native Agent compaction is unavailable');
                return compact.apply(currentOperations, args);
            };
        },
        readAgentSessionRealtimeConversation: () => runtimeClosed
            ? null
            : currentOperations.readAgentSessionRealtimeConversation?.() ?? null,
        readNativeLaunchAuthority: (kind) => runtimeClosed
            ? null : currentOperations.readNativeLaunchAuthority?.(kind) ?? null,
        readSessionLaunchEnvironment: (keys) => runtimeClosed
            ? {} : currentOperations.readSessionLaunchEnvironment?.(keys) ?? {},
        admitAgentSessionRealtimeInput: (input) => runtimeClosed
            ? null
            : currentOperations.admitAgentSessionRealtimeInput?.(input) ?? null,
        get permissionCapability() {
            return currentOperations.permissionCapability;
        },
        getRuntimeLifetimeSignal: () => currentOperations.getRuntimeLifetimeSignal?.() ?? null,
        readActiveTurnPermissionWitness: () => currentOperations.readActiveTurnPermissionWitness?.() ?? null,
        readActiveTurnInputId: () => currentOperations.readActiveTurnInputId?.() ?? null,
        hasOtherActiveTurnInputs: () => currentOperations.hasOtherActiveTurnInputs?.() ?? false,
        readTurnStartingInputId: (turnId: string) => currentOperations.readTurnStartingInputId?.(turnId) ?? null,
        readCurrentTurnAuthorityInput: () => currentOperations.readCurrentTurnAuthorityInput?.() ?? null,
        readActiveTurnAdmissionWitness: () => currentOperations.readActiveTurnAdmissionWitness?.() ?? null,
        beginTurnLifecycle() {
            currentOperations.beginTurnLifecycle();
        },
        async sendTurnPrompt(prompt: string, meta?: RuntimeTurnPromptMeta) {
            await currentOperations.sendTurnPrompt(prompt, meta);
        },
        async steerInFlightTurn(message: string, meta?: RuntimeTurnPromptMeta) {
            await currentOperations.steerInFlightTurn(message, meta);
        },
        async steerPrompt(message, options) {
            const steerPrompt = currentOperations.steerPrompt
                ?? currentOperations.steerInFlightTurn;
            await steerPrompt.call(currentOperations, message, options);
        },
        supportsInFlightSteer: () => currentOperations.supportsInFlightSteer?.() ?? false,
        readAppliedTeamCredentialModel: () => runtimeClosed ? undefined : currentOperations.readAppliedTeamCredentialModel?.(),
        async runScmCommand(input) {
            const run = currentOperations.runScmCommand;
            if (runtimeClosed || !run) {
                return { success: false, stdout: '', stderr: 'scm_exec_unavailable', exitCode: -1 };
            }
            return await run(input);
        },
        async runScmCheckpointPhase(request, onCaptured) {
            const run = currentOperations.runScmCheckpointPhase;
            if (runtimeClosed || !run) return repositoryCheckpointPhaseUnavailable();
            return await run(request, onCaptured);
        },
        openedWithoutConnectedServices: () => !runtimeClosed && (currentOperations.openedWithoutConnectedServices?.() ?? false),
        isProviderNativeCommand: (prompt) => currentOperations.isProviderNativeCommand?.(prompt) ?? false,
        isTurnInFlight: () => currentOperations.isTurnInFlight?.() ?? false,
        canSteerPrompt: (message) => currentOperations.canSteerPrompt?.(message) ?? false,
        canInterruptForPendingInput: () => currentOperations.canInterruptForPendingInput?.() ?? true,
        notifyPromptQueuedDuringTurn: () => currentOperations.notifyPromptQueuedDuringTurn?.(),
        readRunningPermissionMode: () => currentOperations.readRunningPermissionMode?.() ?? null,
        async applyConfigDeltaInFlight(
            delta: Parameters<PluginRuntimeApplyConfigDeltaInFlight>[0],
        ): Promise<PluginRuntimeInFlightConfigApplyOutcome> {
            const apply = currentOperations.applyConfigDeltaInFlight;
            if (!apply) {
                return {
                    status: 'unsupported',
                    reason: 'runtime_without_in_flight_config_capability',
                };
            }
            return await apply(delta);
        },
        setOnPromptDeliveryOutcome(handler: ((outcome: PluginRuntimePromptDeliveryOutcome) => void) | null) {
            promptDeliveryOutcomeHandler = handler;
            bindProviderInputHandlersToCurrentRuntime();
        },
        setSelfStartedTurnLimit(limit: SelfStartedTurnLimit | null, typedInTerminal?: TurnTypedInTerminal, withoutCause?: TurnWithoutCause,
            ownerWorked?: OnlyOwnerWorked) {
            selfStartedTurnLimit = limit;
            turnTypedInTerminal = typedInTerminal;
            turnWithoutCause = withoutCause;
            onlyOwnerWorked = ownerWorked;
            bindProviderInputHandlersToCurrentRuntime();
        },
        setOnRollbackBoundary(
            handler: ((input: RuntimeRollbackBoundaryObservation) => void) | null,
            settleTurnTranscript?: () => Promise<void>,
        ) {
            rollbackBoundaryHandler = handler;
            settleRollbackTurnTranscript = settleTurnTranscript;
            bindProviderInputHandlersToCurrentRuntime();
        },
        ...(currentOperations.setBeforeToolExecution ? {
            setBeforeToolExecution(handler: ((toolName: string) => Promise<void>) | null) {
                beforeToolExecutionHandler = handler;
                bindProviderInputHandlersToCurrentRuntime();
            },
        } : {}),
        setOnPromptTerminallyRejectedBeforeProvider(handler: PluginRuntimePromptAcceptedHandler | null) {
            promptTerminallyRejectedHandler = handler;
            bindProviderInputHandlersToCurrentRuntime();
        },
        clearTerminalComposer(request: Parameters<PluginRuntimeClearTerminalComposer>[0]) {
            return currentOperations.clearTerminalComposer?.(request)
                ?? buildUnsupportedSessionTerminalComposerClearResult(
                    request.sessionId,
                    'session.terminalComposer.clear',
                );
        },
        ...(hasInterruptPendingInputAndRun
            ? {
                interruptPendingInputAndRun(
                    request: Parameters<PluginRuntimeInterruptPendingInputAndRun>[0],
                ) {
                    const control =
                        currentOperations.interruptPendingInputAndRun;
                    if (!control) {
                        return buildUnsupportedSessionPendingInputInterruptAndRunResult(
                            request.sessionId,
                            request.localId,
                            'session.pendingInput.interruptAndRun',
                        );
                    }
                    return control(request);
                },
            }
            : {}),
        ...(hasRollbackConversation
            ? {
                async rollbackConversation(
                    request: Parameters<NonNullable<PluginRuntimeHookOperations['rollbackConversation']>>[0],
                ) {
                    const control = currentOperations.rollbackConversation;
                    if (!control) {
                        return {
                            ok: false as const,
                            errorCode: 'native_conversation_rollback_unavailable',
                            errorMessage: 'Native Agent conversation rollback is unavailable.',
                        };
                    }
                    return await control(request);
                },
            }
            : {}),
        ...(currentOperations.readExecutionRunRolePolicy ? {
            readExecutionRunRolePolicy: (request: Parameters<NonNullable<PluginRuntimeHookOperations['readExecutionRunRolePolicy']>>[0]) =>
                currentOperations.readExecutionRunRolePolicy?.(request) ?? { status: 'undecidable' as const },
        } : {}),
        ...(hasRefreshGoal
            ? {
                refreshGoal: () => runGoalControl(() => currentOperations.refreshGoal?.() ?? {
                    ok: false as const,
                    errorCode: 'native_goal_control_unavailable',
                    error: 'native_goal_control_unavailable',
                }),
            }
            : {}),
        ...(hasSetGoal
            ? {
                setGoal: (
                    objective: Parameters<NonNullable<PluginRuntimeHookOperations['setGoal']>>[0],
                    options?: Parameters<NonNullable<PluginRuntimeHookOperations['setGoal']>>[1],
                ) => runGoalControl(() => currentOperations.setGoal?.(objective, options) ?? {
                    ok: false as const,
                    errorCode: 'native_goal_control_unavailable',
                    error: 'native_goal_control_unavailable',
                }),
            }
            : {}),
        ...(hasClearGoal
            ? {
                clearGoal: (
                    options?: Parameters<NonNullable<PluginRuntimeHookOperations['clearGoal']>>[0],
                ) => runGoalControl(() => currentOperations.clearGoal?.(options) ?? {
                    ok: false as const,
                    errorCode: 'native_goal_control_unavailable',
                    error: 'native_goal_control_unavailable',
                }),
            }
            : {}),
        ...(hasListVendorPlugins
            ? {
                listVendorPlugins: (
                    options?: Parameters<NonNullable<PluginRuntimeHookOperations['listVendorPlugins']>>[0],
                ) => currentOperations.listVendorPlugins?.(options) ?? Promise.resolve({
                    unsupported: true,
                    vendorPlugins: [],
                }),
            }
            : {}),
        ...(hasListSkills
            ? {
                listSkills: (
                    options?: Parameters<NonNullable<PluginRuntimeHookOperations['listSkills']>>[0],
                ) => currentOperations.listSkills?.(options) ?? Promise.resolve({
                    unsupported: true,
                    skills: [],
                }),
            }
            : {}),
        ...(hasCheckUsageLimitRecoveryNow
            ? {
                checkUsageLimitRecoveryNow: (
                    request: Parameters<NonNullable<PluginRuntimeHookOperations['checkUsageLimitRecoveryNow']>>[0],
                ) => currentOperations.checkUsageLimitRecoveryNow?.(request) ?? {
                    status: 'unavailable',
                    diagnostic: { code: 'native_usage_limit_recovery_unavailable' },
                    retryable: true,
                },
            }
            : {}),
        ...(hasConsumeUsageLimitResetCredit
            ? {
                consumeUsageLimitResetCredit: (
                    request: Parameters<NonNullable<PluginRuntimeHookOperations['consumeUsageLimitResetCredit']>>[0],
                ) => currentOperations.consumeUsageLimitResetCredit?.(request) ?? {
                    status: 'unavailable',
                    diagnostic: { code: 'native_usage_limit_recovery_unavailable' },
                    retryable: true,
                },
            }
            : {}),
        ...(hasManagedProviderRunServices ? {
            managedProviderRunServices: {
                async resolvePurpose(request: Parameters<NonNullable<PluginRuntimeHookOperations['managedProviderRunServices']>['resolvePurpose']>[0]) {
                    const services = currentOperations.managedProviderRunServices;
                    if (!services || runtimeClosed) throw new Error('Managed Provider Run authority is unavailable');
                    return await services.resolvePurpose(request);
                },
                async openBinding(request: Parameters<NonNullable<PluginRuntimeHookOperations['managedProviderRunServices']>['openBinding']>[0]) {
                    const services = currentOperations.managedProviderRunServices;
                    if (!services || runtimeClosed) throw new Error('Managed Provider Run authority is unavailable');
                    return await services.openBinding(request);
                },
                async readBinding(request: Parameters<NonNullable<PluginRuntimeHookOperations['managedProviderRunServices']>['readBinding']>[0]) {
                    const services = currentOperations.managedProviderRunServices;
                    if (!services || runtimeClosed) throw new Error('Managed Provider Run authority is unavailable');
                    return await services.readBinding(request);
                },
                async closeBinding(request: Parameters<NonNullable<PluginRuntimeHookOperations['managedProviderRunServices']>['closeBinding']>[0]) {
                    const services = currentOperations.managedProviderRunServices;
                    if (!services) throw new Error('Managed Provider Run authority is unavailable');
                    await services.closeBinding(request);
                },
            },
        } : {}),
        ...(hasPrepareRunTeamCredentialProviderBinding
            ? {
                prepareRunTeamCredentialProviderBinding: (
                    request: Parameters<NonNullable<PluginRuntimeHookOperations['prepareRunTeamCredentialProviderBinding']>>[0],
                ) => currentOperations.prepareRunTeamCredentialProviderBinding?.(request) ?? Promise.resolve(null),
            }
            : {}),
        async waitForTurnCompletion(opts?: RuntimeTurnCompletionOptions) {
            await currentOperations.waitForTurnCompletion(opts);
        },
        subscribeRuntimeEvents(handler: RuntimeTurnMessageHandler) {
            runtimeEventHandlers.add(handler);
            if (runtimeEventHandlers.size === 1) {
                attachRuntimeEvents();
            }
            return () => {
                runtimeEventHandlers.delete(handler);
                if (runtimeEventHandlers.size === 0) {
                    detachRuntimeEvents();
                }
            };
        },
        async respondToPermission(requestId: string, approved: boolean) {
            const respondToPermission = currentOperations.respondToPermission;
            if (!respondToPermission) {
                return { delivered: false, reason: 'unknown_request' } as const;
            }
            return await respondToPermission(requestId, approved);
        },
        ...(currentOperations.explicitTurnCancellationSupported === false ? { explicitTurnCancellationSupported: false } : {}),
        async cancelTurn(reason?: Parameters<PluginRuntimeHookOperations['cancelTurn']>[0]) {
            return currentOperations.cancelTurn(reason);
        },
        readActiveTurnId: () => currentOperations.readActiveTurnId(),
        cancelTurnById: (turnId, onRequest, options) => currentOperations.cancelTurnById(turnId, onRequest, options),
        ...(hasPrepareTerminalPresentation
            ? {
                async prepareTerminalPresentation(request: Parameters<NonNullable<PluginRuntimeHookOperations['prepareTerminalPresentation']>>[0]) {
                    const prepare = currentOperations.prepareTerminalPresentation;
                    if (!prepare) {
                        throw new Error('Provider CLI attach is unavailable for the active runtime');
                    }
                    return await prepare(request);
                },
            }
            : {}),
        ...(hasTerminalExecutionObserver ? {
            async observeTerminalExecution(input: Parameters<NonNullable<PluginRuntimeHookOperations['observeTerminalExecution']>>[0]) {
                await currentOperations.observeTerminalExecution?.(input);
            },
        } : {}),
        readSessionIdentity() {
            return currentOperations.readSessionIdentity();
        },
        describeExternalTranscriptSource(identity) {
            return currentOperations.describeExternalTranscriptSource?.(identity);
        },
        ...(params.initialRuntime.publishOwnerRuntimeFacts ? {
            async publishOwnerRuntimeFacts(facts: Parameters<NonNullable<NativeAgentSessionRuntimeCreation['publishOwnerRuntimeFacts']>>[0]) {
                if (runtimeClosed || !publishCurrentOwnerRuntimeFacts) throw new Error('Owner runtime facts publisher is unavailable');
                return await publishCurrentOwnerRuntimeFacts(facts);
            },
        } : {}),
        readSessionStartupInstructions: () => currentOperations.readSessionStartupInstructions?.() ?? null,
        readSessionStartupInstructionsSupport: () => currentOperations.readSessionStartupInstructionsSupport?.(),
        ...(hasCloudTranscriptObservation ? {
            async observeCloudTranscript(signal?: AbortSignal) {
                if (!runtimeClosed && !signal?.aborted && currentOperations.observeCloudTranscript) {
                    return currentOperations.observeCloudTranscript(signal);
                }
                return { status: 'unavailable' as const, code: 'target_unavailable' };
            },
        } : {}),
        ...(hasRefreshSkills ? {
            async refreshSkills(request: Parameters<NonNullable<PluginRuntimeHookOperations['refreshSkills']>>[0],
                options?: Parameters<NonNullable<PluginRuntimeHookOperations['refreshSkills']>>[1]) {
                const refresh = currentOperations.refreshSkills;
                if (!refresh) throw new Error('Declared skill refresh is unavailable for the current native runtime');
                return await refresh(request, options);
            },
        } : {}),
        async updateSessionRuntimeConfig(update: RuntimeTurnConfigUpdate) {
            return await currentOperations.updateSessionRuntimeConfig(update);
        },
        async resetOrDisposeRuntime(reason, nextSessionOpenIntent) {
            // Terminal admission invalidates a waiting reopen immediately. Keep
            // the binding epoch alive until disposal publishes input custody.
            if (!nextSessionOpenIntent) runtimeClosed = true;
            // A startup-plan reopen must retain the native Goal's source and
            // publisher until its accepted control has settled. Terminal disposal
            // still cancels immediately; it also invalidates a waiting reopen.
            const pendingControls = nextSessionOpenIntent ? [...pendingGoalControls] : [];
            const bindingEpoch = runtimeBindingEpoch;
            let releaseGoalControls: (() => void) | undefined;
            const replacement = pendingControls.length > 0
                ? new Promise<void>(resolve => { releaseGoalControls = resolve; }) : null;
            if (replacement) goalControlReplacement = replacement;
            const predecessorWasClosed = runtimeClosed;
            let replacementStarted = false;
            const assertPredecessorCurrent = () => {
                if (bindingEpoch !== runtimeBindingEpoch || (!predecessorWasClosed && runtimeClosed)) {
                    throw new DOMException('Native Agent replacement cancelled', 'AbortError');
                }
            };
            const disposePredecessor = async () => {
                // A final Stop has no successor and can run after Session transport closes.
                if (nextSessionOpenIntent) {
                    assertPredecessorCurrent();
                    replacementStarted = true;
                    await replacementLifecycle?.beforeReplacement();
                    assertPredecessorCurrent();
                }
                runtimeClosed = true;
                let detachError: unknown;
                let detachFailed = false;
                try {
                    // A final Stop can confirm cancellation and the end of background work during native disposal.
                    detachRuntimeSources(!nextSessionOpenIntent);
                } catch (error) {
                    detachError = error;
                    detachFailed = true;
                }
                if (stableModels) models.clear();
                if (stableModes) modes.clear();
                try {
                    await currentOperations.resetOrDisposeRuntime(reason);
                } finally {
                    runtimeClosed = true;
                    runtimeBindingEpoch += 1;
                    if (!nextSessionOpenIntent) {
                        try {
                            detachRuntimeEvents();
                        } catch (error) {
                            if (!detachFailed) detachError = error;
                            detachFailed = true;
                        }
                    }
                }
                if (detachFailed) throw detachError;
            };
            try {
                if (pendingControls.length > 0) {
                    await Promise.allSettled(pendingControls);
                    if (runtimeClosed || bindingEpoch !== runtimeBindingEpoch) return;
                }
                if (nextSessionOpenIntent) {
                    const recreated = await replaceRuntime(nextSessionOpenIntent, reason, disposePredecessor);
                    if (recreated) {
                        try {
                            await replacementLifecycle?.onSuccessorUsable();
                        } catch (error) {
                            runtimeClosed = true;
                            runtimeBindingEpoch += 1;
                            try {
                                detachRuntimeSources();
                            } catch {
                                // Preserve the successor usability failure while still disposing it.
                            }
                            await currentOperations.resetOrDisposeRuntime().catch(() => undefined);
                            throw error;
                        }
                    }
                } else {
                    await disposePredecessor();
                }
            } catch (error) {
                if (replacementStarted) {
                    try {
                        await replacementLifecycle?.onReplacementFailed?.();
                    } catch {
                        // Preserve the replacement failure; the lifecycle owner reports restoration errors.
                    }
                }
                if (nextSessionOpenIntent && !replacementStarted && !predecessorWasClosed && !isAbortLikeError(error)) {
                    // The factory refused before invoking native teardown. Preserve the refusal and the open runtime's proof.
                    if (isPluginError(error)) throw new PluginError({ ...error.data, effectAttempted: false }, { cause: error });
                    const failureCause = readSessionRuntimeFailureCause(error, 'client_start');
                    if (failureCause) throw new PluginError({
                        code: failureCause.code ?? 'agent_startup_failed', effectAttempted: false, details: { failureCause },
                    }, { cause: error });
                }
                if (nextSessionOpenIntent && !isAbortLikeError(error) && !isPluginError(error)
                    && !readSessionRuntimeFailureCause(error)) {
                    const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error,
                        startupPhase: 'client_start' });
                    const unexpected = issue.code === 'agent_session_error';
                    // The old Agent still runs, so the Session goes on with it.
                    const predecessorUntouched = !replacementStarted && !predecessorWasClosed;
                    if (unexpected) {
                        // The person sees the general failure; its place stays in our log, without its text.
                        const diagnostic = readUnexpectedActionErrorDiagnosticV1(error);
                        logger.infoFile('[AgentRuntime] Agent replacement failed', {
                            errorClass: diagnostic.errorClass,
                            errorCode: diagnostic.errorCode,
                            sourceLocations: projectProviderFailureSourceLocations(diagnostic),
                        });
                    }
                    if (unexpected || predecessorUntouched) {
                        const code = unexpected ? 'agent_startup_failed' : issue.code;
                        throw new PluginError({ code,
                            message: issue.failureCause?.providerErrorMessage ?? 'Agent replacement failed',
                            retryable: false, ...(predecessorUntouched ? { effectAttempted: false } : {}),
                            details: { failureCause: { ...issue.failureCause,
                                code: unexpected ? code : issue.failureCause?.code ?? code, phase: 'client_start' } } });
                    }
                }
                throw error;
            } finally {
                if (goalControlReplacement === replacement) goalControlReplacement = null;
                releaseGoalControls?.();
            }
        },
    });
    return stableRuntimeOperations;
}

export function resolvePublicSessionModelSelection(params: Readonly<{
    sessionInput: PluginSessionBindingInput;
    metadata: Readonly<Record<string, unknown>>;
}>): SessionModelSelection | undefined {
    const launchSelection = params.sessionInput.runtimePreferences.modelSelection;
    const hasMetadataIntent = Object.prototype.hasOwnProperty.call(params.metadata, 'modelSelectionIntentV2')
        || Object.prototype.hasOwnProperty.call(params.metadata, 'modelSelectionIntentV1')
        || Object.prototype.hasOwnProperty.call(params.metadata, 'modelOverrideV1');
    if (!hasMetadataIntent && launchSelection?.v !== 2) return launchSelection;

    const backendTarget = params.sessionInput.bootstrap.target
        ?? resolveBackendTargetFromSessionMetadata(params.metadata);
    const targetKey = backendTarget
        ? resolveBackendTargetKeyV2(backendTarget)
        : params.sessionInput.runtimePreferences.modelSelection?.ref.agentTargetKey ?? null;
    if (!targetKey) {
        throw new SessionModelSelectionResolutionError('model_selection_agent_target_unknown');
    }
    const selection = resolveSessionModelSelectionFromMetadata(hasMetadataIntent ? params.metadata
        : { modelSelectionIntentV2: launchSelection }, targetKey);
    const intentV2 = selection?.v === 2 ? selection : null;
    if (intentV2?.ref.source === 'team_resource') {
        const accepted = params.sessionInput.teamCredentialBindings?.find(binding => binding.slot.kind === 'provider_model')
            ?? params.sessionInput.resume.sessionAttachSecret?.snapshot?.acceptedTeamCredentialBinding;
        const requested = intentV2.ref;
        // A model tuple cannot grant a different source. This generation may
        // open only the Team binding accepted by its launch/attach handoff.
        const revision = accepted?.slot.kind === 'provider_model' && accepted.resourceId !== null
            ? resolveRetainedTeamProviderBindingRevisionV1(requested, {
                // Null is a share from one person to another, not a missing Team.
                ...accepted, teamId: accepted.teamId === undefined ? params.sessionInput.primaryTeamId : accepted.teamId,
            })
            : null;
        if (revision === null) {
            throw new SessionTeamCredentialLaunchUnavailableError();
        }
        // Broker/direct admission reopens the same resource at its current revision.
        // The retained model intent supplies the model, while the handoff supplies the revision.
        return revision === requested.expectedResourceRevision ? intentV2 : {
            ...intentV2,
            ref: { ...requested, expectedResourceRevision: revision },
        };
    }
    return selection ?? undefined;
}

/**
 * A starting process holds only its launched model's access. When another model
 * was picked meanwhile, the first open stays on the launched one and the running
 * switch applies the pick, which obtains that model's access.
 */
function resolveLaunchedModelBehindNewerPick(
    params: Parameters<typeof resolvePublicSessionModelSelection>[0],
): SessionModelSelection | undefined {
    const launched = params.sessionInput.runtimePreferences.modelSelection;
    const picked = resolvePublicSessionModelSelection(params);
    if (!picked || [launched, picked].some(selection => selection?.v === 2 && selection.ref.source === 'team_resource')) return undefined;
    if (!launched) {
        return readSessionModelSelectionProviderConnectionId(picked) === null ? undefined : {
            v: 1, updatedAt: 0,
            ref: { agentTargetKey: picked.ref.agentTargetKey, providerConnectionId: null, modelId: 'default' },
        };
    }
    if (launched.updatedAt >= picked.updatedAt) return undefined;
    const openedRef = projectSessionModelRefToExecutionModelSelection(launched.ref).modelSelection;
    const pickedRef = projectSessionModelRefToExecutionModelSelection(picked.ref).modelSelection;
    return isDeepStrictEqual(openedRef, pickedRef) ? undefined : launched;
}

function resolveInitialNativeAgentSessionOpenIntent(
    sessionInput: PluginSessionBindingInput,
    strictNativeResumeIdentity: boolean,
): NativeAgentSessionOpenIntent {
    const providerSessionId = readNonBlankOpaqueIdentifier(sessionInput.resume.resumeSessionId);
    const nativeForkSource = sessionInput.nativeForkSource;
    if (nativeForkSource) {
        return Object.freeze({ kind: 'fork', source: nativeForkSource });
    }
    if (providerSessionId) {
        return Object.freeze({
            kind: 'resume',
            providerSessionId,
            importHistory: true,
            ...(strictNativeResumeIdentity
                ? { strictNativeResumeIdentity: true }
                : {}),
        });
    }
    return Object.freeze({ kind: 'create' });
}

function buildPluginDisplayName(agent: EngineResolutionAgent, backend: EngineResolutionBackend): string {
    const richDisplayName = agent.richDefinition
        ? normalizeNonEmptyString(
            typeof agent.richDefinition.definition.title === 'string'
                ? agent.richDefinition.definition.title
                : agent.richDefinition.definition.title.fallback,
        )
        : null;
    if (richDisplayName) return richDisplayName;

    const agentTitle = normalizeNonEmptyString(agent.runtimeSpec?.title);
    if (agentTitle) return agentTitle;

    return normalizeNonEmptyString(backend.id) ?? normalizeNonEmptyString(agent.id) ?? 'Plugin Runtime';
}

function normalizeOptionalString(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function createNativeAgentDeferredStartupConfig(params: Readonly<{
    backend: EngineResolutionBackend;
    agent: EngineResolutionAgent;
    displayName: string;
}>): Pick<HostSessionRuntimePlan['config'], 'startupBootstrap'> | Record<string, never> {
    const shouldUseDeferredSessionStartup =
        params.agent.catalogEntry?.shouldUseDeferredSessionStartup;
    if (!shouldUseDeferredSessionStartup) return {};

    const uiLogPrefix = `[${params.displayName}]`;
    const timingLogPrefix = `[${params.backend.id}-startup]`;
    const releasedCodexCache = resolveReleasedCodexStartupOverridesCacheV1Compatibility(
        params.backend.id,
    );
    let lastReleasedCacheWriteAt = 0;
    return {
        startupBootstrap: {
            ...(releasedCodexCache
                ? {
                    resolveSeed: ({
                        opts,
                        seed,
                    }: Readonly<{
                        opts: HostSessionRuntimeRunOptions;
                        seed: HostSessionRuntimeStartupSeed;
                    }>) => {
                        const providerResumeId = normalizeOptionalString(opts.resume);
                        if (!providerResumeId || typeof opts.permissionMode === 'string') return seed;
                        const cached = releasedCodexCache.read({
                            nowMs: Date.now(),
                            maxAgeMs: configuration.startupOverridesCacheMaxAgeMs,
                        });
                        if (!cached) return seed;
                        const agentTargetKey = opts.backendTarget
                            ? resolveBackendTargetKeyV2(opts.backendTarget)
                            : buildBackendTargetKeyV2({
                                kind: 'backend',
                                backendId: params.backend.id,
                                sourceKind: 'built_in',
                            });
                        const cachedModelRef = cached.modelId
                            ? resolveSessionModelSelectionInputRefV1({
                                agentTargetKey,
                                providerConnectionId: null,
                                modelId: cached.modelId,
                            })
                            : null;
                        const currentProviderBoundModel =
                            seed.modelSelection
                            && isSessionModelRefSourceBound(seed.modelSelection.ref)
                                ? seed.modelSelection
                                : null;
                        return Object.freeze({
                            permissionMode: cached.permissionMode,
                            permissionModeUpdatedAt: cached.permissionModeUpdatedAt,
                            permissionModeSource: 'released_cache_v1',
                            modelSelection: currentProviderBoundModel
                                ? currentProviderBoundModel
                                : cachedModelRef
                                ? SessionModelSelectionV1Schema.parse({
                                    v: 1,
                                    updatedAt: cached.modelUpdatedAt,
                                    ref: cachedModelRef,
                                })
                                : seed.modelSelection,
                        });
                    },
                    writeRuntimeOverrides: (overrides: Readonly<{
                        permissionMode: PermissionMode;
                        permissionModeUpdatedAt: number;
                        modelSelection: SessionModelSelection | null;
                    }>) => {
                        lastReleasedCacheWriteAt = Math.max(
                            Date.now(),
                            lastReleasedCacheWriteAt + 1,
                        );
                        releasedCodexCache.write({
                            permissionMode: overrides.permissionMode,
                            permissionModeUpdatedAt: overrides.permissionModeUpdatedAt,
                            modelId: overrides.modelSelection?.ref.modelId ?? null,
                            modelUpdatedAt: overrides.modelSelection?.updatedAt ?? 0,
                            updatedAt: lastReleasedCacheWriteAt,
                        });
                    },
                }
                : {}),
            shouldCreate: ({ opts, seed }) => {
                if (seed.modelSelection && isSessionModelRefSourceBound(seed.modelSelection.ref)) return false;
                return shouldUseDeferredSessionStartup({
                    startedBy: opts.startedBy === 'daemon' ? 'daemon' : 'terminal',
                    startingMode:
                        opts.startingMode === 'terminal'
                        || opts.startingMode === 'remote'
                        || opts.startingMode === 'local'
                            ? opts.startingMode
                            : null,
                    hasExistingSession: normalizeOptionalString(opts.existingSessionId) !== null,
                    hasSessionAttachFile: normalizeOptionalString(opts.sessionAttachFilePath) !== null,
                    hasProviderResumeId: normalizeOptionalString(opts.resume) !== null,
                    hasExplicitPermissionMode: typeof opts.permissionMode === 'string',
                    hasPersistedPermissionModeSeed:
                        seed.permissionModeSource === 'released_cache_v1',
                    hasTerminalTty: process.stdin.isTTY === true && process.stdout.isTTY === true,
                });
            },
            create: async ({
                opts,
                seed,
                createPreparedDeferredStartupBootstrap,
            }: Readonly<{
                opts: HostSessionRuntimeRunOptions & Readonly<{
                    launchControlMetadata: NonNullable<HostSessionRuntimeRunOptions['launchControlMetadata']>;
                }>;
                seed: HostSessionRuntimeStartupSeed;
                createPreparedDeferredStartupBootstrap:
                    NonNullable<HostSessionRuntimePlan['config']['startupBootstrap']>['create'] extends (
                        params: infer TParams,
                    ) => unknown
                        ? TParams extends Readonly<{
                            createPreparedDeferredStartupBootstrap: infer TCreate;
                        }>
                            ? TCreate
                            : never
                        : never;
            }>) => {
                const initialMachineId = opts.admittedMachineId ?? await readRequiredStartupMachineId();
                return await createPreparedDeferredStartupBootstrap({
                    credentials: opts.credentials,
                    flavor: params.backend.id,
                    workingDirectory: opts.directory ?? process.cwd(),
                    startedBy: opts.startedBy === 'daemon' ? 'daemon' : 'terminal',
                    initialMachineId,
                    admittedMachineId: opts.admittedMachineId,
                    machineMetadata: initialMachineMetadata,
                    uiLogPrefix,
                    timingLogPrefix,
                    initialPermissionMode: seed.permissionMode,
                    explicitPermissionMode: seed.permissionMode,
                    explicitPermissionModeUpdatedAt: seed.permissionModeUpdatedAt,
                    sessionModeId: opts.sessionModeId,
                    sessionModeUpdatedAt: opts.sessionModeUpdatedAt,
                    modelSelection: seed.modelSelection ?? undefined,
                    terminalRuntime: opts.terminalRuntime ?? null,
                    launchControlMetadata: opts.launchControlMetadata,
                    existingSessionId: normalizeOptionalString(opts.existingSessionId) ?? undefined,
                    sessionAttachFilePath: normalizeOptionalString(opts.sessionAttachFilePath) ?? undefined,
                    startupSideEffectsOrder: 'persist-first',
                    onBackgroundStartFailure: () => {
                        logger.debug(`${timingLogPrefix} Deferred Session startup failed`);
                    },
                });
            },
        },
    };
}

type RegisteredExternalAgentIdentity = Readonly<{
    kind: 'registered_external_agent';
    pluginId: string;
    agentId: string;
}>;

function resolvePluginPolicyAgentId(params: Readonly<{
    backend: EngineResolutionBackend;
    agent: EngineResolutionAgent;
    registeredAgentIdentity?: RegisteredExternalAgentIdentity;
}>): string {
    const policyAgentId = resolveContributionCatalogAgentId({
        backend: params.backend,
        agent: params.agent,
    });
    if (policyAgentId) {
        return policyAgentId;
    }

    const registeredIdentity = params.registeredAgentIdentity;
    if (registeredIdentity) {
        if (normalizeBuiltInAgentId(registeredIdentity.agentId)) {
            throw new Error(
                `External Agent '${registeredIdentity.agentId}' from plugin '${registeredIdentity.pluginId}' collides with a built-in Agent id`,
            );
        }
        const declaredIds = [params.backend.id, params.backend.agentId, params.agent.id];
        if (declaredIds.some((id) => id !== registeredIdentity.agentId)) {
            throw new Error(
                `Registered external Agent '${registeredIdentity.agentId}' does not match its resolved Agent contribution identity`,
            );
        }
        if (
            params.backend.provenance !== 'external'
            || params.agent.provenance !== 'external'
            || params.agent.richDefinition?.provenance !== 'external'
            || params.backend.pluginId !== registeredIdentity.pluginId
            || params.agent.pluginId !== registeredIdentity.pluginId
        ) {
            throw new Error(
                `Registered external Agent '${registeredIdentity.agentId}' does not match its resolved plugin ownership`,
            );
        }
        // Host policy lookups accept string identities and fail closed for unknown
        // Agents. Preserve the current Agent's exact identity here; never grant it
        // another Agent's built-in policy through an implicit compatibility alias.
        return registeredIdentity.agentId;
    }

    throw new Error(
        `Plugin backend '${params.backend.id}' requires catalogAgentId to resolve to an exact built-in policy agent id before it can become a live session runtime`,
    );
}

export async function createNativeAgentHostSessionRuntimePlan(params: Readonly<{
    backend: EngineResolutionBackend;
    agent: EngineResolutionAgent;
    createSessionRuntime: NativeAgentSessionRuntimeCreate;
    prepareProviderBeforeReplacementDisposal?: true;
    sessionInput: PluginSessionBindingInput;
    registeredAgentIdentity?: RegisteredExternalAgentIdentity;
    /** Exact host policy identity for a non-plugin host-configured Agent runtime. */
    policyAgentId?: string;
    /** Host-owned Session projection for a non-plugin configured Agent runtime. */
    sessionProjection?: Readonly<{
        flavor: string;
        agentMessageType: HostSessionRuntimeConfig['agentMessageType'];
        augmentSessionMetadata?: HostSessionRuntimeConfig['augmentSessionMetadata'];
    }>;
    isMediatorPluginCurrent?: (pluginId: string) => boolean;
    isMediatorContributionCurrent?: HostSessionRuntimeConfig['isMediatorContributionCurrent'];
    agentSessionRealtimeVoiceAuthority?:
        HostSessionRuntimeConfig['agentSessionRealtimeVoiceAuthority'];
}>): Promise<HostSessionRuntimePlan> {
    const displayName = buildPluginDisplayName(params.agent, params.backend);
    const policyAgentId = params.policyAgentId ?? resolvePluginPolicyAgentId({
        backend: params.backend,
        agent: params.agent,
        ...(params.registeredAgentIdentity
            ? { registeredAgentIdentity: params.registeredAgentIdentity }
            : {}),
    });
    const providerSessionMetadataKey = resolveNativeAgentVendorResumeIdField(policyAgentId);
    const augmentSessionMetadata: HostSessionRuntimeConfig['augmentSessionMetadata'] = (metadata) => {
        const projected = params.sessionProjection?.augmentSessionMetadata?.(metadata) ?? metadata;
        if (!params.registeredAgentIdentity) return projected;
        return applyRuntimeDescriptorSessionMetadata(projected, {
            v: 1,
            agentId: policyAgentId,
            agent: {},
        });
    };

    return createCatalogHostSessionRuntimePlan({
        agentId: params.backend.id,
        opts: buildPluginHostSessionRuntimeOptions(params.sessionInput),
        config: createCatalogHostSessionRuntimeConfig<PluginRuntimeHookOperations>({
            agentId: params.backend.id,
            config: {
                displayName,
                flavor: params.sessionProjection?.flavor ?? params.backend.id,
                ...(params.sessionProjection
                    ? {
                        agentMessageType: params.sessionProjection.agentMessageType,
                    }
                    : {}),
                ...(params.registeredAgentIdentity || params.sessionProjection?.augmentSessionMetadata
                    ? { augmentSessionMetadata }
                    : {}),
                policyAgentId,
                readSessionAgent: () => params.agent,
                ...(params.agentSessionRealtimeVoiceAuthority
                    ? {
                        agentSessionRealtimeVoiceAuthority:
                            params.agentSessionRealtimeVoiceAuthority,
                    }
                    : {}),
                ...(params.isMediatorPluginCurrent
                    ? { isMediatorPluginCurrent: params.isMediatorPluginCurrent }
                    : {}),
                ...(params.isMediatorContributionCurrent
                    ? { isMediatorContributionCurrent: params.isMediatorContributionCurrent }
                    : {}),
                ...createNativeAgentDeferredStartupConfig({
                    backend: params.backend,
                    agent: params.agent,
                    displayName,
                }),
                ...(params.agent.catalogEntry?.runtimeActivityApplicability !== undefined
                    ? { runtimeActivityApplicability: params.agent.catalogEntry.runtimeActivityApplicability }
                    : {}),
                loadTerminalDisplay: async () => {
                    const { createProviderTerminalDisplay } = await import('@/ui/providers/providerTerminalDisplay');
                    return createProviderTerminalDisplay({
                        title: displayName,
                        footerName: displayName,
                        accentColor: 'cyan',
                    });
                },
                formatPromptErrorMessage: (error) => `Error: ${error instanceof Error ? error.message : String(error)}`,
                ...(providerSessionMetadataKey ? { providerSessionMetadataKey } : {}),
                createNativeRuntime: async (runtimeParams) => {
                    const launchedModel = resolveLaunchedModelBehindNewerPick({
                        sessionInput: params.sessionInput, metadata: runtimeParams.metadata,
                    });
                    const initialRuntime = await normalizeNativeAgentSessionRuntimeCreation(
                        await params.createSessionRuntime(
                            resolveInitialNativeAgentSessionOpenIntent(
                                params.sessionInput,
                                runtimeParams.strictNativeResumeIdentity === true,
                            ),
                            launchedModel ? { ...runtimeParams, launchModelSelection: launchedModel } : runtimeParams,
                        ),
                    );
                    const operations = bindReplaceableNativeAgentSessionOperations({
                        initialRuntime,
                        recreateOperations: async (
                            intent, replacementPersonalModelSelection, replacementConnectedAccountBinding,
                            replacementRequesterProviderConnection, reason, disposePredecessor,
                        ) => {
                            const disposeAfterPreparation = params.prepareProviderBeforeReplacementDisposal ? disposePredecessor : undefined;
                            if (!disposeAfterPreparation) await disposePredecessor();
                            return normalizeNativeAgentSessionRuntimeCreation(
                                await params.createSessionRuntime(
                                    Object.freeze({ ...intent }),
                                    { ...runtimeParams, replacementPersonalModelSelection, replacementConnectedAccountBinding,
                                        replacementRequesterProviderConnection,
                                        metadata: runtimeParams.readConfigurationMetadata?.()
                                            ?? runtimeParams.session.getMetadataSnapshot() ?? runtimeParams.metadata },
                                    reason, disposeAfterPreparation,
                                ),
                            );
                        },
                    });
                    return {
                        operations,
                        nativeRuntime: operations,
                        ...(initialRuntime.runtimeDescriptorV1
                            ? { runtimeDescriptorV1: initialRuntime.runtimeDescriptorV1 }
                            : {}),
                        ...(initialRuntime.daemonOpenIdentityPublication
                            ? { daemonOpenIdentityPublication: initialRuntime.daemonOpenIdentityPublication }
                            : {}),
                        ...(operations.publishOwnerRuntimeFacts
                            ? { publishOwnerRuntimeFacts: operations.publishOwnerRuntimeFacts }
                            : {}),
                        ...(initialRuntime.configuration
                            ? { configuration: initialRuntime.configuration }
                            : {}),
                        ...(initialRuntime.runtimeCapabilities
                            ? { runtimeCapabilities: initialRuntime.runtimeCapabilities }
                            : {}),
                        ...(initialRuntime.skillsDelivered !== undefined
                            ? { skillsDelivered: initialRuntime.skillsDelivered }
                            : {}),
                        ...(initialRuntime.admittedProviderBindingHandoff
                            ? {
                                admittedProviderBindingHandoff:
                                    initialRuntime.admittedProviderBindingHandoff,
                            }
                            : {}),
                    } satisfies HostSessionRuntimeFactoryResult<
                        PluginRuntimeHookOperations
                    >;
                },
            },
        }),
    });
}
