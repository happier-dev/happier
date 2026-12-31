import type { PluginEventAutomationSetupSeed } from './pluginEventAutomationSetup';
import * as React from 'react';
import type { NativeSetupWatcherChoice, PluginEventAutomationSetupSurfaceHold, PluginEventAutomationSetupSurfaceRefusal, SetupSurfaceHeading } from './presentPluginEventAutomationSetupSurface';
import type { MachineAdministrationTargetV1 } from '@happier-dev/protocol/account/settings/machineAdministrationSelectionsV1';
import { useCurrentUiContextCommandBridge } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { fireAndForget } from '@/utils/system/fireAndForget';
import type { PluginUiOpenAutomationEventRequestV1 } from '@happier-dev/protocol/plugins/ui';
import { HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { MachineServiceHealthCheckSubjectV1Schema } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';
import { isFolderFileArrivedEventRefV1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';

import type { AutomationEventFilterV1 } from '@happier-dev/protocol/automations/automationEventFilterV1';
import type { DaemonContributionRegistryProjectionAutomationEligibleEventV1, PluginProjectionInstalledPackageV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { usePluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { readEligibleEventPluginName, readEligibleEventPresentation, type EligibleEventPresentation } from './pluginEventAutomationEventPresentation';
import { type PluginMachineExecutionOriginV1, arePluginMachineExecutionOriginsEqual, arePluginMachineMaterializationRefsEqual, getPluginMachineExecutionOriginRef } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';

import { loadDaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { PLUGIN_EVENT_AUTOMATION_SECTIONS } from '@/sync/domains/plugins/ui/projectionSections';
import type { DaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import type { DaemonMergedProjectionInputsState, DaemonMergedProjectionPhase } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { INTERNAL_TASK_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { LABELLED_TASK_EVENT_SEED_V1 } from '@happier-dev/protocol/workflows/builtins/taskWorkExamples';
import { buildTriageLabelledTaskQueuePageV1 } from '@happier-dev/triage-protocol/v1';
import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { executeInternalTaskHostAction } from '@/sync/ops/actions/internalTaskAction';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    buildPluginMachineExecutionOriginCandidates,
    buildPluginMachineSourceExecutionOriginCandidates,
    combinePluginMachineExecutionOriginCandidates,
    getPluginExecutionOriginCandidateOrigin,
    getPluginExecutionOriginCandidateVersion,
    isPluginMachineExecutionOriginCandidateSelectable,
    type PluginExecutionOriginCandidateV1,
} from '@/sync/domains/machines/administration/pluginExecutionOrigin';
import { resolveFreshPluginMachineExecutionOrigin } from '@/sync/domains/machines/administration/usePluginExecutionOriginSelection';
import { machineAdministrationTargetKey } from '@/sync/domains/machines/administration/targetSelection';
import { resolveFleetSnapshotMachineRejection } from '@/sync/domains/machines/administration/fleetUnion';
import { readCurrentAppShellPluginUiExecutionOriginCandidates, subscribeCommittedAppShellPluginUiExecutionOriginCandidates } from '@/components/appShell/plugins/committedPluginUiProjection';
import { isOwnedCheckMachine } from '@/sync/domains/machines/reachability/useOwnedCheckMachine';
import {
    EVENT_OBSERVER_BINDING_UNAVAILABLE,
    readMissingPluginEventCatalogFailure,
    EVENT_WATCHER_NOT_OWNED,
    isEnvironmentEventSource,
    readPluginEventAutomationWatcherFailure,
    readSeededPluginEventAutomationSetupFailure,
    resolvePluginEventAutomationObserverMaterialization,
    watcherFailure,
    type PluginEventAutomationWatcherFailure,
} from './pluginEventAutomationObservationBinding';
import { isPersistentMachine } from '@happier-dev/protocol/machines/machineKind';
import {
    useAllProfileMachineInventorySnapshots,
    type MachineInventoryFactsSelector,
} from '@/sync/domains/machines/useMachineInventorySnapshots';
import {
    isLiveMachineInventoryRow,
    readMachineInventoryRowReadiness,
} from '@/sync/domains/machines/resolveServerScopedMachines';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import {
    classifyUnavailablePluginRelease,
    usePluginAccountAvailabilityReader,
} from '@/sync/domains/plugins/availability/projection';
import {
    arePluginContributionIdentitiesEqual,
    arePluginEventAutomationSelectionsCompatible,
    arePluginEventAutomationSourceSelectionsCompatible,
    matchesPluginEventAutomationSourceContract,
    resolveUniquePluginEventAutomationEligibleEvent,
} from '@/sync/domains/automations/pluginEventAutomationCurrentness';

import {
    buildPluginEventAutomationTriggerInput,
    createPluginEventAutomationAuthoringDraft,
    resolveCurrentPluginEventAutomationEligibleEvent,
    supportsPluginEventAutomationObservationTransport,
    type PluginEventAutomationCreateDraft,
    type PluginEventAutomationObservationDraft,
} from './pluginEventAutomationDraft';
import {
    applyRefreshedPluginEventAutomationWebhookEndpoint,
    ensurePluginEventAutomationWebhookEndpoint,
    readPluginEventAutomationWebhookEndpoint,
    type PluginEventAutomationWebhookEndpointBinding,
    type PluginEventAutomationWebhookEndpoint,
} from './pluginEventAutomationWebhookEndpoint';
import { useGithubHomeAppDelivery, type GithubHomeAppApproval } from './githubHomeAppDelivery';
import { useAutomationEventFilterDraft } from './useAutomationEventFilterDraft';
import { parseConversationConnectionWebhookSourceInstanceIdV1 } from '@happier-dev/channels-protocol/v1';
import type { PluginEventAutomationEditSeed } from '@/sync/domains/automations/pluginEventAutomationEditSeed';
import {
    readPluginEventAutomationFilterClauses,
    type PluginEventAutomationFilterClauseDraft,
} from './pluginEventAutomationFilterBuilder';
import {
    type PluginEventAutomationPayloadBrowser,
} from './pluginEventAutomationPayloadBrowser';
import {
    arePluginEventAutomationEligibleSetupPresentationsEqual as sameEligibleEvent,
    configurePluginEventAutomationSetup,
    getPluginEventAutomationEligibleSetupPresentationKey as eventPresentationKey,
    type PluginEventAutomationSetupFailure,
} from './pluginEventAutomationSetup';

export type PluginEventAutomationComposerSourceStatus =
    | 'idle'
    | 'settingUp'
    | 'applying'
    | 'configured'
    | 'unavailable';

export type PluginEventAutomationWatcherRow =
    | Readonly<{ candidate: PluginExecutionOriginCandidateV1 }>
    | Readonly<{ target: MachineAdministrationTargetV1; failure: PluginEventAutomationWatcherFailure }>;


type WebhookEndpointRefreshRequest = Readonly<{
    generation: number;
    setupScope: AbortController;
}>;

type NativeSourceConfigured = Readonly<{
    kind: 'configured';
    trigger: NonNullable<ReturnType<typeof buildPluginEventAutomationTriggerInput>>;
}>;
type NativeSourceCancelled = Readonly<{ kind: 'cancelled' }>;
export type NewNativeSourceSetup = Readonly<{
    seed: PluginEventAutomationSetupSeed;
    /** What the host calls this setup (Add check); the Event's trigger title otherwise. */
    heading?: SetupSurfaceHeading;
    /** Writes the configured source while its sheet stays open; a returned refusal goes back to the open draft. */
    onSettled: (settlement: (NativeSourceConfigured & Readonly<{ observationOnly: Readonly<{ kind: 'observationOnly' }> }>)
        | NativeSourceCancelled) => void | Promise<PluginEventAutomationSetupSurfaceRefusal | undefined>;
}>;

/**
 * Presentation facts for one daemon-declared Event plugin. The composer only
 * reflects projection/account currentness here; it never derives a parallel
 * plugin catalog, install state, or brand byte source.
 */
export type PluginEventAutomationPluginPresentation = Readonly<{
    eventKey: string;
    /** The plugin's display name; null when this client has none to show (never the raw plugin id). */
    displayName: string | null;
    availability: 'loading' | 'available' | 'unavailable';
    installedPackage: PluginProjectionInstalledPackageV2 | null;
    expectedOccurrenceId: string | null;
    machineId: string | null;
    serverId: string | null;
    accountLifetime: ActiveServerAccountScopeLifetime | null;
    isCurrent: () => boolean;
}>;

const RETIRED_SETUP_FAILURE = {
    code: 'event_retired', reason: 'event_retired', retryable: true, remediation: { kind: 'retry' },
} satisfies PluginEventAutomationSetupFailure;

export type PluginEventAutomationComposerModel = Readonly<{
    eligibleEvents: readonly DaemonContributionRegistryProjectionAutomationEligibleEventV1[];
    /** Same-scope cached choices to display while the catalog reader refreshes its answer. */
    retainedEventOptions?: readonly DaemonContributionRegistryProjectionAutomationEligibleEventV1[];
    eventCatalogStatus: 'idle' | 'loading' | 'ready' | 'unavailable';
    /** The Machine whose catalog this is, so an empty catalog can name it and offer that Machine's Store. */
    catalogMachineId?: string | null;
    catalogServerId?: string | null;
    selectedEvent: DaemonContributionRegistryProjectionAutomationEligibleEventV1 | null;
    /** The current catalog still admits this selected setup presentation. */
    hasCurrentSetupEvent?: boolean;
    /** Qualified intent only; never an admitted Event descriptor. */
    pendingEventRef?: Readonly<{ pluginId: string; localId: string }> | null;
    selectEvent: (event: DaemonContributionRegistryProjectionAutomationEligibleEventV1) => void;
    getPluginPresentation: (
        event: DaemonContributionRegistryProjectionAutomationEligibleEventV1,
    ) => PluginEventAutomationPluginPresentation;
    /** The Event's localized name and description from the catalog descriptors. */
    getEventPresentation: (
        event: DaemonContributionRegistryProjectionAutomationEligibleEventV1,
    ) => EligibleEventPresentation;
    sourceStatus: PluginEventAutomationComposerSourceStatus;
    sourceFailure: PluginEventAutomationSetupFailure | null;
    labelledTaskQueue?: Readonly<{
        matches: Readonly<{ count: number; href: string }> | null;
        includeExisting: boolean;
        setIncludeExisting: (enabled: boolean) => void;
    }>;
    sourceDisplayLabel: string | null;
    sourceInstanceId: string | null;
    configureSource: () => void;
    /** The Event's setup form is open and says its own opening and saving. */
    setupSheetOpen?: boolean;
    /**
     * The transports the selected Event declares. The composer offers a choice
     * only where the declaration does; it never invents an arm the Event's own
     * source contract cannot serve.
     */
    availableObservationTransports: readonly PluginEventAutomationObservationDraft['kind'][];
    observationTransport: PluginEventAutomationObservationDraft['kind'];
    setObservationTransport: (kind: PluginEventAutomationObservationDraft['kind']) => void;
    /** This Home states that it receives no webhooks, for an Event that could arrive by one. */
    webhooksOff?: boolean;
    /** Webhook delivery through this Home's own GitHub App; absent where the Home or the Event has none. */
    homeApp?: Readonly<{ selected: boolean; select: () => void; approval: GithubHomeAppApproval | null }> | null;
    /**
     * Disclosed once, by the ensure that configured the durable-push source.
     * The user must carry the URL and secret to the provider by hand, so the
     * composer keeps them visible until the source is reconfigured.
     */
    webhookEndpoint: PluginEventAutomationWebhookEndpoint | null;
    /** Current saved endpoint placement, read by the incumbent endpoint owner before catalog loading. */
    seededObservationMachineId?: string | null;
    /**
     * Re-reads the ensured endpoint's readiness through the same canonical
     * webhook owner. Provider configuration happens outside this composer, so
     * without a recheck the readiness the composer showed at ensure time would
     * be the only one it ever showed. It is `null` while there is no ensured
     * endpoint to reread, and never a submission prerequisite.
     */
    refreshWebhookEndpoint: (() => void) | null;
    webhookEndpointRefreshing: boolean;
    watcherCandidates: readonly PluginExecutionOriginCandidateV1[];
    folderWatcherRows?: readonly PluginEventAutomationWatcherRow[];
    nativeSetupProjectionTargets?: readonly MachineAdministrationTargetV1[];
    seededWatcherDiscoveryPending?: boolean;
    /** Sole row failure/remedy facts. Consumers match origin; they never re-derive from candidates. */
    watcherFailures?: readonly (PluginEventAutomationWatcherFailure & Readonly<{ origin: PluginMachineExecutionOriginV1 }>)[];
    selectedWatcherOrigin: PluginMachineExecutionOriginV1 | null;
    selectWatcher: (candidate: PluginExecutionOriginCandidateV1) => void;
    approvalProfileChoice?: Readonly<{
        scope: ServerAccountScope;
        value: string | null | undefined;
        /** Strangers can write to this source, so the person says once how its runs start. */
        strangersCanWrite: boolean;
        onChange: (value: string | null) => void;
    }>;
    payloadBrowser: PluginEventAutomationPayloadBrowser;
    filterClauses: readonly PluginEventAutomationFilterClauseDraft[];
    addFilterClause: () => void;
    removeFilterClause: (id: string) => void;
    setFilterClauseField: (id: string, field: string) => void;
    setFilterClauseOperator: (id: string, op: PluginEventAutomationFilterClauseDraft['op']) => void;
    setFilterClauseValueText: (id: string, valueText: string) => void;
    filterValid: boolean;
    maximumObservationAgeMsText: string;
    setMaximumObservationAgeMsText: (value: string) => void;
    maximumObservationAgeMsValid: boolean;
    /** Non-persisted strict writer input; null until every owner-local fact is valid/current. */
    createDraft: PluginEventAutomationCreateDraft | null;
    /**
     * Discards source facts whose materialization/currentness failed at the
     * final completion boundary. The incumbent source owner performs the
     * reset so the row returns to a recoverable configuration state.
     */
    invalidateConfiguredSource: () => void;
    revision: number;
}>;

type PluginEventAutomationPresentationState = Readonly<{
    projectionPhase: DaemonMergedProjectionPhase;
    projectionInputs: DaemonMergedProjectionInputs | null;
    eligibleEvents: readonly DaemonContributionRegistryProjectionAutomationEligibleEventV1[];
    machineId: string | null;
    serverId: string | null;
    accountLifetime: ActiveServerAccountScopeLifetime | null;
}>;

type PluginEventAutomationPluginPresentationFacts = Omit<
    PluginEventAutomationPluginPresentation,
    'isCurrent'
>;

function readPluginEventAutomationPluginPresentationFacts(
    state: PluginEventAutomationPresentationState,
    event: DaemonContributionRegistryProjectionAutomationEligibleEventV1,
): PluginEventAutomationPluginPresentationFacts {
    const currentEvent = resolveExactSetupEvent(state.eligibleEvents, event);
    const pluginId = event.event.identity.pluginId;
    const projectionEntry = state.projectionInputs?.pluginProjectionById[pluginId] ?? null;
    const candidatePackage = state.projectionInputs?.pluginProjectionV2?.installedPackagesById[pluginId] ?? null;
    const installedPackage = candidatePackage?.id === pluginId ? candidatePackage : null;
    const expectedOccurrenceId = currentEvent?.event.occurrenceId ?? null;
    const hasCurrentTarget = typeof state.machineId === 'string' && state.machineId.trim().length > 0;
    const available = state.projectionPhase === 'ready'
        && state.projectionInputs?.automationEligibleEvents !== undefined
        && currentEvent !== null
        && hasCurrentTarget
        && state.accountLifetime?.isCurrent() === true
        && installedPackage?.enabled === true
        && projectionEntry?.enabled === true
        && expectedOccurrenceId !== null;

    return Object.freeze({
        eventKey: eventPresentationKey(event),
        displayName: readEligibleEventPluginName(state.projectionInputs, pluginId),
        availability: state.projectionPhase === 'loading' ? 'loading' : available ? 'available' : 'unavailable',
        // The package-brand owner must never receive an unavailable or stale
        // package binding merely to paint decorative chrome.
        installedPackage: available ? installedPackage : null,
        expectedOccurrenceId: available ? expectedOccurrenceId : null,
        machineId: state.machineId,
        serverId: state.serverId,
        accountLifetime: state.accountLifetime,
    });
}

function resolveExactSetupEvent(
    eligibleEvents: readonly DaemonContributionRegistryProjectionAutomationEligibleEventV1[],
    desired: DaemonContributionRegistryProjectionAutomationEligibleEventV1,
): DaemonContributionRegistryProjectionAutomationEligibleEventV1 | null {
    const current = resolveUniquePluginEventAutomationEligibleEvent(eligibleEvents, desired.event.identity);
    return current && sameEligibleEvent(current, desired) ? current : null;
}

function resolveCurrentEligibleEventForEditSeed(params: Readonly<{
    eligibleEvents: readonly DaemonContributionRegistryProjectionAutomationEligibleEventV1[];
    seed: PluginEventAutomationEditSeed;
}>): DaemonContributionRegistryProjectionAutomationEligibleEventV1 | null {
    const current = resolveUniquePluginEventAutomationEligibleEvent(params.eligibleEvents, params.seed.eventRef);
    return current && matchesPluginEventAutomationSourceContract(current, params.seed.source.sourceContractVersion)
        && current.event.automation.source.supportedObservationTransports.includes(params.seed.observation.kind)
        ? current : null;
}

function readMaximumObservationAgeMs(value: string): Readonly<{
    value: number | null;
    valid: boolean;
}> {
    const normalized = value.trim();
    if (!normalized) return { value: null, valid: true };
    if (!/^(0|[1-9][0-9]*)$/.test(normalized)) return { value: null, valid: false };
    const parsed = Number(normalized);
    return Number.isSafeInteger(parsed)
        ? { value: parsed, valid: true }
        : { value: null, valid: false };
}

/**
 * The Event-specific part of the ordinary new-session Automation composer.
 * It reads the one daemon-projected cold Event catalog, borrows the generic
 * exact no-invoke Action form, and leaves durable writing to the incumbent
 * Automation API/store owner.
 */
const selectAutomationWatcherMachineFacts: MachineInventoryFactsSelector = (machine, _scope, _nowMs, availability) => [
    isPersistentMachine(machine),
    isLiveMachineInventoryRow(machine, true),
    readMachineInventoryRowReadiness(machine),
    availability,
    machine.availability?.kind ?? null,
    machine.isShared === true,
];

export function canMoveSavedPluginEventWebhook(seed: PluginEventAutomationEditSeed | null): boolean {
    const observation = seed?.observation;
    return observation?.kind === 'durablePush'
        && parseConversationConnectionWebhookSourceInstanceIdV1(observation.webhookRoutingSourceInstanceId) === null;
}

export function usePluginEventAutomationComposer(params: Readonly<{
    machineId: string | null;
    serverId: string | null;
    accountLifetime?: ActiveServerAccountScopeLifetime | null;
    projectionPhase: DaemonMergedProjectionPhase;
    projectionInputs: DaemonMergedProjectionInputs | null;
    projectionFailureReason?: DaemonMergedProjectionInputsState['failureReason'];
    initialEditSeed?: PluginEventAutomationEditSeed | null;
    /** The original private value, published once when the existing edit seed is applied. */
    onEditSeedApplied?: (trigger: NonNullable<ReturnType<typeof buildPluginEventAutomationTriggerInput>>, seed: PluginEventAutomationEditSeed) => void;
    initialEventRef?: Readonly<{ pluginId: string; localId: string }> | null;
    initialSetupSeed?: PluginEventAutomationSetupSeed;
    newSourceSetup?: NewNativeSourceSetup;
    /** This host can save an Event as a standalone observation with no Run target. */
    allowsObservationOnly?: boolean;
    /** Observe submission of the native form in a direct saved-source edit. */
    savedSourceSetup?: Readonly<{
        input: NonNullable<PluginUiOpenAutomationEventRequestV1['setupInput']>;
        chooseWatcher: boolean;
        onSettled: (settlement: NativeSourceConfigured | NativeSourceCancelled) => void;
        /** What the host calls this edit (Edit check); the Event's trigger title otherwise. */
        heading?: SetupSurfaceHeading;
    }>;
    /** The surface's Machine (a workflow's Runs on): a new Event watches from its installation unless the person picks another. */
    defaultWatcherMachineId?: string | null;
}>): PluginEventAutomationComposerModel {
    const commandBridge = useCurrentUiContextCommandBridge();
    const addressedLifetime = params.accountLifetime;
    const accountLifetime = addressedLifetime === undefined ? captureActiveServerAccountScopeLifetime() : addressedLifetime;
    const { executeValue: executeWebhookAction } = useMountedActionExecution(accountLifetime?.scope, { accountLifetime: addressedLifetime });
    const availabilityReader = usePluginAccountAvailabilityReader(addressedLifetime === undefined ? undefined : addressedLifetime?.scope ?? null,
        undefined, { addressedCensus: addressedLifetime !== undefined });
    const classifyRelease = availabilityReader?.classifyRelease ?? classifyUnavailablePluginRelease;
    const initialEditSeed = params.initialEditSeed ?? null;
    const isOrdinaryEdit = params.savedSourceSetup === undefined;
    const canMoveSavedWebhook = isOrdinaryEdit && canMoveSavedPluginEventWebhook(initialEditSeed);
    // A durable-push edit re-reads its already-ensured endpoint through the
    // canonical webhook owner. That owner keeps the endpoint's exact target
    // materialization and public URL, so the Automation projection never
    // duplicates them and an ordinary edit never re-ensures a credential.
    const [seededWebhookRead, setSeededWebhookRead] = React.useState<
        Readonly<{ binding: PluginEventAutomationWebhookEndpointBinding; accountLifetime: ActiveServerAccountScopeLifetime }> | null
    >(null);
    const seedObservation = initialEditSeed?.observation;
    const seededWebhookBinding = seededWebhookRead !== null && seededWebhookRead.accountLifetime === accountLifetime
        && accountLifetime?.isCurrent()
        && seedObservation?.kind === 'durablePush'
        && seededWebhookRead.binding.endpoint.webhookEndpointId === seedObservation.webhookEndpointId
        && seededWebhookRead.binding.sourceInstanceId === seedObservation.webhookRoutingSourceInstanceId
        && seededWebhookRead.binding.targetMaterialization.pluginId === initialEditSeed?.eventRef.pluginId
        ? seededWebhookRead.binding : null;
    const initialSetupSeed = params.newSourceSetup?.seed ?? params.initialSetupSeed;
    const movingSavedSource = params.savedSourceSetup?.chooseWatcher === true;
    const canChooseSavedWatcher = initialEditSeed !== null && isOrdinaryEdit
        && (seedObservation?.kind !== 'durablePush' || (canMoveSavedWebhook && seededWebhookBinding !== null));
    const initialEventRef = params.initialEventRef ?? initialSetupSeed?.eventRef
        ?? (movingSavedSource || canChooseSavedWatcher ? initialEditSeed?.eventRef : null) ?? null;
    const [selectedEvent, setSelectedEvent] = React.useState<DaemonContributionRegistryProjectionAutomationEligibleEventV1 | null>(null);
    const setupEventRef = selectedEvent?.event.identity ?? initialEventRef;
    const serviceCheckSubject = React.useMemo(() => setupEventRef && initialSetupSeed
        && arePluginContributionIdentitiesEqual(setupEventRef, HEALTH_CHECK_EVENT_REFS_V1.status)
        && arePluginContributionIdentitiesEqual(initialSetupSeed.eventRef, setupEventRef)
        ? MachineServiceHealthCheckSubjectV1Schema.safeParse(initialSetupSeed.setupInput?.subject).data
        : undefined, [initialSetupSeed, setupEventRef]);
    const selectedEventRef = React.useRef(selectedEvent);
    selectedEventRef.current = selectedEvent;
    const watcherPluginId = selectedEvent?.event.identity.pluginId ?? initialEditSeed?.eventRef.pluginId ?? initialEventRef?.pluginId ?? '';
    const needsMachineSnapshots = Boolean(watcherPluginId || params.newSourceSetup);
    const machineSnapshots = useAllProfileMachineInventorySnapshots(
        needsMachineSnapshots,
        undefined,
        selectAutomationWatcherMachineFacts,
    );
    const [configuredSetup, setConfiguredSetup] = React.useState<PluginEventAutomationCreateDraft | null>(null);
    // An override survives reconfiguring the same source. Absence preserves the persisted choice.
    const [approvalProfileOverride, setApprovalProfileOverride] = React.useState<Readonly<{ value: string | null }> | null>(null);
    const chooseApprovalProfile = React.useCallback((value: string | null) => setApprovalProfileOverride({ value }), []);
    const [sourceStatus, setSourceStatus] = React.useState<PluginEventAutomationComposerSourceStatus>('idle');
    // Whether the setup sheet stands over the host: while it does, it says its own state and the host says nothing.
    const [setupSheetOpen, setSetupSheetOpen] = React.useState(false);
    const admittedSetupRef = React.useRef<Readonly<{
        event: DaemonContributionRegistryProjectionAutomationEligibleEventV1;
        retire: () => void;
    }> | null>(null);
    const [sourceFailure, setSourceFailure] = React.useState<PluginEventAutomationSetupFailure | null>(null);
    const [observationTransport, setObservationTransportState] = React.useState<
        PluginEventAutomationObservationDraft['kind'] | null
    >(null);
    const [homeAppChosen, setHomeAppChosen] = React.useState<boolean | null>(null);
    const [webhookEndpoint, setWebhookEndpoint] = React.useState<PluginEventAutomationWebhookEndpoint | null>(null);
    const [webhookEndpointRefreshing, setWebhookEndpointRefreshing] = React.useState(false);
    const nextWebhookEndpointRefreshGenerationRef = React.useRef(0);
    const activeWebhookEndpointRefreshRef = React.useRef<WebhookEndpointRefreshRequest | null>(null);
    // The configured source, its ensured endpoint, and the one-time secret that
    // endpoint disclosed belong to the Account they were ensured for. The
    // composer tree stays mounted across an ordinary Account change, so
    // aborting in-flight setup is not enough: the already-configured
    // credential must be erased.
    const eraseConfiguredSource = React.useCallback(() => {
        setConfiguredSetup(null);
        setWebhookEndpoint(null);
        setSeededWebhookRead(null);
        setSourceStatus('idle');
        setSourceFailure(null);
    }, []);
    React.useEffect(() => {
        const retirement = accountLifetime?.onRetire(eraseConfiguredSource);
        return () => retirement?.dispose();
    }, [accountLifetime, eraseConfiguredSource]);
    // The Account the configured source belongs to. Erasing during render
    // rather than only from the retirement callback matters: the successor
    // Account's lifetime can be captured here before the predecessor's callback
    // has run, and by then `isCurrent()` already names the SUCCESSOR, so a
    // currentness check alone would keep disclosing the predecessor's
    // credential.
    //
    // Only the Account is a boundary here. The endpoint is ensured against the
    // Account plus the watcher materialization this composer selected, so a
    // watcher change is already erased by `selectWatcher`, and an out-of-date
    // binding already stops disclosing the credential through the presentation
    // currentness gate. `params.serverId`/`params.machineId` are the `/new`
    // screen's own target selections, which name neither. Erasing on those
    // would destroy an already-disclosed ONE-TIME secret — and, on an edit,
    // permanently strand the form, because the seed effect latches on
    // `appliedEditSeed` and cannot restore what it erased.
    const [selectedWatcherOrigin, setSelectedWatcherOrigin] = React.useState<PluginMachineExecutionOriginV1 | null>(null);
    const pendingWatcherCatalogMachineRef = React.useRef<string | null>(null);
    const [nativeSetupResume, setNativeSetupResume] = React.useState<Readonly<{
        machineId: string;
        input: Readonly<Record<string, unknown>>;
    }> | null>(null);
    const [configuredSourceAccount, setConfiguredSourceAccount] = React.useState(accountLifetime);
    if (configuredSourceAccount !== accountLifetime) {
        setConfiguredSourceAccount(accountLifetime);
        setSelectedWatcherOrigin(null);
        pendingWatcherCatalogMachineRef.current = null;
        setNativeSetupResume(null);
        setApprovalProfileOverride(null);
        eraseConfiguredSource();
    }
    const [maximumObservationAgeMsText, setMaximumObservationAgeMsText] = React.useState('');
    const [revision, advanceRevision] = React.useReducer((value: number) => value + 1, 0);
    const appliedActivityIntentRef = React.useRef(false);
    const eligibleEvents = React.useMemo(() => (
        params.projectionPhase === 'ready' && params.projectionInputs?.automationEligibleEvents
            ? params.projectionInputs.automationEligibleEvents
            : []
    ), [params.projectionInputs?.automationEligibleEvents, params.projectionPhase]);
    const currentSetupEvent = React.useMemo(() => selectedEvent
        ? resolveExactSetupEvent(eligibleEvents, selectedEvent) : null,
    [eligibleEvents, selectedEvent]);
    const newSourceSetup = params.newSourceSetup !== undefined;
    React.useEffect(() => {
        // A pending catalog cannot withdraw the retained Event or its configured source.
        if (params.projectionPhase === 'loading') return;
        const selected = selectedEventRef.current;
        if (!selected) return;
        const watcherCatalogMachine = pendingWatcherCatalogMachineRef.current;
        if (watcherCatalogMachine && (params.machineId !== watcherCatalogMachine || params.projectionPhase === 'idle')) return;
        const current = resolveUniquePluginEventAutomationEligibleEvent(eligibleEvents, selected.event.identity);
        const compareSelections = watcherCatalogMachine || nativeSetupResume
            ? arePluginEventAutomationSourceSelectionsCompatible
            : arePluginEventAutomationSelectionsCompatible;
        const compatible = current && compareSelections(current, selected) ? current : null;
        if (watcherCatalogMachine) pendingWatcherCatalogMachineRef.current = null;

        const catalogFailure = () => readMissingPluginEventCatalogFailure(
            params.projectionInputs?.pluginProjectionById[selected.event.identity.pluginId],
        );
        if (!compatible || (watcherCatalogMachine && !(initialEditSeed && selectedWatcherOrigin
            && matchesPluginEventAutomationSourceContract(compatible, initialEditSeed.source.sourceContractVersion)
            && compatible.event.automation.source.supportedObservationTransports.includes(initialEditSeed.observation.kind)
            && resolvePluginEventAutomationObserverMaterialization(compatible, selectedWatcherOrigin)))) {
            if (newSourceSetup) appliedActivityIntentRef.current = false;
            setSelectedEvent(null);
            setConfiguredSetup(null);
            setSourceStatus('unavailable');
            setSourceFailure(catalogFailure());
            setWebhookEndpoint(null);
            advanceRevision();
            return;
        }

        if (sameEligibleEvent(compatible, selected)) return;
        setSelectedEvent(compatible);
        if (configuredSetup) {
            const previous = configuredSetup.draft;
            const observer = resolvePluginEventAutomationObserverMaterialization(compatible, previous.watcherOrigin);
            const sameObserver = observer && arePluginMachineMaterializationRefsEqual(observer, previous.observerMaterializationRef);
            const draft = sameObserver ? createPluginEventAutomationAuthoringDraft({
                ...previous,
                eligibleEvent: compatible,
                setupResult: previous.source,
            }) : null;
            if (draft) {
                setConfiguredSetup({ ...configuredSetup, draft });
            } else {
                setConfiguredSetup(null);
                setWebhookEndpoint(null);
                setSourceStatus('unavailable');
                setSourceFailure(sameObserver ? catalogFailure() : EVENT_OBSERVER_BINDING_UNAVAILABLE);
                return advanceRevision();
            }
        }
        const admitted = admittedSetupRef.current;
        if (admitted && !sameEligibleEvent(compatible, admitted.event)) {
            admittedSetupRef.current = null;
            admitted.retire();
            setSourceStatus('unavailable');
            setSourceFailure(RETIRED_SETUP_FAILURE);
        }
        advanceRevision();
    }, [configuredSetup, eligibleEvents, initialEditSeed, nativeSetupResume, newSourceSetup, params.machineId, params.projectionInputs,
        params.projectionPhase, selectedWatcherOrigin]);
    const eventCatalogStatus = params.projectionPhase === 'ready'
        && params.projectionInputs?.automationEligibleEvents !== undefined
        ? 'ready' as const
        : params.projectionPhase === 'idle' ? 'idle' as const
        : params.projectionPhase === 'loading' ? 'loading' as const : 'unavailable' as const;
    const presentationStateRef = React.useRef<PluginEventAutomationPresentationState | null>(null);
    presentationStateRef.current = {
        projectionPhase: params.projectionPhase,
        projectionInputs: params.projectionInputs,
        eligibleEvents,
        machineId: params.machineId,
        serverId: params.serverId,
        accountLifetime,
    };
    const getPluginPresentation = React.useCallback((event: DaemonContributionRegistryProjectionAutomationEligibleEventV1) => {
        const currentState = presentationStateRef.current;
        const facts = currentState
            ? readPluginEventAutomationPluginPresentationFacts(currentState, event)
            : null;
        if (!facts) {
            return Object.freeze({
                eventKey: eventPresentationKey(event),
                displayName: null,
                availability: 'unavailable' as const,
                installedPackage: null,
                expectedOccurrenceId: null,
                machineId: null,
                serverId: null,
                accountLifetime: null,
                isCurrent: () => false,
            });
        }
        return Object.freeze({
            ...facts,
            isCurrent: () => {
                const latest = presentationStateRef.current;
                if (!latest) return false;
                const current = readPluginEventAutomationPluginPresentationFacts(latest, event);
                return current.availability === 'available'
                    && current.eventKey === facts.eventKey;
            },
        });
    }, []);

    const localizeEventText = usePluginLocalizedTextResolver({
        projection: params.projectionPhase === 'ready' ? params.projectionInputs?.pluginUiProjection ?? null : null,
    });
    const getEventPresentation = React.useCallback(
        (event: DaemonContributionRegistryProjectionAutomationEligibleEventV1) => readEligibleEventPresentation(event, localizeEventText),
        [localizeEventText],
    );

    const materializationAdmission = React.useMemo(
        () => availabilityReader?.readMaterializations() ?? null,
        [availabilityReader],
    );
    const monitoringMachineId = nativeSetupResume?.machineId ?? (initialSetupSeed && (!selectedEvent
        || arePluginContributionIdentitiesEqual(initialSetupSeed.eventRef, selectedEvent.event.identity))
        ? initialSetupSeed.monitoringMachineId : undefined);
    React.useEffect(() => {
        if (!watcherPluginId || !monitoringMachineId || !availabilityReader) return;
        fireAndForget(availabilityReader.ensureAutomationEventDeclarations({ pluginId: watcherPluginId, machineId: monitoringMachineId }), {
            tag: 'PluginAvailability.seedEventDeclarations',
        });
    }, [availabilityReader, monitoringMachineId, watcherPluginId]);
    const readWatcherFacts = React.useCallback(() => readCurrentAppShellPluginUiExecutionOriginCandidates(watcherPluginId), [watcherPluginId]);
    const subscribeWatcherFacts = React.useCallback((listener: () => void) => watcherPluginId
        ? subscribeCommittedAppShellPluginUiExecutionOriginCandidates(watcherPluginId, listener) : () => {}, [watcherPluginId]);
    const suppliedWatcherFacts = React.useSyncExternalStore(subscribeWatcherFacts, readWatcherFacts, readWatcherFacts);
    /** Whether this person owns the watcher's Machine; `null` while the Home hasn't named that Machine. */
    const readWatcherOwned = React.useCallback((candidate: PluginExecutionOriginCandidateV1) => {
        const origin = getPluginExecutionOriginCandidateOrigin(candidate);
        const { machineId } = getPluginMachineExecutionOriginRef(origin);
        const machine = machineSnapshots.flatMap(snapshot => snapshot.kind === 'resolved'
            && snapshot.serverIdentityId === origin.serverIdentityId ? snapshot.machines : []).find(row => row.id === machineId);
        return machine ? isOwnedCheckMachine(machine) : null;
    }, [machineSnapshots]);
    const executionOriginCandidates = React.useMemo(() => {
        const candidates = combinePluginMachineExecutionOriginCandidates(buildPluginMachineExecutionOriginCandidates({
            pluginId: watcherPluginId,
            materializations: materializationAdmission?.kind === 'available' ? materializationAdmission.materializations : [],
            machineSnapshots,
            classifyRelease,
            machineRejections: suppliedWatcherFacts.machineRejections,
        }), buildPluginMachineSourceExecutionOriginCandidates({ pluginId: watcherPluginId,
            sources: suppliedWatcherFacts.sourceCandidates, machineSnapshots }));
        // A service-scoped check is saved to the person's Account and needs a watcher they own.
        return serviceCheckSubject ? candidates.filter(candidate => readWatcherOwned(candidate) === true) : candidates;
    }, [
        classifyRelease,
        readWatcherOwned,
        machineSnapshots,
        materializationAdmission,
        serviceCheckSubject,
        suppliedWatcherFacts,
        watcherPluginId,
    ]);
    const editSeedEvent = React.useMemo(() => initialEditSeed
        ? resolveCurrentEligibleEventForEditSeed({ eligibleEvents, seed: initialEditSeed })
        : null, [eligibleEvents, initialEditSeed]);
    // Restoring an existing source needs its current Event to classify watchers
    // before restoration can select that Event in the editor.
    const watcherEvent = selectedEvent ?? editSeedEvent;
    const watcherCandidates = React.useMemo(() => {
        if (!monitoringMachineId) return executionOriginCandidates;
        const controllerMachineId = monitoringMachineId;
        const serverId = params.serverId;
        const server = serverId ? machineSnapshots.find(snapshot => snapshot.kind === 'resolved'
            && areServerProfileIdentifiersEquivalent(snapshot.profileId, serverId)) : null;
        if (!controllerMachineId || server?.kind !== 'resolved' || !watcherEvent) return [];
        // The Account inventory knows only this person's own Machines. On a shared controller the Event
        // that Machine published decides, through the observer check below.
        const isShared = server.machines.some(machine => machine.id === controllerMachineId && machine.isShared === true);
        return executionOriginCandidates.filter(candidate => {
            const origin = getPluginExecutionOriginCandidateOrigin(candidate);
            return origin.serverIdentityId === server.serverIdentityId
                && getPluginMachineExecutionOriginRef(origin).machineId === controllerMachineId
                && (isShared || availabilityReader?.readCurrentAutomationEventContribution({
                    pluginId: watcherEvent.event.identity.pluginId,
                    version: getPluginExecutionOriginCandidateVersion(candidate),
                    eventLocalId: watcherEvent.event.identity.localId,
                    sourceContractVersion: watcherEvent.event.automation.source.sourceContractVersion,
                    machineId: getPluginMachineExecutionOriginRef(origin).machineId,
                }) != null);
        });
    }, [availabilityReader, executionOriginCandidates, machineSnapshots, monitoringMachineId,
        params.serverId, watcherEvent]);
    const watchesEnvironment = isEnvironmentEventSource(monitoringMachineId ? initialSetupSeed?.setupInput : undefined)
        || (initialEditSeed !== null && watcherEvent !== null
            && arePluginContributionIdentitiesEqual(initialEditSeed.eventRef, watcherEvent.event.identity)
            && isEnvironmentEventSource(initialEditSeed.source.sourceConfig));
    const { watcherFailures, selectableWatchers } = React.useMemo(() => {
        const watcherFailures: (PluginEventAutomationWatcherFailure & Readonly<{ origin: PluginMachineExecutionOriginV1 }>)[] = [];
        const selectableWatchers: PluginExecutionOriginCandidateV1[] = [];
        for (const candidate of watcherCandidates) {
            // The current Event's daemon binding belongs to its own Machine. Choose a new execution
            // origin from Administration first; setup admits the same Event on that origin after its read.
            const failure = !watchesEnvironment && readWatcherOwned(candidate) === false ? EVENT_WATCHER_NOT_OWNED
                : readPluginEventAutomationWatcherFailure(candidate, movingSavedSource ? null : watcherEvent);
            if (failure) watcherFailures.push({ ...failure, origin: getPluginExecutionOriginCandidateOrigin(candidate) });
            else selectableWatchers.push(candidate);
        }
        return { watcherFailures, selectableWatchers };
    }, [movingSavedSource, readWatcherOwned, watcherEvent, watcherCandidates, watchesEnvironment]);

    const watcherEventRef = watcherEvent?.event.identity ?? setupEventRef;
    const isFolderWatch = watcherEventRef !== null && isFolderFileArrivedEventRefV1(watcherEventRef);
    const folderWatcherRows = React.useMemo((): readonly PluginEventAutomationWatcherRow[] | undefined => {
        if (!isFolderWatch) return undefined;
        const candidatesByMachine = new Map<string, PluginExecutionOriginCandidateV1[]>();
        for (const candidate of watcherCandidates) {
            const origin = getPluginExecutionOriginCandidateOrigin(candidate);
            const key = machineAdministrationTargetKey({
                serverIdentityId: origin.serverIdentityId,
                machineId: getPluginMachineExecutionOriginRef(origin).machineId,
            });
            const candidates = candidatesByMachine.get(key);
            if (candidates) candidates.push(candidate);
            else candidatesByMachine.set(key, [candidate]);
        }
        const rows: PluginEventAutomationWatcherRow[] = [];
        for (const snapshot of machineSnapshots) {
            if (snapshot.kind !== 'resolved'
                || (params.serverId && !areServerProfileIdentifiersEquivalent(snapshot.profileId, params.serverId))) continue;
            const executionEligibleMachineIds = snapshot.executionEligibleMachineIds
                ? new Set(snapshot.executionEligibleMachineIds) : undefined;
            for (const machine of snapshot.machines) {
                if (!isPersistentMachine(machine)) continue;
                const target = { serverIdentityId: snapshot.serverIdentityId, machineId: machine.id };
                const candidates = candidatesByMachine.get(machineAdministrationTargetKey(target));
                if (candidates) {
                    for (const candidate of candidates) rows.push({ candidate });
                    continue;
                }
                const rejection = resolveFleetSnapshotMachineRejection({
                    snapshot,
                    machine,
                    executionEligible: executionEligibleMachineIds?.has(machine.id),
                });
                rows.push({
                    target,
                    failure: !isOwnedCheckMachine(machine) ? EVENT_WATCHER_NOT_OWNED
                        : rejection ? watcherFailure(rejection) : EVENT_OBSERVER_BINDING_UNAVAILABLE,
                });
            }
        }
        return rows;
    }, [isFolderWatch, machineSnapshots, params.serverId, watcherCandidates]);

    const seededWatcherDiscoveryPending = React.useMemo(() => suppliedWatcherFacts.establishingTargets.some(target =>
        target.machineId === monitoringMachineId
        && Boolean(params.serverId && areServerProfileIdentifiersEquivalent(target.serverIdentityId, params.serverId))),
    [monitoringMachineId, params.serverId, suppliedWatcherFacts.establishingTargets]);

    // The catalog refusal applies to every row. Only seed-bound rows ask for a
    // failure on their required watcher before a person has chosen one.
    const catalogFailure = params.projectionPhase === 'unsupported' ? 'not-supported'
        : params.projectionPhase === 'error' ? params.projectionFailureReason ?? 'request-failed' : undefined;
    const setupAvailabilityFailure = React.useMemo(() => monitoringMachineId || catalogFailure ? readSeededPluginEventAutomationSetupFailure({
        catalogReady: eventCatalogStatus === 'ready',
        ...(catalogFailure ? { catalogFailure } : {}),
        event: watcherEvent,
        plugin: params.projectionInputs?.pluginProjectionById[watcherPluginId],
        selectableWatchers,
        watcherFailures,
        discoveryPending: seededWatcherDiscoveryPending,
    }) : null, [catalogFailure, eventCatalogStatus, monitoringMachineId,
        params.projectionInputs, watcherPluginId, watcherEvent, selectableWatchers,
        seededWatcherDiscoveryPending, watcherFailures]);

    const { payloadBrowser, filter, filterClauses, setFilterClauses, addFilterClause, removeFilterClause,
        setFilterClauseField, setFilterClauseOperator, setFilterClauseValueText } = useAutomationEventFilterDraft({
        payloadSchema: selectedEvent?.event.payloadSchema, onEdit: advanceRevision,
    });
    const taskSource = configuredSetup?.draft.source;
    const taskSourceConfig = taskSource?.sourceConfig;
    const labelledTaskSourceConfig = currentSetupEvent
        && sourceStatus === 'configured' && !setupAvailabilityFailure
        && arePluginContributionIdentitiesEqual(currentSetupEvent.event.identity, LABELLED_TASK_EVENT_SEED_V1.eventRef)
        && taskSourceConfig && typeof taskSourceConfig === 'object' && !Array.isArray(taskSourceConfig)
        ? taskSourceConfig : null;
    const clause = filter.valid && filter.value?.all.length === 1 ? filter.value.all[0] : undefined;
    const queueLabel = labelledTaskSourceConfig && clause?.op === 'contains' && clause.field === '/labels'
        && typeof clause.value === 'string' && clause.value.length > 0 ? clause.value : null;
    const [queueRead, setQueueRead] = React.useState<{
        label: string; lifetime: ActiveServerAccountScopeLifetime; count: number;
    } | null>(null);
    React.useEffect(() => {
        if (queueLabel === null || !accountLifetime?.isCurrent()) return;
        const controller = new AbortController();
        const retirement = accountLifetime.onRetire(() => controller.abort());
        setQueueRead(null);
        const request = {
            actionId: INTERNAL_TASK_LIST_ACTION_ID_V1,
            input: { label: queueLabel, state: 'unstarted', ready: true },
            signal: controller.signal,
        } satisfies Parameters<typeof executeInternalTaskHostAction>[0];
        const readQueue = async () => {
            if (!addressedLifetime) return executeInternalTaskHostAction(request);
            const { scope } = addressedLifetime;
            const account = await captureLazyActionAccountContext(scope.serverId, controller.signal, undefined, scope);
            try { return await executeInternalTaskHostAction(request, account); }
            finally { account.dispose(); }
        };
        void readQueue().then((result) => {
            if (controller.signal.aborted || !accountLifetime.isCurrent()
                || result.status !== 'ok' || !('undoneOrder' in result)
                || result.scope.accountId !== accountLifetime.scope.accountId || result.scope.serverId !== accountLifetime.scope.serverId
                || result.unavailableTasks?.some(task => task.ownerAccountId === accountLifetime.scope.accountId)) return;
            setQueueRead({ label: queueLabel, lifetime: accountLifetime, count: result.undoneOrder.length });
        }, () => {});
        return () => {
            retirement.dispose();
            controller.abort();
        };
    }, [accountLifetime, addressedLifetime, queueLabel]);
    const queueCount = queueRead && queueRead.label === queueLabel && queueRead.lifetime === accountLifetime ? queueRead.count : 0;
    const includeExisting = labelledTaskSourceConfig?.includeExisting === true;
    const setIncludeExisting = React.useCallback((enabled: boolean) => {
        if (!labelledTaskSourceConfig) return;
        const { includeExisting: _current, ...config } = labelledTaskSourceConfig;
        setConfiguredSetup((current) => current && current.draft.source === taskSource ? {
            ...current,
            draft: {
                ...current.draft,
                source: { ...current.draft.source, sourceConfig: enabled ? { ...config, includeExisting: true } : config },
            },
        } : current);
        advanceRevision();
    }, [labelledTaskSourceConfig, taskSource]);
    const labelledTaskQueue = React.useMemo(() => {
        const matches = queueLabel !== null && queueCount > 0 ? {
            count: queueCount,
            href: buildPluginAppPageRoutePath(buildTriageLabelledTaskQueuePageV1(queueLabel)),
        } : null;
        return queueLabel !== null || includeExisting ? { matches, includeExisting, setIncludeExisting } : undefined;
    }, [includeExisting, queueCount, queueLabel, setIncludeExisting]);

    const maximumObservationAgeMs = React.useMemo(
        () => readMaximumObservationAgeMs(maximumObservationAgeMsText),
        [maximumObservationAgeMsText],
    );

    const availableObservationTransports = React.useMemo<
        readonly PluginEventAutomationObservationDraft['kind'][]
    >(() => {
        if (!selectedEvent) return Object.freeze(['checkpointedPull' as const]);
        const supported = (['checkpointedPull', 'socket', 'durablePush'] as const)
            .filter((kind) => supportsPluginEventAutomationObservationTransport(selectedEvent, kind));
        if (
            initialSetupSeed?.allowedObservationTransports !== undefined
            && arePluginContributionIdentitiesEqual(initialSetupSeed.eventRef, selectedEvent.event.identity)
        ) {
            const allowed = initialSetupSeed.allowedObservationTransports;
            return Object.freeze(supported.filter((kind) => allowed.includes(kind)));
        }
        return Object.freeze(supported);
    }, [initialSetupSeed, selectedEvent]);
    // A retired or replaced Event declaration must never leave the composer
    // holding a transport its source contract no longer serves; the first
    // declared transport is the typed fallback.
    const preferredObservationTransport = observationTransport ?? configuredSetup?.draft.observation.kind ?? 'checkpointedPull';
    const effectiveObservationTransport = availableObservationTransports.includes(preferredObservationTransport)
        ? preferredObservationTransport
        : availableObservationTransports[0] ?? 'checkpointedPull';
    // The endpoint was ensured against the setup result's source instance, or
    // the source names the endpoint it reuses. The writer persists that same
    // value as the routing source instance, so one reread key covers both
    // create and edit.
    const configuredSource = configuredSetup?.draft.source;
    const webhookEndpointSourceInstanceId = configuredSource?.webhookEndpoint?.sourceInstanceId ?? configuredSource?.sourceInstanceId ?? null;
    const configuredObservation = configuredSetup?.draft.observation;
    const seededEndpoint = configuredObservation?.kind === 'durablePush'
        && seededWebhookBinding?.endpoint.webhookEndpointId === configuredObservation.webhookEndpointId
        && seededWebhookBinding?.sourceInstanceId === webhookEndpointSourceInstanceId
        ? seededWebhookBinding.endpoint : null;
    const disclosedWebhookEndpoint = webhookEndpoint ?? seededEndpoint;
    const githubHomeApp = useGithubHomeAppDelivery(availableObservationTransports.includes('durablePush') ? selectedEvent : null, accountLifetime);
    const webhooksOff = useFeatureDecision(availableObservationTransports.includes('durablePush') ? 'plugins.webhooks' : null,
        { scopeKind: 'spawn', serverId: accountLifetime?.scope.serverId })?.state === 'disabled';
    const usesHomeApp = githubHomeApp.offered && effectiveObservationTransport === 'durablePush'
        && (homeAppChosen ?? disclosedWebhookEndpoint?.viaHomeApp === true);
    const chooseDelivery = React.useCallback((kind: PluginEventAutomationObservationDraft['kind'], viaHomeApp: boolean) => {
        if (kind === effectiveObservationTransport && viaHomeApp === usesHomeApp
            && (observationTransport !== null || configuredSetup !== null)) return;
        setObservationTransportState(kind);
        setHomeAppChosen(viaHomeApp);
        setConfiguredSetup(null);
        setSourceStatus('idle');
        setSourceFailure(null);
        setWebhookEndpoint(null);
        advanceRevision();
    }, [configuredSetup, effectiveObservationTransport, observationTransport, usesHomeApp]);
    const setObservationTransport = React.useCallback((kind: PluginEventAutomationObservationDraft['kind']) => {
        chooseDelivery(kind, false);
    }, [chooseDelivery]);
    const chooseHomeApp = React.useCallback(() => chooseDelivery('durablePush', true), [chooseDelivery]);

    const chooseEvent = React.useCallback((event: DaemonContributionRegistryProjectionAutomationEligibleEventV1, preserveWatcher = false,
        filterClauses: ReturnType<typeof readPluginEventAutomationFilterClauses> = []) => {
        const current = resolveExactSetupEvent(eligibleEvents, event);
        if (!current || (selectedEventRef.current && sameEligibleEvent(current, selectedEventRef.current))) return;
        if (!selectedEventRef.current || !arePluginContributionIdentitiesEqual(selectedEventRef.current.event.identity, current.event.identity)) {
            setApprovalProfileOverride(null);
        }
        setSelectedEvent(current);
        setConfiguredSetup(null);
        setSourceStatus('idle');
        setSourceFailure(null);
        if (!preserveWatcher) {
            pendingWatcherCatalogMachineRef.current = null;
            setSelectedWatcherOrigin(null);
        }
        setFilterClauses(filterClauses);
        setObservationTransportState(null);
        setHomeAppChosen(null);
        setWebhookEndpoint(null);
        advanceRevision();
    }, [eligibleEvents]);

    const initialEventPluginId = initialEventRef?.pluginId;
    const initialEventLocalId = initialEventRef?.localId;
    React.useEffect(() => {
        if (initialEditSeed || appliedActivityIntentRef.current || !initialEventPluginId || !initialEventLocalId
            || eventCatalogStatus !== 'ready') return;
        const current = resolveUniquePluginEventAutomationEligibleEvent(eligibleEvents,
            { pluginId: initialEventPluginId, localId: initialEventLocalId });
        if (!current) return;
        appliedActivityIntentRef.current = true;
        // Selecting intent does not configure a source or supply admission/currentness witnesses.
        if (selectedEventRef.current === null) {
            const seeded = initialSetupSeed && arePluginContributionIdentitiesEqual(initialSetupSeed.eventRef, current.event.identity);
            chooseEvent(current, true, readPluginEventAutomationFilterClauses(seeded ? initialSetupSeed.initialFilter ?? null : null));
        }
    }, [chooseEvent, eligibleEvents, eventCatalogStatus, initialEditSeed, initialEventLocalId, initialEventPluginId, initialSetupSeed]);

    const nativeSetupProjectionTargets = React.useMemo(() => {
        if (!params.newSourceSetup || !params.serverId) return undefined;
        const home = machineSnapshots.find(snapshot => snapshot.kind === 'resolved'
            && areServerProfileIdentifiersEquivalent(snapshot.profileId, params.serverId));
        if (home?.kind !== 'resolved') return undefined;
        return (home.executionEligibleMachineIds ?? []).filter(machineId => machineId !== initialSetupSeed?.monitoringMachineId)
            .map(machineId => ({ serverIdentityId: home.serverIdentityId, machineId }));
    }, [initialSetupSeed?.monitoringMachineId, machineSnapshots, params.newSourceSetup, params.serverId]);

    const nativeWatchersById = React.useMemo(() => {
        const watchers = new Map<string, PluginExecutionOriginCandidateV1 | null>();
        if (!params.newSourceSetup || !selectedWatcherOrigin) return watchers;
        const { serverIdentityId } = selectedWatcherOrigin;
        for (const candidate of executionOriginCandidates) {
            const origin = getPluginExecutionOriginCandidateOrigin(candidate);
            if (origin.serverIdentityId !== serverIdentityId || readPluginEventAutomationWatcherFailure(candidate, null)) continue;
            const { machineId } = getPluginMachineExecutionOriginRef(origin);
            watchers.set(machineId, watchers.has(machineId) ? null : candidate);
        }
        return watchers;
    }, [executionOriginCandidates, params.newSourceSetup, selectedWatcherOrigin]);
    const selectWatcher = React.useCallback((candidate: PluginExecutionOriginCandidateV1) => {
        const selected = selectedEventRef.current;
        const pluginId = selected?.event.identity.pluginId ?? initialEventPluginId;
        const origin = getPluginExecutionOriginCandidateOrigin(candidate);
        if (
            !pluginId || (!selected && !initialEventLocalId)
            || accountLifetime?.isCurrent() !== true
            || getPluginMachineExecutionOriginRef(origin).pluginId !== pluginId
            || (!selectableWatchers.some(value =>
                arePluginMachineExecutionOriginsEqual(getPluginExecutionOriginCandidateOrigin(value), origin))
                && nativeWatchersById.get(getPluginMachineExecutionOriginRef(origin).machineId) !== candidate)
        ) {
            return false;
        }
        const facts = readWatcherFacts();
        if (!resolveFreshPluginMachineExecutionOrigin({ pluginId, origin, reader: availabilityReader, classifyRelease,
            sourceCandidates: facts.sourceCandidates, machineRejections: facts.machineRejections })) return false;
        if (selectedWatcherOrigin && arePluginMachineExecutionOriginsEqual(selectedWatcherOrigin, origin)) return true;
        setSelectedWatcherOrigin(origin);
        const machineId = getPluginMachineExecutionOriginRef(origin).machineId;
        if (selected && canChooseSavedWatcher) {
            pendingWatcherCatalogMachineRef.current = machineId === params.machineId ? null : machineId;
        }
        setConfiguredSetup(null);
        setSourceStatus('idle');
        setSourceFailure(null);
        setWebhookEndpoint(null);
        advanceRevision();
        return true;
    }, [accountLifetime, availabilityReader, canChooseSavedWatcher, classifyRelease, initialEventLocalId, initialEventPluginId,
        nativeWatchersById, params.machineId, readWatcherFacts, selectableWatchers, selectedWatcherOrigin]);

    // Modal props survive the composer render that opened the form. Publish only
    // choice changes so a late origin answer updates the field in place.
    const [nativeWatcherChoices] = React.useState(() => {
        let choices: readonly NativeSetupWatcherChoice[] = [];
        const listeners = new Set<() => void>();
        return {
            getSnapshot: () => choices,
            subscribe(listener: () => void) {
                listeners.add(listener);
                return () => { listeners.delete(listener); };
            },
            publish(next: readonly NativeSetupWatcherChoice[]) {
                if (next.length === choices.length && next.every((choice, index) =>
                    choice.machineId === choices[index]?.machineId && choice.selected === choices[index]?.selected)) return;
                choices = next;
                listeners.forEach(listener => listener());
            },
        };
    });
    React.useLayoutEffect(() => {
        const selectedId = selectedWatcherOrigin ? getPluginMachineExecutionOriginRef(selectedWatcherOrigin).machineId : null;
        nativeWatcherChoices.publish([...nativeWatchersById].flatMap(([machineId, candidate]) => candidate
            ? [{ machineId, selected: machineId === selectedId }]
            : []));
    }, [nativeWatcherChoices, nativeWatchersById, selectedWatcherOrigin]);
    const selectNativeWatcher = useEventCallback((machineId: string) => {
        const candidate = nativeWatchersById.get(machineId);
        return candidate ? selectWatcher(candidate) : false;
    });

    // New Events and direct saved-source moves start on the surface's Machine when it can watch.
    // A new Event with a bound monitoring Machine starts there instead.
    const defaultWatcherMachineId = params.defaultWatcherMachineId ?? null;
    React.useEffect(() => {
        const seed = initialSetupSeed;
        const eventRef = selectedEvent?.event.identity ?? initialEventRef;
        if (!eventRef || (initialEditSeed && !movingSavedSource) || selectedWatcherOrigin) return;
        const currentSeed = seed && arePluginContributionIdentitiesEqual(seed.eventRef, eventRef) ? seed : undefined;
        const machineId = (candidate: PluginExecutionOriginCandidateV1) =>
            getPluginMachineExecutionOriginRef(getPluginExecutionOriginCandidateOrigin(candidate)).machineId;
        if (serviceCheckSubject && !currentSeed?.monitoringMachineId) {
            const serverId = params.serverId ?? accountLifetime?.scope.serverId;
            const isOnHome = (identity: string) => Boolean(serverId && areServerProfileIdentifiersEquivalent(identity, serverId));
            if (suppliedWatcherFacts.establishingTargets.some(target => isOnHome(target.serverIdentityId))) return;
            const onHome = selectableWatchers.filter(candidate => isOnHome(getPluginExecutionOriginCandidateOrigin(candidate).serverIdentityId));
            const peers = onHome.filter(candidate => machineId(candidate) !== serviceCheckSubject.machineId);
            const candidates = peers.length > 0 ? peers : onHome;
            if (candidates.length === 1) selectWatcher(candidates[0]!);
            return;
        }
        const preferredMachineId = currentSeed?.monitoringMachineId ?? defaultWatcherMachineId;
        if (!preferredMachineId) return;
        const candidates = selectableWatchers.filter(candidate => machineId(candidate) === preferredMachineId);
        if (candidates.length === 1) selectWatcher(candidates[0]!);
    }, [accountLifetime?.scope.serverId, defaultWatcherMachineId, initialEditSeed, initialEventRef, initialSetupSeed,
        movingSavedSource, params.serverId, selectedEvent, selectedWatcherOrigin, selectWatcher, selectableWatchers, serviceCheckSubject,
        suppliedWatcherFacts.establishingTargets]);

    const resolveExecutionOrigin = React.useCallback(() => {
        const event = selectedEventRef.current;
        if (!event || !selectedWatcherOrigin) return null;
        return resolveFreshPluginMachineExecutionOrigin({
            pluginId: event.event.identity.pluginId,
            origin: selectedWatcherOrigin,
            reader: availabilityReader,
            classifyRelease,
            sourceCandidates: readWatcherFacts().sourceCandidates,
            machineRejections: readWatcherFacts().machineRejections,
        });
    }, [availabilityReader, classifyRelease, selectedWatcherOrigin, readWatcherFacts]);

    const selectedMoveOrigin = movingSavedSource ? selectedWatcherOrigin : null;
    const appliedEditSeed = React.useRef<Readonly<{ key: string; watcher: PluginMachineExecutionOriginV1 }> | null>(null);
    const editSeedKey = initialEditSeed
        ? JSON.stringify([
            initialEditSeed.automationId,
            initialEditSeed.triggerId,
            initialEditSeed.expectedTriggerRevision,
            initialEditSeed.eventRef.pluginId,
            initialEditSeed.eventRef.localId,
            initialEditSeed.source.sourceInstanceId,
            initialEditSeed.observation.kind,
            initialEditSeed.observation.kind === 'durablePush'
                ? [
                    initialEditSeed.observation.webhookEndpointId,
                    initialEditSeed.observation.webhookRoutingSourceInstanceId,
                    initialEditSeed.observation.endpointMaterializationRef ?? null,
                ]
                : initialEditSeed.observation.watcherMaterializationRef,
            initialEditSeed.filter,
            initialEditSeed.maximumObservationAgeMs,
            selectedMoveOrigin,
            ...(initialEditSeed.defaultApprovalProfileId === undefined ? [] : [initialEditSeed.defaultApprovalProfileId]),
        ])
        : null;
    // Keyed on the exact persisted identities rather than the seed object, so
    // a caller that rebuilds the seed on every render cannot turn this into a
    // request storm against the endpoint owner.
    const seededPushEndpointId = initialEditSeed?.observation.kind === 'durablePush'
        ? initialEditSeed.observation.webhookEndpointId : null;
    const seededPushRoutingSourceInstanceId = initialEditSeed?.observation.kind === 'durablePush'
        ? initialEditSeed.observation.webhookRoutingSourceInstanceId : null;
    const seededPushPluginId = initialEditSeed?.eventRef.pluginId ?? null;
    React.useEffect(() => {
        if (
            !seededPushEndpointId
            || !seededPushRoutingSourceInstanceId
            || !seededPushPluginId
            || !accountLifetime
        ) {
            return;
        }
        let alive = true;
        const controller = new AbortController();
        const retirement = accountLifetime.onRetire(() => controller.abort());
        setSeededWebhookRead(null);
        void (async () => {
            const result = await readPluginEventAutomationWebhookEndpoint({
                webhookEndpointId: seededPushEndpointId,
                expectedPluginId: seededPushPluginId,
                expectedSourceInstanceId: seededPushRoutingSourceInstanceId,
                accountLifetime,
                allowUnavailableTarget: canMoveSavedWebhook,
                signal: controller.signal,
                executeAction: executeWebhookAction,
            });
            if (!alive || controller.signal.aborted || !accountLifetime.isCurrent()) return;
            setSeededWebhookRead(result.kind === 'available' ? { binding: result.binding, accountLifetime } : null);
            advanceRevision();
        })();
        return () => {
            alive = false;
            controller.abort();
            retirement.dispose();
        };
    }, [
        accountLifetime,
        executeWebhookAction,
        canMoveSavedWebhook,
        seededPushEndpointId,
        seededPushPluginId,
        seededPushRoutingSourceInstanceId,
    ]);
    React.useEffect(() => {
        if (!initialEditSeed || !editSeedKey || eventCatalogStatus !== 'ready') return;
        const event = editSeedEvent;
        const seedObservation = initialEditSeed.observation;
        const appliedSeed = appliedEditSeed.current;
        const reusesAppliedSeed = appliedSeed?.key === editSeedKey;
        const chosenWatcher = canChooseSavedWatcher ? selectedWatcherOrigin : null;
        if (reusesAppliedSeed && !(seedObservation.kind === 'durablePush' && chosenWatcher
            && !arePluginMachineExecutionOriginsEqual(chosenWatcher, appliedSeed.watcher))) return;
        // Both arms name one selected plugin materialization: the watcher arms'
        // assigned watcher, and the push arm's endpoint target as the endpoint
        // owner currently holds it.
        const seededMaterializationRef = seedObservation.kind === 'checkpointedPull'
            || seedObservation.kind === 'socket'
            ? seedObservation.watcherMaterializationRef
            : seedObservation.endpointMaterializationRef
                ?? seededWebhookBinding?.targetMaterialization
                ?? null;
        const watcher = !movingSavedSource && event && seededMaterializationRef
            ? watcherCandidates.find((candidate) => (
                isPluginMachineExecutionOriginCandidateSelectable(candidate)
                && (() => {
                    const observer = resolvePluginEventAutomationObserverMaterialization(event, getPluginExecutionOriginCandidateOrigin(candidate));
                    return observer !== null && arePluginMachineMaterializationRefsEqual(observer, seededMaterializationRef);
                })()
            )) ?? null
            : null;
        if (chosenWatcher && getPluginMachineExecutionOriginRef(chosenWatcher).machineId !== params.machineId) return;
        const replacingWatcher = chosenWatcher !== null && (!watcher
            || !arePluginMachineExecutionOriginsEqual(chosenWatcher, getPluginExecutionOriginCandidateOrigin(watcher)));
        const watcherOrigin = movingSavedSource
            ? selectedMoveOrigin : chosenWatcher ?? (watcher ? getPluginExecutionOriginCandidateOrigin(watcher) : null);
        const authoringDraft = event && watcherOrigin
            ? createPluginEventAutomationAuthoringDraft({
                eligibleEvent: event,
                setupResult: initialEditSeed.source,
                watcherOrigin,
                // The persisted transport is replayed exactly. A push edit
                // reuses the endpoint it was authored with, so an ordinary
                // prompt, filter, or target correction never re-runs the
                // one-time credential setup.
                observation: seedObservation.kind === 'durablePush'
                    ? {
                        kind: 'durablePush',
                        webhookEndpointId: seedObservation.webhookEndpointId,
                    }
                    : { kind: seedObservation.kind },
                filter: initialEditSeed.filter,
                maximumObservationAgeMs: initialEditSeed.maximumObservationAgeMs,
                defaultApprovalProfileId: initialEditSeed.defaultApprovalProfileId,
            })
            : null;

        // A direct definition can arrive before its matching current Event or
        // watcher projection. Keep the transient seed retryable until both
        // canonical owners agree, rather than consuming it on a temporary
        // catalog gap.
        if (!authoringDraft || !event || !watcherOrigin
            || (replacingWatcher && !resolvePluginEventAutomationObserverMaterialization(event, watcherOrigin))) {
            setConfiguredSetup(null);
            setSourceStatus('unavailable');
            setSourceFailure(null);
            return;
        }

        setSelectedEvent(event);
        setSelectedWatcherOrigin(watcherOrigin);
        if (!reusesAppliedSeed) {
            setApprovalProfileOverride(null);
            setFilterClauses(readPluginEventAutomationFilterClauses(initialEditSeed.filter));
            setMaximumObservationAgeMsText(
                initialEditSeed.maximumObservationAgeMs === null
                    ? ''
                    : String(initialEditSeed.maximumObservationAgeMs),
            );
        }
        setObservationTransportState(seedObservation.kind);
        setWebhookEndpoint(seededWebhookBinding?.endpoint ?? null);
        appliedEditSeed.current = { key: editSeedKey, watcher: watcherOrigin };
        if (replacingWatcher && seedObservation.kind !== 'durablePush') {
            setConfiguredSetup(null);
            setSourceStatus('idle');
            setSourceFailure(null);
            advanceRevision();
            return;
        }
        setConfiguredSetup(Object.freeze({
            draft: authoringDraft,
            // `createDraft` always replaces this with the current
            // Availability/Administration resolver. This placeholder is
            // never writer input.
            resolveFreshWatcherOrigin: () => null,
        }));
        setSourceStatus('configured');
        setSourceFailure(null);
        if (!replacingWatcher && params.onEditSeedApplied) {
            const trigger = buildPluginEventAutomationTriggerInput({ eligibleEvents, draft: authoringDraft, watcherOrigin });
            if (trigger) params.onEditSeedApplied({ ...trigger, enabled: initialEditSeed.enabled }, initialEditSeed);
        }
        advanceRevision();
    }, [
        editSeedKey,
        editSeedEvent,
        eventCatalogStatus,
        eligibleEvents,
        initialEditSeed,
        movingSavedSource,
        canChooseSavedWatcher,
        params.machineId,
        params.onEditSeedApplied,
        selectedWatcherOrigin,
        selectedMoveOrigin,
        seededWebhookBinding,
        watcherCandidates,
    ]);
    const selectedEventId = selectedEvent?.event.id ?? null;
    const setupScope = React.useMemo(
        () => new AbortController(),
        [
            accountLifetime,
            params.machineId,
            params.serverId,
            selectedEventId,
            selectedWatcherOrigin,
            // A setup can wait for an approval in GitHub; choosing another delivery ends that wait.
            homeAppChosen,
        ],
    );
    React.useEffect(() => () => setupScope.abort(), [setupScope]);
    React.useEffect(() => {
        const activeRefresh = activeWebhookEndpointRefreshRef.current;
        if (!activeRefresh || activeRefresh.setupScope === setupScope) return;
        activeWebhookEndpointRefreshRef.current = null;
        setWebhookEndpointRefreshing(false);
    }, [setupScope]);

    // `openSheet` is the native sheet still open on a refused write: this pass waits on its next Save instead of opening one.
    const runSetup = useEventCallback((
        openSheet?: PluginEventAutomationSetupSurfaceHold,
        beforeSetup?: Readonly<{ status: PluginEventAutomationComposerSourceStatus; failure: PluginEventAutomationSetupFailure | null }>,
    ) => {
        void (async () => {
            const previous = beforeSetup ?? (configuredSetup && sourceFailure === RETIRED_SETUP_FAILURE
                ? { status: 'configured' as const, failure: null }
                : { status: sourceStatus, failure: sourceFailure });
            // Every pass ends with the sheet closed unless its draft took a refusal back.
            let sheet = openSheet;
            let keepSheet = false;
            let admitted: typeof admittedSetupRef.current = null;
            const resumeRefusedDraft = (refusal: PluginEventAutomationSetupSurfaceRefusal): boolean => {
                if (!sheet || setupScope.signal.aborted || !sheet.refuse(refusal)) return false;
                keepSheet = true;
                runSetup(sheet, previous);
                return true;
            };
            try {
                if (!accountLifetime || setupScope.signal.aborted) {
                    setSourceFailure(null);
                    setSourceStatus('unavailable');
                    return;
                }
                if (!filter.valid || !maximumObservationAgeMs.valid) {
                    setSourceFailure(null);
                    setSourceStatus('unavailable');
                    return;
                }
                const currentEvent = currentSetupEvent;
                if (!currentEvent) {
                    setSourceFailure(null);
                    setSourceStatus('unavailable');
                    return;
                }
                if (!resolveExecutionOrigin()) {
                    setSourceFailure(null);
                    setSourceStatus('unavailable');
                    return;
                }
                if (!supportsPluginEventAutomationObservationTransport(currentEvent, effectiveObservationTransport)) {
                    setSourceFailure(null);
                    setSourceStatus('unavailable');
                    return;
                }
                setSourceStatus('settingUp');
                setSourceFailure(null);
                const setupHeading = (params.newSourceSetup ?? params.savedSourceSetup)?.heading;
                const selectedMachineId = selectedWatcherOrigin
                    ? getPluginMachineExecutionOriginRef(selectedWatcherOrigin).machineId : null;
                const resume = nativeSetupResume && nativeSetupResume.machineId === selectedMachineId ? nativeSetupResume : null;
                const configured = await configurePluginEventAutomationSetup({
                    commandBridge,
                    ...(openSheet ? { presentSetupSurface: surface => openSheet.next(surface.signal) } : {}),
                    requireNativeRenderer: params.newSourceSetup !== undefined,
                    ...(setupHeading ? { surfaceHeading: setupHeading } : {}),
                    savedSourceRendererInput: params.savedSourceSetup?.input,
                    onAdmitted: (event, retire) => {
                        const selected = selectedEventRef.current;
                        if (!selected || (!sameEligibleEvent(selected, currentEvent) && !sameEligibleEvent(selected, event))) {
                            retire();
                            return;
                        }
                        admitted = { event, retire };
                        admittedSetupRef.current = admitted;
                    },
                    ...(params.savedSourceSetup || params.newSourceSetup ? {
                        onApplying: () => { if (!setupScope.signal.aborted) setSourceStatus('applying'); },
                    } : {}),
                    onPresenting: () => { if (!setupScope.signal.aborted) setSetupSheetOpen(true); },
                    eligibleEvent: currentEvent,
                    ...(configuredSetup && arePluginContributionIdentitiesEqual(configuredSetup.draft.eventRef, currentEvent.event.identity)
                        ? { initialSource: configuredSetup.draft.source }
                        : initialEditSeed && arePluginContributionIdentitiesEqual(initialEditSeed.eventRef, currentEvent.event.identity)
                            ? { initialSource: initialEditSeed.source } : {}),
                    ...(initialSetupSeed && arePluginContributionIdentitiesEqual(initialSetupSeed.eventRef, currentEvent.event.identity)
                        ? { initialSetupSeed: resume
                            ? { ...initialSetupSeed, monitoringMachineId: resume.machineId } : initialSetupSeed } : {}),
                    ...(params.newSourceSetup ? {
                        nativeSetupDraft: resume?.input,
                        watcherSelection: {
                            getSnapshot: nativeWatcherChoices.getSnapshot,
                            subscribe: nativeWatcherChoices.subscribe,
                            canChoose: machineId => !setupScope.signal.aborted && nativeWatcherChoices.getSnapshot()
                                .some(choice => choice.machineId === machineId && !choice.selected),
                        },
                    } : {}),
                    ...(observationTransport === null && effectiveObservationTransport === 'checkpointedPull'
                        && availableObservationTransports.includes('durablePush') ? {}
                        : { observationTransport: effectiveObservationTransport }),
                    filter: filter.value,
                    maximumObservationAgeMs: maximumObservationAgeMs.value,
                    defaultApprovalProfileId: configuredSetup || approvalProfileOverride
                        ? defaultApprovalProfileId : initialEditSeed?.defaultApprovalProfileId,
                    accountLifetime,
                    ensureWebhookEndpoint: input => (usesHomeApp ? githubHomeApp.ensure : ensurePluginEventAutomationWebhookEndpoint)({
                        ...input, executeAction: executeWebhookAction }),
                    signal: setupScope.signal,
                    resolveExecutionOrigin,
                    loadCurrentProjection: async (target) => await loadDaemonMergedProjectionInputs({
                        machineId: target.machineId,
                        serverId: target.serverId,
                        accountLifetime: addressedLifetime,
                        staleMs: 0,
                        sections: PLUGIN_EVENT_AUTOMATION_SECTIONS,
                    }),
                });
                if ('surfaceHold' in configured) sheet = configured.surfaceHold ?? sheet;
                if (
                    setupScope.signal.aborted
                    || (admitted !== null && admittedSetupRef.current !== admitted)
                    || selectedEventRef.current === null
                    || !arePluginEventAutomationSelectionsCompatible(selectedEventRef.current, currentEvent)
                ) {
                    return;
                }
                if (configured.kind === 'superseded') {
                    if (selectNativeWatcher(configured.machineId)) {
                        setNativeSetupResume({ machineId: configured.machineId, input: configured.input });
                    } else {
                        if (selectedMachineId) setNativeSetupResume({ machineId: selectedMachineId, input: configured.input });
                        setSourceStatus('unavailable');
                    }
                    return;
                }
                if (configured.kind === 'cancelled') {
                    setNativeSetupResume(null);
                    setSourceStatus(previous.status);
                    setSourceFailure(previous.failure);
                    (params.savedSourceSetup ?? params.newSourceSetup)?.onSettled({ kind: 'cancelled' });
                    return;
                }
                if (configured.kind !== 'configured') {
                    if (configured.kind !== 'stale') setWebhookEndpoint(null);
                    if (configured.kind === 'unavailable' && configured.code && configured.reason) {
                        const { kind: _kind, surfaceHold, code, reason, ...failure } = configured;
                        if (surfaceHold && resumeRefusedDraft({
                            failure: { ok: false, errorCode: code, ...failure },
                            reason: failure.message ?? reason,
                        })) return;
                        setSourceFailure({ code, reason, ...failure });
                    } else {
                        setSourceFailure(configured.kind === 'stale' ? RETIRED_SETUP_FAILURE : null);
                    }
                    setSourceStatus('unavailable');
                    return;
                }
                setNativeSetupResume(null);
                setConfiguredSetup(configured.draft);
                setApprovalProfileOverride(null);
                setWebhookEndpoint(configured.webhookEndpoint);
                setSourceStatus('configured');
                setSourceFailure(configured.webhookEndpointUnavailable
                    ? { code: 'webhook_endpoint_unavailable', reason: 'webhook_endpoint_unavailable' } : null);
                advanceRevision();
                if (params.savedSourceSetup || params.newSourceSetup) {
                    const { trigger } = configured;
                    const observationOnly = configured.draft.draft.source.observationOnly;
                    if (params.savedSourceSetup) params.savedSourceSetup.onSettled({ kind: 'configured', trigger });
                    else if (observationOnly && params.newSourceSetup) {
                        const refusal = await params.newSourceSetup.onSettled({ kind: 'configured', trigger, observationOnly });
                        if (refusal && accountLifetime.isCurrent() && !resumeRefusedDraft(refusal)) {
                            const { errorCode, requestId, failureCause, effectAttempted, remediation } = refusal.failure;
                            setSourceFailure({ code: errorCode, reason: errorCode, message: refusal.reason,
                                requestId, failureCause, effectAttempted, remediation });
                            setSourceStatus('unavailable');
                        }
                    } else setSourceStatus('unavailable');
                }
            } finally {
                if (admittedSetupRef.current === admitted) admittedSetupRef.current = null;
                if (!keepSheet) {
                    sheet?.close();
                    setSetupSheetOpen(false);
                }
            }
        })();
    });
    const configureSource = useEventCallback(() => runSetup());

    const webhookEndpointPluginId = configuredSetup?.draft.eventRef.pluginId ?? null;
    const webhookEndpointId = disclosedWebhookEndpoint?.webhookEndpointId ?? null;
    const refreshWebhookEndpoint = React.useCallback(() => {
        if (
            !webhookEndpointId
            || !webhookEndpointPluginId
            || !webhookEndpointSourceInstanceId
            || !accountLifetime
            || setupScope.signal.aborted
        ) {
            return;
        }
        if (activeWebhookEndpointRefreshRef.current?.setupScope === setupScope) return;
        const request = Object.freeze({
            generation: nextWebhookEndpointRefreshGenerationRef.current + 1,
            setupScope,
        });
        nextWebhookEndpointRefreshGenerationRef.current = request.generation;
        activeWebhookEndpointRefreshRef.current = request;
        setWebhookEndpointRefreshing(true);
        void (async () => {
            const result = await readPluginEventAutomationWebhookEndpoint({
                webhookEndpointId,
                expectedPluginId: webhookEndpointPluginId,
                expectedSourceInstanceId: webhookEndpointSourceInstanceId,
                accountLifetime,
                signal: request.setupScope.signal,
                executeAction: executeWebhookAction,
            });
            const activeRefresh = activeWebhookEndpointRefreshRef.current;
            if (
                !activeRefresh
                || activeRefresh.generation !== request.generation
                || activeRefresh.setupScope !== request.setupScope
            ) {
                return;
            }
            activeWebhookEndpointRefreshRef.current = null;
            setWebhookEndpointRefreshing(false);
            if (request.setupScope.signal.aborted || !accountLifetime.isCurrent()) return;
            // A reread that cannot reach the owner, or that finds the binding
            // no longer current, keeps the disclosed URL and one-time secret
            // on screen: dropping them would destroy the only copy the user
            // has, and the readiness alert already says the path is unproven.
            if (result.kind !== 'available') return;
            setWebhookEndpoint((current) => applyRefreshedPluginEventAutomationWebhookEndpoint(
                current ?? seededEndpoint,
                result.binding.endpoint,
            ));
            advanceRevision();
        })();
    }, [
        accountLifetime,
        setupScope,
        executeWebhookAction,
        seededEndpoint,
        webhookEndpointId,
        webhookEndpointPluginId,
        webhookEndpointSourceInstanceId,
    ]);

    const defaultApprovalProfileId = approvalProfileOverride
        ? approvalProfileOverride.value : configuredSetup?.draft.defaultApprovalProfileId;
    const observationOnly = configuredSource?.observationOnly !== undefined
        && (params.allowsObservationOnly === true || params.newSourceSetup !== undefined || params.savedSourceSetup !== undefined);
    const canChooseApprovalProfile = sourceStatus === 'configured' && !setupAvailabilityFailure
        && configuredSetup !== null && !observationOnly;
    // A check that only observes starts no Run, so there is nothing to choose.
    const strangersCanWrite = !observationOnly && currentSetupEvent?.event.automation.source.strangersCanWrite === true
        && configuredSource?.strangersCanWrite !== false;
    // Anything else runs by itself. A profile chosen there before stays on screen, so it can be changed.
    const showsApprovalProfile = canChooseApprovalProfile && (strangersCanWrite || initialEditSeed?.defaultApprovalProfileId != null);
    const createDraft = React.useMemo<PluginEventAutomationCreateDraft | null>(() => {
        // The retained source is still available for reopening the form, but
        // cannot complete an edit while its replacement is settling or refused.
        if (
            sourceStatus !== 'configured'
            || !configuredSetup
            || !filter.valid
            || !maximumObservationAgeMs.valid
            || (strangersCanWrite && defaultApprovalProfileId === undefined)
        ) {
            return null;
        }
        const eligibleEvent = resolveCurrentPluginEventAutomationEligibleEvent({
            eligibleEvents,
            draft: configuredSetup.draft,
        });
        if (!eligibleEvent) return null;
        const draft = createPluginEventAutomationAuthoringDraft({
            eligibleEvent,
            setupResult: observationOnly ? configuredSetup.draft.source : { ...configuredSetup.draft.source, observationOnly: undefined },
            watcherOrigin: configuredSetup.draft.watcherOrigin,
            // The transport comes from the configured setup, never from the
            // live selector: the ensured endpoint and the persisted trigger
            // must name one arm even if the selector moved afterwards.
            observation: configuredSetup.draft.observation,
            filter: filter.value,
            maximumObservationAgeMs: maximumObservationAgeMs.value,
            defaultApprovalProfileId,
        });
        if (!draft) return null;
        return Object.freeze({
            ...configuredSetup,
            draft,
            resolveFreshWatcherOrigin: resolveExecutionOrigin,
        });
    }, [
        sourceStatus,
        configuredSetup,
        defaultApprovalProfileId,
        eligibleEvents,
        filter.valid,
        filter.value,
        maximumObservationAgeMs.valid,
        maximumObservationAgeMs.value,
        observationOnly,
        resolveExecutionOrigin,
        strangersCanWrite,
    ]);

    const sourceDisplayLabel = configuredSetup?.draft.source.displayLabel ?? null;
    const sourceInstanceId = configuredSetup?.draft.source.sourceInstanceId ?? null;

    const retainedEventOptions = eventCatalogStatus === 'loading' ? params.projectionInputs?.automationEligibleEvents : undefined;
    return React.useMemo(() => ({
        eligibleEvents,
        retainedEventOptions,
        eventCatalogStatus,
        catalogMachineId: params.machineId,
        catalogServerId: params.serverId,
        selectedEvent,
        hasCurrentSetupEvent: currentSetupEvent !== null,
        pendingEventRef: !selectedEvent && (!initialEditSeed || movingSavedSource || canChooseSavedWatcher) && initialEventPluginId && initialEventLocalId
            && accountLifetime?.isCurrent() === true
            ? { pluginId: initialEventPluginId, localId: initialEventLocalId } : null,
        selectEvent: chooseEvent,
        getPluginPresentation,
        getEventPresentation,
        sourceStatus: setupAvailabilityFailure ? 'unavailable' : sourceStatus,
        sourceFailure: setupAvailabilityFailure ?? sourceFailure,
        setupSheetOpen,
        labelledTaskQueue,
        sourceDisplayLabel,
        sourceInstanceId,
        configureSource,
        availableObservationTransports,
        observationTransport: effectiveObservationTransport,
        setObservationTransport,
        webhooksOff,
        homeApp: githubHomeApp.offered
            ? { selected: usesHomeApp, select: chooseHomeApp, approval: githubHomeApp.approval } : null,
        webhookEndpoint: disclosedWebhookEndpoint,
        seededObservationMachineId: seededWebhookBinding?.targetMaterialization.machineId ?? null,
        refreshWebhookEndpoint: webhookEndpointId === null ? null : refreshWebhookEndpoint,
        webhookEndpointRefreshing,
        watcherCandidates,
        folderWatcherRows,
        nativeSetupProjectionTargets,
        seededWatcherDiscoveryPending,
        watcherFailures,
        selectedWatcherOrigin,
        selectWatcher,
        ...(showsApprovalProfile && accountLifetime?.isCurrent() ? {
            approvalProfileChoice: {
                scope: accountLifetime.scope,
                value: defaultApprovalProfileId,
                strangersCanWrite,
                onChange: chooseApprovalProfile,
            },
        } : {}),
        payloadBrowser,
        filterClauses,
        addFilterClause,
        removeFilterClause,
        setFilterClauseField,
        setFilterClauseOperator,
        setFilterClauseValueText,
        filterValid: filter.valid,
        maximumObservationAgeMsText,
        setMaximumObservationAgeMsText,
        maximumObservationAgeMsValid: maximumObservationAgeMs.valid,
        createDraft,
        invalidateConfiguredSource: eraseConfiguredSource,
        revision,
    }), [
        addFilterClause,
        availableObservationTransports,
        showsApprovalProfile,
        strangersCanWrite,
        setupSheetOpen,
        chooseApprovalProfile,
        chooseEvent,
        configureSource,
        createDraft,
        currentSetupEvent,
        defaultApprovalProfileId,
        effectiveObservationTransport,
        chooseHomeApp,
        githubHomeApp.approval,
        githubHomeApp.offered,
        usesHomeApp,
        eraseConfiguredSource,
        getEventPresentation,
        setObservationTransport,
        disclosedWebhookEndpoint,
        seededWebhookBinding,
        webhookEndpointId,
        webhookEndpointRefreshing,
        refreshWebhookEndpoint,
        eligibleEvents,
        eventCatalogStatus,
        params.machineId,
        params.serverId,
        filterClauses,
        filter.valid,
        getPluginPresentation,
        maximumObservationAgeMs.valid,
        maximumObservationAgeMsText,
        revision,
        payloadBrowser,
        removeFilterClause,
        selectWatcher,
        selectedEvent,
        accountLifetime,
        initialEditSeed,
        initialEventLocalId,
        initialEventPluginId,
        movingSavedSource,
        canChooseSavedWatcher,
        selectedWatcherOrigin,
        labelledTaskQueue,
        sourceDisplayLabel,
        sourceInstanceId,
        sourceStatus,
        sourceFailure,
        setupAvailabilityFailure,
        retainedEventOptions,
        setFilterClauseField,
        setFilterClauseOperator,
        setFilterClauseValueText,
        watcherCandidates,
        folderWatcherRows,
        nativeSetupProjectionTargets,
        seededWatcherDiscoveryPending,
        watcherFailures,
    ]);
}
