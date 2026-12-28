import { AutomationEventTriggerDefinitionStoredPayloadV1Schema, type AutomationEventTriggerDefinitionStoredPayloadV1 } from '@happier-dev/protocol/automations/event';
import { AutomationSourceSelectorIdV1Schema, type AutomationSourceSelectorIdV1 } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { AutomationTriggerIdSchema, AutomationTriggerRevisionSchema, type AutomationTriggerId, type AutomationTriggerRevision } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { PluginEventAutomationSetupResultV1Schema, type PluginEventAutomationSetupResultV1 } from '@happier-dev/protocol/automations/event-setup-result';
import { PluginWebhookEndpointIdV1Schema, type PluginWebhookEndpointIdV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { AUTOMATION_TRIGGER_DEFINITION_ACCOUNT_SCOPED_BLOB_KIND_V1, openAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import type { RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { createAccountScopedStoredContentHistoryReader, type AccountScopedContentCryptoMaterial, type ReadAccountScopedPredecessorHistory } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { readHomeMonitorResultV1, readHomeMonitorStoredAutomationDefinitionV1, type AutomationRunCause, type AutomationDefinitionDetail } from '@happier-dev/protocol/automations/automationApiV3';
import type { AutomationEventFilterV1 } from '@happier-dev/protocol/automations/automationEventFilterV1';
import { AutomationPluginEventDefinitionTriggerSchema, type AutomationPluginEventDefinitionTrigger } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { HEALTH_CHECK_EVENT_REFS_V1, type HealthCheckCauseV1, type HealthCheckStatusV1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import {
    HealthCheckSourceConfigV1Schema, isHealthCheckSourceMovedToHomeV1, isHomeMonitorEventSourceV1,
    type HealthCheckSourceConfigV1, type HomeMonitorDefinitionV1, type HomeMonitorMachineOriginV1,
} from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import type { HealthCheckSubjectV1 } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/jsonSchema';

import { arePluginContributionIdentitiesEqual } from './pluginEventAutomationCurrentness';
import type { AutomationDefinition } from './automationTypes';

type PluginEventTriggerDetail = Extract<
    AutomationDefinitionDetail['triggers'][number],
    Readonly<{ kind: 'pluginEvent' }>
>;

export type PluginEventAutomationEditSeedObservation =
    | Readonly<{
        kind: 'checkpointedPull';
        watcherMaterializationRef: Readonly<{
            machineId: string;
            pluginId: string;
            materializationId: string;
        }>;
    }>
    | Readonly<{
        kind: 'socket';
        watcherMaterializationRef: Readonly<{
            machineId: string;
            pluginId: string;
            materializationId: string;
        }>;
    }>
    | Readonly<{
        kind: 'durablePush';
        webhookEndpointId: PluginWebhookEndpointIdV1;
        webhookRoutingSourceInstanceId: string;
        /** Present for an in-memory strict draft; persisted rows rejoin it through the endpoint owner. */
        endpointMaterializationRef?: Readonly<{
            machineId: string;
            pluginId: string;
            materializationId: string;
        }>;
    }>;

export type PluginEventAutomationEditSeed = Readonly<{
    automationId: string;
    triggerId: AutomationTriggerId;
    expectedTriggerRevision: AutomationTriggerRevision;
    sourceSelectorId?: string;
    enabled: boolean;
    eventRef: Readonly<{ pluginId: string; localId: string }>;
    source: PluginEventAutomationSetupResultV1;
    payloadSchema?: PluginJsonSchemaV2 | null;
    observation: PluginEventAutomationEditSeedObservation;
    filter: AutomationEventFilterV1 | null;
    maximumObservationAgeMs: number | null;
    defaultApprovalProfileId?: string | null;
}>;

/** Joins an authorized current source to the exact retained occurrence that named it. */
export function matchesPluginEventAutomationEditSeed(
    seed: PluginEventAutomationEditSeed,
    reference: Readonly<{ automationId: string; cause: Extract<AutomationRunCause, { triggerKind: 'pluginEvent' }> }>,
): boolean {
    return seed.automationId === reference.automationId
        && seed.triggerId === reference.cause.triggerId
        && seed.expectedTriggerRevision === reference.cause.triggerRevision
        && seed.sourceSelectorId === reference.cause.evidence.sourceSelectorId
        && arePluginContributionIdentitiesEqual(seed.eventRef, reference.cause.evidence.eventRef);
}

/** What the Home last found when it looked, and a failure whose Run it could not start yet. */
export type HomeCheckState = Readonly<{
    result?: Readonly<{ status: HealthCheckStatusV1; observedAt: number; cause?: HealthCheckCauseV1 }>;
    waitingAlert?: Readonly<{ failedAt: number; reason?: string }>;
}>;

/** One computer's saved source of checks, opened on this device. */
export type HealthCheckMachineSource = Readonly<{
    triggerId: AutomationTriggerId;
    revision: AutomationTriggerRevision;
    enabled: boolean;
    sourceSelectorId: AutomationSourceSelectorIdV1;
    trigger: AutomationPluginEventDefinitionTrigger;
    config: HealthCheckSourceConfigV1;
}>;

export type HealthCheckMonitorPlacementEditSeed = Readonly<{
    automationId: string;
    triggerId: AutomationTriggerId;
    expectedRevision: AutomationTriggerRevision;
    enabled: boolean;
}> & (
    /** `machineSource`: the source this check came from, else one of the same Automation that is on. */
    | Readonly<{ placement: 'home'; definition: HomeMonitorDefinitionV1; state: HomeCheckState;
        /** The Environment it was added for. */
        subject?: HealthCheckSubjectV1;
        machineSource?: HealthCheckMachineSource & Readonly<{
            originalCheckId?: string;
            waitingCheckId?: string;
            waitsForThisCheck: boolean;
        }> }>
    /** `homeChecks`: what the Home already runs for the same Automation. `sealed`: this device opened the source and the Home cannot. */
    | Readonly<{ placement: 'machine'; source: HealthCheckMachineSource; sealed?: true;
        homeChecks: readonly Readonly<{ triggerId: AutomationTriggerId; movedFrom: HomeMonitorMachineOriginV1; definition: HomeMonitorDefinitionV1 }>[] }>
);

export type PluginEventAutomationStoredContentAccess =
    | Readonly<{ mode: 'plain' }>
    | Readonly<{ mode: 'e2ee'; material?: AccountScopedContentCryptoMaterial;
        readPredecessorHistory?: ReadAccountScopedPredecessorHistory; predecessorHistory?: RecoverySelectedResealHistory }>;

export type PluginEventAutomationPrivateDetail = Readonly<{
    trigger: PluginEventTriggerDetail;
    storedDefinition: AutomationEventTriggerDefinitionStoredPayloadV1;
}>;

function parseStoredEnvelope(value: string): unknown | null {
    try {
        return JSON.parse(value);
    } catch {
        return null;
    }
}

function readCurrentPluginEventTrigger(
    definition: AutomationDefinition | null,
    triggerId: string,
): PluginEventTriggerDetail | null {
    const id = AutomationTriggerIdSchema.safeParse(triggerId);
    if (
        !id.success
        || !definition
        || definition.detail.kind !== 'available'
        || definition.detail.templateVersion !== definition.templateVersion
    ) return null;

    const detail = definition.detail.value;
    if (detail.id !== definition.id || detail.templateVersion !== definition.templateVersion) return null;
    const trigger = detail.triggers.find((candidate) => candidate.id === id.data);
    const summary = definition.triggers.find((candidate) => candidate.id === id.data);
    if (
        !trigger
        || !summary
        || trigger.kind !== 'pluginEvent'
        || summary.kind !== 'pluginEvent'
        || trigger.revision !== summary.revision
        || trigger.eventRef.pluginId !== summary.eventRef.pluginId
        || trigger.eventRef.localId !== summary.eventRef.localId
        || trigger.sourceSelectorId !== summary.sourceSelectorId
        || trigger.sourceContractVersion !== summary.sourceContractVersion
    ) return null;

    return trigger;
}

function openPluginEventAutomationPrivateDetail(
    automationId: string,
    trigger: PluginEventTriggerDetail,
    access: PluginEventAutomationStoredContentAccess,
    envelope: unknown,
) {
    const revision = AutomationTriggerRevisionSchema.safeParse(trigger.revision);
    const sourceSelectorId = AutomationSourceSelectorIdV1Schema.safeParse(trigger.sourceSelectorId);
    if (!revision.success || !sourceSelectorId.success || envelope === null) return { status: 'invalid' as const, detail: null };
    const opened = openAutomationTriggerDefinitionStoredEnvelopeV1({
        mode: access.mode,
        ...(access.mode === 'e2ee' ? { material: access.material, predecessorHistory: access.predecessorHistory } : {}),
        binding: {
            v: 1,
            automationId,
            triggerId: trigger.id,
            triggerRevision: revision.data,
            triggerKind: 'pluginEvent',
            eventRef: trigger.eventRef,
            sourceSelectorId: sourceSelectorId.data,
        },
        envelope,
    });
    if (opened.kind !== 'available') return { status: opened.kind === 'contentInvalid' ? 'unavailable' : 'invalid', detail: null } as const;
    const storedDefinition = createStoredReadSchema(AutomationEventTriggerDefinitionStoredPayloadV1Schema).safeParse(opened.definition);
    if (!storedDefinition.success) return { status: 'invalid' as const, detail: null };
    return { status: 'available' as const, detail: Object.freeze({ trigger, storedDefinition: storedDefinition.data }) };
}

/** Opens one exact trigger-scoped private definition; no representative row exists. */
export function readPluginEventAutomationPrivateDetail(
    definition: AutomationDefinition | null,
    triggerId: string,
    access: PluginEventAutomationStoredContentAccess,
): PluginEventAutomationPrivateDetail | null {
    const trigger = readCurrentPluginEventTrigger(definition, triggerId);
    return definition && trigger ? openPluginEventAutomationPrivateDetail(definition.id, trigger, access,
        parseStoredEnvelope(trigger.triggerDefinitionEnvelope)).detail : null;
}

/** One editor or Saved Check projection shares a finite Account recovery lease. */
export function createPluginEventAutomationPrivateDetailReader(access: PluginEventAutomationStoredContentAccess | null) {
    const history = createAccountScopedStoredContentHistoryReader(access?.mode === 'e2ee' ? access.readPredecessorHistory : undefined);
    const open = async (definition: AutomationDefinition, trigger: PluginEventTriggerDetail): Promise<PluginEventAutomationPrivateDetail | null> => {
        if (!access) return null;
        const content = parseStoredEnvelope(trigger.triggerDefinitionEnvelope);
        const opened = await history.open({ kind: AUTOMATION_TRIGGER_DEFINITION_ACCOUNT_SCOPED_BLOB_KIND_V1, mode: access.mode, content },
            predecessorHistory => openPluginEventAutomationPrivateDetail(definition.id, trigger,
                access.mode === 'e2ee' && predecessorHistory ? { ...access, predecessorHistory } : access, content));
        return opened.detail;
    };
    const read = async (definition: AutomationDefinition, triggerId: string) => {
        const trigger = readCurrentPluginEventTrigger(definition, triggerId);
        return trigger ? open(definition, trigger) : null;
    };
    const readPlacement = async (definition: AutomationDefinition, trigger: PluginEventTriggerDetail, selected?: PluginEventAutomationPrivateDetail | null) => {
        if (!access) return null;
        const placement = prepareHealthCheckPlacement(definition, trigger, access.mode);
        if (!placement) return null;
        const sources = [];
        for (const machine of placement.machines) {
            const detail = machine.trigger === trigger && selected !== undefined ? selected : await open(definition, machine.trigger);
            sources.push(machine.project(detail));
        }
        return placement.project(sources);
    };
    return {
        read,
        async readPlacementSeed(definition: AutomationDefinition, triggerId: string) {
            const trigger = readCurrentPluginEventTrigger(definition, triggerId);
            return trigger ? readPlacement(definition, trigger) : null;
        },
        async readEditAndPlacementSeed(definition: AutomationDefinition, triggerId: string) {
            const trigger = readCurrentPluginEventTrigger(definition, triggerId);
            const selected = trigger ? await open(definition, trigger) : null;
            return {
                editSeed: projectPluginEventAutomationEditSeed(definition, selected),
                placementSeed: trigger ? await readPlacement(definition, trigger, selected) : null,
            };
        },
        async readEditSeed(definition: AutomationDefinition, triggerId: string) {
            return projectPluginEventAutomationEditSeed(definition, await read(definition, triggerId));
        },
        dispose: history.dispose,
    };
}

const storedHealthCheckSource = createStoredReadSchema(HealthCheckSourceConfigV1Schema);

function prepareHealthCheckMachineSource(trigger: PluginEventTriggerDetail) {
    const { eventRef, observation, sourceContractVersion } = trigger;
    const status = HEALTH_CHECK_EVENT_REFS_V1.status;
    if (eventRef.pluginId !== status.pluginId || eventRef.localId !== status.localId
        || observation.kind === 'durablePush' || !observation.watcher) return null;

    const { machineInstallationId: _installation, ...watcherMaterializationRef } = observation.watcher;
    return {
        trigger,
        project(privateDetail: PluginEventAutomationPrivateDetail | null): HealthCheckMachineSource | null {
            if (!privateDetail) return null;
            const { v: _version, webhookRoutingSourceInstanceId: _routing, ...source } = privateDetail.storedDefinition;
            const config = storedHealthCheckSource.safeParse(source.sourceConfig);
            const machine = AutomationPluginEventDefinitionTriggerSchema.safeParse({
                ...source, kind: 'pluginEvent', eventRef, sourceContractVersion,
                observationTransport: { kind: observation.kind, watcherMaterializationRef },
            });
            const sourceSelectorId = AutomationSourceSelectorIdV1Schema.safeParse(trigger.sourceSelectorId);
            return config.success && machine.success && sourceSelectorId.success ? {
                triggerId: trigger.id, revision: trigger.revision, enabled: trigger.enabled,
                sourceSelectorId: sourceSelectorId.data, trigger: machine.data, config: config.data,
            } : null;
        },
    };
}

function prepareHealthCheckPlacement(definition: AutomationDefinition, trigger: PluginEventTriggerDetail, mode: 'plain' | 'e2ee') {
    const identity = {
        automationId: definition.id, triggerId: trigger.id, expectedRevision: trigger.revision, enabled: trigger.enabled,
    };
    const siblings = definition.triggers.flatMap(sibling => sibling.id === trigger.id ? []
        : readCurrentPluginEventTrigger(definition, sibling.id) ?? []);
    if (!isHomeMonitorEventSourceV1(trigger)) {
        const machine = prepareHealthCheckMachineSource(trigger);
        if (!machine) return null;
        return {
            machines: [machine],
            project([source]: readonly (HealthCheckMachineSource | null)[]): HealthCheckMonitorPlacementEditSeed | null {
                return source ? { ...identity, placement: 'machine', source, ...(mode === 'e2ee' && { sealed: true as const }),
                    homeChecks: siblings.flatMap(sibling => {
                        const saved = sibling.enabled && isHomeMonitorEventSourceV1(sibling) ? readHomeMonitorStoredAutomationDefinitionV1(sibling.triggerDefinitionEnvelope) : null;
                        return saved?.movedFrom ? [{ triggerId: sibling.id, movedFrom: saved.movedFrom, definition: saved.definition }] : [];
                    }) } : null;
            },
        };
    }
    const stored = readHomeMonitorStoredAutomationDefinitionV1(trigger.triggerDefinitionEnvelope);
    if (!stored) return null;
    const { definition: monitor, movedFrom, pending } = stored;
    const result = readHomeMonitorResultV1(stored, trigger);
    return {
        machines: siblings.flatMap(sibling => prepareHealthCheckMachineSource(sibling) ?? []),
        project(sources: readonly (HealthCheckMachineSource | null)[]): HealthCheckMonitorPlacementEditSeed {
            const origin = sources.find(source => source?.sourceSelectorId === (movedFrom?.sourceSelectorId ?? trigger.sourceSelectorId));
            const originTrigger = siblings.find(sibling => sibling.id === origin?.triggerId);
            const waitingCheck = origin?.config.checks.length === 1 ? origin.config.checks[0] : undefined;
            const waitsForThisCheck = waitingCheck !== undefined && originTrigger !== undefined
                && isHealthCheckSourceMovedToHomeV1(originTrigger, [trigger])
                && (!movedFrom || movedFrom.checkId === waitingCheck.checkId);
            const machineSource = origin && (origin.enabled || waitsForThisCheck) ? origin : sources.find(source => source?.enabled);
            const waitingCheckId = waitsForThisCheck ? waitingCheck.checkId : undefined;
            const originalCheckId = machineSource && machineSource === origin ? movedFrom?.checkId : undefined;
            return { ...identity, placement: 'home', definition: monitor, ...(stored.subject && { subject: stored.subject }),
                ...(machineSource && { machineSource: { ...machineSource, originalCheckId, waitingCheckId,
                    waitsForThisCheck } }), state: {
                    ...(result && { result }),
                    ...(pending && { waitingAlert: { failedAt: pending.dueMs, ...(pending.reason && { reason: pending.reason }) } }),
                } };
        },
    };
}

/** Projects placement for callers that already have local content access. */
export function readHealthCheckMonitorPlacementEditSeed(
    definition: AutomationDefinition | null,
    triggerId: string,
    access: PluginEventAutomationStoredContentAccess,
): HealthCheckMonitorPlacementEditSeed | null {
    const trigger = readCurrentPluginEventTrigger(definition, triggerId);
    if (!definition || !trigger) return null;
    const placement = prepareHealthCheckPlacement(definition, trigger, access.mode);
    return placement?.project(placement.machines.map(machine => machine.project(openPluginEventAutomationPrivateDetail(
        definition.id, machine.trigger, access, parseStoredEnvelope(machine.trigger.triggerDefinitionEnvelope),
    ).detail))) ?? null;
}

function readEditSeedObservation(
    trigger: PluginEventTriggerDetail,
    privateDefinition: AutomationEventTriggerDefinitionStoredPayloadV1,
): PluginEventAutomationEditSeedObservation | null {
    const observation = trigger.observation;
    if (observation.kind === 'checkpointedPull' || observation.kind === 'socket') {
        const watcher = observation.watcher;
        if (!watcher || watcher.pluginId !== trigger.eventRef.pluginId) return null;
        return Object.freeze({
            kind: observation.kind,
            watcherMaterializationRef: Object.freeze({
                machineId: watcher.machineId,
                pluginId: watcher.pluginId,
                materializationId: watcher.materializationId,
            }),
        });
    }
    const endpointId = PluginWebhookEndpointIdV1Schema.safeParse(observation.webhookEndpointId);
    if (!endpointId.success || !privateDefinition.webhookRoutingSourceInstanceId) return null;
    return Object.freeze({
        kind: 'durablePush' as const,
        webhookEndpointId: endpointId.data,
        webhookRoutingSourceInstanceId: privateDefinition.webhookRoutingSourceInstanceId,
    });
}

export function readPluginEventAutomationEditSeed(
    definition: AutomationDefinition | null,
    triggerId: string,
    access: PluginEventAutomationStoredContentAccess,
): PluginEventAutomationEditSeed | null {
    return projectPluginEventAutomationEditSeed(definition, readPluginEventAutomationPrivateDetail(definition, triggerId, access));
}

function projectPluginEventAutomationEditSeed(
    definition: AutomationDefinition | null,
    privateDetail: PluginEventAutomationPrivateDetail | null,
): PluginEventAutomationEditSeed | null {
    if (!privateDetail || definition?.detail.kind !== 'available') return null;
    const detail = definition.detail.value;
    const { trigger, storedDefinition } = privateDetail;
    const observation = readEditSeedObservation(trigger, storedDefinition);
    if (!observation) return null;
    const source = PluginEventAutomationSetupResultV1Schema.safeParse({
        v: 1,
        sourceInstanceId: storedDefinition.sourceInstanceId,
        sourceContractVersion: trigger.sourceContractVersion,
        sourceConfig: storedDefinition.sourceConfig,
        displayLabel: storedDefinition.displayLabel,
        strangersCanWrite: storedDefinition.strangersCanWrite,
        ...(detail.observationOnly ? { observationOnly: { kind: 'observationOnly' } } : {}),
    });
    if (!source.success) return null;
    return Object.freeze({
        automationId: detail.id,
        triggerId: trigger.id,
        expectedTriggerRevision: trigger.revision,
        sourceSelectorId: trigger.sourceSelectorId,
        enabled: trigger.enabled,
        eventRef: Object.freeze({ ...trigger.eventRef }),
        source: withRoutedEndpoint(source.data, observation),
        ...(trigger.payloadSchema === undefined ? {} : { payloadSchema: trigger.payloadSchema }),
        observation,
        filter: storedDefinition.filter,
        maximumObservationAgeMs: storedDefinition.maximumObservationAgeMs,
        ...(storedDefinition.defaultApprovalProfileId === undefined
            ? {}
            : { defaultApprovalProfileId: storedDefinition.defaultApprovalProfileId }),
    });
}

/** A trigger whose deliveries another instance names (a Channels or Home app endpoint) keeps naming that endpoint. */
function withRoutedEndpoint(
    source: PluginEventAutomationSetupResultV1,
    observation: PluginEventAutomationEditSeedObservation,
): PluginEventAutomationSetupResultV1 {
    return observation.kind === 'durablePush' && observation.webhookRoutingSourceInstanceId !== source.sourceInstanceId
        ? { ...source, webhookEndpoint: { webhookEndpointId: observation.webhookEndpointId,
            sourceInstanceId: observation.webhookRoutingSourceInstanceId } }
        : source;
}

/**
 * Rehydrates the transient composer from the row's current strict value.
 * Persisted identity/revision remain the original CAS witness; only source
 * setup fields are replaced. This makes closing and reopening an unsaved row
 * show exactly what the plural draft currently contains.
 */
export function pluginEventAutomationEditSeedFromCurrentInput(
    seed: PluginEventAutomationEditSeed,
    value: AutomationPluginEventDefinitionTrigger & Readonly<{ enabled: boolean }>,
): PluginEventAutomationEditSeed {
    const observation: PluginEventAutomationEditSeedObservation = value.observationTransport.kind !== 'durablePush'
        ? Object.freeze({
            kind: value.observationTransport.kind,
            watcherMaterializationRef: Object.freeze({ ...value.observationTransport.watcherMaterializationRef }),
        })
        : Object.freeze({
            kind: 'durablePush' as const,
            webhookEndpointId: value.observationTransport.webhookEndpointId,
            webhookRoutingSourceInstanceId: value.observationTransport.webhookRoutingSourceInstanceId,
            endpointMaterializationRef: Object.freeze({ ...value.observationTransport.endpointMaterializationRef }),
        });
    return Object.freeze({
        ...seed,
        enabled: value.enabled,
        eventRef: Object.freeze({ ...value.eventRef }),
        source: withRoutedEndpoint(PluginEventAutomationSetupResultV1Schema.parse({
            v: 1,
            sourceInstanceId: value.sourceInstanceId,
            sourceContractVersion: value.sourceContractVersion,
            sourceConfig: value.sourceConfig,
            displayLabel: value.displayLabel,
            strangersCanWrite: value.strangersCanWrite,
            ...(seed.source.observationOnly ? { observationOnly: seed.source.observationOnly } : {}),
        }), observation),
        observation,
        filter: value.filter,
        maximumObservationAgeMs: value.maximumObservationAgeMs,
        ...(value.defaultApprovalProfileId === undefined
            ? {}
            : { defaultApprovalProfileId: value.defaultApprovalProfileId }),
    });
}

/**
 * Seeds the canonical Event composer from one not-yet-persisted plural row.
 * The editor's client-stable Automation/trigger identities are presentation
 * currentness witnesses only; the sole Automation writer still owns durable
 * identity and revision admission.
 */
export function pluginEventAutomationEditSeedFromDraftInput(params: Readonly<{
    automationId: string;
    triggerId: string;
    value: AutomationPluginEventDefinitionTrigger & Readonly<{ enabled: boolean }>;
}>): PluginEventAutomationEditSeed {
    const triggerId = AutomationTriggerIdSchema.parse(params.triggerId);
    return pluginEventAutomationEditSeedFromCurrentInput(Object.freeze({
        automationId: params.automationId,
        triggerId,
        expectedTriggerRevision: AutomationTriggerRevisionSchema.parse(0),
        enabled: params.value.enabled,
        eventRef: Object.freeze({ ...params.value.eventRef }),
        source: PluginEventAutomationSetupResultV1Schema.parse({
            v: 1,
            sourceInstanceId: params.value.sourceInstanceId,
            sourceContractVersion: params.value.sourceContractVersion,
            sourceConfig: params.value.sourceConfig,
            displayLabel: params.value.displayLabel,
        }),
        observation: params.value.observationTransport.kind !== 'durablePush'
            ? Object.freeze({
                kind: params.value.observationTransport.kind,
                watcherMaterializationRef: Object.freeze({
                    ...params.value.observationTransport.watcherMaterializationRef,
                }),
            })
            : Object.freeze({
                kind: 'durablePush' as const,
                webhookEndpointId: params.value.observationTransport.webhookEndpointId,
                webhookRoutingSourceInstanceId:
                    params.value.observationTransport.webhookRoutingSourceInstanceId,
                endpointMaterializationRef: Object.freeze({
                    ...params.value.observationTransport.endpointMaterializationRef,
                }),
            }),
        filter: params.value.filter,
        maximumObservationAgeMs: params.value.maximumObservationAgeMs,
        ...(params.value.defaultApprovalProfileId === undefined
            ? {}
            : { defaultApprovalProfileId: params.value.defaultApprovalProfileId }),
    }), params.value);
}
