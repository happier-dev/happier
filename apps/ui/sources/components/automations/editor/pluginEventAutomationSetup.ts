import { arePluginMachineExecutionOriginsEqual, arePluginMachineMaterializationRefsEqual, getPluginMachineExecutionOriginRef } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import type { AutomationEventFilterV1 } from '@happier-dev/protocol/automations/automationEventFilterV1';
import type { PluginEventAutomationSetupResultV1 } from '@happier-dev/protocol/automations/event-setup-result';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugins-scm-github/connected-account-service';
import type { DaemonContributionRegistryProjectionAutomationEligibleEventV1 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { PluginDiagnosticRemediationV1 } from '@happier-dev/protocol/daemon/pluginContributionIntrospection';
import { PluginUiJsonValueV1Schema, reconstructPluginUiSelectedActionInput, type PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';
import { AutomationEventSourceDisplayLabelV1Schema } from '@happier-dev/protocol/automations/automationEventV1';
import { SavedHealthTransitionSourceV1Schema } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { HEALTH_CHECK_SETUP_ACTION_REF_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { isFolderFileArrivedEventRefV1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readInputPath, writeInputPath } from '@happier-dev/protocol/inputs';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { MutableRefObject } from 'react';
import type { PluginUiOpenAutomationEventRequestV1 } from '@happier-dev/protocol/plugins/ui';
import type { ConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { PluginWebhookRoutingPolicyV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';

import type {
    DaemonMergedProjectionInputs,
} from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import {
    createPluginContributedActionController,
    type PluginContributedActionConnectedAccountOptionsTransport,
    type PluginContributedActionCurrentSnapshot,
    type PluginContributedActionDispatch,
} from '@/components/plugins/actions/pluginContributedActionController';
import type { ReadSubmittedActionOption } from '@/components/plugins/actions/ActionInputFormModal';
import { presentActionInputForm } from '@/components/plugins/actions/presentActionInputForm';
import { dispatchPluginSurfaceAction } from '@/components/plugins/surfaces/pluginSurfaceActionDispatch';
import { openMachinePathBrowserModal } from '@/components/ui/pathBrowser/openMachinePathBrowserModal';
import { randomUUID } from '@/platform/randomUUID';
import { t } from '@/text';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { storage } from '@/sync/domains/state/storageStore';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { readScopedConnectedAccountActionFormOptions } from '@/sync/ops/connectedAccounts/connectedAccountFormOptions';
import type { FreshPluginMachineExecutionOriginV1 } from '@/sync/domains/machines/administration/usePluginExecutionOriginSelection';
import {
    createPluginUiProjectedActionResolver,
} from '@/sync/domains/plugins/ui/projection';
import {
    areFreshPluginMachineExecutionOriginsCurrent,
    arePluginContributionIdentitiesEqual,
    arePluginEventAutomationSelectionsCompatible,
    resolveUniquePluginEventAutomationEligibleEvent,
} from '@/sync/domains/automations/pluginEventAutomationCurrentness';

import {
    buildPluginEventAutomationTriggerInput,
    createPluginEventAutomationAuthoringDraft,
    isGithubDeploymentWatchSetup,
    supportsPluginEventAutomationObservationTransport,
    type PluginEventAutomationCreateDraft,
    type PluginEventAutomationObservationDraft,
} from './pluginEventAutomationDraft';
import {
    ensurePluginEventAutomationWebhookEndpoint,
    type PluginEventAutomationWebhookEndpoint,
} from './pluginEventAutomationWebhookEndpoint';
import { validatePluginEventAutomationSetupResult } from './pluginEventAutomationSetupResult';
import { EVENT_OBSERVER_BINDING_UNAVAILABLE, resolvePluginEventAutomationObserverMaterialization } from './pluginEventAutomationObservationBinding';
import {
    presentPluginEventAutomationSetupSurface, type NativeSetupWatcherSelection, type PluginEventAutomationSetupSurfaceHold, type SetupSurfaceHeading,
} from './presentPluginEventAutomationSetupSurface';

export type PluginEventAutomationSetupFailure = Readonly<{
    code: string;
    reason: string;
    requestId?: string;
    message?: string;
    details?: PluginUiJsonValueV1;
    failureCause?: ActionFailureCauseV1;
    effectAttempted?: boolean;
    retryable?: boolean;
    remediation?: PluginDiagnosticRemediationV1;
}>;

type SetupOutcome =
    | Readonly<{
        kind: 'configured';
        draft: PluginEventAutomationCreateDraft;
        trigger: NonNullable<ReturnType<typeof buildPluginEventAutomationTriggerInput>>;
        /**
         * Present only for the durable-push arm. The server discloses the
         * shared secret exactly once, so the composer must surface it with the
         * public URL in the same pass that ensured the endpoint.
         */
        webhookEndpoint: PluginEventAutomationWebhookEndpoint | null;
        /** Automatic delivery can enroll polling while exposing endpoint recovery. */
        webhookEndpointUnavailable?: true;
        /** The native sheet, still open on its busy Save: the caller closes it once its write lands, or refuses into it. */
        surfaceHold?: PluginEventAutomationSetupSurfaceHold;
    }>
    | (Readonly<{ kind: 'unavailable'; surfaceHold?: PluginEventAutomationSetupSurfaceHold }> & Partial<PluginEventAutomationSetupFailure>)
    | Readonly<{ kind: 'stale'; reason: 'event_retired' }>
    | Readonly<{ kind: 'cancelled' }>
    | Readonly<{ kind: 'superseded'; machineId: string; input: Readonly<Record<string, unknown>> }>;

export type PluginEventAutomationWebhookEndpointEnsurer =
    typeof ensurePluginEventAutomationWebhookEndpoint;

function isSetupSurfaceObjectInput(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function arePluginEventAutomationEligibleSetupPresentationsEqual(
    left: DaemonContributionRegistryProjectionAutomationEligibleEventV1,
    right: DaemonContributionRegistryProjectionAutomationEligibleEventV1,
): boolean {
    return left.event.occurrenceId === right.event.occurrenceId
        && left.setupAction.occurrenceId === right.setupAction.occurrenceId
        && sameObservationBinding(left.observationBinding, right.observationBinding)
        && sameSetupSurface(left.setupSurface, right.setupSurface)
        && arePluginEventAutomationSelectionsCompatible(left, right);
}

function sameObservationBinding(
    left: DaemonContributionRegistryProjectionAutomationEligibleEventV1['observationBinding'],
    right: DaemonContributionRegistryProjectionAutomationEligibleEventV1['observationBinding'],
): boolean {
    return left === undefined || right === undefined ? left === right
        : arePluginMachineExecutionOriginsEqual(left.executionOrigin, right.executionOrigin)
            && arePluginMachineMaterializationRefsEqual(left.materializationRef, right.materializationRef);
}

function sameSetupSurface(
    left: DaemonContributionRegistryProjectionAutomationEligibleEventV1['setupSurface'],
    right: DaemonContributionRegistryProjectionAutomationEligibleEventV1['setupSurface'],
): boolean {
    if (left === undefined || right === undefined) return left === right;
    return arePluginContributionIdentitiesEqual(left.contribution, right.contribution)
        && left.occurrenceId === right.occurrenceId
        && left.projectionGeneration === right.projectionGeneration
        && arePluginContributionIdentitiesEqual(
            left.selectedRenderer.identity,
            right.selectedRenderer.identity,
        )
        && arePluginMachineExecutionOriginsEqual(left.executionOrigin, right.executionOrigin);
}

export function getPluginEventAutomationEligibleSetupPresentationKey(
    event: DaemonContributionRegistryProjectionAutomationEligibleEventV1,
): string {
    const surface = event.setupSurface;
    return JSON.stringify([
        event.event.identity.pluginId,
        event.event.identity.localId,
        event.event.occurrenceId,
        event.setupAction.identity.pluginId,
        event.setupAction.identity.localId,
        event.setupAction.occurrenceId,
        event.observationBinding ?? null,
        surface ? [
            surface.contribution.pluginId,
            surface.contribution.localId,
            surface.occurrenceId,
            surface.projectionGeneration,
            surface.selectedRenderer.identity.pluginId,
            surface.selectedRenderer.identity.localId,
            surface.executionOrigin,
        ] : null,
    ]);
}

function hasExactCurrentSetupPresentation(
    event: DaemonContributionRegistryProjectionAutomationEligibleEventV1,
    origin: FreshPluginMachineExecutionOriginV1,
): boolean {
    if (
        event.event.identity.pluginId !== event.setupAction.identity.pluginId
        || event.event.occurrenceId !== event.setupAction.occurrenceId
        || !resolvePluginEventAutomationObserverMaterialization(event, origin.origin)
        || (origin.source !== undefined && origin.source.occurrenceId !== event.event.occurrenceId)
    ) return false;
    const surface = event.setupSurface;
    return surface === undefined || (
        arePluginContributionIdentitiesEqual(surface.contribution, event.event.identity)
        && surface.occurrenceId === event.event.occurrenceId
        && surface.selectedRenderer.identity.pluginId === event.event.identity.pluginId
        && getPluginMachineExecutionOriginRef(surface.executionOrigin).pluginId === event.event.identity.pluginId
        && arePluginMachineExecutionOriginsEqual(surface.executionOrigin, origin.origin)
    );
}

type CurrentSetupSnapshot = Readonly<{
    inputs: DaemonMergedProjectionInputs;
    event: DaemonContributionRegistryProjectionAutomationEligibleEventV1;
    origin: FreshPluginMachineExecutionOriginV1;
    actionSnapshot: PluginContributedActionCurrentSnapshot;
}>;

function resolveCurrentSetupSnapshot(params: Readonly<{
    desiredEvent: DaemonContributionRegistryProjectionAutomationEligibleEventV1;
    opening: boolean;
    inputs: DaemonMergedProjectionInputs | null;
    origin: FreshPluginMachineExecutionOriginV1 | null;
    accountLifetime: ActiveServerAccountScopeLifetime;
    signal: AbortSignal;
    resolveExecutionOrigin: () => FreshPluginMachineExecutionOriginV1 | null;
    actionSnapshotRef: MutableRefObject<PluginContributedActionCurrentSnapshot | null>;
}>): CurrentSetupSnapshot | SetupOutcome {
    const inputs = params.inputs;
    const origin = params.origin;
    if (!inputs || !origin || params.signal.aborted || !params.accountLifetime.isCurrent()) {
        return { kind: 'unavailable' };
    }
    const event = resolveUniquePluginEventAutomationEligibleEvent(inputs.automationEligibleEvents, params.desiredEvent.event.identity);
    const matchesSelection = params.opening
        ? arePluginEventAutomationSelectionsCompatible
        : arePluginEventAutomationEligibleSetupPresentationsEqual;
    if (!event || !matchesSelection(event, params.desiredEvent)) {
        return { kind: 'stale', reason: 'event_retired' };
    }
    if (!hasExactCurrentSetupPresentation(event, origin)) {
        return { kind: 'stale', reason: 'event_retired' };
    }
    const plugin = inputs.pluginProjectionById[event.setupAction.identity.pluginId] ?? null;
    if (
        !plugin
        || plugin.pluginId !== event.setupAction.identity.pluginId
        || plugin.enabled !== true
    ) {
        return { kind: 'stale', reason: 'event_retired' };
    }
    const resolveContributedAction = createPluginUiProjectedActionResolver(
        inputs.pluginProjectionV2?.actionsById,
    );
    let actionSnapshot!: PluginContributedActionCurrentSnapshot;
    actionSnapshot = {
        pluginProjectionById: inputs.pluginProjectionById,
        pluginUiProjection: inputs.pluginUiProjection,
        resolveContributedAction,
        host: {
            machineId: origin.machineTarget.target.machineId,
            serverId: origin.machineTarget.serverId,
            signal: params.signal,
            accountLifetime: params.accountLifetime,
            isCurrent: () => {
                let currentOrigin: FreshPluginMachineExecutionOriginV1 | null = null;
                try {
                    currentOrigin = params.resolveExecutionOrigin();
                } catch {
                    return false;
                }
                return params.actionSnapshotRef.current === actionSnapshot
                    && !params.signal.aborted
                    && params.accountLifetime.isCurrent()
                    && currentOrigin !== null
                    && areFreshPluginMachineExecutionOriginsCurrent(currentOrigin, origin);
            },
        },
    };
    return {
        inputs,
        event,
        origin,
        actionSnapshot,
    };
}

/**
 * One exact, no-invoke Event setup transaction. The cold Event projection
 * provides the only setup Action reference; the generic controller owns input
 * collection, and the canonical surface dispatcher owns invocation.
 */
/** Host-only facts beside the plugin request: the configured source's label and the host's name for the setup form. */
export type PluginEventAutomationSetupSeed = PluginUiOpenAutomationEventRequestV1 & Readonly<{
    sourceLabel?: string;
    heading?: SetupSurfaceHeading;
    /** Host-provided service when setup chooses from the requesting Account's connections. */
    requesterConnectedAccountService?: ConnectedAccountRef['service'];
    /** Host-constrained observation transports when the host manages delivery (e.g. Deploy on push). */
    allowedObservationTransports?: readonly PluginEventAutomationObservationDraft['kind'][];
}>;

export async function configurePluginEventAutomationSetup(params: Readonly<{
    initialSetupSeed?: PluginEventAutomationSetupSeed;
    nativeSetupDraft?: Readonly<Record<string, unknown>>;
    /** A guided start may fix operands already selected by the person on its enclosing surface. */
    boundSetupInputPaths?: readonly string[];
    watcherSelection?: NativeSetupWatcherSelection;
    requireNativeRenderer?: boolean;
    /** The host's name for the setup (native surface or Action form); the seed's heading, then the Event's or Action's own title otherwise. */
    surfaceHeading?: SetupSurfaceHeading;
    /** A saved source edit passes these values only to its native renderer. */
    savedSourceRendererInput?: NonNullable<PluginUiOpenAutomationEventRequestV1['setupInput']>;
    /** The saved source is the initial draft when editing an existing Event. */
    initialSource?: PluginEventAutomationSetupResultV1;
    eligibleEvent: DaemonContributionRegistryProjectionAutomationEligibleEventV1;
    /**
     * The transport the author chose. Durable push additionally ensures the
     * Account webhook endpoint, because the routing source instance it is keyed
     * on only exists once the Event setup Action has returned its source.
     */
    /** Omitted when setup may choose delivery. */
    observationTransport?: PluginEventAutomationObservationDraft['kind'];
    filter: AutomationEventFilterV1 | null;
    maximumObservationAgeMs: number | null;
    defaultApprovalProfileId?: string | null;
    accountLifetime: ActiveServerAccountScopeLifetime;
    ensureWebhookEndpoint?: PluginEventAutomationWebhookEndpointEnsurer;
    signal?: AbortSignal;
    resolveExecutionOrigin: () => FreshPluginMachineExecutionOriginV1 | null;
    loadCurrentProjection: (params: Readonly<{
        machineId: string;
        serverId: string | null;
    }>) => Promise<DaemonMergedProjectionInputs | null>;
    resolveConnectedAccountOptions?: PluginContributedActionConnectedAccountOptionsTransport;
    present?: typeof presentActionInputForm;
    presentSetupSurface?: typeof presentPluginEventAutomationSetupSurface;
    onAdmitted?: (event: CurrentSetupSnapshot['event'], retire: () => void) => void;
    onApplying?: () => void;
    /** The setup sheet is about to stand over the page: it says its own state from here on. */
    onPresenting?: () => void;
    commandBridge?: Parameters<typeof presentPluginEventAutomationSetupSurface>[0]['commandBridge'];
    dispatch?: PluginContributedActionDispatch;
}>): Promise<SetupOutcome> {
    const operationScope = new AbortController();
    const retirement = params.accountLifetime.onRetire(() => operationScope.abort());
    const onExternalAbort = () => operationScope.abort();
    if (params.signal?.aborted) operationScope.abort();
    params.signal?.addEventListener('abort', onExternalAbort, { once: true });
    const actionSnapshotRef: MutableRefObject<PluginContributedActionCurrentSnapshot | null> = {
        current: null,
    };
    // A completed native sheet stays open until this setup hands it to its caller; every other outcome closes it.
    let surfaceHold: PluginEventAutomationSetupSurfaceHold | undefined;
    let handedSurfaceHold = false;
    const currentOrigin = params.resolveExecutionOrigin();
    if (
        !currentOrigin
        || !params.accountLifetime.isCurrent()
        || getPluginMachineExecutionOriginRef(currentOrigin.origin).pluginId !== params.eligibleEvent.event.identity.pluginId
    ) {
        params.signal?.removeEventListener('abort', onExternalAbort);
        retirement.dispose();
        return { kind: 'unavailable' };
    }
    if (!resolvePluginEventAutomationObserverMaterialization(params.eligibleEvent, currentOrigin.origin)) {
        params.signal?.removeEventListener('abort', onExternalAbort);
        retirement.dispose();
        return { kind: 'unavailable', ...EVENT_OBSERVER_BINDING_UNAVAILABLE };
    }
    const load = async (origin: FreshPluginMachineExecutionOriginV1, presentedEvent?: CurrentSetupSnapshot['event']) => {
        const inputs = await params.loadCurrentProjection({
            machineId: origin.machineTarget.target.machineId,
            serverId: origin.machineTarget.serverId,
        });
        const currentOrigin = params.resolveExecutionOrigin();
        if (!currentOrigin) return { kind: 'unavailable' } as const;
        if (!areFreshPluginMachineExecutionOriginsCurrent(origin, currentOrigin)) {
            return { kind: 'stale', reason: 'event_retired' } as const;
        }
        return resolveCurrentSetupSnapshot({
            desiredEvent: presentedEvent ?? params.eligibleEvent,
            opening: presentedEvent === undefined,
            inputs,
            origin: currentOrigin,
            accountLifetime: params.accountLifetime,
            signal: operationScope.signal,
            resolveExecutionOrigin: params.resolveExecutionOrigin,
            actionSnapshotRef,
        });
    };

    try {
        const initial = await load(currentOrigin);
        if ('kind' in initial) return initial;
        params.onAdmitted?.(initial.event, onExternalAbort);
        if (operationScope.signal.aborted) return { kind: 'stale', reason: 'event_retired' };
        const explicitSeed = params.initialSetupSeed;
        const surfaceHeading = params.surfaceHeading ?? explicitSeed?.heading;
        const serverId = initial.origin.machineTarget.serverId;
        // The setup Action declares whether it can use the chosen Watcher's Home.
        const seed: PluginUiOpenAutomationEventRequestV1 | undefined = !explicitSeed && !params.initialSource && serverId
            && initial.event.setupAction.inputHints?.fields.some(({ path, inputType }) =>
                path === 'serverId' && inputType && 'hostType' in inputType && inputType.hostType === 'homeId')
            ? { eventRef: initial.event.event.identity, setupInput: { serverId } } : explicitSeed;
        if (seed && (!arePluginContributionIdentitiesEqual(seed.eventRef, initial.event.event.identity)
            || (seed.monitoringMachineId !== undefined && seed.monitoringMachineId !== initial.origin.machineTarget.target.machineId))) return { kind: 'unavailable', reason: 'invalid_seed' };
        const rendererAvailability = initial.event.setupSurface?.selectedRenderer.availability;
        const customSetupSurface = rendererAvailability?.state === 'available';
        if ((params.requireNativeRenderer || params.savedSourceRendererInput) && !customSetupSurface) {
            return rendererAvailability
                ? { kind: 'unavailable', code: rendererAvailability.reason, reason: rendererAvailability.reason }
                : { kind: 'unavailable' };
        }
        actionSnapshotRef.current = initial.actionSnapshot;
        const requesterService = explicitSeed?.requesterConnectedAccountService;
        const resolveConnectedAccountOptions: PluginContributedActionConnectedAccountOptionsTransport | undefined =
            params.resolveConnectedAccountOptions ?? (requesterService ? async () => {
                try {
                    const options = await readScopedConnectedAccountActionFormOptions(
                        params.accountLifetime, requesterService, operationScope.signal,
                    );
                    return { supported: true, result: { ok: true, options: [...options] } };
                } catch {
                    return { supported: false, reason: 'error' };
                }
            } : undefined);
        const controller = createPluginContributedActionController({
            resolveCurrent: () => actionSnapshotRef.current,
            ...(params.dispatch ? { dispatch: params.dispatch } : {}),
            resolveConnectedAccountOptions,
        });
        const selection = await controller.selectExactBoundActionInput({
            action: initial.event.setupAction.identity,
            expectedOccurrenceId: initial.event.setupAction.occurrenceId,
            ...(customSetupSurface ? {} : { inputContextSlots: [] }),
            ...(seed ? {
                draft: seed.setupInput,
                connectedAccount: params.boundSetupInputPaths
                    && !initial.event.setupAction.inputHints?.fields.some(field => field.connectedAccountOptions)
                    ? undefined : seed.connectedAccount,
                allowSchemaDeclaredDraftFields: true,
                ...(customSetupSurface ? { allowRendererOnlyDraftFields: true } : {}),
            } : {}),
        });
        const savedCheckField = initial.event.setupAction.inputHints?.fields.find(({ inputType }) =>
            inputType && 'hostType' in inputType && inputType.hostType === 'savedHealthSourceId');
        const homeField = initial.event.setupAction.inputHints?.fields.find(({ inputType }) =>
            inputType && 'hostType' in inputType && inputType.hostType === 'homeId');
        const submitted: {
            check?: ReturnType<ReadSubmittedActionOption>;
            home?: ReturnType<ReadSubmittedActionOption>;
            preboundLabel?: string;
        } = {};
        const settled = selection.kind === 'form'
            ? await (async () => {
                try {
                    if (customSetupSurface) {
                        const retainedInput = params.initialSource?.sourceConfig;
                        const initialInput = params.savedSourceRendererInput
                            ? PluginUiJsonValueV1Schema.safeParse({
                                ...(isSetupSurfaceObjectInput(retainedInput) ? retainedInput : {}),
                                ...params.savedSourceRendererInput,
                            }) : seed ? PluginUiJsonValueV1Schema.safeParse({
                                ...(isSetupSurfaceObjectInput(retainedInput) ? retainedInput : {}),
                                ...seed.setupInput,
                                ...selection.form.getInput(),
                                ...params.nativeSetupDraft,
                            }) : params.initialSource ? PluginUiJsonValueV1Schema.safeParse(retainedInput) : null;
                        if (initialInput && !initialInput.success) {
                            selection.form.cancel();
                            return { kind: 'unavailable', reason: 'invalid_input' } as const;
                        }
                        params.onPresenting?.();
                        const surfaceSettlement = await (
                            params.presentSetupSurface ?? presentPluginEventAutomationSetupSurface
                        )({
                            eligibleEvent: initial.event,
                            projection: initial.inputs,
                            machineId: initial.origin.machineTarget.target.machineId,
                            serverId: initial.origin.machineTarget.serverId,
                            accountLifetime: params.accountLifetime,
                            commandBridge: params.commandBridge,
                            watcherSelection: params.watcherSelection,
                            launchInput: {
                                observerMachineId: initial.origin.machineTarget.target.machineId,
                                ...(initialInput?.success ? { initialInput: initialInput.data } : {}),
                            },
                            ...(surfaceHeading ? { heading: surfaceHeading } : {}),
                            ...(operationScope.signal ? { signal: operationScope.signal } : {}),
                        });
                        if (surfaceSettlement.kind === 'superseded') {
                            const currentInput = initialInput?.success && isSetupSurfaceObjectInput(initialInput.data)
                                ? initialInput.data : selection.form.getInput();
                            selection.form.replaceInput({ ...currentInput, rendererDraft: surfaceSettlement.draft });
                            const input = selection.form.getInput();
                            selection.form.cancel();
                            return { kind: 'superseded', machineId: surfaceSettlement.machineId, input } as const;
                        }
                        if (surfaceSettlement.kind === 'cancelled') {
                            selection.form.cancel();
                            return await selection.result;
                        }
                        if (surfaceSettlement.kind === 'completed' && 'hold' in surfaceSettlement) surfaceHold = surfaceSettlement.hold;
                        const candidate = surfaceSettlement.input;
                        if (!isSetupSurfaceObjectInput(candidate)) {
                            selection.form.cancel();
                            return { kind: 'unavailable', reason: 'invalid_input' } as const;
                        }
                        params.onApplying?.();
                        selection.form.replaceInput(candidate);
                        const submitted = await selection.form.submit();
                        if (submitted.kind !== 'settled' || !submitted.outcome.ok) {
                            selection.form.cancel();
                            return { kind: 'unavailable', reason: 'invalid_input' } as const;
                        }
                        return await selection.result;
                    }
                    const saved = params.initialSource;
                    if (saved) {
                        const sourceConfig: Readonly<Record<string, unknown>> =
                            isSetupSurfaceObjectInput(saved.sourceConfig) ? saved.sourceConfig : {};
                        const retainedInput = isGithubDeploymentWatchSetup(initial.event)
                            ? { ...sourceConfig, sourceInstanceId: saved.sourceInstanceId,
                                repository: readInputPath(sourceConfig, 'repository.nameWithOwner'),
                                credentialRef: sourceConfig.credentialRef === null ? GITHUB_CONNECTED_ACCOUNT_SERVICE : sourceConfig.credentialRef }
                            : { ...sourceConfig, sourceInstanceId: saved.sourceInstanceId };
                        let draft = selection.form.getInput();
                        for (const field of selection.form.presentation.inputHints.fields) {
                            if (readInputPath(seed?.setupInput, field.path) !== undefined
                                || (seed?.connectedAccount && field.connectedAccountOptions)) continue;
                            let value = readInputPath(retainedInput, field.path);
                            // Watch stores the sampling period in milliseconds and edits it in whole seconds.
                            if (value === undefined && field.path === 'checkPeriodSeconds'
                                && typeof sourceConfig.checkPeriodMs === 'number' && Number.isInteger(sourceConfig.checkPeriodMs / 1_000)) {
                                value = sourceConfig.checkPeriodMs / 1_000;
                            }
                            if (value !== undefined) draft = writeInputPath(draft, field.path, value);
                        }
                        selection.form.replaceInput(draft);
                    }
                    // A resource supplies every editable operand. A partial or Account-bearing seed still opens the form.
                    const setupInput = seed?.setupInput;
                    if (explicitSeed && !saved && !seed?.connectedAccount && setupInput && Object.keys(setupInput).length > 0
                        && !selection.form.presentation.choosesConnectedAccount
                        && selection.form.getFields().every(field => readInputPath(setupInput, field.path) !== undefined)) {
                        const submission = await selection.form.submit();
                        if (submission.kind === 'settled' && submission.outcome.ok) {
                            submitted.preboundLabel = explicitSeed.sourceLabel;
                            params.onApplying?.();
                            return await selection.result;
                        }
                        if (submission.kind === 'stale') return await selection.result;
                    }
                    params.onPresenting?.();
                    if (isFolderFileArrivedEventRefV1(initial.event.event.identity)) {
                        // The Machine is already chosen, so its folder is the one thing left to ask.
                        const { machineId } = initial.origin.machineTarget.target;
                        const saved = readInputPath(selection.form.getInput(), 'directoryPath');
                        const directoryPath = await openMachinePathBrowserModal({ machineId, serverId,
                            title: t('session.composerBanners.promptLink.chooseFolder'),
                            initialPath: typeof saved === 'string' ? saved
                                : resolveServerScopedMachine(storage.getState(), serverId, machineId)?.metadata?.homeDir ?? null,
                            signal: operationScope.signal });
                        if (directoryPath === null) {
                            selection.form.cancel();
                            return await selection.result;
                        }
                        params.onApplying?.();
                        selection.form.replaceInput({ ...selection.form.getInput(), v: 1, machineId, directoryPath });
                        const submission = await selection.form.submit();
                        if (submission.kind === 'settled' && !submission.outcome.ok) {
                            selection.form.cancel();
                            return { kind: 'unavailable', reason: 'invalid_input' } as const;
                        }
                        return await selection.result;
                    }
                    (params.present ?? presentActionInputForm)({
                        form: selection.form,
                        signal: operationScope.signal,
                        actionId: formatQualifiedPluginActionId(initial.event.setupAction.identity),
                        ...(surfaceHeading ? { heading: surfaceHeading } : {}),
                        ...(savedCheckField || homeField ? { onSubmitOptions: (readOption: ReadSubmittedActionOption) => {
                            submitted.check = savedCheckField ? readOption(savedCheckField.path) : undefined;
                            submitted.home = homeField ? readOption(homeField.path) : undefined;
                        } } : {}),
                        pickerContext: {
                            machineId: initial.actionSnapshot.host.machineId,
                            serverId: initial.actionSnapshot.host.serverId,
                            accountLifetime: params.accountLifetime,
                        },
                    });
                    return await selection.result;
                } finally {
                    selection.form.retire();
                }
            })()
            : selection.kind === 'direct'
                ? selection.result
                : selection;
        if (settled.kind === 'cancelled') return { kind: 'cancelled' };
        if (settled.kind === 'superseded') return settled;
        if (settled.kind === 'unavailable') {
            if ('failure' in settled && settled.failure) {
                const { ok: _ok, ...failure } = settled.failure;
                return { kind: 'unavailable', ...failure };
            }
            return { kind: 'unavailable', code: settled.reason, reason: settled.reason };
        }
        if (operationScope.signal.aborted) return { kind: 'unavailable' };

        const current = await load(initial.origin, initial.event);
        if ('kind' in current) return current;
        actionSnapshotRef.current = current.actionSnapshot;
        const submittedInput = reconstructPluginUiSelectedActionInput(settled);
        if (!submittedInput || operationScope.signal.aborted) return { kind: 'unavailable' };
        if (params.boundSetupInputPaths?.some(path => {
            const boundValue = readInputPath(seed?.setupInput, path);
            return boundValue === undefined || !sameStrictJsonValue(readInputPath(submittedInput, path), boundValue);
        })) {
            return { kind: 'unavailable', code: 'invalid_input', reason: 'invalid_input' };
        }
        // This app may know the Home by a local address; the watching computer compares its shared identity.
        const homeIdentityId = current.origin.origin.serverIdentityId;
        const input = homeField ? PluginUiJsonValueV1Schema.parse(writeInputPath(submittedInput, homeField.path, homeIdentityId)) : submittedInput;
        const dispatch = params.dispatch ?? dispatchPluginSurfaceAction;
        const requestId = randomUUID();
        const outcome = await dispatch({
            action: current.event.setupAction.identity,
            actionRequestId: requestId,
            input,
            resolveContributedAction: current.actionSnapshot.resolveContributedAction,
            contributedAction: {
                machineId: current.origin.machineTarget.target.machineId,
                serverId: current.origin.machineTarget.serverId,
            },
            signal: operationScope.signal,
            isCurrent: current.actionSnapshot.host.isCurrent,
        });
        if (operationScope.signal.aborted) return { kind: 'unavailable' };
        if (!outcome.ok) {
            // Health setup's typed feature refusal comes from the webhook preflight before enrollment.
            const refusedBeforeEnrollment = outcome.code === 'feature_unavailable' && outcome.effectAttempted !== true
                && arePluginContributionIdentitiesEqual(current.event.setupAction.identity, HEALTH_CHECK_SETUP_ACTION_REF_V1);
            handedSurfaceHold = refusedBeforeEnrollment && surfaceHold !== undefined;
            return {
                kind: 'unavailable',
                code: outcome.code,
                reason: outcome.reason,
                requestId: outcome.requestId ?? requestId,
                ...(outcome.message === undefined ? {} : { message: outcome.message }),
                ...(outcome.details === undefined ? {} : { details: outcome.details }),
                ...(outcome.failureCause === undefined ? {} : { failureCause: outcome.failureCause }),
                ...(outcome.effectAttempted === undefined ? {} : { effectAttempted: outcome.effectAttempted }),
                ...(outcome.retryable === undefined ? {} : { retryable: outcome.retryable }),
                ...(outcome.remediation === undefined ? {} : { remediation: outcome.remediation }),
                ...(surfaceHold && refusedBeforeEnrollment ? { surfaceHold } : {}),
            };
        }
        const source = validatePluginEventAutomationSetupResult({
            eligibleEvent: current.event,
            result: outcome.result,
        });
        if (source.kind !== 'available') return { kind: 'unavailable' };
        const sourceConfig = isSetupSurfaceObjectInput(source.result.sourceConfig) ? source.result.sourceConfig : {};
        const rawRoutingPolicy = sourceConfig.webhookRoutingPolicy;
        const parsedRoutingPolicy = rawRoutingPolicy === undefined ? null
            : PluginWebhookRoutingPolicyV1Schema.safeParse(rawRoutingPolicy);
        if (parsedRoutingPolicy && !parsedRoutingPolicy.success) return { kind: 'unavailable' };
        // A Watch's explicit delivery preference belongs to its setup Action.
        // The saved transport describes the previous binding, which may change here.
        const requestedTransport = source.result.observationOnly && source.result.webhookDelivery !== undefined
            ? undefined
            : params.observationTransport;
        if (source.result.webhookDelivery === 'disabled' && requestedTransport === 'durablePush') {
            return { kind: 'unavailable', code: 'webhook_endpoint_unavailable', reason: 'webhook_endpoint_unavailable' };
        }
        const sourceUsesWebhook = source.result.webhookDelivery === 'required'
            || (source.result.webhookDelivery === 'automatic' && requestedTransport === undefined);
        const webhookEndpointResult = requestedTransport === 'durablePush' || sourceUsesWebhook
            ? await (params.ensureWebhookEndpoint ?? ensurePluginEventAutomationWebhookEndpoint)({
                eligibleEvent: current.event,
                origin: current.origin,
                sourceInstanceId: source.result.sourceInstanceId,
                sourceConfig: source.result.sourceConfig,
                existingEndpoint: source.result.webhookEndpoint,
                webhookRoutingPolicy: parsedRoutingPolicy?.success ? parsedRoutingPolicy.data : undefined,
                accountLifetime: params.accountLifetime,
                signal: operationScope.signal,
            })
            : null;
        if (operationScope.signal.aborted) return { kind: 'unavailable' };
        const webhookEndpointUnavailable = webhookEndpointResult?.kind === 'unavailable';
        if (webhookEndpointUnavailable && (requestedTransport === 'durablePush' || source.result.webhookDelivery === 'required')) {
            const { failureCause, reason } = webhookEndpointResult;
            return { kind: 'unavailable', code: 'webhook_endpoint_unavailable', reason: reason ?? 'webhook_endpoint_unavailable',
                ...(failureCause ? { failureCause } : {}) };
        }
        const webhookEndpoint = webhookEndpointResult?.kind === 'available' ? webhookEndpointResult.endpoint : null;
        // The setup Action's delivery intent selects the existing push arm,
        // retaining the very same selected origin as its endpoint target.
        const selectsDurablePush = requestedTransport === 'durablePush'
            || (sourceUsesWebhook
                && supportsPluginEventAutomationObservationTransport(current.event, 'durablePush'));
        const selectedCheck = submitted.check;
        const savedCheck = selectedCheck ? SavedHealthTransitionSourceV1Schema.safeParse(source.result.sourceConfig) : null;
        const checkLabel = selectedCheck && savedCheck?.success && savedCheck.data.nativeSourceInstanceId === selectedCheck.value
            ? selectedCheck.label : undefined;
        // A selected check is more specific than its Home. Leave the check's own label in
        // place if its setup did not yield an exact named option.
        const homeLabel = !savedCheckField && homeField && submitted.home
            && isSetupSurfaceObjectInput(source.result.sourceConfig)
            && readInputPath(source.result.sourceConfig, homeField.path) === homeIdentityId
            ? submitted.home.label : undefined;
        const sourceLabel = submitted.preboundLabel ?? checkLabel ?? homeLabel;
        const displayLabel = sourceLabel === undefined ? null
            : AutomationEventSourceDisplayLabelV1Schema.safeParse(sourceLabel.normalize('NFC'));
        const connected = webhookEndpointResult?.kind === 'available' ? webhookEndpointResult.connected : undefined;
        const sourceChanged = params.initialSource?.sourceInstanceId !== source.result.sourceInstanceId;
        const sourceBecamePublic = params.initialSource?.strangersCanWrite === false
            && source.result.strangersCanWrite !== false;
        const draft = createPluginEventAutomationAuthoringDraft({
            eligibleEvent: current.event,
            setupResult: {
                ...source.result,
                ...(displayLabel?.success ? { displayLabel: displayLabel.data } : {}),
                ...(connected ? { webhookEndpoint: connected } : {}),
            },
            watcherOrigin: current.origin.origin,
            observation: selectsDurablePush && webhookEndpoint
                ? { kind: 'durablePush', webhookEndpointId: webhookEndpoint.webhookEndpointId }
                : requestedTransport === 'socket'
                    ? { kind: 'socket' }
                    : { kind: 'checkpointedPull' },
            filter: params.filter,
            maximumObservationAgeMs: params.maximumObservationAgeMs,
            defaultApprovalProfileId: current.event.event.automation.source.strangersCanWrite === true
                && (sourceChanged || (sourceBecamePublic && params.defaultApprovalProfileId == null))
                ? undefined : params.defaultApprovalProfileId,
        });
        if (!draft) return { kind: 'unavailable' };
        const trigger = buildPluginEventAutomationTriggerInput({
            eligibleEvents: [current.event], draft, watcherOrigin: current.origin.origin,
        });
        if (!trigger) return { kind: 'unavailable' };
        handedSurfaceHold = surfaceHold !== undefined;
        return {
            kind: 'configured',
            trigger,
            draft: Object.freeze({
                draft,
                resolveFreshWatcherOrigin: params.resolveExecutionOrigin,
            }),
            webhookEndpoint,
            ...(webhookEndpointUnavailable ? { webhookEndpointUnavailable: true as const } : {}),
            ...(surfaceHold ? { surfaceHold } : {}),
        };
    } catch {
        return { kind: 'unavailable' };
    } finally {
        if (!handedSurfaceHold) surfaceHold?.close();
        actionSnapshotRef.current = null;
        operationScope.abort();
        params.signal?.removeEventListener('abort', onExternalAbort);
        retirement.dispose();
    }
}
