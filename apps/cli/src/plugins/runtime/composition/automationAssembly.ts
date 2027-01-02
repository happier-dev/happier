import { isAutomationEventSourceHistoryGapCodeV1 } from '@happier-dev/protocol/automations/automationEventSourceStatusV1';
import { createActionExecuteFailureError, isActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createDaemonMcpEventActivationOwner, type DaemonMcpEventActivationOwner, type DaemonMcpEventActivationOwnerOptions } from '@/daemon/automation/mcpEventActivation';
import type { McpEventHistoryGapSource } from '@/mcp/events/declaredMachineMcpEvents';
import { buildMcpEventSourceIdentity } from '@/mcp/events/sep3415EventSourceIdentity';
import { buildMcpEventContributionLocalId } from '@/mcp/events/projectMcpEventsToAutomationCatalog';
import { MCP_EVENT_SOURCE_UNAVAILABLE, McpSep3415AutomationEventSourceConfigV1Schema, SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { logger } from '@/ui/logger';
import type { StoredCredentials } from '@/persistence';
import type { ResolvedContributionRegistry } from '../../projection/registry/types';
import type { PluginSourceCustody } from '../sourceAuthority';
import { createAutomationEventAdoptedDefinitionSetHostV1 } from '../automations/automationEventAdoptedDefinitionSetHost';
import type {
    AutomationEventAdoptedDefinitionSetInvalidateOptionsV1,
    AutomationEventAdoptedDefinitionSetWithHistoryGapRecoveryV1,
} from '../automations/automationEventAdoptedDefinitionSet';
import { arePluginMachineMaterializationRefsEqual } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import type { AutomationEventSourcesListTransportV1, PluginMachineMaterializationRefV1 } from '@happier-dev/protocol';
import type { WorkflowTriggerHealthSourceV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { SavedHealthCheckSourceRead } from '@/deployments/healthChecks/readSavedHealthCheckSource';
import type { MachinePresenceAutomationOccurrenceV1 } from '@happier-dev/protocol/machines/machinePresenceTransitionsV1';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { createAutomationEventActionExecutor } from '../automations/automationEventActionExecutor';
import { MachinePresenceReadResultV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { AutomationEventAdmitResultV1Schema, type AutomationEventSourceDefinitionV1 } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { projectPluginEventAdmissionSourceStatusV1 } from '@happier-dev/plugin-sdk/events';
import type {
    PluginEventAutomationHistoryGapResetActionInputV1,
    PluginEventAutomationHistoryGapResetActionResultV1,
} from '@happier-dev/protocol/automations/automationEventHistoryGapResetActionV1';
import { createAutomationEventWatcherBroker, type AutomationEventWatcherBindingInput } from '../automations/automationEventWatcherBroker';
import type { TeamCredentialWatcherTransport } from '@/providers/broker/teamCredentialWatcherClient';
import type { AutomationEligibleEventCatalogEntryV1 } from '@happier-dev/protocol/daemon/automationEligibleEvents';
import {
    discoverMcpAutomationEligibleEvents,
    type ProjectMcpEventsToAutomationCatalogParams,
} from '@/mcp/events/projectMcpEventsToAutomationCatalog';
import {
    createSep3415EventObserverManager,
    type Sep3415CheckpointStore,
    type Sep3415ClientTransport,
    type Sep3415EventObserverManager,
    type Sep3415EventObserverManagerOptions,
    type Sep3415ObserverStatusEvent,
    type Sep3415SubscriptionSpec,
} from '@/mcp/events/sep3415EventObserver';

type ConsumerLifecycle = Readonly<{
    isCurrent(): boolean;
    retirementSignal: AbortSignal;
}>;

const NATIVE_PRESENCE_FANOUT_CONCURRENCY = 8;

async function runBoundedConcurrent<T>(
    items: readonly T[],
    concurrency: number,
    signal: AbortSignal | undefined,
    work: (item: T) => Promise<void>,
): Promise<void> {
    if (items.length === 0) return;
    const workerCount = Math.min(Math.max(1, concurrency), items.length);
    let nextIndex = 0;
    let firstError: unknown;
    let failed = false;
    const worker = async () => {
        for (;;) {
            if (failed) return;
            signal?.throwIfAborted();
            const index = nextIndex;
            nextIndex += 1;
            if (index >= items.length) return;
            try {
                await work(items[index]!);
            } catch (error) {
                if (!failed) {
                    failed = true;
                    firstError = error;
                }
                return;
            }
        }
    };
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    if (failed) throw firstError;
}

function readChosenPresenceMachine(definition: AutomationEventSourceDefinitionV1): Readonly<{ serverId: string; machineId: string }> | null {
    if (definition.subject?.kind === 'machine') return definition.subject;
    const config = definition.sourceConfig;
    return config && typeof config === 'object' && !Array.isArray(config)
        && typeof config.serverId === 'string' && typeof config.machineId === 'string'
        ? { serverId: config.serverId, machineId: config.machineId } : null;
}

/** The Home can't read a choice kept in the private definition, so it offers every Machine's change. The change comes
 * from the definition's own Home; the saved Home may be a local profile name and is not compared. */
function acceptsMachinePresence(definition: AutomationEventSourceDefinitionV1, fact: MachinePresenceAutomationOccurrenceV1): boolean {
    const chosen = readChosenPresenceMachine(definition);
    if (chosen && chosen.machineId !== fact.machineId) return false;
    const config = definition.sourceConfig;
    return !(config && typeof config === 'object' && !Array.isArray(config)
        && typeof config.afterRevision === 'number' && fact.revision <= config.afterRevision);
}

export function assembleAutomationRuntime(input: Readonly<{
    credentials: StoredCredentials | null;
    activationTargets: ResolvedContributionRegistry['activationTargets'];
    activatedPluginIds: Pick<ReadonlySet<string>, 'has'>;
    resolveCurrentMaterialization(pluginId: string): PluginMachineMaterializationRefV1 | null;
    readPluginOccurrenceId(pluginId: string): string | null;
    readPluginSourceCustody(pluginId: string): PluginSourceCustody | null;
    resolveConsumerLifecycle(pluginId: string): ConsumerLifecycle;
    revalidateCallerMaterialization(candidate: PluginMachineMaterializationRefV1): Promise<boolean>;
    revalidateCallerOccurrence(candidate: Readonly<{ pluginId: string; occurrenceId: string }>): Promise<boolean>;
    onAdopted?(pluginId: string): void;
    readHealthSources?(): Promise<ReadonlyMap<string, WorkflowTriggerHealthSourceV1>>;
    readNativePresence?(definition: AutomationEventSourceDefinitionV1,
        target: Readonly<{ serverId: string; machineId: string }>, signal: AbortSignal): Promise<unknown>;
    watcherTransport?: TeamCredentialWatcherTransport;
    resolveAccountId?: (signal?: AbortSignal) => Promise<string>;
    isEagerStartupReadReady?: () => boolean;
    beforeReadStoredDefinitions?: (pluginId: string, signal?: AbortSignal) => Promise<void>;
    onStoredDefinitionsReadStart?: (pluginId: string) => (result: unknown) => void;
    mcpEventDemand?: Readonly<{
        connectServer: DaemonMcpEventActivationOwnerOptions['connectServer'];
        registerTransport: DaemonMcpEventActivationOwnerOptions['registry']['registerMcpEventTransport'];
        bindCheckpointStore(): Sep3415CheckpointStore;
    }>;
    mcpEvents?: Readonly<{
        resolveTransport: (serverId: string) => Sep3415ClientTransport | null;
        checkpointStore?: Sep3415CheckpointStore;
        admitOccurrence?: Sep3415EventObserverManagerOptions['admitOccurrence'];
        onStatus?: (event: Sep3415ObserverStatusEvent) => void;
        onCatalogRefreshed?: (serverId: string, entries: readonly AutomationEligibleEventCatalogEntryV1[]) => void;
    }>;
}>) {
    const watcherBroker = input.watcherTransport ? createAutomationEventWatcherBroker(input.watcherTransport) : undefined;
    // Lazy SEP-3415 MCP Event observer: zero connections, timers, or reads until
    // an MCP server catalog is discovered or an MCP event subscription is active.
    const mcpEventCatalogByServerId = new Map<string, readonly AutomationEligibleEventCatalogEntryV1[]>();
    type AdoptedMcpEvent = Readonly<{
        entry: (typeof adoptedOwners)[number];
        definition: AutomationEventSourceDefinitionV1;
        serverId: string;
        sourceIdentity: string;
    }>;
    let mcpDefinitions = new Map<string, AdoptedMcpEvent>();
    const defaultMcpEventCursors = new Map<string, string | null>();
    let mcpEventObserver: Sep3415EventObserverManager | null = null;
    const ensureMcpEventObserver = (): Sep3415EventObserverManager | null => {
        if (!input.mcpEvents) return null;
        if (mcpEventObserver) return mcpEventObserver;
        const mcpConfig = input.mcpEvents;
        const checkpointStore: Sep3415CheckpointStore = mcpConfig.checkpointStore ?? input.mcpEventDemand?.bindCheckpointStore() ?? {
            async loadCursor(subscriptionId) {
                return defaultMcpEventCursors.get(subscriptionId) ?? null;
            },
            async saveCursor(subscriptionId, cursor) {
                defaultMcpEventCursors.set(subscriptionId, cursor);
            },
        };
        const admitMcpEventOccurrence: Sep3415EventObserverManagerOptions['admitOccurrence'] = async (occurrence) => {
            const adopted = mcpDefinitions.get(occurrence.subscriptionId);
            if (!nativeEventAdmission || !adopted || adopted.sourceIdentity !== occurrence.sourceIdentity) {
                return { kind: 'unsettled', reason: 'unsettled_admission' };
            }
            const scope = resolveMcpEventExecution(adopted);
            if (!scope) return { kind: 'unsettled', reason: 'unsettled_admission' };
            const { definition } = adopted;
            const result = await nativeEventAdmission({
                ...scope, actionId: 'automation.event.admit', input: {
                    eventRef: definition.eventRef,
                    occurrenceId: occurrence.occurrenceId,
                    occurredAt: occurrence.occurredAt,
                    observationReceivedAt: occurrence.observationReceivedAt,
                    payload: occurrence.payload,
                    definitions: [{ automationId: definition.automationId, triggerId: definition.triggerId,
                        triggerRevision: definition.triggerRevision, sourceSelectorId: definition.sourceSelectorId }],
                },
            });
            const parsed = AutomationEventAdmitResultV1Schema.safeParse(result);
            const disposition = parsed.success && parsed.data.results.length === 1 ? parsed.data.results[0] : undefined;
            // For a Workflow source, Home returns `observed` when the filter rejection is already in History.
            const observedDelta = disposition?.checkpointSafe === true
                && (disposition.kind !== 'observed' || definition.observationOnly !== undefined) ? 1 : 0;
            const admissionStatus = projectPluginEventAdmissionSourceStatusV1({ definition, result: disposition,
                observationReceivedAt: occurrence.observationReceivedAt, observedDelta });
            return disposition?.checkpointSafe === true
                ? { kind: 'checkpointSafe', admissionStatus }
                : { kind: 'unsettled', admissionStatus, reason: disposition?.kind === 'blocked'
                    && (disposition.reason === 'temporarilyUnavailable' || disposition.reason === 'noEnabledAssignment'
                        || disposition.reason === 'controller_unavailable' || disposition.reason === 'capacity')
                    ? 'temporarily_unavailable' : 'unsettled_admission' };
        };
        mcpEventObserver = createSep3415EventObserverManager({
            resolveTransport: mcpConfig.resolveTransport,
            checkpointStore,
            admitOccurrence: mcpConfig.admitOccurrence ?? (nativeEventAdmission ? admitMcpEventOccurrence : async () => undefined),
            onStatus(status, signal) {
                mcpConfig.onStatus?.(status);
                const adopted = mcpDefinitions.get(status.subscriptionId);
                if (!adopted || adopted.sourceIdentity !== status.sourceIdentity) return;
                const initialPeerFailure = status.state === 'backingOff' && status.code === MCP_EVENT_SOURCE_UNAVAILABLE
                    && mcpEventDemand?.hasConnection(adopted.serverId) === false;
                return reportMcpEventStatus(adopted, status.admissionStatus ? {
                    ...status.admissionStatus, state: status.state, code: status.code ?? status.admissionStatus.code,
                } : initialPeerFailure ? {
                    ...mcpEventStatus(adopted), state: 'attention', code: MCP_EVENT_SOURCE_UNAVAILABLE,
                } : {
                    ...mcpEventStatus(adopted), state: status.state,
                    code: status.code === 'recoverableEventError' ? MCP_EVENT_SOURCE_UNAVAILABLE
                        : (status.code ?? (status.state === 'observing' ? 'none' : MCP_EVENT_SOURCE_UNAVAILABLE)),
                    ...(status.observedAt === undefined ? {} : { lastObservedAt: status.observedAt }),
                }, { signal, admission: status.admissionStatus !== undefined,
                    requireDelivery: isAutomationEventSourceHistoryGapCodeV1(status.code) && status.admissionStatus === undefined });
            },
            onCatalogRefreshed: (serverId, entries) => {
                if (entries.length === 0) {
                    mcpEventCatalogByServerId.delete(serverId);
                } else {
                    mcpEventCatalogByServerId.set(serverId, entries);
                }
                mcpConfig.onCatalogRefreshed?.(serverId, entries);
            },
        });
        return mcpEventObserver;
    };
    // Native controllers also consume sources assigned to another observer.
    // The existing definitions invalidation retires this same assembly's view;
    // the next admission borrows one refresh, with no idle or per-arrival scan.
    let healthSources: Promise<ReadonlyMap<string, WorkflowTriggerHealthSourceV1> | Readonly<{ kind: 'unavailable'; code: string; cause?: unknown }>> | null = null;
    const readHealthAlertSource = async (sourceInstanceId: string): Promise<SavedHealthCheckSourceRead> => {
        if (!input.readHealthSources) return { kind: 'unavailable', code: 'health_check_source_unavailable' };
        const pending = (healthSources ??= input.readHealthSources().catch((error: unknown) => {
            if (error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
                return { kind: 'unavailable' as const, code: error.code };
            }
            // A malformed remote response must not suppress the native Inbox
            // transition. Keep the cause in-process; consumers disclose only code.
            return { kind: 'unavailable' as const, code: 'internal_error', cause: error };
        }));
        const current = await pending;
        if ('kind' in current) {
            if (healthSources === pending) healthSources = null;
            return current;
        }
        const source = current.get(sourceInstanceId);
        return source ? { kind: 'available', ...source } : { kind: 'unconfigured' };
    };
    const isEagerStartupOwner = (
        pluginId: string,
        transportKind: AutomationEventSourcesListTransportV1['kind'],
    ): boolean => (pluginId === 'happier.machine.services' && transportKind === 'checkpointedPull')
        || (input.mcpEventDemand !== undefined && pluginId === SEP3415_MCP_EVENTS_PLUGIN_ID_V1 && transportKind !== 'durablePush');
    const adoptedOwners: Array<Readonly<{
        caller: PluginMachineMaterializationRefV1;
        occurrenceId: string;
        transport: AutomationEventSourcesListTransportV1;
        owner: AutomationEventAdoptedDefinitionSetWithHistoryGapRecoveryV1;
    }>> = [];
    const reportedNativePresenceRevisions = new WeakMap<
        AutomationEventAdoptedDefinitionSetWithHistoryGapRecoveryV1,
        string
    >();
    const resolveMcpEventExecution = ({ entry }: AdoptedMcpEvent) => {
        const { caller, occurrenceId } = entry;
        const lifecycle = input.resolveConsumerLifecycle(caller.pluginId);
        const sourceCustody = input.readPluginSourceCustody(caller.pluginId);
        return !sourceCustody || !lifecycle.isCurrent() ? null : {
            caller: { kind: 'plugin' as const, pluginId: caller.pluginId, occurrenceId, sourceCustody, materialization: caller },
            signal: lifecycle.retirementSignal,
        };
    };
    const mcpEventStatus = ({ definition }: AdoptedMcpEvent) => ({
        kind: 'source' as const, automationId: definition.automationId, triggerId: definition.triggerId,
        triggerRevision: definition.triggerRevision, eventRef: definition.eventRef, sourceSelectorId: definition.sourceSelectorId,
        nextRetryAt: null, observedDelta: 0, admittedDelta: 0, skippedDelta: 0,
    });
    const reportMcpEventStatus = async (adopted: AdoptedMcpEvent, status: Readonly<Record<string, unknown>>,
        options: Readonly<{ signal?: AbortSignal; admission?: boolean; requireDelivery?: boolean }>): Promise<void> => {
        const scope = nativeEventAdmission && resolveMcpEventExecution(adopted);
        if (!nativeEventAdmission) return;
        if (!scope) {
            if (options.requireDelivery) throw new Error('automation_event_caller_materialization_unavailable');
            return;
        }
        try {
            const result = await nativeEventAdmission({
                ...scope, actionId: 'automation.event.source.status.report', input: status,
                signal: options.signal ? AbortSignal.any([scope.signal, options.signal]) : scope.signal,
            });
            if (options.requireDelivery && result && typeof result === 'object' && 'ok' in result && result.ok === false) {
                throw result;
            }
        } catch (error) {
            if (options.requireDelivery) throw error;
            if (options.admission) scope.signal.throwIfAborted();
        }
    };
    const mcpEventDemandOptions = input.mcpEventDemand;
    const mcpEventDemand: DaemonMcpEventActivationOwner | undefined = mcpEventDemandOptions && createDaemonMcpEventActivationOwner({
        connectServer: mcpEventDemandOptions.connectServer,
        registry: {
            registerMcpEventTransport: mcpEventDemandOptions.registerTransport,
            reconcileMcpEventSubscriptions: (specs) => assembly.reconcileMcpEventSubscriptions(specs),
            getMcpEventOpenConnectionCount: () => assembly.getMcpEventOpenConnectionCount(),
        },
    });
    function mcpEventSubscriptionId(definition: Pick<McpEventHistoryGapSource, 'automationId' | 'triggerId' | 'triggerRevision'>, sourceIdentity: string): string {
        return computeCanonicalDomainSeparatedDigest('happier.mcp.event.subscription.v1',
            [definition.automationId, definition.triggerId, String(definition.triggerRevision), sourceIdentity]);
    }
    function readMcpHistoryGapTransport(selector: PluginEventAutomationHistoryGapResetActionInputV1) {
        for (const { definition } of mcpDefinitions.values()) {
            const { automationId, triggerId, triggerRevision, sourceSelectorId, observationTransport } = definition;
            if (automationId === selector.automationId && triggerId === selector.triggerId
                && triggerRevision === selector.triggerRevision && sourceSelectorId === selector.sourceSelectorId
                && observationTransport.kind !== 'durablePush') return observationTransport.kind;
        }
        return null;
    }
    async function acknowledgeMcpHistoryGap(
        definition: McpEventHistoryGapSource,
        signal: AbortSignal,
        reportBaseline: (signal: AbortSignal) => Promise<void>,
    ): Promise<PluginEventAutomationHistoryGapResetActionResultV1> {
        signal.throwIfAborted();
        const config = McpSep3415AutomationEventSourceConfigV1Schema.safeParse(definition.sourceConfig);
        if (!config.success || definition.observationTransport.kind === 'durablePush') return { kind: 'stale' };
        const subscriptionId = mcpEventSubscriptionId(definition, buildMcpEventSourceIdentity(config.data));
        const active = mcpDefinitions.get(subscriptionId);
        if (!active || active.definition.sourceSelectorId !== definition.sourceSelectorId
            || active.definition.eventRef.localId !== definition.eventRef.localId
            || !arePluginMachineMaterializationRefsEqual(active.entry.caller, definition.observationTransport.watcherMaterializationRef)) {
            return { kind: 'stale' };
        }
        return await mcpEventObserver?.acknowledgeHistoryGap(subscriptionId, signal, reportBaseline) ?? { kind: 'stale' };
    }
    async function reconcileMcpDemand(): Promise<void> {
        if (!mcpEventDemand) return;
        const lifecycle = input.resolveConsumerLifecycle(SEP3415_MCP_EVENTS_PLUGIN_ID_V1);
        if (!lifecycle.isCurrent()) return;
        const next = new Map<string, AdoptedMcpEvent>();
        const specs: Sep3415SubscriptionSpec[] = [];
        for (const entry of adoptedOwners) {
            if (entry.caller.pluginId !== SEP3415_MCP_EVENTS_PLUGIN_ID_V1 || entry.transport.kind === 'durablePush') continue;
            const projection = entry.owner.readPublicProjection();
            if (projection.kind !== 'available') continue;
            for (const definition of projection.definitions) {
                const transport = definition.observationTransport;
                if (transport.kind === 'durablePush' || transport.kind !== entry.transport.kind
                    || !arePluginMachineMaterializationRefsEqual(transport.watcherMaterializationRef, entry.caller)) continue;
                const config = McpSep3415AutomationEventSourceConfigV1Schema.safeParse(definition.sourceConfig);
                if (!config.success || config.data.delivery === 'webhook'
                    || definition.eventRef.localId !== buildMcpEventContributionLocalId(config.data.serverId, config.data.eventName)) continue;
                const sourceIdentity = buildMcpEventSourceIdentity(config.data);
                const subscriptionId = mcpEventSubscriptionId(definition, sourceIdentity);
                next.set(subscriptionId, { entry, definition, serverId: config.data.serverId, sourceIdentity });
                specs.push({ subscriptionId, serverId: config.data.serverId, eventName: config.data.eventName,
                    ...(config.data.input ? { input: config.data.input } : {}), mode: transport.kind === 'socket' ? 'stream' : 'poll' });
            }
        }
        mcpDefinitions = next;
        await mcpEventDemand.reconcileDemand(specs, lifecycle.retirementSignal);
    }
    async function refreshActivatedPlugin(pluginId?: string): Promise<void> {
        const credentials = input.credentials;
        if (!credentials) return;
        const sourceTargets = input.activationTargets.filter((target) => (
            (pluginId === undefined || target.pluginId === pluginId)
            && input.activatedPluginIds.has(target.pluginId)
            && (target.manifest.contributes.events ?? []).some((event) => (
                event.kind === 'event'
                && event.automation?.eligible === true
                && event.automation.source.supportedObservationTransports.some((transport) => (
                    transport === 'checkpointedPull' || transport === 'durablePush' || transport === 'socket'
                ))
            ))
        ));
        for (const target of sourceTargets) {
            const caller = input.resolveCurrentMaterialization(target.pluginId);
            const occurrenceId = input.readPluginOccurrenceId(target.pluginId);
            const sourceCustody = input.readPluginSourceCustody(target.pluginId);
            if (!caller || !occurrenceId || !sourceCustody) continue;
            const lifecycle = input.resolveConsumerLifecycle(target.pluginId);
            const transportKinds = new Set<'checkpointedPull' | 'durablePush' | 'socket'>();
            for (const event of target.manifest.contributes.events ?? []) {
                if (event.kind !== 'event' || event.automation?.eligible !== true) continue;
                for (const transport of event.automation.source.supportedObservationTransports) {
                    transportKinds.add(transport);
                }
            }
            for (const transportKind of transportKinds) {
                if (adoptedOwners.some(candidate => (
                    candidate.occurrenceId === occurrenceId
                    && candidate.transport.kind === transportKind
                    && arePluginMachineMaterializationRefsEqual(candidate.caller, caller)
                ))) continue;
                const transport: AutomationEventSourcesListTransportV1 = transportKind === 'checkpointedPull'
                    ? { kind: 'checkpointedPull' }
                    : transportKind === 'socket'
                        ? { kind: 'socket' }
                        : { kind: 'durablePush' };
                const owner = createAutomationEventAdoptedDefinitionSetHostV1({
                    credentials,
                    caller,
                    occurrenceId,
                    sourceCustody,
                    transport,
                    occurrenceSignal: lifecycle.retirementSignal,
                    isOccurrenceCurrent: () => {
                        const current = input.resolveCurrentMaterialization(target.pluginId);
                        return lifecycle.isCurrent()
                            && current !== null
                            && arePluginMachineMaterializationRefsEqual(current, caller);
                    },
                    revalidateCallerMaterialization: input.revalidateCallerMaterialization,
                    revalidateCallerOccurrence: input.revalidateCallerOccurrence,
                    ...(input.beforeReadStoredDefinitions
                        ? {
                            beforeReadStoredDefinitions: (signal?: AbortSignal) =>
                                input.beforeReadStoredDefinitions!(target.pluginId, signal),
                        }
                        : {}),
                    ...(input.onStoredDefinitionsReadStart
                        ? {
                            onStoredDefinitionsReadStart: () =>
                                input.onStoredDefinitionsReadStart!(target.pluginId),
                        }
                        : {}),
                    onAdopted: () => input.onAdopted?.(target.pluginId),
                });
                const adopted = Object.freeze({ caller, occurrenceId, transport, owner });
                adoptedOwners.push(adopted);
                if (isEagerStartupOwner(target.pluginId, transportKind) && (input.isEagerStartupReadReady?.() ?? true)) {
                    await owner.reconcileCatalog(lifecycle.retirementSignal);
                    await reportNativePresenceObservation(adopted);
                }
            }
        }
        await assembly.replayMachinePresence(pluginId === undefined ? undefined : [pluginId]);
        if (pluginId === undefined || pluginId === SEP3415_MCP_EVENTS_PLUGIN_ID_V1) {
            await reconcileMcpDemand().catch(() => logger.debug('MCP automation event source activation unavailable'));
        }
    }
    // The resolver belongs to this assembly, not its initial active snapshot.
    // A dormant source can gain its existing owner before its service starts.
    const resolveAdoptedDefinitionSet = (
        caller: PluginMachineMaterializationRefV1,
        occurrenceId: string,
        transport: AutomationEventSourcesListTransportV1,
    ): AutomationEventAdoptedDefinitionSetWithHistoryGapRecoveryV1 | null => {
        const current = input.resolveCurrentMaterialization(caller.pluginId);
        if (current === null || !arePluginMachineMaterializationRefsEqual(current, caller)) return null;
        return adoptedOwners.find((candidate) => (
            arePluginMachineMaterializationRefsEqual(candidate.caller, caller)
            && candidate.occurrenceId === occurrenceId
            && candidate.transport.kind === transport.kind
        ))?.owner ?? null;
    };
    const resolveHistoryGapSource = async (request: Readonly<{
        pluginId: string;
        eventLocalIds: readonly string[];
        reset: import('@happier-dev/protocol').PluginEventAutomationHistoryGapResetActionInputV1;
        signal: AbortSignal;
        isCurrent(): boolean;
    }>) => {
        request.signal.throwIfAborted();
        if (!request.isCurrent()) return null;
        const caller = input.resolveCurrentMaterialization(request.pluginId);
        const occurrenceId = input.readPluginOccurrenceId(request.pluginId);
        if (!caller || !occurrenceId) return null;
        const owner = resolveAdoptedDefinitionSet(caller, occurrenceId, { kind: 'checkpointedPull' });
        if (!owner) return null;
        const definition = await owner.readCurrentCheckpointedPullSource({
            reset: request.reset,
            signal: request.signal,
        });
        request.signal.throwIfAborted();
        const currentCaller = input.resolveCurrentMaterialization(request.pluginId);
        if (
            definition === null
            || !request.isCurrent()
            || currentCaller === null
            || !arePluginMachineMaterializationRefsEqual(caller, currentCaller)
            || definition.eventRef.pluginId !== request.pluginId
            || !request.eventLocalIds.includes(definition.eventRef.localId)
        ) return null;
        return Object.freeze({
            eventLocalId: definition.eventRef.localId,
            sourceConfig: structuredClone(definition.sourceConfig),
        });
    };
    const nativeEventAdmission = input.credentials ? createAutomationEventActionExecutor({
        credentials: input.credentials,
        revalidateCallerMaterialization: input.revalidateCallerMaterialization,
        revalidateCallerOccurrence: input.revalidateCallerOccurrence,
        resolveAdoptedDefinitionSet,
        ...(input.resolveAccountId ? { resolveAccountId: input.resolveAccountId } : {}),
    }) : null;
    async function reportNativePresenceObservation(entry: (typeof adoptedOwners)[number]): Promise<void> {
        if (!nativeEventAdmission || entry.caller.pluginId !== 'happier.machine.services'
            || entry.transport.kind !== 'checkpointedPull') return;
        const lifecycle = input.resolveConsumerLifecycle(entry.caller.pluginId);
        const sourceCustody = input.readPluginSourceCustody(entry.caller.pluginId);
        const projection = entry.owner.readPublicProjection();
        if (!sourceCustody || !lifecycle.isCurrent() || projection.kind !== 'available') return;
        const eligible = projection.definitions.filter((definition) => (
            (definition.eventRef.localId === 'machine-offline' || definition.eventRef.localId === 'machine-online')
            && definition.observationTransport.kind === 'checkpointedPull'
            && arePluginMachineMaterializationRefsEqual(definition.observationTransport.watcherMaterializationRef, entry.caller)
        ));
        await runBoundedConcurrent(eligible, NATIVE_PRESENCE_FANOUT_CONCURRENCY, lifecycle.retirementSignal, async (definition) => {
            const result = await nativeEventAdmission({ actionId: 'automation.event.source.status.report',
                caller: { kind: 'plugin', pluginId: entry.caller.pluginId, occurrenceId: entry.occurrenceId,
                    sourceCustody, materialization: entry.caller }, signal: lifecycle.retirementSignal,
                input: { kind: 'source', automationId: definition.automationId, triggerId: definition.triggerId,
                    triggerRevision: definition.triggerRevision, eventRef: definition.eventRef,
                    sourceSelectorId: definition.sourceSelectorId, state: 'observing', code: 'none',
                    nextRetryAt: null, observedDelta: 0, admittedDelta: 0, skippedDelta: 0 },
            });
            if (isActionExecuteFailure(result)) throw createActionExecuteFailureError(result);
        });
        reportedNativePresenceRevisions.set(entry.owner, projection.revision);
    }
    const assembly = Object.freeze({
        /** Reconnect replays only known, demanded Machine keys. Any-Machine
         * subscriptions consume future native pushes; no inventory census. */
        async replayMachinePresence(pluginIds?: readonly string[]): Promise<void> {
            if (!input.readNativePresence || (pluginIds && !pluginIds.includes('happier.machine.services'))) return;
            const reads = new Map<string, { definition: AutomationEventSourceDefinitionV1;
                target: { serverId: string; machineId: string }; definitions: AutomationEventSourceDefinitionV1[]; signal: AbortSignal }>();
            for (const { caller, transport, owner } of adoptedOwners) {
                if (caller.pluginId !== 'happier.machine.services' || transport.kind !== 'checkpointedPull') continue;
                const projection = owner.readPublicProjection();
                if (projection.kind !== 'available') continue;
                for (const definition of projection.definitions) {
                    if (definition.eventRef.localId !== 'machine-offline' && definition.eventRef.localId !== 'machine-online') continue;
                    const selected = readChosenPresenceMachine(definition);
                    if (!selected) continue;
                    const target = { serverId: selected.serverId, machineId: selected.machineId };
                    const key = JSON.stringify([target.serverId, target.machineId]);
                    const previous = reads.get(key);
                    if (previous) previous.definitions.push(definition);
                    else reads.set(key, { definition, target, definitions: [definition],
                        signal: input.resolveConsumerLifecycle(caller.pluginId).retirementSignal });
                }
            }
            const readList = [...reads.values()];
            const pendingOccurrencesByRead: MachinePresenceAutomationOccurrenceV1[][] = Array.from({ length: readList.length }, () => []);
            await runBoundedConcurrent(
                readList.map((read, index) => ({ read, index })),
                NATIVE_PRESENCE_FANOUT_CONCURRENCY,
                undefined,
                async ({ read, index }) => {
                    const result = MachinePresenceReadResultV1Schema.parse(await input.readNativePresence!(read.definition, read.target, read.signal));
                    if (result.kind !== 'present') return;
                    const collected: MachinePresenceAutomationOccurrenceV1[] = [];
                    for (const fact of result.occurrences ?? []) {
                        const eligible = new Set(read.definitions.filter(definition => acceptsMachinePresence(definition, fact))
                            .map(definition => definition.triggerId));
                        const definitions = fact.definitions.filter(selector => eligible.has(selector.triggerId));
                        if (definitions.length) collected.push({ ...fact, definitions });
                    }
                    pendingOccurrencesByRead[index] = collected;
                },
            );
            const allPendingOccurrences = pendingOccurrencesByRead.flat();
            if (allPendingOccurrences.length > 0) {
                await this.admitMachinePresenceOccurrences(allPendingOccurrences);
            }
        },
        /** Native presence owns candidate selection; the adopted private Event
         * definition owns filtering and the normal Event Action owns admission. */
        async admitMachinePresenceOccurrences(occurrences: readonly MachinePresenceAutomationOccurrenceV1[]) {
            if (!nativeEventAdmission || occurrences.length === 0) return;
            for (const { caller, occurrenceId, transport, owner } of adoptedOwners) {
                if (caller.pluginId !== 'happier.machine.services' || transport.kind !== 'checkpointedPull') continue;
                const lifecycle = input.resolveConsumerLifecycle(caller.pluginId);
                const sourceCustody = input.readPluginSourceCustody(caller.pluginId);
                if (!sourceCustody || !lifecycle.isCurrent()) continue;
                if (owner.readPublicProjection().kind === 'initializing') {
                    await owner.reconcileCatalog(lifecycle.retirementSignal);
                }
                await runBoundedConcurrent(occurrences, NATIVE_PRESENCE_FANOUT_CONCURRENCY, lifecycle.retirementSignal, async (fact) => {
                    const eventRef = { pluginId: caller.pluginId, localId: `machine-${fact.transition}` };
                    let projection = owner.readPublicProjection({ definitions: fact.definitions });
                    if (projection.kind === 'initializing') {
                        await owner.reconcileCatalog(lifecycle.retirementSignal);
                        projection = owner.readPublicProjection({ definitions: fact.definitions });
                    }
                    if (projection.kind !== 'available') return;
                    const definitions = projection.definitions.filter(definition =>
                        definition.eventRef.pluginId === eventRef.pluginId && definition.eventRef.localId === eventRef.localId
                        && acceptsMachinePresence(definition, fact));
                    if (!definitions.length) return;
                    const observationReceivedAt = Date.now();
                    const scope = {
                        caller: { kind: 'plugin' as const, pluginId: caller.pluginId, occurrenceId, sourceCustody, materialization: caller },
                        signal: lifecycle.retirementSignal,
                    };
                    const result = await nativeEventAdmission({ ...scope, actionId: 'automation.event.admit',
                        input: { eventRef, occurrenceId: computeCanonicalDomainSeparatedDigest('happier.machine.presence.occurrence.v1',
                            [fact.serverId, fact.machineId, fact.transition, String(fact.revision)]),
                            occurredAt: fact.occurredAt, observationReceivedAt,
                            payload: { serverId: fact.serverId, machineId: fact.machineId, transition: fact.transition,
                                revision: fact.revision, observedAt: fact.occurredAt },
                            subjectContexts: [{ role: 'operand', subject: { kind: 'machine', serverId: fact.serverId, machineId: fact.machineId } }],
                            definitions: definitions.map(definition => ({ automationId: definition.automationId,
                                triggerId: definition.triggerId, triggerRevision: definition.triggerRevision, sourceSelectorId: definition.sourceSelectorId })) },
                    });
                    if (isActionExecuteFailure(result)) throw createActionExecuteFailureError(result);
                    const parsed = AutomationEventAdmitResultV1Schema.safeParse(result);
                    if (!parsed.success || parsed.data.results.length !== definitions.length) return;
                    for (const [index, definition] of definitions.entries()) {
                        const disposition = parsed.data.results[index];
                        const status = projectPluginEventAdmissionSourceStatusV1({ definition, result: disposition,
                            observationReceivedAt, observedDelta: disposition?.checkpointSafe === true ? 1 : 0 });
                        // The occurrence is settled; a lost status line must not stop the next ones.
                        await nativeEventAdmission({ ...scope, actionId: 'automation.event.source.status.report', input: status })
                            .catch(() => { scope.signal.throwIfAborted(); });
                    }
                });
            }
        },
        /** Absent `pluginIds` dirties every adopted catalog; present, only those plugins'. */
        invalidateSourceDefinitions(
            pluginIds?: readonly string[],
            options?: AutomationEventAdoptedDefinitionSetInvalidateOptionsV1,
        ) {
            healthSources = null;
            for (const { caller, owner } of adoptedOwners) {
                if (pluginIds === undefined || pluginIds.includes(caller.pluginId)) owner.invalidate(options);
            }
        },
        async refreshSourceDefinitions(pluginIds?: readonly string[]) {
            const targets = adoptedOwners.filter((entry) => {
                if (pluginIds !== undefined) return pluginIds.includes(entry.caller.pluginId);
                return isEagerStartupOwner(entry.caller.pluginId, entry.transport.kind)
                    || entry.owner.readPublicProjection().kind !== 'initializing';
            });
            await Promise.all(targets.map(async (entry) => {
                const refreshed = await entry.owner.reconcileCatalog(input.resolveConsumerLifecycle(entry.caller.pluginId).retirementSignal);
                if (refreshed.kind === 'adopted'
                    || (refreshed.kind === 'unchanged'
                        && reportedNativePresenceRevisions.get(entry.owner) !== refreshed.revision)) {
                    await reportNativePresenceObservation(entry);
                }
            }));
            watcherBroker?.reconcileAdopted();
            if (!pluginIds || pluginIds.includes(SEP3415_MCP_EVENTS_PLUGIN_ID_V1)) {
                await reconcileMcpDemand().catch(() => logger.debug('MCP automation event source activation unavailable'));
            }
        },
        resetWatcherBrokerOnReconnect: () => watcherBroker?.resetOnReconnect(),
        bindAutomationEventWatcherRead(request: AutomationEventWatcherBindingInput) {
            const caller = request.caller;
            if (!watcherBroker || caller?.kind !== 'plugin' || !caller.materialization) return null;
            const materialization = caller.materialization;
            return watcherBroker.bind(request, input.resolveConsumerLifecycle(caller.pluginId).retirementSignal,
                kind => resolveAdoptedDefinitionSet(materialization, caller.occurrenceId, { kind }));
        },
        bindPreviewSourceRead(request: Parameters<ReturnType<typeof createAutomationEventWatcherBroker>['bindPreviewSource']>[0]) {
            return watcherBroker?.bindPreviewSource(request) ?? null;
        },
        readHealthAlertSource,
        refreshActivatedPlugin,
        resolveAdoptedDefinitionSet,
        resolveHistoryGapSource,
        readMcpHistoryGapTransport,
        acknowledgeMcpHistoryGap,
        async discoverMcpEventCatalog(
            params: Omit<ProjectMcpEventsToAutomationCatalogParams, 'events'> & Readonly<{ signal?: AbortSignal }>,
        ): Promise<readonly AutomationEligibleEventCatalogEntryV1[]> {
            const transport = input.mcpEvents?.resolveTransport(params.serverId) ?? null;
            if (!transport) return [];
            const entries = await discoverMcpAutomationEligibleEvents({
                ...params,
                transport,
            });
            if (entries.length === 0) {
                mcpEventCatalogByServerId.delete(params.serverId);
            } else {
                mcpEventCatalogByServerId.set(params.serverId, entries);
            }
            input.mcpEvents?.onCatalogRefreshed?.(params.serverId, entries);
            return entries;
        },
        readMcpEventCatalog(): readonly AutomationEligibleEventCatalogEntryV1[] {
            if (mcpEventCatalogByServerId.size === 0) return [];
            return [...mcpEventCatalogByServerId.values()].flat();
        },
        async reconcileMcpEventSubscriptions(specs: readonly Sep3415SubscriptionSpec[]): Promise<void> {
            if (specs.length === 0 && mcpEventObserver === null) return;
            const observer = ensureMcpEventObserver();
            if (!observer) return;
            await observer.reconcileSubscriptions(specs);
        },
        getMcpEventOpenConnectionCount(): number {
            return mcpEventObserver?.getOpenConnectionCount() ?? 0;
        },
        async disposeMcpEventObserver(): Promise<void> {
            mcpDefinitions.clear();
            await mcpEventDemand?.dispose();
            const observer = mcpEventObserver;
            mcpEventObserver = null;
            if (observer) {
                await observer.dispose();
            }
        },
    });
    return assembly;
}
