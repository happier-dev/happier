import { createHash } from 'node:crypto';
import { AutomationEventAdmitHttpRequestV1Schema, AutomationEventTriggerDefinitionStoredPayloadV1Schema, evaluateAutomationEventFilterV1, isAutomationEventObservationFreshV1, isSameAutomationEventDeclarationReleaseV1, type AutomationEventAdmitHostEvidenceV1, type AutomationEventFilterV1 } from '@happier-dev/protocol/automations/event';
import { AutomationEventAdmitHttpResultV1Schema, type AutomationEventAdmitContinuationV1, type AutomationEventAdmitHttpInputV1, type AutomationEventAdmitItemResultV1, type AutomationEventAdmitHttpResultV1 } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { AutomationStoredContentEnvelopeV1Schema } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import type { AutomationRunPluginEventTriggerEvidenceV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { projectPluginAutomationSubjectsV1 } from '@happier-dev/protocol/automations/automationPluginSubjectV1';
import { automationSubjectMatchesV1, projectAdmittedEventWorkflowSubjectV1, type WorkflowRunTriageSubjectIndexV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { AutomationTriggerIdSchema, type AutomationTriggerId } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { AutomationOverlapPolicyV1 } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import {
    DEFAULT_MAX_TRIGGER_DISPOSITIONS_PER_TRIGGER_V1,
    projectTriggerDispositionTrailV1,
    type AutomationTriggerDispositionCodeV1,
    type AutomationTriggerDispositionEntryV1,
    type AutomationTriggerDispositionTrailV1,
} from '@happier-dev/protocol/automations/automationTriggerDispositionV1';
import { isDeploymentReceiptEventSourceV1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { buildAutomationPluginEventOccurrenceEvidenceV1, deriveAutomationOccurrenceKeyV1, type AutomationOccurrenceKeyV1, type AutomationPluginEventOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { isAutomationTriggerEvidenceCiphertextV1 } from '@happier-dev/protocol/automations/automationEventTriggerEvidence';
import { isValidPluginJsonSchemaValue } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { openAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { type AutomationSourceSelectorIdV1 } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { HOME_MONITOR_EVENT_REFS_V1, isHomeMonitorTransitionEventV1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { buildHomeMonitorIncidentPayloadV1, type HomeMonitorDefinitionV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import type { Prisma } from "@prisma/client";

import { acquireAccountEncryptionTransitionFenceInTx } from "@/app/encryption/accountEncryptionTransition";
import { acquireWorkflowPublicationLocksInTx } from "@/app/workflows/acquireWorkflowPublicationLocksInTx";
import {
    evaluateWorkflowTriggerPreflightV1,
    resolveWorkflowOverlapAdmissionV1,
    type WorkflowActiveRunSnapshotV1,
} from "@/app/workflows/workflowPreflightAndDedupe";
import { AUTOMATION_RUN_TERMINAL_STATES } from "./automationTypes";
import { type DeclarationIntentIdentity } from "@/app/plugins/availability/declarationReadRows";
import {
    validateCurrentPluginWebhookInvocationReferenceTxV1,
    type PluginWebhookInvocationReferenceValidationResultV1,
} from "@/app/plugins/webhooks/claimStore";
import { linkPluginWebhookAutomationRunInTx } from "@/app/plugins/webhooks/automationCustody";
import { createVerifiedWebhookIngressEventDedupeKeyV1 } from "@/app/plugins/webhooks/deliveryIdentity";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { afterTx, inTx, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

import { matchesAutomationAccountContentIdentityAtFence } from "./automationAccountCurrentness";
import {
    assertCurrentAutomationEventCallerMaterializationTx,
    readCurrentAutomationEventDurablePushEndpointTargetTxV1,
    readCurrentAutomationEventDurablePushWebhookContributionV1,
    resolveCurrentAutomationEventContributionTx,
    sameAutomationEventDurablePushWebhookContributionV1,
    AutomationEventCurrentnessError,
    type AutomationEventCallerV1,
    type CurrentAutomationEventContributionV1,
} from "./automationEventCurrentness";
import {
    classifyPlainAutomationOccurrenceEvidence,
    encodePlainAutomationOccurrenceEvidence,
    findAutomationOccurrencesTx,
    rejoinAutomationOccurrenceInsertRace,
} from "./automationOccurrencePersistence";
import {
    validateAutomationStoredContentEnvelopeOuterForMode,
    readAutomationTriggerDefinitionBinding,
    validateAutomationTriggerDefinitionEnvelopeOuterForMode,
} from "./automationStoredContentRead";
import {
    admitAutomationRunsTx,
    matchesAutomationRunOccurrenceEvidenceEquality,
    type AutomationRunAdmissionIneligibleReason,
} from "./automationRunAdmissionService";
import { isHomeMonitorTrigger } from '@/app/workers/homeMonitorStorage';
import { ManagedRefusalCodeV1Schema } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import type { MachineDaemonPresenceSocketServer } from '@/app/machines/machineDaemonPresence';
import type { Fastify } from '@/app/api/types';
import { resolveAutomationPresetPoolSelections, type AutomationPresetPoolSelection } from './automationPresetPoolSelection';

function encodeExecutionTriggerEvidence(evidence: AutomationRunPluginEventTriggerEvidenceV1): string {
    return createCanonicalJsonSigningInput(AutomationStoredContentEnvelopeV1Schema.parse({ t: "plain", v: evidence }));
}

/** Enter the same durable Event admission owner with Home-authored status metadata.
 * The worker calls this after its conditional write on the due trigger has won. */
export async function admitHomeMonitorTransitionInTx(params: {
    tx: Tx; accountId: string; trigger: {
        id: string; automationId: string; kind: string; eventPluginId: string | null;
        eventLocalId: string | null; revision: number; sourceSelectorId: string | null;
    }; definition: HomeMonitorDefinitionV1; bundledMachineId?: string; transition: 'failed' | 'recovered'; due: Date; now: Date;
}) {
    const { tx, accountId, trigger, definition, transition, due, now } = params;
    if (!isHomeMonitorTrigger(trigger)) throw new Error('Home monitor transition requires a Home trigger');
    const eventRef = transition === 'failed' && definition.kind === 'daemon_offline'
        ? HOME_MONITOR_EVENT_REFS_V1.daemonOffline : HOME_MONITOR_EVENT_REFS_V1[transition];
    const triggerId = AutomationTriggerIdSchema.parse(trigger.id);
    const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({
        eventRef, sourceSelectorId: trigger.sourceSelectorId ?? '',
        occurrenceId: `${trigger.revision}:${due.getTime()}`,
        occurredAt: due.getTime(), payload: buildHomeMonitorIncidentPayloadV1(definition, transition, params.bundledMachineId),
    });
    const [result] = await admitAutomationRunsTx({
        tx, accountId, admissions: [{ automationId: trigger.automationId, now,
            triggerEvidenceEnvelope: encodePlainAutomationOccurrenceEvidence(evidence),
            executionTriggerEvidenceEnvelope: encodeExecutionTriggerEvidence({
                ...evidence, sourceInstanceId: trigger.id, sourceContractVersion: 1,
                observationReceivedAt: now.getTime(), filter: { version: null, result: 'matched' },
            }),
            cause: { kind: 'trigger', triggerId, triggerRevision: trigger.revision, triggerKind: 'pluginEvent',
                occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }), occurredAt: evidence.occurredAt,
                evidence: { eventRef, sourceSelectorId: evidence.sourceSelectorId },
            },
        }],
    });
    return result;
}

export type AutomationEventAdmissionCallerV1 = AutomationEventCallerV1;

export class AutomationEventAdmissionError extends Error {
    readonly code:
        | "caller_materialization_not_current"
        | "event_contribution_not_current";

    constructor(code: AutomationEventAdmissionError["code"]) {
        super(code);
        this.name = "AutomationEventAdmissionError";
        this.code = code;
    }
}

type Candidate = Readonly<{
    groupKey: string;
    automationId: string;
    triggerId: AutomationTriggerId;
    triggerRevision: number;
    occurrenceKey: AutomationOccurrenceKeyV1;
    sourceSelectorId: AutomationSourceSelectorIdV1;
    occurredAt: Date;
    workflowSubject?: WorkflowRunTriageSubjectIndexV1;
    evidence: AutomationPluginEventOccurrenceEvidenceV1;
    occurrenceEvidenceEqualityTag: string | null;
    triggerEvidenceEnvelope: string;
    executionTriggerEvidenceEnvelope: string;
    overlapPolicy?: AutomationOverlapPolicyV1;
    terminalSkippedReason?: "no_work";
}>;

type EncryptedCandidate = Readonly<{
    group: DefinitionGroup<EncryptedDefinition>;
    automationId: string;
    triggerId: AutomationTriggerId;
    triggerRevision: number;
    occurrenceKey: AutomationOccurrenceKeyV1;
    sourceSelectorId: AutomationSourceSelectorIdV1;
    occurredAt: Date;
    workflowSubject?: WorkflowRunTriageSubjectIndexV1;
    overlapPolicy?: AutomationOverlapPolicyV1;
    occurrenceEvidenceEqualityTag: string;
    predecessorOccurrenceEvidenceEqualityTag?: string;
    triggerEvidenceEnvelope: string;
    terminalSkippedReason?: "overlap_coalesced";
}>;

type ExistingOccurrenceRow = Readonly<{
    id: string;
    errorCode: string | null;
    automationId: string;
    triggerId: string | null;
    causeKind: string;
    causeTriggerKind: string | null;
    causeEventPluginId: string | null;
    causeEventLocalId: string | null;
    causeOccurredAt: Date | null;
    occurrenceKey: string | null;
    causeSourceSelectorId: string | null;
    occurrenceEvidenceEqualityTag: string | null;
    triggerEvidenceEnvelope: string | null;
}>;

const existingEventOccurrenceSelect = {
    id: true,
    errorCode: true,
    automationId: true,
    triggerId: true,
    causeKind: true,
    causeTriggerKind: true,
    causeEventPluginId: true,
    causeEventLocalId: true,
    causeOccurredAt: true,
    occurrenceKey: true,
    causeSourceSelectorId: true,
    occurrenceEvidenceEqualityTag: true,
    triggerEvidenceEnvelope: true,
} satisfies Prisma.AutomationRunSelect;

const currentEventAdmissionTriggerSelect = {
    id: true,
    automationId: true,
    enabled: true,
    deletedAt: true,
    revision: true,
    createdAt: true,
    kind: true,
    scheduleKind: true,
    eventPluginId: true,
    eventLocalId: true,
    sourceSelectorId: true,
    sourceContractVersion: true,
    observationTransport: true,
    webhookEndpointId: true,
    observationStartsAt: true,
    watcherMachineId: true,
    watcherMachineInstallationId: true,
    watcherPluginId: true,
    watcherMaterializationId: true,
    definitionEnvelope: true,
    automation: { select: { id: true, enabled: true, deletedAt: true, scopeSessionId: true } },
} satisfies Prisma.AutomationTriggerSelect;

type CurrentEventAdmissionTrigger = Prisma.AutomationTriggerGetPayload<{
    select: typeof currentEventAdmissionTriggerSelect;
}>;

async function loadCurrentEventAdmissionTriggersTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    triggerIds: readonly string[];
}>): Promise<ReadonlyMap<string, CurrentEventAdmissionTrigger>> {
    if (params.triggerIds.length === 0) return new Map();
    const uniqueTriggerIds = [...new Set(params.triggerIds)];
    const rows: CurrentEventAdmissionTrigger[] = [];
    for (const ids of portableQueryChunks({ values: uniqueTriggerIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        rows.push(...await params.tx.automationTrigger.findMany({
            where: {
                id: { in: [...ids] },
                automation: { accountId: params.accountId },
            },
            select: currentEventAdmissionTriggerSelect,
        }));
    }
    return new Map(rows.map((row) => [row.id, row]));
}

/** Receipt recovery may replay settlements made after setup but before the trigger was committed. */
function precedesDeploymentTriggerCreation(
    trigger: CurrentEventAdmissionTrigger,
    eventRef: AutomationEventAdmitHttpInputV1["eventRef"],
    occurredAt: number,
): boolean {
    return trigger.observationTransport === "checkpointedPull"
        && occurredAt < trigger.createdAt.getTime()
        && trigger.sourceContractVersion !== null
        && isDeploymentReceiptEventSourceV1({ eventRef, sourceContractVersion: trigger.sourceContractVersion });
}

type EncryptedDefinition = Extract<
    AutomationEventAdmitHostEvidenceV1,
    Readonly<{ t: "encrypted" }>
>["definitions"][number];

type DefinitionGroup<TDefinition = AutomationEventAdmitHttpInputV1["definitions"][number]> = Readonly<{
    key: string;
    definition: TDefinition;
    indexes: readonly number[];
}>;

function occurrenceLookupKey(automationId: string, occurrenceKey: string): string {
    return JSON.stringify([automationId, occurrenceKey]);
}

function blocked(reason: Extract<AutomationEventAdmitItemResultV1, { kind: 'blocked' }>['reason']):
    AutomationEventAdmitItemResultV1 {
    return { kind: "blocked", reason, checkpointSafe: false };
}

function skipped(reason: "filtered" | "beforeObservationStart" | "outsideFreshness" | "definitionRetired" | "occurrenceRejected" | "bot_paused" | "overlap_coalesced"):
    AutomationEventAdmitItemResultV1 {
    return { kind: "skipped", reason, checkpointSafe: true };
}

function occurrenceResult(
    kind: "admitted" | "rejoined",
    run: Readonly<{ id: string; errorCode: string | null }>,
): AutomationEventAdmitItemResultV1 {
    return run.errorCode === "bot_paused"
        ? skipped("bot_paused")
        : run.errorCode === "no_work"
            ? skipped("filtered")
            : run.errorCode === "overlap_coalesced"
                ? skipped("overlap_coalesced")
                : { kind, runId: run.id, checkpointSafe: true };
}

function refresh(reason: "definitionStale" | "observationTargetChanged"):
    AutomationEventAdmitItemResultV1 {
    return { kind: "refreshDefinition", reason, checkpointSafe: false };
}

function ineligibleAdmissionResult(
    reason: AutomationRunAdmissionIneligibleReason,
): AutomationEventAdmitItemResultV1 {
    if (reason === "triggerRevisionMismatch" || reason === "account_scoped_write_policy_changed") return refresh("definitionStale");
    if (reason === "triggerKindMismatch") return refresh("observationTargetChanged");
    if (reason === "noEnabledAssignment") return blocked("noEnabledAssignment");
    const managedReason = ManagedRefusalCodeV1Schema.safeParse(reason);
    if (managedReason.success) return blocked(managedReason.data);
    if (reason === "definitionInvalid") return skipped("occurrenceRejected");
    if (reason === "observationOnly") return { kind: "observed", checkpointSafe: true };
    // Missing or disabled definitions are terminal for this observation and
    // checkpoint-safe. Assignment liveness is handled above as retryable: a
    // repaired definition must still be able to admit this exact occurrence.
    return skipped("definitionRetired");
}

/**
 * One bounded request may address the same occurrence from several positions.
 * Grouping is request-local: each identity is evaluated once and its outcome is
 * expanded back to every supplied position, so the transaction never attempts
 * the same unique occurrence insert twice.
 */
function groupRequestDefinitions<TDefinition>(
    definitions: readonly TDefinition[],
    identityOf: (definition: TDefinition) => string,
): readonly DefinitionGroup<TDefinition>[] {
    const groups = new Map<string, { definition: TDefinition; indexes: number[] }>();
    definitions.forEach((definition, index) => {
        const key = identityOf(definition);
        const existing = groups.get(key);
        if (existing) {
            existing.indexes.push(index);
            return;
        }
        groups.set(key, { definition, indexes: [index] });
    });
    return Array.from(groups.entries(), ([key, value]) => ({
        key,
        definition: value.definition,
        indexes: value.indexes,
    }));
}

function groupDefinitions(input: AutomationEventAdmitHttpInputV1): readonly DefinitionGroup[] {
    return groupRequestDefinitions(input.definitions, (definition) => [
        definition.automationId,
        definition.triggerId,
        definition.triggerRevision,
        definition.sourceSelectorId,
    ].join("\u0000"));
}

/**
 * Encrypted definitions carry their own host-derived occurrence key, so the
 * durable `(triggerId, occurrenceKey)` identity is the request-local group.
 * Positions that claim one identity with different sealed evidence cannot both
 * be honoured; they are refused before any mutation instead of letting the
 * unique-constraint exception choose the outcome.
 */
export function groupEncryptedDefinitionsForAdmission(
    definitions: readonly EncryptedDefinition[],
): Readonly<{
    groups: readonly DefinitionGroup<EncryptedDefinition>[];
    conflicting: readonly DefinitionGroup<EncryptedDefinition>[];
}> {
    const groups: DefinitionGroup<EncryptedDefinition>[] = [];
    const conflicting: DefinitionGroup<EncryptedDefinition>[] = [];
    for (const group of groupRequestDefinitions(
        definitions,
        (definition) => [definition.triggerId, definition.occurrenceKey].join("\u0000"),
    )) {
        // Singleton groups (the common case of distinct occurrences) cannot conflict with themselves;
        // avoid two canonical-JSON serializations per unique encrypted definition.
        if (group.indexes.length <= 1) {
            groups.push(group);
            continue;
        }
        const representative = createCanonicalJsonSigningInput(group.definition);
        let identical = true;
        for (let i = 1; i < group.indexes.length; i += 1) {
            if (createCanonicalJsonSigningInput(definitions[group.indexes[i]!]) !== representative) {
                identical = false;
                break;
            }
        }
        (identical ? groups : conflicting).push(group);
    }
    return { groups, conflicting };
}

const groupEncryptedDefinitions = groupEncryptedDefinitionsForAdmission;

function stoppedContinuation(
    reason: "accountUnavailable",
): Extract<AutomationEventAdmitContinuationV1, Readonly<{ kind: "stopped" }>> {
    return { kind: "stopped", reason };
}

function resultForEveryDefinition(
    input: AutomationEventAdmitHttpInputV1,
    result: AutomationEventAdmitItemResultV1,
    continuation: AutomationEventAdmitContinuationV1,
):
    AutomationEventAdmitHttpResultV1 {
    return AutomationEventAdmitHttpResultV1Schema.parse({
        results: input.definitions.map(() => result),
        continuation,
    });
}

let triggerDispositionSequence = 0;

function assignGroupResultInTx(
    tx: Tx,
    results: Array<AutomationEventAdmitItemResultV1 | undefined>,
    group: DefinitionGroup<Readonly<{ triggerId: string; automationId: string }>>,
    result: AutomationEventAdmitItemResultV1,
): void {
    for (const index of group.indexes) results[index] = result;
    const triggerId = group.definition.triggerId;
    const automationId = group.definition.automationId;
    if (triggerId && automationId) {
        const disposition = classifyAutomationAdmissionDispositionV1(result);
        const runId = result.kind === "admitted" || result.kind === "rejoined" ? result.runId : undefined;
        // Distinguish newly admitted (queued/pending) and rejoined runs from executed runs honestly.
        const reasonCode = "reason" in result && typeof result.reason === "string"
            ? result.reason
            : result.kind === "admitted"
                ? "admitted"
                : result.kind === "rejoined"
                    ? "rejoined"
                    : undefined;
        const observedAt = Date.now();
        triggerDispositionSequence += 1;
        const entry: TriggerDispositionRecordInputV1 = {
            id: `${triggerId}:${observedAt}:${triggerDispositionSequence}:${group.key}`,
            triggerId,
            automationId,
            disposition,
            observedAt,
            ...(runId ? { runId } : {}),
            ...(reasonCode ? { reasonCode } : {}),
        };
        afterTx(tx, () => {
            recordTriggerDispositionV1(entry);
        });
    }
}

export function classifyAutomationAdmissionDispositionV1(
    result: AutomationEventAdmitItemResultV1,
): AutomationTriggerDispositionCodeV1 {
    switch (result.kind) {
        case "blocked":
        case "refreshDefinition":
            return "source_unavailable";
        case "skipped":
            // Only explicit filter rejections map to `filter_rejected`; non-filter skips
            // (freshness, observation start, overlap coalescing, retired/paused) map to `no_matching_event`
            // with their exact `reasonCode` preserved on the disposition entry.
            return result.reason === "filtered" ? "filter_rejected" : "no_matching_event";
        case "admitted":
        case "rejoined":
            return "admitted_ran";
        case "observed":
            return "no_matching_event";
    }
}

export type TriggerDispositionRecordInputV1 = Readonly<{
    id: string;
    triggerId: string;
    automationId: string;
    disposition: AutomationTriggerDispositionCodeV1;
    observedAt: number;
    runId?: string;
    reasonCode?: string;
    filterRuleIndex?: number;
    contentLocked?: boolean;
    payloadExcerpt?: string;
}>;

export type BoundedTriggerDispositionTrailStoreV1 = Readonly<{
    record(entry: TriggerDispositionRecordInputV1): void;
    readTrail(params: Readonly<{
        triggerId: string;
        canDecryptContent: boolean;
        sourceUnavailable?: Readonly<{ code?: string; observedAt: number }> | null;
        limit?: number;
    }>): AutomationTriggerDispositionTrailV1;
    listForAutomation(params: Readonly<{
        automationId: string;
        canDecryptContent: boolean;
        limit?: number;
    }>): readonly AutomationTriggerDispositionEntryV1[];
}>;

export const DEFAULT_MAX_TRACKED_TRIGGERS_V1 = 2000;

/**
 * Lazy per-trigger bounded ring store for explainable trigger history dispositions.
 * Keeps zero startup backfill, caps memory to `maxPerTrigger` entries per trigger
 * and `maxTrackedTriggers` total triggers (LRU), and indexes triggers by automation.
 */
export function createBoundedTriggerDispositionTrailStore(params?: Readonly<{
    maxPerTrigger?: number;
    maxTrackedTriggers?: number;
}>): BoundedTriggerDispositionTrailStoreV1 {
    const maxPerTrigger = Math.max(1, params?.maxPerTrigger ?? DEFAULT_MAX_TRIGGER_DISPOSITIONS_PER_TRIGGER_V1);
    const maxTrackedTriggers = Math.max(1, params?.maxTrackedTriggers ?? DEFAULT_MAX_TRACKED_TRIGGERS_V1);
    const byTrigger = new Map<string, AutomationTriggerDispositionEntryV1[]>();
    const byAutomation = new Map<string, Set<string>>();

    return {
        record(input) {
            const entry: AutomationTriggerDispositionEntryV1 = {
                v: 1,
                id: input.id,
                triggerId: input.triggerId,
                automationId: input.automationId,
                disposition: input.disposition,
                observedAt: input.observedAt,
                ...(input.runId !== undefined ? { runId: input.runId } : {}),
                ...(input.reasonCode !== undefined ? { reasonCode: input.reasonCode } : {}),
                ...(input.filterRuleIndex !== undefined ? { filterRuleIndex: input.filterRuleIndex } : {}),
                contentLocked: input.contentLocked ?? false,
                ...(input.payloadExcerpt !== undefined && !input.contentLocked ? { payloadExcerpt: input.payloadExcerpt } : {}),
            };
            let list = byTrigger.get(input.triggerId);
            if (list) {
                // Refresh LRU order on write.
                byTrigger.delete(input.triggerId);
                byTrigger.set(input.triggerId, list);
            } else {
                while (byTrigger.size >= maxTrackedTriggers) {
                    const evicted = byTrigger.entries().next();
                    if (evicted.done) break;
                    const [evictedTriggerId, evictedEntries] = evicted.value;
                    byTrigger.delete(evictedTriggerId);
                    for (const evictedEntry of evictedEntries) {
                        const indexedTriggers = byAutomation.get(evictedEntry.automationId);
                        if (!indexedTriggers) continue;
                        indexedTriggers.delete(evictedTriggerId);
                        if (indexedTriggers.size === 0) {
                            byAutomation.delete(evictedEntry.automationId);
                        }
                    }
                }
                list = [];
                byTrigger.set(input.triggerId, list);
            }
            list.push(entry);
            if (list.length > maxPerTrigger) {
                list.splice(0, list.length - maxPerTrigger);
            }
            let automationTriggers = byAutomation.get(input.automationId);
            if (!automationTriggers) {
                automationTriggers = new Set();
                byAutomation.set(input.automationId, automationTriggers);
            }
            automationTriggers.add(input.triggerId);
        },
        readTrail(readParams) {
            const raw = byTrigger.get(readParams.triggerId) ?? [];
            return projectTriggerDispositionTrailV1({
                triggerId: readParams.triggerId,
                entries: raw,
                canDecryptContent: readParams.canDecryptContent,
                sourceUnavailable: readParams.sourceUnavailable,
                limit: readParams.limit ?? maxPerTrigger,
            });
        },
        listForAutomation(readParams) {
            const limit = Math.max(1, Math.min(readParams.limit ?? maxPerTrigger, maxPerTrigger));
            const triggerIds = byAutomation.get(readParams.automationId);
            if (!triggerIds || triggerIds.size === 0) return [];
            const matching: AutomationTriggerDispositionEntryV1[] = [];
            for (const triggerId of triggerIds) {
                const entries = byTrigger.get(triggerId);
                if (!entries) continue;
                for (const entry of entries) {
                    if (entry.automationId === readParams.automationId) {
                        matching.push(entry);
                    }
                }
            }
            matching.sort((a, b) => b.observedAt - a.observedAt);
            return matching.slice(0, limit).map((entry): AutomationTriggerDispositionEntryV1 => {
                if (!readParams.canDecryptContent || entry.contentLocked) {
                    const { payloadExcerpt: _omitted, ...safeMetadata } = entry;
                    return {
                        ...safeMetadata,
                        contentLocked: true,
                    };
                }
                return {
                    ...entry,
                    contentLocked: false,
                };
            });
        },
    };
}

const defaultTriggerDispositionTrailStore = createBoundedTriggerDispositionTrailStore();

export function recordTriggerDispositionV1(entry: TriggerDispositionRecordInputV1): void {
    defaultTriggerDispositionTrailStore.record(entry);
}

export function readTriggerDispositionTrailV1(params: Readonly<{
    triggerId: string;
    canDecryptContent: boolean;
    sourceUnavailable?: Readonly<{ code?: string; observedAt: number }> | null;
    limit?: number;
}>): AutomationTriggerDispositionTrailV1 {
    return defaultTriggerDispositionTrailStore.readTrail(params);
}

export function listTriggerDispositionsForAutomation(params: Readonly<{
    automationId: string;
    canDecryptContent: boolean;
    limit?: number;
}>): readonly AutomationTriggerDispositionEntryV1[] {
    return defaultTriggerDispositionTrailStore.listForAutomation(params);
}

function assertAllResults(
    results: ReadonlyArray<AutomationEventAdmitItemResultV1 | undefined>,
    continuation: AutomationEventAdmitContinuationV1,
): AutomationEventAdmitHttpResultV1 {
    return AutomationEventAdmitHttpResultV1Schema.parse({ results, continuation });
}

function assertAllResultsWithReadyContinuation(params: Readonly<{
    accountCurrentness: AutomationEventAdmitHostEvidenceV1["accountCurrentness"];
    results: ReadonlyArray<AutomationEventAdmitItemResultV1 | undefined>;
}>): AutomationEventAdmitHttpResultV1 {
    return assertAllResults(params.results, { kind: "ready", accountCurrentness: params.accountCurrentness });
}

function existingEvidenceDisposition(params: Readonly<{
    row: ExistingOccurrenceRow;
    automationId: string;
    triggerId: string;
    occurrenceKey: string;
    sourceSelectorId: string;
    evidence: AutomationPluginEventOccurrenceEvidenceV1;
}>): "match" | "mismatch" | "unavailable" {
    if (
        params.row.automationId !== params.automationId
        || params.row.triggerId !== params.triggerId
        || params.row.causeKind !== "trigger"
        || params.row.causeTriggerKind !== "pluginEvent"
        || params.row.causeEventPluginId !== params.evidence.eventRef.pluginId
        || params.row.causeEventLocalId !== params.evidence.eventRef.localId
        || params.row.causeOccurredAt?.getTime() !== params.evidence.occurredAt
        || params.row.occurrenceKey !== params.occurrenceKey
        || params.row.causeSourceSelectorId !== params.sourceSelectorId
        || params.row.triggerEvidenceEnvelope === null
    ) return "mismatch";

    if (params.row.occurrenceEvidenceEqualityTag !== null) return "mismatch";

    return classifyPlainAutomationOccurrenceEvidence({
        triggerEvidenceEnvelope: params.row.triggerEvidenceEnvelope,
        expectedEvidence: params.evidence,
    });
}

function encryptedExistingEvidenceDisposition(params: Readonly<{
    row: ExistingOccurrenceRow;
    automationId: string;
    triggerId: string;
    eventRef: Readonly<{ pluginId: string; localId: string }>;
    occurrenceKey: string;
    sourceSelectorId: string;
    occurredAt: number;
    occurrenceEvidenceEqualityTag: string;
    predecessorOccurrenceEvidenceEqualityTag?: string;
}>): "match" | "mismatch" | "unavailable" {
    if (
        params.row.automationId !== params.automationId
        || params.row.triggerId !== params.triggerId
        || params.row.causeKind !== "trigger"
        || params.row.causeTriggerKind !== "pluginEvent"
        || params.row.causeEventPluginId !== params.eventRef.pluginId
        || params.row.causeEventLocalId !== params.eventRef.localId
        || params.row.causeOccurredAt?.getTime() !== params.occurredAt
        || params.row.occurrenceKey !== params.occurrenceKey
        || params.row.causeSourceSelectorId !== params.sourceSelectorId
        || params.row.triggerEvidenceEnvelope === null
        || !matchesAutomationRunOccurrenceEvidenceEquality(params.row.occurrenceEvidenceEqualityTag, params)
    ) return "mismatch";
    const outer = validateAutomationStoredContentEnvelopeOuterForMode({
        raw: params.row.triggerEvidenceEnvelope,
        mode: "e2ee",
    });
    if (outer.kind !== "available" || outer.envelope.t !== "encrypted") return "unavailable";
    return isAutomationTriggerEvidenceCiphertextV1(outer.envelope.c)
        ? "match"
        : "unavailable";
}

function selectedWatcherTargetMatchesCaller(
    trigger: Readonly<{
        observationTransport: string | null;
        watcherMachineId: string | null;
        watcherMachineInstallationId: string | null;
        watcherPluginId: string | null;
        watcherMaterializationId: string | null;
    }>,
    caller: AutomationEventAdmissionCallerV1,
): boolean {
    // Checkpointed-pull and session-socket triggers both observe through one
    // exact assigned watcher materialization; only durable push derives its
    // target from a webhook endpoint.
    return (trigger.observationTransport === "checkpointedPull"
        || trigger.observationTransport === "socket")
        && trigger.watcherMachineId === caller.machineId
        && trigger.watcherMachineInstallationId === caller.machineInstallationId
        && trigger.watcherPluginId === caller.pluginId
        && trigger.watcherMaterializationId === caller.materializationId;
}

function validatedWebhookTargetMatchesCaller(
    target: Extract<
        PluginWebhookInvocationReferenceValidationResultV1,
        Readonly<{ kind: "ready" }>
    >["target"],
    caller: AutomationEventAdmissionCallerV1,
): boolean {
    return target.materialization.pluginId === caller.pluginId
        && target.materialization.machineId === caller.machineId
        && target.materialization.materializationId === caller.materializationId
        && target.machineInstallationId === caller.machineInstallationId;
}

/** One bounded admission request must not re-read identical webhook authority per definition. */
export function createRequestLocalDurablePushCurrentnessReads<TValidation, TEndpoint>(params: Readonly<{
    validateInvocation: () => Promise<TValidation>;
    readEndpoint: (webhookEndpointId: string) => Promise<TEndpoint>;
}>) {
    let validation: Promise<TValidation> | null = null;
    const endpoints = new Map<string, Promise<TEndpoint>>();
    return {
        validateInvocation: async () => await (validation ??= params.validateInvocation()),
        readEndpoint: async (webhookEndpointId: string) => {
            let endpoint = endpoints.get(webhookEndpointId);
            if (!endpoint) {
                endpoint = params.readEndpoint(webhookEndpointId);
                endpoints.set(webhookEndpointId, endpoint);
            }
            return await endpoint;
        },
    };
}

async function admitEncryptedAutomationEventV1(params: Readonly<{
    accountId: string;
    caller: AutomationEventAdmissionCallerV1;
    hostEvidence: Extract<AutomationEventAdmitHostEvidenceV1, Readonly<{ t: "encrypted" }>>;
    serverIdentityId: string;
    presetPoolSelections: ReadonlyMap<string, AutomationPresetPoolSelection>;
}>): Promise<AutomationEventAdmitHttpResultV1> {
    return await rejoinAutomationOccurrenceInsertRace(() => inTx(async (tx) => {
        let callerVersion: string;
        let eventDeclarationRelease: Extract<
            AutomationEventAdmitHostEvidenceV1,
            Readonly<{ t: "encrypted" }>
        >["eventDeclarationRelease"];
        let callerDeclarationIntent: DeclarationIntentIdentity | undefined;
        try {
            const currentCaller = await assertCurrentAutomationEventCallerMaterializationTx({
                tx,
                accountId: params.accountId,
                serverIdentityId: params.serverIdentityId,
                caller: params.caller,
            });
            callerVersion = currentCaller.version;
            eventDeclarationRelease = currentCaller.eventDeclarationRelease;
            callerDeclarationIntent = currentCaller.declarationIntent;
        } catch (error) {
            if (error instanceof AutomationEventCurrentnessError) {
                throw new AutomationEventAdmissionError(error.code);
            }
            throw error;
        }

        const assignGroupResult = (
            targetResults: Array<AutomationEventAdmitItemResultV1 | undefined>,
            group: DefinitionGroup<Readonly<{ triggerId: string; automationId: string }>>,
            result: AutomationEventAdmitItemResultV1,
        ): void => assignGroupResultInTx(tx, targetResults, group, result);

        const results: Array<AutomationEventAdmitItemResultV1 | undefined> = Array<AutomationEventAdmitItemResultV1 | undefined>(
            params.hostEvidence.definitions.length,
        ).fill(undefined);
        const { groups, conflicting } = groupEncryptedDefinitions(params.hostEvidence.definitions);
        for (const group of conflicting) {
            assignGroupResult(results, group, blocked("occurrenceConflict"));
        }
        const existingOccurrences = await findAutomationOccurrencesTx({
            tx,
            accountId: params.accountId,
            occurrences: groups.map(({ definition }) => ({
                automationId: definition.automationId,
                occurrenceKey: definition.occurrenceKey,
            })),
            select: existingEventOccurrenceSelect,
        });
        const existingByOccurrence = new Map(existingOccurrences.map((row) => {
            if (row.automationId === null || row.causeKind === null) {
                throw new Error("Stored Automation occurrence has invalid origin correspondence");
            }
            const occurrence = { ...row, automationId: row.automationId, causeKind: row.causeKind };
            return [occurrenceLookupKey(occurrence.automationId, occurrence.occurrenceKey!), occurrence] as const;
        }));
        const missing: DefinitionGroup<EncryptedDefinition>[] = [];
        for (const group of groups) {
            const definition = group.definition;
            const existing = existingByOccurrence.get(occurrenceLookupKey(
                definition.automationId,
                definition.occurrenceKey,
            )) ?? null;
            if (existing === null) {
                missing.push(group);
                continue;
            }
            const disposition = encryptedExistingEvidenceDisposition({
                row: existing,
                automationId: definition.automationId,
                triggerId: definition.triggerId,
                eventRef: params.hostEvidence.eventRef,
                occurrenceKey: definition.occurrenceKey,
                sourceSelectorId: definition.sourceSelectorId,
                occurredAt: definition.occurredAt,
                occurrenceEvidenceEqualityTag: definition.occurrenceEvidenceEqualityTag,
                predecessorOccurrenceEvidenceEqualityTag: definition.predecessorOccurrenceEvidenceEqualityTag,
            });
            assignGroupResult(results, group, disposition === "match"
                ? occurrenceResult("rejoined", existing)
                : blocked(disposition === "mismatch" ? "occurrenceConflict" : "temporarilyUnavailable"));
        }

        // Existing immutable occurrences rejoin above without taking eager
        // publication locks or Account transition fences. Only missing
        // net-new occurrences acquire them before inspecting mutable state.
        if (missing.length === 0) {
            return assertAllResultsWithReadyContinuation({
                accountCurrentness: params.hostEvidence.accountCurrentness,
                results,
            });
        }

        await acquireWorkflowPublicationLocksInTx(tx, { accountId: params.accountId,
            automationIds: missing.map(({ definition }) => definition.automationId) }, { intent: "exclusive" });
        const accountFence = await acquireAccountEncryptionTransitionFenceInTx(
            tx,
            params.accountId, "exclusive",
        );
        if (accountFence.status !== "ready"
            || !matchesAutomationAccountContentIdentityAtFence(accountFence, params.hostEvidence.accountCurrentness)) {
            return AutomationEventAdmitHttpResultV1Schema.parse({
                results: Array.from(results, (item) => item ?? blocked("temporarilyUnavailable")),
                continuation: stoppedContinuation("accountUnavailable"),
            });
        }

        if (!isSameAutomationEventDeclarationReleaseV1(
            params.hostEvidence.eventDeclarationRelease,
            eventDeclarationRelease,
        )) {
            for (const group of missing) assignGroupResult(results, group, refresh("definitionStale"));
            return assertAllResultsWithReadyContinuation({
                accountCurrentness: params.hostEvidence.accountCurrentness,
                results,
            });
        }

        let event: CurrentAutomationEventContributionV1 | null = null;
        if (params.hostEvidence.eventRef.pluginId === params.caller.pluginId) {
            try {
                event = await resolveCurrentAutomationEventContributionTx({
                    tx,
                    accountId: params.caller.materializationAccountId ?? params.accountId,
                    pluginId: params.caller.pluginId,
                    version: callerVersion,
                    machineId: params.caller.machineId,
                    machineInstallationId: params.caller.machineInstallationId,
                    eventLocalId: params.hostEvidence.eventRef.localId,
                    ...(callerDeclarationIntent
                        ? { prefetchedIntents: new Map([[params.caller.pluginId, callerDeclarationIntent]]) }
                        : {}),
                });
            } catch {
                event = null;
            }
        }
        if (event === null || !event.payloadSchema) {
            for (const group of missing) assignGroupResult(results, group, refresh("definitionStale"));
            return assertAllResultsWithReadyContinuation({
                accountCurrentness: params.hostEvidence.accountCurrentness,
                results,
            });
        }
        const catalog = await tx.automationEventCatalogState.findUnique({
            where: { accountId: params.accountId },
            select: { eventSourceDefinitionsRevision: true },
        });
        if (catalog === null || catalog.eventSourceDefinitionsRevision.toString() !== params.hostEvidence.adoptedRevision) {
            for (const group of missing) assignGroupResult(results, group, refresh("definitionStale"));
            return assertAllResultsWithReadyContinuation({
                accountCurrentness: params.hostEvidence.accountCurrentness,
                results,
            });
        }

        const currentTriggers = await loadCurrentEventAdmissionTriggersTx({
            tx,
            accountId: params.accountId,
            triggerIds: missing.map(({ definition }) => definition.triggerId),
        });
        const durablePushCurrentness = params.hostEvidence.webhookInvocationReference
            ? createRequestLocalDurablePushCurrentnessReads({
                validateInvocation: async () => await validateCurrentPluginWebhookInvocationReferenceTxV1({
                    tx,
                    accountId: params.accountId,
                    reference: params.hostEvidence.webhookInvocationReference!,
                    serverIdentityId: params.serverIdentityId,
                }),
                readEndpoint: async (webhookEndpointId: string) =>
                    await readCurrentAutomationEventDurablePushEndpointTargetTxV1({
                        tx,
                        accountId: params.accountId,
                        webhookEndpointId,
                        caller: params.caller,
                        callerVersion,
                    }),
            })
            : null;
        const candidates: EncryptedCandidate[] = [];
        for (const group of missing) {
            const definition = group.definition;
            const trigger = currentTriggers.get(definition.triggerId);
            const automation = trigger?.automation;
            if (!trigger || trigger.automationId !== definition.automationId
                || !automation || !automation.enabled || automation.deletedAt !== null
                || !trigger.enabled || trigger.deletedAt !== null || trigger.kind !== "pluginEvent") {
                assignGroupResult(results, group, skipped("definitionRetired"));
                continue;
            }
            if (trigger.revision !== definition.triggerRevision) {
                assignGroupResult(results, group, refresh("definitionStale"));
                continue;
            }
            if (
                trigger.eventPluginId !== params.hostEvidence.eventRef.pluginId
                || trigger.eventLocalId !== params.hostEvidence.eventRef.localId
                || trigger.sourceSelectorId !== definition.sourceSelectorId
                || trigger.sourceContractVersion !== definition.sourceContractVersion
                || definition.sourceContractVersion !== event.automation.source.sourceContractVersion
                || trigger.observationTransport !== definition.observationTransport
                || !event.automation.source.supportedObservationTransports.includes(
                    definition.observationTransport,
                )
            ) {
                assignGroupResult(results, group, refresh("observationTargetChanged"));
                continue;
            }

            if (definition.observationTransport === "checkpointedPull"
                || definition.observationTransport === "socket") {
                if (
                    params.hostEvidence.webhookInvocationReference !== undefined
                    || !selectedWatcherTargetMatchesCaller(trigger, params.caller)
                ) {
                    assignGroupResult(results, group, refresh("observationTargetChanged"));
                    continue;
                }
            } else if (definition.observationTransport === "durablePush") {
                const webhookEndpointId = trigger.webhookEndpointId;
                const webhookContribution = readCurrentAutomationEventDurablePushWebhookContributionV1(event);
                if (
                    webhookEndpointId === null
                    || trigger.observationStartsAt === null
                    || webhookContribution === null
                    || webhookContribution.pluginId !== params.hostEvidence.eventRef.pluginId
                ) {
                    assignGroupResult(results, group, refresh("observationTargetChanged"));
                    continue;
                }
                if (!durablePushCurrentness) {
                    assignGroupResult(results, group, blocked("temporarilyUnavailable"));
                    continue;
                }
                const validated = await durablePushCurrentness.validateInvocation();
                if (validated.kind !== "ready") {
                    assignGroupResult(results, group, blocked("temporarilyUnavailable"));
                    continue;
                }
                if (
                    validated.webhookEndpointId !== webhookEndpointId
                    || !sameAutomationEventDurablePushWebhookContributionV1(
                        validated.webhookContribution,
                        webhookContribution,
                    )
                    || !validatedWebhookTargetMatchesCaller(validated.target, params.caller)
                ) {
                    assignGroupResult(results, group, refresh("observationTargetChanged"));
                    continue;
                }
                const currentEndpoint = await durablePushCurrentness.readEndpoint(webhookEndpointId);
                if (
                    currentEndpoint === null
                    || !sameAutomationEventDurablePushWebhookContributionV1(
                        currentEndpoint.webhookContribution,
                        webhookContribution,
                    )
                ) {
                    assignGroupResult(results, group, refresh("observationTargetChanged"));
                    continue;
                }
            } else {
                assignGroupResult(results, group, refresh("observationTargetChanged"));
                continue;
            }

            if (precedesDeploymentTriggerCreation(trigger, params.hostEvidence.eventRef, definition.occurredAt)) {
                assignGroupResult(results, group, skipped("beforeObservationStart"));
                continue;
            }
            if (definition.outcome.kind === "skipped") {
                assignGroupResult(results, group, skipped(definition.outcome.reason));
                continue;
            }

            if (trigger.definitionEnvelope === null) {
                assignGroupResult(results, group, skipped("occurrenceRejected"));
                continue;
            }
            const definitionBinding = readAutomationTriggerDefinitionBinding({
                automationId: automation.id,
                triggerId: trigger.id,
                triggerRevision: trigger.revision,
                triggerKind: trigger.kind,
                triggerEventPluginId: trigger.eventPluginId,
                triggerEventLocalId: trigger.eventLocalId,
                triggerSourceSelectorId: trigger.sourceSelectorId,
            });
            const definitionOuter = definitionBinding === null
                ? { kind: "contentInvalid" as const }
                : validateAutomationTriggerDefinitionEnvelopeOuterForMode({
                    raw: trigger.definitionEnvelope,
                    mode: "e2ee",
                    binding: definitionBinding,
                });
            if (definitionOuter.kind !== "available" || definitionOuter.envelope.t !== "encrypted") {
                assignGroupResult(results, group, skipped("occurrenceRejected"));
                continue;
            }

            candidates.push({
                group,
                automationId: automation.id,
                triggerId: AutomationTriggerIdSchema.parse(trigger.id),
                triggerRevision: trigger.revision,
                occurrenceKey: definition.occurrenceKey,
                sourceSelectorId: definition.sourceSelectorId,
                occurredAt: new Date(definition.occurredAt),
                workflowSubject: definition.workflowSubject,
                ...(definition.overlapPolicy === undefined ? {} : { overlapPolicy: definition.overlapPolicy }),
                occurrenceEvidenceEqualityTag: definition.occurrenceEvidenceEqualityTag,
                predecessorOccurrenceEvidenceEqualityTag: definition.predecessorOccurrenceEvidenceEqualityTag,
                triggerEvidenceEnvelope: createCanonicalJsonSigningInput(
                    definition.triggerEvidenceEnvelope,
                ),
            });
        }

        const overlapTriggerIds = [...new Set(
            candidates
                .filter((candidate) => candidate.workflowSubject?.subjectKey && candidate.overlapPolicy !== "allow_concurrent")
                .map((candidate) => candidate.triggerId),
        )];
        const activeRunsByTriggerId = new Map<string, WorkflowActiveRunSnapshotV1[]>();
        if (overlapTriggerIds.length > 0) {
            for (const ids of portableQueryChunks({
                values: overlapTriggerIds,
                bindingsPerValue: 1,
                fixedBindings: AUTOMATION_RUN_TERMINAL_STATES.length,
            })) {
                const activeRows = await tx.automationRun.findMany({
                    where: {
                        triggerId: { in: [...ids] },
                        state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] },
                    },
                    select: { id: true, triggerId: true, subjectKey: true },
                });
                for (const row of activeRows) {
                    if (!row.triggerId) continue;
                    const list = activeRunsByTriggerId.get(row.triggerId) ?? [];
                    list.push({ runId: row.id, subjectKey: row.subjectKey });
                    activeRunsByTriggerId.set(row.triggerId, list);
                }
            }
        }
        const settledCandidates: EncryptedCandidate[] = candidates.map((candidate) => {
            const subjectKey = candidate.workflowSubject?.subjectKey ?? null;
            if (!subjectKey) return candidate;
            const overlap = resolveWorkflowOverlapAdmissionV1({
                triggerKind: "pluginEvent",
                overlapPolicy: candidate.overlapPolicy,
                subjectKey,
                activeRuns: activeRunsByTriggerId.get(candidate.triggerId) ?? [],
            });
            return overlap.action === "skip"
                ? { ...candidate, terminalSkippedReason: "overlap_coalesced" as const }
                : candidate;
        });

        const now = new Date();
        const preloadedTriggers = new Map(
            settledCandidates.flatMap((candidate) => {
                const trigger = currentTriggers.get(candidate.triggerId);
                if (!trigger) return [];
                return [[trigger.id, {
                    id: trigger.id,
                    automationId: trigger.automationId,
                    enabled: trigger.enabled,
                    revision: trigger.revision,
                    kind: trigger.kind,
                    scheduleKind: trigger.scheduleKind,
                    scopeSessionId: trigger.automation.scopeSessionId,
                }] as const];
            }),
        );
        const admissions = await admitAutomationRunsTx({
            tx,
            accountId: params.accountId,
            accountFence,
            presetPoolSelections: params.presetPoolSelections,
            preloadedTriggers,
            knownAbsentOccurrences: true,
            admissions: settledCandidates.map((candidate) => ({
                automationId: candidate.automationId,
                now,
                cause: {
                    kind: "trigger",
                    triggerId: candidate.triggerId,
                    triggerRevision: candidate.triggerRevision,
                    triggerKind: "pluginEvent",
                    occurrenceKey: candidate.occurrenceKey,
                    occurredAt: candidate.occurredAt.getTime(),
                    evidence: {
                        eventRef: params.hostEvidence.eventRef,
                        sourceSelectorId: candidate.sourceSelectorId,
                    },
                },
                workflowSubject: candidate.workflowSubject,
                triggerEvidenceEnvelope: candidate.triggerEvidenceEnvelope,
                occurrenceEvidenceEqualityTag: candidate.occurrenceEvidenceEqualityTag,
                predecessorOccurrenceEvidenceEqualityTag: candidate.predecessorOccurrenceEvidenceEqualityTag,
                ...(candidate.terminalSkippedReason ? { terminalSkippedReason: candidate.terminalSkippedReason } : {}),
            })),
        });
        for (const [index, candidate] of settledCandidates.entries()) {
            const admitted = admissions[index]!;
            if (admitted.kind === "ineligible") {
                assignGroupResult(
                    results,
                    candidate.group,
                    ineligibleAdmissionResult(admitted.reason),
                );
                continue;
            }
            assignGroupResult(results, candidate.group, occurrenceResult(admitted.kind, admitted.run));
        }
        return assertAllResultsWithReadyContinuation({
            accountCurrentness: params.hostEvidence.accountCurrentness,
            results,
        });
    }, { transactionClass: "automation-event-admit-encrypted" }));
}

export type VerifiedWebhookIngressEventInputV1 = Readonly<{
    deliveryId: string;
    providerDeliveryId: string;
    deliveryIdentityDigest: string;
    endpointId: string;
    routeId: string;
    pluginId: string;
    verifierKind: string;
    providerInstallationId: string | null;
    sourceInstanceId: string;
    receivedAt: Date;
}>;

export type VerifiedWebhookIngressEventAdmissionResultV1 =
    | Readonly<{ kind: "admitted" | "rejoined"; runIds: readonly string[]; dedupeKey: string }>
    | Readonly<{ kind: "noMatchingTrigger" }>
    | Readonly<{ kind: "refused"; reason: "deliveryUnverified" | "accountUnavailable" | "occurrenceConflict" }>
    | Readonly<{ kind: "ineligible"; reason: AutomationRunAdmissionIneligibleReason }>;

async function admitVerifiedWebhookIngressEventInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    delivery: VerifiedWebhookIngressEventInputV1;
}>): Promise<VerifiedWebhookIngressEventAdmissionResultV1> {
    const { tx, accountId } = params;
    const delivery = await tx.pluginWebhookDelivery.findFirst({
        where: {
            id: params.delivery.deliveryId,
            accountId,
            endpointId: params.delivery.endpointId,
            routeId: params.delivery.routeId,
            verifierKind: params.delivery.verifierKind,
            deliveryIdentityDigest: params.delivery.deliveryIdentityDigest,
            targetPluginId: params.delivery.pluginId,
            endpoint: {
                accountId,
                enabled: true,
                revokedAt: null,
                releasedAt: null,
                route: {
                    enabled: true,
                    revokedAt: null,
                },
            },
        },
        select: {
            id: true,
            endpointId: true,
            routeId: true,
            verifierKind: true,
            deliveryIdentityDigest: true,
            targetPluginId: true,
            endpointWebhookContributionId: true,
            endpointHandlerActionId: true,
            endpointSourceInstanceId: true,
            payloadKind: true,
            receivedAt: true,
            endpoint: {
                select: {
                    providerInstallationId: true,
                },
            },
        },
    });
    if (!delivery) {
        return { kind: "refused", reason: "deliveryUnverified" };
    }

    const receivedAtMs = delivery.receivedAt.getTime();
    const triggers = await tx.automationTrigger.findMany({
        where: {
            automation: {
                accountId,
                enabled: true,
                deletedAt: null,
            },
            kind: "pluginEvent",
            enabled: true,
            deletedAt: null,
            observationTransport: "durablePush",
            webhookEndpointId: delivery.endpointId,
            eventPluginId: delivery.targetPluginId,
        },
        select: currentEventAdmissionTriggerSelect,
        orderBy: [{ automationId: "asc" }, { id: "asc" }],
    });
    const eligibleTriggers = triggers.filter((trigger) => (
        trigger.eventPluginId !== null
        && trigger.eventLocalId !== null
        && trigger.sourceSelectorId !== null
        && (trigger.observationStartsAt === null || receivedAtMs > trigger.observationStartsAt.getTime())
    ));
    if (eligibleTriggers.length === 0) {
        return { kind: "noMatchingTrigger" };
    }

    const dedupeKey = createVerifiedWebhookIngressEventDedupeKeyV1({
        accountId,
        pluginId: delivery.targetPluginId,
        verifierKind: delivery.verifierKind,
        routeId: delivery.routeId,
        endpointId: delivery.endpointId,
        providerInstallationId: delivery.endpoint.providerInstallationId,
        sourceInstanceId: delivery.endpointSourceInstanceId,
        providerDeliveryId: params.delivery.providerDeliveryId,
    });
    // Non-secret verified delivery reference so E2EE payloads remain sealed
    // until an enrolled daemon claims and decrypts the delivery record.
    const payload: Record<string, unknown> = {
        kind: "verified_webhook_delivery_v1",
        deliveryId: delivery.id,
        endpointId: delivery.endpointId,
        routeId: delivery.routeId,
        pluginId: delivery.targetPluginId,
        verifierKind: delivery.verifierKind,
        webhookContributionId: delivery.endpointWebhookContributionId,
        handlerActionId: delivery.endpointHandlerActionId,
        sourceInstanceId: delivery.endpointSourceInstanceId,
        providerDeliveryId: params.delivery.providerDeliveryId,
        deliveryIdentityDigest: delivery.deliveryIdentityDigest,
        payloadKind: delivery.payloadKind,
        receivedAtMs,
        ...(delivery.endpoint.providerInstallationId
            ? { providerInstallationId: delivery.endpoint.providerInstallationId }
            : {}),
    };

    const prepared = eligibleTriggers.map((trigger) => {
        const triggerId = AutomationTriggerIdSchema.parse(trigger.id);
        const eventRef = {
            pluginId: trigger.eventPluginId!,
            localId: trigger.eventLocalId!,
        };
        const sourceSelectorId = trigger.sourceSelectorId! as AutomationSourceSelectorIdV1;
        const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({
            eventRef,
            sourceSelectorId,
            occurrenceId: dedupeKey,
            occurredAt: receivedAtMs,
            payload,
        });
        const occurrenceKey = deriveAutomationOccurrenceKeyV1({ triggerId, evidence });
        return {
            trigger,
            triggerId,
            eventRef,
            sourceSelectorId,
            evidence,
            occurrenceKey,
        };
    });

    const existingOccurrences = await findAutomationOccurrencesTx({
        tx,
        accountId,
        occurrences: prepared.map((item) => ({
            automationId: item.trigger.automationId,
            occurrenceKey: item.occurrenceKey,
        })),
        select: existingEventOccurrenceSelect,
    });
    const existingByOccurrence = new Map(existingOccurrences.map((row) => {
        if (row.automationId === null || row.causeKind === null) {
            throw new Error("Stored Automation occurrence has invalid origin correspondence");
        }
        const occurrence = { ...row, automationId: row.automationId, causeKind: row.causeKind };
        return [occurrenceLookupKey(occurrence.automationId, occurrence.occurrenceKey!), occurrence] as const;
    }));

    const runIds: string[] = [];
    const missing: typeof prepared = [];
    for (const item of prepared) {
        const existing = existingByOccurrence.get(occurrenceLookupKey(
            item.trigger.automationId,
            item.occurrenceKey,
        )) ?? null;
        if (existing === null) {
            missing.push(item);
            continue;
        }
        const disposition = existingEvidenceDisposition({
            row: existing,
            automationId: item.trigger.automationId,
            triggerId: item.triggerId,
            occurrenceKey: item.occurrenceKey,
            sourceSelectorId: item.sourceSelectorId,
            evidence: item.evidence,
        });
        if (disposition !== "match") {
            return { kind: "refused", reason: disposition === "mismatch" ? "occurrenceConflict" : "accountUnavailable" };
        }
        runIds.push(existing.id);
    }

    let anyAdmitted = false;
    let firstIneligible: AutomationRunAdmissionIneligibleReason | null = null;
    if (missing.length > 0) {
        await acquireWorkflowPublicationLocksInTx(tx, {
            accountId,
            automationIds: missing.map((item) => item.trigger.automationId),
        }, { intent: "exclusive" });
        const accountFence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, "exclusive");
        if (accountFence.status !== "ready") {
            return { kind: "refused", reason: "accountUnavailable" };
        }
        const now = delivery.receivedAt;
        const preloadedTriggers = new Map(missing.map((item) => [item.trigger.id, {
            id: item.trigger.id,
            automationId: item.trigger.automationId,
            enabled: item.trigger.enabled,
            revision: item.trigger.revision,
            kind: item.trigger.kind,
            scheduleKind: item.trigger.scheduleKind,
            scopeSessionId: item.trigger.automation.scopeSessionId,
        }] as const));
        const admissions = await admitAutomationRunsTx({
            tx,
            accountId,
            accountFence,
            preloadedTriggers,
            knownAbsentOccurrences: true,
            admissions: missing.map((item) => ({
                automationId: item.trigger.automationId,
                now,
                triggerEvidenceEnvelope: encodePlainAutomationOccurrenceEvidence(item.evidence),
                executionTriggerEvidenceEnvelope: encodeExecutionTriggerEvidence({
                    ...item.evidence,
                    sourceInstanceId: delivery.endpointSourceInstanceId,
                    sourceContractVersion: item.trigger.sourceContractVersion ?? 1,
                    observationReceivedAt: receivedAtMs,
                    filter: { version: null, result: "matched" },
                }),
                cause: {
                    kind: "trigger",
                    triggerId: item.triggerId,
                    triggerRevision: item.trigger.revision,
                    triggerKind: "pluginEvent",
                    occurrenceKey: item.occurrenceKey,
                    occurredAt: receivedAtMs,
                    evidence: {
                        eventRef: item.eventRef,
                        sourceSelectorId: item.sourceSelectorId,
                    },
                },
            })),
        });
        for (const admitted of admissions) {
            if (admitted.kind === "ineligible") {
                firstIneligible ??= admitted.reason;
                continue;
            }
            if (admitted.kind === "admitted") anyAdmitted = true;
            runIds.push(admitted.run.id);
        }
    }

    if (runIds.length === 0) {
        return { kind: "ineligible", reason: firstIneligible ?? "target_unavailable" };
    }
    await linkPluginWebhookAutomationRunInTx(tx, {
        accountId,
        deliveryId: delivery.id,
        pluginId: delivery.targetPluginId,
        runId: runIds[0]!,
    });
    return {
        kind: anyAdmitted ? "admitted" : "rejoined",
        runIds,
        dedupeKey,
    };
}

export type VerifiedSep3415WebhookEventInputV1 = Readonly<{
    endpointId?: string;
    triggerId?: string;
    sourceIdentity: string;
    eventId: string;
    occurredAt: number;
    observationReceivedAt: number;
    payload: Readonly<Record<string, unknown>>;
    fallbackFilter?: AutomationEventFilterV1 | null;
}>;

export type VerifiedSep3415WebhookEventAdmissionResultV1 =
    | Readonly<{ kind: "admitted" | "rejoined"; runIds: readonly string[]; occurrenceKey: AutomationOccurrenceKeyV1 }>
    | Readonly<{ kind: "noMatchingTrigger" }>
    | Readonly<{ kind: "skipped"; reason: "filtered" | "outsideFreshness" | "beforeObservationStart" | "overlap_coalesced" | "observationTargetChanged" | "temporarilyUnavailable" }>
    | Readonly<{ kind: "refused"; reason: "accountUnavailable" | "occurrenceConflict" }>
    | Readonly<{ kind: "ineligible"; reason: AutomationRunAdmissionIneligibleReason }>;

async function admitVerifiedSep3415WebhookEventInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    event: VerifiedSep3415WebhookEventInputV1;
}>): Promise<VerifiedSep3415WebhookEventAdmissionResultV1> {
    const { tx, accountId, event } = params;
    const accountFence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, "exclusive");
    if (accountFence.status !== "ready" || accountFence.account.currentness.encryptionMode !== "plain") {
        // Fail closed for E2EE / unavailable accounts: never reinterpret encrypted
        // trigger definitions as plain or emit plaintext evidence on Home.
        return { kind: "refused", reason: "accountUnavailable" };
    }

    const triggers = await tx.automationTrigger.findMany({
        where: {
            ...(event.endpointId ? { webhookEndpointId: event.endpointId } : {}),
            ...(event.triggerId ? { id: event.triggerId } : {}),
            kind: "pluginEvent",
            observationTransport: "durablePush",
            enabled: true,
            deletedAt: null,
            automation: {
                accountId,
                enabled: true,
                deletedAt: null,
            },
        },
        select: currentEventAdmissionTriggerSelect,
        orderBy: [{ automationId: "asc" }, { id: "asc" }],
    });
    if (triggers.length === 0) {
        return { kind: "noMatchingTrigger" };
    }

    const occurrenceId = createHash("sha256")
        .update(createCanonicalJsonSigningInput([event.sourceIdentity, event.eventId]))
        .digest("hex");

    const prepared = triggers
        .filter((trigger) => (
            trigger.eventPluginId !== null
            && trigger.eventLocalId !== null
            && trigger.sourceSelectorId !== null
        ))
        .map((trigger) => {
            const triggerId = AutomationTriggerIdSchema.parse(trigger.id);
            const eventRef = {
                pluginId: trigger.eventPluginId!,
                localId: trigger.eventLocalId!,
            };
            const sourceSelectorId = trigger.sourceSelectorId! as AutomationSourceSelectorIdV1;
            const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({
                eventRef,
                sourceSelectorId,
                occurrenceId,
                occurredAt: event.occurredAt,
                payload: event.payload,
            });
            const occurrenceKey = deriveAutomationOccurrenceKeyV1({ triggerId, evidence });
            return { trigger, triggerId, eventRef, sourceSelectorId, evidence, occurrenceKey };
        });

    if (prepared.length === 0) {
        return { kind: "noMatchingTrigger" };
    }

    const existingOccurrences = await findAutomationOccurrencesTx({
        tx,
        accountId,
        occurrences: prepared.map((item) => ({
            automationId: item.trigger.automationId,
            occurrenceKey: item.occurrenceKey,
        })),
        select: existingEventOccurrenceSelect,
    });
    const existingByOccurrence = new Map(existingOccurrences.map((row) => {
        if (row.automationId === null || row.causeKind === null) {
            throw new Error("Stored Automation occurrence has invalid origin correspondence");
        }
        const occurrence = { ...row, automationId: row.automationId, causeKind: row.causeKind };
        return [occurrenceLookupKey(occurrence.automationId, occurrence.occurrenceKey!), occurrence] as const;
    }));

    const runIds: string[] = [];
    let firstOccurrenceKey: AutomationOccurrenceKeyV1 | null = null;
    type SepCandidate = Readonly<{
        item: (typeof prepared)[number];
        sourceInstanceId: string;
        filterVersion: number | null;
        overlapPolicy?: AutomationOverlapPolicyV1;
        terminalSkippedReason?: "no_work";
    }>;
    const candidates: SepCandidate[] = [];
    let firstSkipReason:
        | "filtered"
        | "outsideFreshness"
        | "beforeObservationStart"
        | "overlap_coalesced"
        | "observationTargetChanged"
        | "temporarilyUnavailable"
        | null = null;

    for (const item of prepared) {
        const existing = existingByOccurrence.get(occurrenceLookupKey(
            item.trigger.automationId,
            item.occurrenceKey,
        )) ?? null;
        if (existing !== null) {
            let disposition = existingEvidenceDisposition({
                row: existing,
                automationId: item.trigger.automationId,
                triggerId: item.triggerId,
                occurrenceKey: item.occurrenceKey,
                sourceSelectorId: item.sourceSelectorId,
                evidence: item.evidence,
            });
            if (disposition === "mismatch" && existing.triggerEvidenceEnvelope) {
                // Webhook retries arrive at a later wall-clock `receivedAtMs` with identical
                // provider event fields; re-verify equality using the original `receivedAtMs`.
                try {
                    const storedEnvelope = JSON.parse(existing.triggerEvidenceEnvelope) as {
                        v?: { payload?: { receivedAtMs?: unknown } };
                    };
                    const storedReceivedAtMs = storedEnvelope?.v?.payload?.receivedAtMs;
                    if (typeof storedReceivedAtMs === "number") {
                        const normalizedEvidence = buildAutomationPluginEventOccurrenceEvidenceV1({
                            eventRef: item.eventRef,
                            sourceSelectorId: item.sourceSelectorId,
                            occurrenceId,
                            occurredAt: event.occurredAt,
                            payload: { ...event.payload, receivedAtMs: storedReceivedAtMs },
                        });
                        disposition = existingEvidenceDisposition({
                            row: existing,
                            automationId: item.trigger.automationId,
                            triggerId: item.triggerId,
                            occurrenceKey: item.occurrenceKey,
                            sourceSelectorId: item.sourceSelectorId,
                            evidence: normalizedEvidence,
                        });
                    }
                } catch {
                    // Keep mismatch disposition if stored envelope cannot be parsed.
                }
            }
            if (disposition !== "match") {
                return { kind: "refused", reason: disposition === "mismatch" ? "occurrenceConflict" : "accountUnavailable" };
            }
            runIds.push(existing.id);
            firstOccurrenceKey ??= item.occurrenceKey;
            continue;
        }

        const observationStartsAt = item.trigger.observationStartsAt?.getTime();
        if (observationStartsAt !== undefined && event.observationReceivedAt <= observationStartsAt) {
            firstSkipReason ??= "beforeObservationStart";
            continue;
        }

        if (item.trigger.definitionEnvelope === null) {
            firstSkipReason ??= "temporarilyUnavailable";
            continue;
        }
        const definitionBinding = readAutomationTriggerDefinitionBinding({
            automationId: item.trigger.automationId,
            triggerId: item.trigger.id,
            triggerRevision: item.trigger.revision,
            triggerKind: item.trigger.kind,
            triggerEventPluginId: item.trigger.eventPluginId,
            triggerEventLocalId: item.trigger.eventLocalId,
            triggerSourceSelectorId: item.trigger.sourceSelectorId,
        });
        if (definitionBinding === null) {
            firstSkipReason ??= "temporarilyUnavailable";
            continue;
        }
        const outer = validateAutomationTriggerDefinitionEnvelopeOuterForMode({
            raw: item.trigger.definitionEnvelope,
            mode: "plain",
            binding: definitionBinding,
        });
        const openedDefinition = outer.kind === "available"
            ? openAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: "plain",
                binding: definitionBinding,
                envelope: outer.envelope,
            })
            : null;
        const triggerDefinition = openedDefinition?.kind === "available"
            ? AutomationEventTriggerDefinitionStoredPayloadV1Schema.safeParse(openedDefinition.definition)
            : null;
        if (!triggerDefinition || !triggerDefinition.success) {
            firstSkipReason ??= "temporarilyUnavailable";
            continue;
        }
        if (
            triggerDefinition.data.webhookRoutingSourceInstanceId !== undefined
            && triggerDefinition.data.webhookRoutingSourceInstanceId !== event.sourceIdentity
        ) {
            firstSkipReason ??= "observationTargetChanged";
            continue;
        }
        if (!isAutomationEventObservationFreshV1({
            occurredAt: event.occurredAt,
            observationReceivedAt: event.observationReceivedAt,
            maximumObservationAgeMs: triggerDefinition.data.maximumObservationAgeMs,
        })) {
            firstSkipReason ??= "outsideFreshness";
            continue;
        }
        const effectiveFilter = triggerDefinition.data.filter ?? event.fallbackFilter ?? null;
        if (effectiveFilter && !evaluateAutomationEventFilterV1(effectiveFilter, event.payload)) {
            firstSkipReason ??= "filtered";
            continue;
        }
        let terminalSkippedReason: "no_work" | undefined;
        if (triggerDefinition.data.preflightFilter) {
            const preflight = evaluateWorkflowTriggerPreflightV1({
                preflightFilter: triggerDefinition.data.preflightFilter,
                eventFacts: event.payload,
            });
            if (!preflight.admit) {
                if (preflight.skippedReason === "source_unavailable") {
                    firstSkipReason ??= "temporarilyUnavailable";
                    continue;
                }
                terminalSkippedReason = preflight.skippedReason;
            }
        }
        candidates.push({
            item,
            sourceInstanceId: triggerDefinition.data.sourceInstanceId,
            filterVersion: effectiveFilter?.v ?? null,
            ...(terminalSkippedReason ? { terminalSkippedReason } : {}),
            ...(triggerDefinition.data.overlapPolicy !== undefined
                ? { overlapPolicy: triggerDefinition.data.overlapPolicy }
                : {}),
        });
    }

    const overlapTriggerIds = [...new Set(
        candidates
            .filter((candidate) => !candidate.terminalSkippedReason && candidate.overlapPolicy !== undefined && candidate.overlapPolicy !== "allow_concurrent")
            .map((candidate) => candidate.item.triggerId),
    )];
    const activeRunsByTriggerId = new Map<string, WorkflowActiveRunSnapshotV1[]>();
    if (overlapTriggerIds.length > 0) {
        for (const ids of portableQueryChunks({
            values: overlapTriggerIds,
            bindingsPerValue: 1,
            fixedBindings: AUTOMATION_RUN_TERMINAL_STATES.length,
        })) {
            const activeRows = await tx.automationRun.findMany({
                where: {
                    triggerId: { in: [...ids] },
                    state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] },
                },
                select: { id: true, triggerId: true, subjectKey: true },
            });
            for (const row of activeRows) {
                if (!row.triggerId) continue;
                const list = activeRunsByTriggerId.get(row.triggerId) ?? [];
                list.push({ runId: row.id, subjectKey: row.subjectKey });
                activeRunsByTriggerId.set(row.triggerId, list);
            }
        }
    }

    const admissibleCandidates: SepCandidate[] = [];
    for (const candidate of candidates) {
        if (!candidate.terminalSkippedReason) {
            const overlap = resolveWorkflowOverlapAdmissionV1({
                triggerKind: "pluginEvent",
                overlapPolicy: candidate.overlapPolicy,
                subjectKey: null,
                activeRuns: activeRunsByTriggerId.get(candidate.item.triggerId) ?? [],
            });
            if (overlap.action === "skip") {
                firstSkipReason ??= "overlap_coalesced";
                continue;
            }
        }
        admissibleCandidates.push(candidate);
    }

    let anyAdmitted = false;
    let firstIneligible: AutomationRunAdmissionIneligibleReason | null = null;
    if (admissibleCandidates.length > 0) {
        await acquireWorkflowPublicationLocksInTx(tx, {
            accountId,
            automationIds: admissibleCandidates.map((candidate) => candidate.item.trigger.automationId),
        }, { intent: "exclusive" });
        const now = new Date(event.observationReceivedAt);
        const preloadedTriggers = new Map(admissibleCandidates.map((candidate) => [candidate.item.trigger.id, {
            id: candidate.item.trigger.id,
            automationId: candidate.item.trigger.automationId,
            enabled: candidate.item.trigger.enabled,
            revision: candidate.item.trigger.revision,
            kind: candidate.item.trigger.kind,
            scheduleKind: candidate.item.trigger.scheduleKind,
            scopeSessionId: candidate.item.trigger.automation.scopeSessionId,
        }] as const));
        const admissions = await admitAutomationRunsTx({
            tx,
            accountId,
            accountFence,
            preloadedTriggers,
            knownAbsentOccurrences: true,
            admissions: admissibleCandidates.map((candidate) => ({
                automationId: candidate.item.trigger.automationId,
                now,
                ...(candidate.terminalSkippedReason ? { terminalSkippedReason: candidate.terminalSkippedReason } : {}),
                triggerEvidenceEnvelope: encodePlainAutomationOccurrenceEvidence(candidate.item.evidence),
                executionTriggerEvidenceEnvelope: encodeExecutionTriggerEvidence({
                    ...candidate.item.evidence,
                    sourceInstanceId: candidate.sourceInstanceId,
                    sourceContractVersion: candidate.item.trigger.sourceContractVersion ?? 1,
                    observationReceivedAt: event.observationReceivedAt,
                    filter: { version: candidate.filterVersion, result: "matched" },
                }),
                cause: {
                    kind: "trigger",
                    triggerId: candidate.item.triggerId,
                    triggerRevision: candidate.item.trigger.revision,
                    triggerKind: "pluginEvent",
                    occurrenceKey: candidate.item.occurrenceKey,
                    occurredAt: candidate.item.evidence.occurredAt,
                    evidence: {
                        eventRef: candidate.item.eventRef,
                        sourceSelectorId: candidate.item.sourceSelectorId,
                    },
                },
            })),
        });
        for (let i = 0; i < admissions.length; i += 1) {
            const admitted = admissions[i]!;
            const candidate = admissibleCandidates[i]!;
            if (admitted.kind === "ineligible") {
                firstIneligible ??= admitted.reason;
                continue;
            }
            if (admitted.kind === "admitted") anyAdmitted = true;
            runIds.push(admitted.run.id);
            firstOccurrenceKey ??= candidate.item.occurrenceKey;
        }
    }

    if (runIds.length > 0 && firstOccurrenceKey !== null) {
        return {
            kind: anyAdmitted ? "admitted" : "rejoined",
            runIds,
            occurrenceKey: firstOccurrenceKey,
        };
    }
    if (firstIneligible !== null) {
        return { kind: "ineligible", reason: firstIneligible };
    }
    return { kind: "skipped", reason: firstSkipReason ?? "filtered" };
}

/**
 * Sole server writer for a plugin Event occurrence. It validates the current
 * host-stamped caller (or verified webhook/channel ingress delivery) and Event
 * declaration, admits through the existing AutomationRun ledger, and leaves
 * execution/Session/Pending ownership to the incumbent worker after the durable
 * Run exists.
 */
export async function admitAutomationEventV1(params: Readonly<{
    accountId: string;
    caller: AutomationEventAdmissionCallerV1;
    request: unknown;
    io?: MachineDaemonPresenceSocketServer;
    forwardRpcForUser?: Fastify['forwardRpcForUser'];
}>): Promise<AutomationEventAdmitHttpResultV1>;
export async function admitAutomationEventV1(params: Readonly<{
    kind: "verifiedWebhookIngress";
    tx?: Tx;
    accountId: string;
    delivery: VerifiedWebhookIngressEventInputV1;
}>): Promise<VerifiedWebhookIngressEventAdmissionResultV1>;
export async function admitAutomationEventV1(params: Readonly<{
    kind: "verifiedSep3415Webhook";
    tx?: Tx;
    accountId: string;
    event: VerifiedSep3415WebhookEventInputV1;
}>): Promise<VerifiedSep3415WebhookEventAdmissionResultV1>;
export async function admitAutomationEventV1(
    params:
        | Readonly<{
            accountId: string;
            caller: AutomationEventAdmissionCallerV1;
            request: unknown;
            io?: MachineDaemonPresenceSocketServer;
            forwardRpcForUser?: Fastify['forwardRpcForUser'];
        }>
        | Readonly<{
            kind: "verifiedWebhookIngress";
            tx?: Tx;
            accountId: string;
            delivery: VerifiedWebhookIngressEventInputV1;
        }>
        | Readonly<{
            kind: "verifiedSep3415Webhook";
            tx?: Tx;
            accountId: string;
            event: VerifiedSep3415WebhookEventInputV1;
        }>,
): Promise<AutomationEventAdmitHttpResultV1 | VerifiedWebhookIngressEventAdmissionResultV1 | VerifiedSep3415WebhookEventAdmissionResultV1> {
    if ("kind" in params && params.kind === "verifiedWebhookIngress") {
        if (params.tx) {
            return await admitVerifiedWebhookIngressEventInTx({
                tx: params.tx,
                accountId: params.accountId,
                delivery: params.delivery,
            });
        }
        return await rejoinAutomationOccurrenceInsertRace(() => inTx(async (tx) => (
            await admitVerifiedWebhookIngressEventInTx({
                tx,
                accountId: params.accountId,
                delivery: params.delivery,
            })
        ), { transactionClass: "automation-event-admit-webhook-ingress" }));
    }
    if ("kind" in params && params.kind === "verifiedSep3415Webhook") {
        if (params.tx) {
            return await admitVerifiedSep3415WebhookEventInTx({
                tx: params.tx,
                accountId: params.accountId,
                event: params.event,
            });
        }
        return await rejoinAutomationOccurrenceInsertRace(() => inTx(async (tx) => (
            await admitVerifiedSep3415WebhookEventInTx({
                tx,
                accountId: params.accountId,
                event: params.event,
            })
        ), { transactionClass: "automation-event-admit-webhook-ingress" }));
    }
    const admission = AutomationEventAdmitHttpRequestV1Schema.parse(params.request);
    if (isHomeMonitorTransitionEventV1('input' in admission ? admission.input.eventRef : admission.hostEvidence.eventRef)) {
        throw new AutomationEventAdmissionError('event_contribution_not_current');
    }
    const serverIdentityId = await getOrCreateServerIdentityId(process.env);
    if (!("input" in admission)) {
        const presetPoolSelections = params.io && params.forwardRpcForUser ? await resolveAutomationPresetPoolSelections({
            accountId: params.accountId,
            requests: admission.hostEvidence.definitions.map((definition) => ({
                automationId: definition.automationId,
                requestKey: definition.occurrenceKey,
            })),
            io: params.io,
            forwardRpcForUser: params.forwardRpcForUser,
        }) : new Map<string, AutomationPresetPoolSelection>();
        return await admitEncryptedAutomationEventV1({
            accountId: params.accountId,
            caller: params.caller,
            hostEvidence: admission.hostEvidence,
            serverIdentityId,
            presetPoolSelections,
        });
    }
    const hostEvidence = admission.hostEvidence;
    const input = admission.input;
    const groups = groupDefinitions(input);
    const occurrenceByGroupKey = new Map(groups.map((group) => {
        const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({
            eventRef: input.eventRef,
            sourceSelectorId: group.definition.sourceSelectorId,
            occurrenceId: input.occurrenceId,
            occurredAt: input.occurredAt,
            payload: input.payload,
        });
        return [group.key, { evidence, occurrenceKey: deriveAutomationOccurrenceKeyV1({
            triggerId: group.definition.triggerId, evidence,
        }) }] as const;
    }));
    const presetPoolSelections = params.io && params.forwardRpcForUser ? await resolveAutomationPresetPoolSelections({
        accountId: params.accountId,
        requests: groups.map((group) => ({
            automationId: group.definition.automationId,
            requestKey: occurrenceByGroupKey.get(group.key)!.occurrenceKey,
        })),
        io: params.io,
        forwardRpcForUser: params.forwardRpcForUser,
    }) : new Map<string, AutomationPresetPoolSelection>();

    return await rejoinAutomationOccurrenceInsertRace(() => inTx(async (tx) => {
        let callerVersion: string;
        let callerDeclarationIntent: DeclarationIntentIdentity | undefined;
        try {
            const currentCaller = await assertCurrentAutomationEventCallerMaterializationTx({
                tx,
                accountId: params.accountId,
                serverIdentityId,
                caller: params.caller,
            });
            callerVersion = currentCaller.version;
            callerDeclarationIntent = currentCaller.declarationIntent;
            if (input.eventRef.pluginId !== params.caller.pluginId) {
                throw new AutomationEventAdmissionError("event_contribution_not_current");
            }
        } catch (error) {
            if (error instanceof AutomationEventCurrentnessError) {
                throw new AutomationEventAdmissionError(error.code);
            }
            throw error;
        }

        const assignGroupResult = (
            targetResults: Array<AutomationEventAdmitItemResultV1 | undefined>,
            group: DefinitionGroup<Readonly<{ triggerId: string; automationId: string }>>,
            result: AutomationEventAdmitItemResultV1,
        ): void => assignGroupResultInTx(tx, targetResults, group, result);

        const results: Array<AutomationEventAdmitItemResultV1 | undefined> = Array<AutomationEventAdmitItemResultV1 | undefined>(
            input.definitions.length,
        ).fill(undefined);
        const candidates: Candidate[] = [];
        const missingGroups: DefinitionGroup[] = [];
        const existingOccurrences = await findAutomationOccurrencesTx({
            tx,
            accountId: params.accountId,
            occurrences: groups.map((group) => ({
                automationId: group.definition.automationId,
                occurrenceKey: occurrenceByGroupKey.get(group.key)!.occurrenceKey,
            })),
            select: existingEventOccurrenceSelect,
        });
        const existingByOccurrence = new Map(existingOccurrences.map((row) => {
            if (row.automationId === null || row.causeKind === null) {
                throw new Error("Stored Automation occurrence has invalid origin correspondence");
            }
            const occurrence = { ...row, automationId: row.automationId, causeKind: row.causeKind };
            return [occurrenceLookupKey(occurrence.automationId, occurrence.occurrenceKey!), occurrence] as const;
        }));
        for (const group of groups) {
            const { evidence, occurrenceKey } = occurrenceByGroupKey.get(group.key)!;
            const existing = existingByOccurrence.get(occurrenceLookupKey(
                group.definition.automationId,
                occurrenceKey,
            )) ?? null;
            if (existing === null) {
                missingGroups.push(group);
                continue;
            }
            const disposition = existingEvidenceDisposition({
                row: existing,
                automationId: group.definition.automationId,
                triggerId: group.definition.triggerId,
                occurrenceKey,
                sourceSelectorId: group.definition.sourceSelectorId,
                evidence,
            });
            assignGroupResult(
                results,
                group,
                disposition === "match"
                    ? occurrenceResult("rejoined", existing)
                    : blocked(disposition === "mismatch" ? "occurrenceConflict" : "temporarilyUnavailable"),
            );
        }
        if (missingGroups.length === 0) {
            return assertAllResultsWithReadyContinuation({
                accountCurrentness: hostEvidence.accountCurrentness,
                results,
            });
        }

        // The canonical Account transition fence serializes automatic-cause
        // capacity and supplies the one current mode/key/version witness.
        await acquireWorkflowPublicationLocksInTx(tx, { accountId: params.accountId,
            automationIds: missingGroups.map(({ definition }) => definition.automationId) }, { intent: "exclusive" });
        const accountFence = await acquireAccountEncryptionTransitionFenceInTx(
            tx,
            params.accountId, "exclusive",
        );
        if (accountFence.status !== "ready"
            || !matchesAutomationAccountContentIdentityAtFence(accountFence, hostEvidence.accountCurrentness)) {
            return assertAllResults(
                Array.from(results, (item) => item ?? blocked("temporarilyUnavailable")),
                stoppedContinuation("accountUnavailable"),
            );
        }

        let event: CurrentAutomationEventContributionV1;
        try {
            event = await resolveCurrentAutomationEventContributionTx({
                tx,
                accountId: params.caller.materializationAccountId ?? params.accountId,
                pluginId: params.caller.pluginId,
                version: callerVersion,
                machineId: params.caller.machineId,
                machineInstallationId: params.caller.machineInstallationId,
                eventLocalId: input.eventRef.localId,
                ...(callerDeclarationIntent
                    ? { prefetchedIntents: new Map([[params.caller.pluginId, callerDeclarationIntent]]) }
                    : {}),
            });
        } catch {
            for (const group of missingGroups) assignGroupResult(results, group, refresh("definitionStale"));
            return assertAllResultsWithReadyContinuation({
                accountCurrentness: hostEvidence.accountCurrentness,
                results,
            });
        }
        // An Event contribution must declare the exact static schema that
        // validates provider observations; generic JSON validity is not enough.
        if (!event.payloadSchema) {
            for (const group of missingGroups) assignGroupResult(results, group, refresh("definitionStale"));
            return assertAllResultsWithReadyContinuation({
                accountCurrentness: hostEvidence.accountCurrentness,
                results,
            });
        }
        let payloadValid: boolean;
        try {
            payloadValid = isValidPluginJsonSchemaValue(
                compilePluginJsonSchema(event.payloadSchema),
                input.payload,
            );
        } catch {
            for (const group of missingGroups) assignGroupResult(results, group, refresh("definitionStale"));
            return assertAllResultsWithReadyContinuation({
                accountCurrentness: hostEvidence.accountCurrentness,
                results,
            });
        }

        const projectedSubjects = projectPluginAutomationSubjectsV1({
            serverId: serverIdentityId, pluginId: params.caller.pluginId,
            value: input.payload, projections: event.automation.subjects ?? [],
            subjectKinds: (event.subjectKinds ?? []).map(definition => ({ pluginId: params.caller.pluginId, definition })),
        });
        const subjectContexts = [
            ...(input.subjectContexts ?? []).filter(context => context.subject.kind !== 'plugin'),
            ...(projectedSubjects.ok ? projectedSubjects.subjects : []),
        ];
        if (!projectedSubjects.ok) payloadValid = false;
        const workflowSubject = payloadValid && projectedSubjects.ok ? projectAdmittedEventWorkflowSubjectV1({
            serverId: serverIdentityId, pluginId: params.caller.pluginId, payload: input.payload,
            subjects: projectedSubjects.subjects,
        }) : undefined;
        const currentTriggers = await loadCurrentEventAdmissionTriggersTx({
            tx,
            accountId: params.accountId,
            triggerIds: missingGroups.map(({ definition }) => definition.triggerId),
        });
        const durablePushCurrentness = hostEvidence.webhookInvocationReference
            ? createRequestLocalDurablePushCurrentnessReads({
                validateInvocation: async () => await validateCurrentPluginWebhookInvocationReferenceTxV1({
                    tx,
                    accountId: params.accountId,
                    reference: hostEvidence.webhookInvocationReference!,
                    serverIdentityId,
                }),
                readEndpoint: async (webhookEndpointId: string) =>
                    await readCurrentAutomationEventDurablePushEndpointTargetTxV1({
                        tx,
                        accountId: params.accountId,
                        webhookEndpointId,
                        caller: params.caller,
                        callerVersion,
                    }),
            })
            : null;
        for (const group of missingGroups) {
            const trigger = currentTriggers.get(group.definition.triggerId);
            const automation = trigger?.automation;
            const sourceContractVersion = trigger?.sourceContractVersion ?? null;
            if (!trigger || trigger.automationId !== group.definition.automationId
                || !automation || !automation.enabled || automation.deletedAt !== null
                || !trigger.enabled || trigger.deletedAt !== null || trigger.kind !== "pluginEvent") {
                assignGroupResult(results, group, skipped("definitionRetired"));
                continue;
            }
            if (trigger.revision !== group.definition.triggerRevision) {
                assignGroupResult(results, group, refresh("definitionStale"));
                continue;
            }
            if (
                trigger.eventPluginId !== input.eventRef.pluginId
                || trigger.eventLocalId !== input.eventRef.localId
                || trigger.sourceSelectorId !== group.definition.sourceSelectorId
                || sourceContractVersion === null
                || sourceContractVersion !== event.automation.source.sourceContractVersion
            ) {
                assignGroupResult(results, group, refresh("observationTargetChanged"));
                continue;
            }
            let durablePushInvocation: Extract<
                PluginWebhookInvocationReferenceValidationResultV1,
                Readonly<{ kind: "ready" }>
            > | null = null;
            if (trigger.observationTransport === "checkpointedPull"
                || trigger.observationTransport === "socket") {
                if (
                    hostEvidence.webhookInvocationReference !== undefined
                    || !selectedWatcherTargetMatchesCaller(trigger, params.caller)
                ) {
                    assignGroupResult(results, group, refresh("observationTargetChanged"));
                    continue;
                }
            } else if (trigger.observationTransport === "durablePush") {
                const webhookEndpointId = trigger.webhookEndpointId;
                const webhookContribution =
                    readCurrentAutomationEventDurablePushWebhookContributionV1(event);
                if (
                    webhookEndpointId === null
                    || webhookContribution === null
                    || webhookContribution.pluginId !== input.eventRef.pluginId
                ) {
                    assignGroupResult(results, group, refresh("observationTargetChanged"));
                    continue;
                }
                if (!durablePushCurrentness) {
                    assignGroupResult(results, group, blocked("temporarilyUnavailable"));
                    continue;
                }
                const validated = await durablePushCurrentness.validateInvocation();
                if (validated.kind !== "ready") {
                    assignGroupResult(results, group, blocked("temporarilyUnavailable"));
                    continue;
                }
                if (
                    validated.webhookEndpointId !== webhookEndpointId
                    || !sameAutomationEventDurablePushWebhookContributionV1(
                        validated.webhookContribution,
                        webhookContribution,
                    )
                    || !validatedWebhookTargetMatchesCaller(validated.target, params.caller)
                ) {
                    assignGroupResult(results, group, refresh("observationTargetChanged"));
                    continue;
                }
                const currentEndpoint = await durablePushCurrentness.readEndpoint(webhookEndpointId);
                if (
                    currentEndpoint === null
                    || !sameAutomationEventDurablePushWebhookContributionV1(
                        currentEndpoint.webhookContribution,
                        webhookContribution,
                    )
                ) {
                    assignGroupResult(results, group, refresh("observationTargetChanged"));
                    continue;
                }
                durablePushInvocation = validated;

                // A durable-push definition only observes deliveries received
                // strictly after its committed observation boundary. The
                // generic webhook owner supplies the original receivedAt
                // timestamp; retry time must never reopen an older delivery.
                const observationStartsAt = trigger.observationStartsAt?.getTime();
                if (observationStartsAt === undefined
                    || input.observationReceivedAt <= observationStartsAt) {
                    assignGroupResult(
                        results,
                        group,
                        observationStartsAt === undefined
                            ? refresh("observationTargetChanged")
                            : skipped("beforeObservationStart"),
                    );
                    continue;
                }
            } else {
                assignGroupResult(results, group, refresh("observationTargetChanged"));
                continue;
            }
            if (precedesDeploymentTriggerCreation(trigger, input.eventRef, input.occurredAt)) {
                assignGroupResult(results, group, skipped("beforeObservationStart"));
                continue;
            }
            if (!payloadValid) {
                assignGroupResult(results, group, skipped("occurrenceRejected"));
                continue;
            }

            const occurrence = occurrenceByGroupKey.get(group.key)!;
            const { evidence, occurrenceKey } = occurrence;

            if (trigger.definitionEnvelope === null) {
                assignGroupResult(results, group, blocked("temporarilyUnavailable"));
                continue;
            }
            const definitionBinding = readAutomationTriggerDefinitionBinding({
                automationId: automation.id,
                triggerId: trigger.id,
                triggerRevision: trigger.revision,
                triggerKind: trigger.kind,
                triggerEventPluginId: trigger.eventPluginId,
                triggerEventLocalId: trigger.eventLocalId,
                triggerSourceSelectorId: trigger.sourceSelectorId,
            });
            if (definitionBinding === null) {
                assignGroupResult(results, group, blocked("temporarilyUnavailable"));
                continue;
            }
            const outer = validateAutomationTriggerDefinitionEnvelopeOuterForMode({
                raw: trigger.definitionEnvelope,
                mode: "plain",
                binding: definitionBinding,
            });
            const openedDefinition = outer.kind === "available"
                ? openAutomationTriggerDefinitionStoredEnvelopeV1({
                    mode: "plain",
                    binding: definitionBinding,
                    envelope: outer.envelope,
                })
                : null;
            const triggerDefinition = openedDefinition?.kind === "available"
                ? AutomationEventTriggerDefinitionStoredPayloadV1Schema.safeParse(
                    openedDefinition.definition,
                )
                : null;
            if (!triggerDefinition || !triggerDefinition.success) {
                assignGroupResult(results, group, blocked("temporarilyUnavailable"));
                continue;
            }
            if (
                durablePushInvocation !== null
                && (
                    triggerDefinition.data.webhookRoutingSourceInstanceId === undefined
                    || triggerDefinition.data.webhookRoutingSourceInstanceId
                        !== durablePushInvocation.sourceInstanceId
                )
            ) {
                assignGroupResult(results, group, refresh("observationTargetChanged"));
                continue;
            }
            if (!isAutomationEventObservationFreshV1({
                occurredAt: input.occurredAt,
                observationReceivedAt: input.observationReceivedAt,
                maximumObservationAgeMs: triggerDefinition.data.maximumObservationAgeMs,
            })) {
                assignGroupResult(results, group, skipped("outsideFreshness"));
                continue;
            }
            if (!automationSubjectMatchesV1(triggerDefinition.data.subject, subjectContexts)
                || !evaluateAutomationEventFilterV1(triggerDefinition.data.filter, input.payload)) {
                assignGroupResult(results, group, skipped("filtered"));
                continue;
            }
            let preflightSkippedReason: "no_work" | undefined;
            if (triggerDefinition.data.preflightFilter) {
                const preflight = evaluateWorkflowTriggerPreflightV1({
                    preflightFilter: triggerDefinition.data.preflightFilter,
                    eventFacts: input.payload as Readonly<Record<string, unknown>>,
                });
                if (!preflight.admit) {
                    if (preflight.skippedReason === "source_unavailable") {
                        assignGroupResult(results, group, blocked("temporarilyUnavailable"));
                        continue;
                    }
                    // D1-C05 / FD1-1: preflight-filtered events settle an observable skipped/no_work
                    // Run through canonical admission with 0 workspace/sandbox acquisitions.
                    preflightSkippedReason = "no_work";
                }
            }

            const frozenTriggerEvidence = {
                ...evidence,
                ...(subjectContexts.length ? { subjectContexts } : {}),
                sourceInstanceId: triggerDefinition.data.sourceInstanceId,
                sourceContractVersion,
                observationReceivedAt: input.observationReceivedAt,
                filter: {
                    version: triggerDefinition.data.filter?.v ?? null,
                    result: "matched" as const,
                },
            };
            const triggerEvidenceEnvelope = encodeExecutionTriggerEvidence(frozenTriggerEvidence);
            candidates.push({
                groupKey: group.key,
                automationId: automation.id,
                triggerId: AutomationTriggerIdSchema.parse(trigger.id),
                triggerRevision: trigger.revision,
                occurrenceKey,
                sourceSelectorId: group.definition.sourceSelectorId,
                occurredAt: new Date(input.occurredAt),
                workflowSubject,
                evidence,
                occurrenceEvidenceEqualityTag: null,
                triggerEvidenceEnvelope: encodePlainAutomationOccurrenceEvidence(evidence),
                executionTriggerEvidenceEnvelope: triggerEvidenceEnvelope,
                ...(triggerDefinition.data.overlapPolicy !== undefined
                    ? { overlapPolicy: triggerDefinition.data.overlapPolicy }
                    : {}),
                ...(preflightSkippedReason ? { terminalSkippedReason: preflightSkippedReason } : {}),
            });
        }

        const groupsByKey = new Map(groups.map((group) => [group.key, group]));
        const overlapTriggerIds = [...new Set(
            candidates
                .filter((candidate) => !candidate.terminalSkippedReason && candidate.overlapPolicy !== "allow_concurrent")
                .map((candidate) => candidate.triggerId),
        )];
        const activeRunsByTriggerId = new Map<string, WorkflowActiveRunSnapshotV1[]>();
        if (overlapTriggerIds.length > 0) {
            for (const ids of portableQueryChunks({
                values: overlapTriggerIds,
                bindingsPerValue: 1,
                fixedBindings: AUTOMATION_RUN_TERMINAL_STATES.length,
            })) {
                const activeRows = await tx.automationRun.findMany({
                    where: {
                        triggerId: { in: [...ids] },
                        state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] },
                    },
                    select: { id: true, triggerId: true, subjectKey: true },
                });
                for (const row of activeRows) {
                    if (!row.triggerId) continue;
                    const list = activeRunsByTriggerId.get(row.triggerId) ?? [];
                    list.push({ runId: row.id, subjectKey: row.subjectKey });
                    activeRunsByTriggerId.set(row.triggerId, list);
                }
            }
        }
        const admissibleCandidates: Candidate[] = [];
        for (const candidate of candidates) {
            if (candidate.terminalSkippedReason) {
                admissibleCandidates.push(candidate);
                continue;
            }
            const overlap = resolveWorkflowOverlapAdmissionV1({
                triggerKind: "pluginEvent",
                overlapPolicy: candidate.overlapPolicy,
                subjectKey: candidate.workflowSubject?.subjectKey ?? null,
                activeRuns: activeRunsByTriggerId.get(candidate.triggerId) ?? [],
            });
            if (overlap.action === "skip") {
                const group = groupsByKey.get(candidate.groupKey)!;
                assignGroupResult(results, group, skipped("overlap_coalesced"));
                continue;
            }
            admissibleCandidates.push(candidate);
        }

        const now = new Date();
        const preloadedTriggers = new Map(
            admissibleCandidates.flatMap((candidate) => {
                const trigger = currentTriggers.get(candidate.triggerId);
                if (!trigger) return [];
                return [[trigger.id, {
                    id: trigger.id,
                    automationId: trigger.automationId,
                    enabled: trigger.enabled,
                    revision: trigger.revision,
                    kind: trigger.kind,
                    scheduleKind: trigger.scheduleKind,
                    scopeSessionId: trigger.automation.scopeSessionId,
                }] as const];
            }),
        );
        const admissions = admissibleCandidates.length === 0 ? [] : await admitAutomationRunsTx({
            tx,
            accountId: params.accountId,
            accountFence,
            presetPoolSelections,
            preloadedTriggers,
            knownAbsentOccurrences: true,
            admissions: admissibleCandidates.map((candidate) => ({
                automationId: candidate.automationId,
                now,
                cause: {
                    kind: "trigger",
                    triggerId: candidate.triggerId,
                    triggerRevision: candidate.triggerRevision,
                    triggerKind: "pluginEvent",
                    occurrenceKey: candidate.occurrenceKey,
                    occurredAt: candidate.occurredAt.getTime(),
                    evidence: {
                        eventRef: input.eventRef,
                        sourceSelectorId: candidate.sourceSelectorId,
                    },
                },
                workflowSubject: candidate.workflowSubject,
                triggerEvidenceEnvelope: candidate.triggerEvidenceEnvelope,
                executionTriggerEvidenceEnvelope: candidate.executionTriggerEvidenceEnvelope,
                occurrenceEvidenceEqualityTag: candidate.occurrenceEvidenceEqualityTag,
                ...(candidate.terminalSkippedReason ? { terminalSkippedReason: candidate.terminalSkippedReason } : {}),
            })),
        });
        for (const [index, candidate] of admissibleCandidates.entries()) {
            const group = groupsByKey.get(candidate.groupKey)!;
            const admitted = admissions[index]!;
            if (admitted.kind === "ineligible") {
                assignGroupResult(
                    results,
                    group,
                    ineligibleAdmissionResult(admitted.reason),
                );
                continue;
            }
            assignGroupResult(results, group, occurrenceResult(admitted.kind, admitted.run));
        }

        return assertAllResultsWithReadyContinuation({
            accountCurrentness: hostEvidence.accountCurrentness,
            results,
        });
    }, { transactionClass: "automation-event-admit" }));
}
