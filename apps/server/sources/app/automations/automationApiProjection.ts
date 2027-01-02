import { automationComposerPurposeForTargetV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { decodeScheduleTriggerPolicyEnvelopeV1, resolveScheduleTriggerPauseV1 } from '@/app/workflows/workflowPreflightAndDedupe';
import { projectAutomationCheckChartRef } from "./automationCheckChartRef";
import { readAutomationRunPresetPlacement } from './automationRunPresetPlacement';
import { AutomationCloudGscTargetSchema, AutomationDefinitionDetailSchema, AutomationDefinitionListItemSchema, AutomationV3RunDetailSchema, AutomationV3RunListItemSchema, type AutomationRunReadinessHoldV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { parseAutomationRunResultStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationReplyHandoffStoredContent';
import { parseAutomationStoredDefinitionExecutionRecipeV1, validateAutomationStoredDefinitionExecutionRecipeOuterV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { parseAutomationObservationOnlyDefinitionV1, parseAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { parseAutomationRunFailureDetailStoredEnvelopeV1, validateAutomationRunFailureDetailStoredEnvelopeOuterForModeV1 } from '@happier-dev/protocol/automations/automationRunFailureDetailStoredContent';
import { validateAutomationReplyHandoffStoredEnvelopeOuterForModeV1 } from '@happier-dev/protocol/automations/event';
import { type AutomationAccountCurrentnessWitnessV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { isHomeMonitorTrigger, readStoredHomeMonitor } from '@/app/workers/homeMonitorStorage';
import { isHomeMonitorTransitionEventV1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { isHomeViewCheckReachedEventV1 } from '@happier-dev/protocol/dataViews/homeViewCheckV1';
import { isHomeViewCheckTrigger, readStoredHomeViewCheckTrigger } from './homeViewCheckTrigger';

import type { AutomationEventStatusProjection } from "./automationEventStatusProjection";
import type { AutomationSessionLifecycleTriggerStatus } from '@happier-dev/protocol/automations/automationTriggerProjectionV1';
import { classifyAutomationReplyHandoffDispatchability } from "./automationReplyHandoffDispatchability";
import { decodeAutomationRunCause, retainedV2OriginKindForRun, type AutomationCauseRow } from "./automationRunCauseCodec";
import {
    assertAutomationExecutionInputEnvelopeOuterForMode,
    automationTriggerHasPrivateDefinition,
    assertAutomationStoredContentEnvelopeOuterForMode,
    assertAutomationTriggerDefinitionEnvelopeOuterForMode,
    AutomationStoredContentReadError,
    readAutomationTriggerDefinitionBinding,
} from "./automationStoredContentRead";
import type {
    AutomationListItem,
    AutomationRunEventRow,
    AutomationRunItem,
    AutomationRunV3ListItem,
    AutomationTargetType,
    AutomationTriggerItem,
    AutomationTriggerSummarySource,
} from "./automationTypes";
import { isTerminalAutomationRunState, projectAutomationOccurrenceState } from "./automationTypes";
import { projectStoredAutomationSchedule } from "./automationSchedulingService";
import { decodeAutomationSessionLifecycleConfiguration } from "./automationSessionLifecycleConfigurationCodec";
import { decodeAutomationRunLifecycleConfiguration } from "./automationRunLifecycleConfigurationCodec";
import { decodeAutomationActionTriggerConfiguration } from "./automationActionTriggerConfiguration";
import { AutomationActionTriggerDefinitionEnvelopeV1Schema } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { assertWorkflowStoredEnvelopeOuterForMode, WorkflowStoredContentError } from "@/app/workflows/runs/storedContent";
import {
    assertAutomationTemplateEnvelopeForAccountMode,
    AutomationValidationError,
    readLegacyExistingSessionTemplateAdmission,
} from "./automationValidation";

function required<T>(value: T | null | undefined, field: string): T {
    if (value === null || value === undefined) {
        throw new Error(`Automation row has no ${field} for its declared arm`);
    }
    return value;
}

function parseStoredContentEnvelope(raw: string): unknown {
    try { return JSON.parse(raw); } catch { throw new AutomationStoredContentReadError("contentInvalid"); }
}

function targetTypeV3(targetType: AutomationTargetType | null) {
    if (targetType === null) return null;
    return targetType === "new_session" ? "newSession" as const
        : targetType === "existing_session" ? "existingSession" as const
            : "executionRun" as const;
}


function triggerProjection(
    trigger: AutomationTriggerSummarySource['triggers'][number] & Partial<Pick<AutomationTriggerItem, 'definitionEnvelope'>>,
    statuses: ReadonlyMap<string, AutomationEventStatusProjection>,
    lifecycleStatuses: ReadonlyMap<string, AutomationSessionLifecycleTriggerStatus>,
    includeDefinition: boolean,
    includeObservationDisplayCarrier = false,
) {
    const common = {
        id: trigger.id, revision: trigger.revision, enabled: trigger.enabled,
        createdAt: trigger.createdAt.getTime(), updatedAt: trigger.updatedAt.getTime(),
    };
    if (trigger.kind === "action") {
        const definition = decodeAutomationActionTriggerConfiguration(trigger);
        return { ...common, ...definition,
            ...(includeDefinition ? { triggerDefinitionEnvelope: 'consentFor' in definition ? null
                : required(trigger.definitionEnvelope, "definitionEnvelope") } : {}) };
    }
    if (trigger.kind === "prComment" || trigger.kind === "ciFailed") {
        return { ...common, kind: trigger.kind, sourceSessionId: required(trigger.sourceSessionId, "sourceSessionId"),
            ...(trigger.watchDeadline ? { watch: {
                deadline: { kind: "once" as const, scheduledAt: trigger.watchDeadline.scheduledAt.getTime() },
                nextRunAt: trigger.watchDeadline.nextRunAt?.getTime() ?? null,
                remainingOccurrences: trigger.watchDeadline.remainingOccurrences,
            } } : {}),
            ...(includeDefinition ? { triggerDefinitionEnvelope: required(trigger.definitionEnvelope, "definitionEnvelope") } : {}) };
    }
    if (trigger.kind === "schedule") {
        const policy = decodeScheduleTriggerPolicyEnvelopeV1(trigger.schedulePolicyEnvelope);
        const { overlapPolicy } = policy;
        const { pausedUntil, pauseSource } = resolveScheduleTriggerPauseV1(policy);
        return {
            ...common, kind: "schedule" as const,
            schedule: projectStoredAutomationSchedule(trigger),
            chartRef: projectAutomationCheckChartRef(trigger),
            nextRunAt: trigger.nextRunAt?.getTime() ?? null,
            ...(trigger.scheduleKind === "once" ? { remainingOccurrences: trigger.remainingOccurrences } : {}),
            ...(pausedUntil === undefined ? {} : { pausedUntil }),
            ...(pauseSource === undefined ? {} : { pauseSource }),
            ...(includeDefinition ? {
                ...(overlapPolicy === undefined ? {} : { overlapPolicy }),
                triggerDefinitionEnvelope: null,
            } : {}),
        };
    }
    if (trigger.kind === "sessionLifecycle") {
        const lifecycle = decodeAutomationSessionLifecycleConfiguration(trigger);
        return {
            ...common,
            ...lifecycle.definition,
            remainingOccurrences: lifecycle.remainingOccurrences,
            status: required(lifecycleStatuses.get(trigger.id), "sessionLifecycle status"),
            ...(includeDefinition ? { triggerDefinitionEnvelope: required(trigger.definitionEnvelope, "sessionLifecycle private definition") } : {}),
        };
    }
    if (trigger.kind === "runLifecycle") {
        return { ...common, ...decodeAutomationRunLifecycleConfiguration(trigger), remainingOccurrences: trigger.remainingOccurrences,
            status: { state: !trigger.enabled ? "paused" as const : trigger.remainingOccurrences === 1 ? "waiting" as const : "finished" as const, runId: null },
            ...(includeDefinition ? { triggerDefinitionEnvelope: null } : {}) };
    }
    const status = statuses.get(trigger.id);
    const watcherObservation = () => ({
        watcher: trigger.watcherMachineId === null ? null : {
            machineId: trigger.watcherMachineId,
            machineInstallationId: required(trigger.watcherMachineInstallationId, "watcherMachineInstallationId"),
            pluginId: required(trigger.watcherPluginId, "watcherPluginId"),
            materializationId: required(trigger.watcherMaterializationId, "watcherMaterializationId"),
        },
    });
    const observation = trigger.observationTransport === "checkpointedPull"
        ? { kind: "checkpointedPull" as const, ...watcherObservation() }
        : trigger.observationTransport === "socket"
            ? { kind: "socket" as const, ...watcherObservation() }
            : {
                kind: "durablePush" as const,
                webhookEndpointId: required(trigger.webhookEndpointId, "webhookEndpointId"),
                endpointMaterializationRef: status?.durablePushEndpointMaterializationRef ?? null,
                observationStartsAt: required(trigger.observationStartsAt, "observationStartsAt").getTime(),
            };
    let homeViewCheck: ReturnType<typeof readStoredHomeViewCheckTrigger> = null;
    if (trigger.definitionEnvelope !== undefined && isHomeViewCheckTrigger(trigger)) {
        homeViewCheck = readStoredHomeViewCheckTrigger(trigger.definitionEnvelope);
        if (!homeViewCheck) throw new AutomationStoredContentReadError('contentInvalid');
    }
    const exposesDefinition = includeDefinition || includeObservationDisplayCarrier;
    let definitionEnvelope = exposesDefinition ? required(trigger.definitionEnvelope, "definitionEnvelope") : undefined;
    if (definitionEnvelope && isHomeMonitorTrigger(trigger)) {
        const stored = readStoredHomeMonitor(definitionEnvelope);
        if (stored?.openNoticeId) {
            const { openNoticeId: _openNoticeId, ...definition } = stored;
            definitionEnvelope = JSON.stringify(definition);
        }
    }
    return {
        ...common, kind: "pluginEvent" as const,
        eventRef: { pluginId: required(trigger.eventPluginId, "eventPluginId"), localId: required(trigger.eventLocalId, "eventLocalId") },
        sourceSelectorId: required(trigger.sourceSelectorId, "sourceSelectorId"),
        sourceContractVersion: required(trigger.sourceContractVersion, "sourceContractVersion"),
        observation,
        ...homeViewCheck,
        ...(status?.sourceSetupRequired ? { sourceSetupRequired: status.sourceSetupRequired } : {}),
        sourceStatus: status?.sourceStatus ?? null,
        sourceCatalogStatus: status?.sourceCatalogStatus ?? null,
        ...(status?.webhookRenewalWarning ? { webhookRenewalWarning: status.webhookRenewalWarning } : {}),
        ...(status?.webhookDeliveryAttention ? { webhookDeliveryAttention: status.webhookDeliveryAttention } : {}),
        ...(status?.webhookTerminationReason ? { webhookTerminationReason: status.webhookTerminationReason } : {}),
        ...(status?.webhookSubscriptionExpiresAt !== undefined ? { webhookSubscriptionExpiresAt: status.webhookSubscriptionExpiresAt } : {}),
        ...(includeDefinition ? { payloadSchema: status?.payloadSchema ?? null } : {}),
        ...(definitionEnvelope !== undefined ? { triggerDefinitionEnvelope: definitionEnvelope } : {}),
    };
}

/** Selected summaries reuse the trigger owner without accepting any private-definition mode. */
export function toAutomationTriggerSummaryProjection(
    trigger: AutomationTriggerSummarySource['triggers'][number],
    statuses: ReadonlyMap<string, AutomationEventStatusProjection>,
    lifecycleStatuses: ReadonlyMap<string, AutomationSessionLifecycleTriggerStatus>,
) {
    return triggerProjection(trigger, statuses, lifecycleStatuses, false);
}

type ParsedAutomationProjectionTemplate =
    | Readonly<{
        kind: "observationOnly";
        definition: NonNullable<ReturnType<typeof parseAutomationObservationOnlyDefinitionV1>>;
    }>
    | Readonly<{
        kind: "execution";
        recipe: Extract<ReturnType<typeof parseAutomationStoredDefinitionExecutionRecipeV1>, { kind: "available" }>["recipe"];
    }>
    | Readonly<{
        kind: "workflow";
        recipe: Extract<ReturnType<typeof parseAutomationStoredWorkflowDefinitionRecipeV2>, { kind: "available" }>["recipe"];
    }>
    | Readonly<{ kind: "other" }>;

/**
 * Discriminates and parses `templateCiphertext` once per Automation row so list
 * and detail projections do not re-run JSON.parse + 3 Zod schemas 5-6x per row.
 */
function parseAutomationProjectionTemplateOnce(templateCiphertext: string): ParsedAutomationProjectionTemplate {
    let raw: unknown;
    try {
        raw = JSON.parse(templateCiphertext);
    } catch {
        return { kind: "other" };
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { kind: "other" };
    const record = raw as Record<string, unknown>;
    if (record.kind === "observationOnly") {
        const observationOnly = parseAutomationObservationOnlyDefinitionV1(templateCiphertext);
        return observationOnly ? { kind: "observationOnly", definition: observationOnly } : { kind: "other" };
    }
    if ("workflow" in record) {
        const workflow = parseAutomationStoredWorkflowDefinitionRecipeV2(templateCiphertext);
        return workflow.kind === "available" ? { kind: "workflow", recipe: workflow.recipe } : { kind: "other" };
    }
    if ("target" in record) {
        const execution = parseAutomationStoredDefinitionExecutionRecipeV1(templateCiphertext);
        return execution.kind === "available" ? { kind: "execution", recipe: execution.recipe } : { kind: "other" };
    }
    return { kind: "other" };
}

function assertWorkflowEnvelopeOuterMode(
    envelope: Readonly<{ t: "plain" | "encrypted" }>,
    mode: AutomationAccountCurrentnessWitnessV1["mode"],
): void {
    if (
        (mode === "plain" && envelope.t !== "plain")
        || (mode === "e2ee" && envelope.t !== "encrypted")
    ) {
        throw new AutomationStoredContentReadError("modeMismatch");
    }
}

function readExistingSessionId(item: AutomationListItem, parsedTemplate: ParsedAutomationProjectionTemplate): string | null {
    if (item.targetType !== "existing_session") return null;
    if (parsedTemplate.kind !== "execution" || parsedTemplate.recipe.templateVersion !== item.templateVersion) return null;
    return parsedTemplate.recipe.target.kind === "existingSession" ? parsedTemplate.recipe.target.sessionId : null;
}

function definitionCommon(
    item: AutomationListItem,
    lastRunAt: number | null,
    statuses: ReadonlyMap<string, AutomationEventStatusProjection>,
    lifecycleStatuses: ReadonlyMap<string, AutomationSessionLifecycleTriggerStatus>,
    includeDefinitions: boolean,
    parsedTemplate: ParsedAutomationProjectionTemplate,
    options: Readonly<{
        includeObservationDisplayCarrier?: boolean;
        hostedViewArtifactIds?: ReadonlyMap<string, string>;
    }>,
) {
    const observationOnly = parsedTemplate.kind === "observationOnly" ? parsedTemplate.definition : null;
    const deploymentEnvironment = observationOnly?.deploymentEnvironment
        ?? (parsedTemplate.kind === "workflow" ? parsedTemplate.recipe.deploymentEnvironment : undefined);
    if (item.deploymentEnvironmentId && (deploymentEnvironment?.environmentId !== item.deploymentEnvironmentId
        || (deploymentEnvironment?.previewRole ?? null) !== (item.deploymentPreviewRole ?? null))
        || item.deploymentPreviewRole != null && !item.deploymentEnvironmentId) {
        throw new AutomationStoredContentReadError('contentInvalid');
    }
    if (observationOnly && (item.targetType !== null || observationOnly.templateVersion !== item.templateVersion
        || item.assignments.length > 0)) throw new AutomationStoredContentReadError("contentInvalid");
    const hostedDataViewArtifactId = item.cloudDataViewId === null ? undefined : options.hostedViewArtifactIds?.get(item.cloudDataViewId);
    return {
        ...(observationOnly ? { observationOnly } : {}),
        ...(item.cloudJobKind === 'workflow_template' ? { hostedWorkflow: true as const } : {}),
        ...(hostedDataViewArtifactId === undefined ? {} : { hostedDataViewArtifactId }),
        executionPlacement: item.cloudJobKind !== null ? 'cloud' : 'machine',
        id: item.id, name: item.name, description: item.description, enabled: item.enabled,
        ...(item.priority != null ? { priority: 'high' } : {}),
        ...(item.maxConcurrentRuns != null ? { maxConcurrentRuns: item.maxConcurrentRuns } : {}),
        targetType: targetTypeV3(item.targetType), existingSessionId: readExistingSessionId(item, parsedTemplate),
        workflowDefinitionId: item.workflowDefinitionId, scopeSessionId: item.scopeSessionId,
        ...(deploymentEnvironment ? { deploymentEnvironment } : {}),
        ...(item.managedTargetIndexed === true ? {
            managedTarget: item.managedTargetHomeId != null && item.managedTargetManagedId != null
                ? { homeId: item.managedTargetHomeId, managedId: item.managedTargetManagedId }
                : null,
        } : {}),
        templateVersion: item.templateVersion, lastRunAt,
        createdAt: item.createdAt.getTime(), updatedAt: item.updatedAt.getTime(),
        assignments: item.assignments.map((assignment) => ({
            machineId: assignment.machineId, enabled: assignment.enabled, priority: assignment.priority,
            updatedAt: assignment.updatedAt?.getTime() ?? null,
        })),
        triggers: item.triggers.map((trigger) => triggerProjection(
            trigger,
            statuses,
            lifecycleStatuses,
            includeDefinitions,
            options.includeObservationDisplayCarrier === true && observationOnly !== null,
        )),
    };
}

function assertPrivateTriggerDefinitionEnvelopes(
    item: AutomationListItem,
    accountCurrentness: AutomationAccountCurrentnessWitnessV1,
): void {
    for (const trigger of item.triggers) {
        if (isHomeMonitorTrigger(trigger)) {
            if (!readStoredHomeMonitor(trigger.definitionEnvelope)) throw new AutomationStoredContentReadError('contentInvalid');
            continue;
        }
        if (!automationTriggerHasPrivateDefinition(trigger)) continue;
        const binding = readAutomationTriggerDefinitionBinding({
            automationId: item.id, triggerId: trigger.id, triggerRevision: trigger.revision,
            triggerKind: trigger.kind,
            triggerEventPluginId: trigger.eventPluginId, triggerEventLocalId: trigger.eventLocalId,
            triggerSourceSelectorId: trigger.sourceSelectorId,
        });
        if (binding === null) throw new AutomationStoredContentReadError("contentInvalid");
        if (trigger.kind === 'action') {
            const parsedCarrier = AutomationActionTriggerDefinitionEnvelopeV1Schema.safeParse(
                parseStoredContentEnvelope(required(trigger.definitionEnvelope, 'definitionEnvelope')));
            if (!parsedCarrier.success) throw new AutomationStoredContentReadError('contentInvalid');
            const carrier = parsedCarrier.data;
            // Artifact admission owns this carrier's mode; Account projections do not re-decide it.
            if (carrier.t === 'workflow') {
                if (carrier.content.t === 'plain') assertAutomationTriggerDefinitionEnvelopeOuterForMode({
                    raw: JSON.stringify(carrier.content), mode: 'plain', binding,
                });
                continue;
            }
        }
        assertAutomationTriggerDefinitionEnvelopeOuterForMode({
            raw: required(trigger.definitionEnvelope, "definitionEnvelope"),
            mode: accountCurrentness.mode, binding,
        });
    }
}

function listPrivateDisplayCarrier(
    item: AutomationListItem,
    accountCurrentness: AutomationAccountCurrentnessWitnessV1,
    parsedTemplate: ParsedAutomationProjectionTemplate,
): Readonly<{ includeObservationDisplayCarrier: boolean; executionRecipe?: unknown }> {
    if (parsedTemplate.kind === "observationOnly") {
        assertPrivateTriggerDefinitionEnvelopes(item, accountCurrentness);
        return { includeObservationDisplayCarrier: true };
    }
    if (parsedTemplate.kind === "execution" && (parsedTemplate.recipe.target.kind === 'contributedAction'
        || automationComposerPurposeForTargetV1(parsedTemplate.recipe.target.kind) !== undefined)) {
        if (item.targetType !== null || parsedTemplate.recipe.templateVersion !== item.templateVersion) {
            throw new AutomationStoredContentReadError("contentInvalid");
        }
        const outer = validateAutomationStoredDefinitionExecutionRecipeOuterV1({
            recipe: parsedTemplate.recipe,
            accountCurrentness,
        });
        if (outer.kind !== 'available') throw new AutomationStoredContentReadError("modeMismatch");
        return { includeObservationDisplayCarrier: false, executionRecipe: outer.recipe };
    }
    if (parsedTemplate.kind !== "workflow") return { includeObservationDisplayCarrier: false };
    if (item.targetType !== null || parsedTemplate.recipe.templateVersion !== item.templateVersion) {
        throw new AutomationStoredContentReadError("contentInvalid");
    }
    assertWorkflowEnvelopeOuterMode(parsedTemplate.recipe.workflow, accountCurrentness.mode);
    return { includeObservationDisplayCarrier: false, executionRecipe: parsedTemplate.recipe };
}

export function toAutomationDefinitionListItemApiDto(
    item: AutomationListItem,
    lastRunAt: number | null,
    statuses: ReadonlyMap<string, AutomationEventStatusProjection> = new Map(),
    lifecycleStatuses: ReadonlyMap<string, AutomationSessionLifecycleTriggerStatus> = new Map(),
    accountCurrentness?: AutomationAccountCurrentnessWitnessV1,
    hostedViewArtifactIds?: ReadonlyMap<string, string>,
) {
    const parsedTemplate = parseAutomationProjectionTemplateOnce(item.templateCiphertext);
    const carrier = accountCurrentness === undefined
        ? { includeObservationDisplayCarrier: false }
        : listPrivateDisplayCarrier(item, accountCurrentness, parsedTemplate);
    return AutomationDefinitionListItemSchema.parse({
        ...definitionCommon(
            item,
            lastRunAt,
            statuses,
            lifecycleStatuses,
            false,
            parsedTemplate,
            { includeObservationDisplayCarrier: carrier.includeObservationDisplayCarrier, hostedViewArtifactIds },
        ),
        ...(carrier.executionRecipe === undefined ? {} : { executionRecipe: carrier.executionRecipe }),
    });
}

export function toAutomationDefinitionDetailApiDto(
    item: AutomationListItem,
    accountCurrentness: AutomationAccountCurrentnessWitnessV1,
    lastRunAt: number | null,
    statuses: ReadonlyMap<string, AutomationEventStatusProjection> = new Map(),
    lifecycleStatuses: ReadonlyMap<string, AutomationSessionLifecycleTriggerStatus> = new Map(),
    hostedViewArtifactIds?: ReadonlyMap<string, string>,
    includeHostedWorkflowSite = false,
) {
    assertPrivateTriggerDefinitionEnvelopes(item, accountCurrentness);
    const gscTarget = item.cloudJobKind === 'gsc_sync' ? AutomationCloudGscTargetSchema.safeParse(item.cloudGrowthTarget) : undefined;
    const cloudGscSchedule = gscTarget?.success ? {
        siteId: gscTarget.data.siteId, property: gscTarget.data.gscProperty,
        connectedAccountId: gscTarget.data.connectedAccountId,
        issuer: gscTarget.data.broker ? 'private_broker' as const : gscTarget.data.secret?.issuer ?? 'home' as const,
        ...(gscTarget.data.broker ? { brokerPermission: gscTarget.data.broker.permission } : {}),
    } : undefined;
    const parsedTemplate = parseAutomationProjectionTemplateOnce(item.templateCiphertext);
    if (parsedTemplate.kind === "observationOnly") {
        return AutomationDefinitionDetailSchema.parse(
            definitionCommon(item, lastRunAt, statuses, lifecycleStatuses, true, parsedTemplate, { hostedViewArtifactIds }),
        );
    }
    let content: Readonly<{ executionRecipe: unknown }> | Readonly<{ templateCiphertext: string }>;
    if (parsedTemplate.kind === "execution") {
        const outer = validateAutomationStoredDefinitionExecutionRecipeOuterV1({
            recipe: parsedTemplate.recipe, accountCurrentness,
        });
        if (outer.kind !== "available") throw new AutomationStoredContentReadError("modeMismatch");
        content = { executionRecipe: outer.recipe };
    } else if (parsedTemplate.kind === "workflow") {
        if (item.targetType !== null || parsedTemplate.recipe.templateVersion !== item.templateVersion) {
            throw new AutomationStoredContentReadError("contentInvalid");
        }
        assertWorkflowEnvelopeOuterMode(parsedTemplate.recipe.workflow, accountCurrentness.mode);
        content = { executionRecipe: parsedTemplate.recipe };
        return AutomationDefinitionDetailSchema.parse({
            ...definitionCommon(item, lastRunAt, statuses, lifecycleStatuses, true, parsedTemplate, { hostedViewArtifactIds }),
            ...(cloudGscSchedule ? { cloudGscSchedule } : {}),
            ...(includeHostedWorkflowSite && item.cloudJobKind === 'workflow_template' && item.cloudSiteId !== null
                ? { hostedWorkflowSiteId: item.cloudSiteId } : {}),
            ...content,
        });
    } else {
        if (item.targetType === null || item.targetType === "execution_run") {
            throw new AutomationStoredContentReadError("contentInvalid");
        }
        try {
            assertAutomationTemplateEnvelopeForAccountMode(
                item.templateCiphertext, accountCurrentness.mode, item.targetType,
                readLegacyExistingSessionTemplateAdmission(item.templateCiphertext, item.targetType),
            );
        } catch (error) {
            if (error instanceof AutomationValidationError) throw new AutomationStoredContentReadError("contentInvalid");
            throw error;
        }
        content = { templateCiphertext: item.templateCiphertext };
    }
    return AutomationDefinitionDetailSchema.parse({
        ...definitionCommon(item, lastRunAt, statuses, lifecycleStatuses, true, parsedTemplate, { hostedViewArtifactIds }),
        ...content,
    });
}

type AutomationRunApiListInput = Omit<AutomationRunV3ListItem, keyof AutomationCauseRow | 'state'>
    & AutomationCauseRow & Readonly<{ state: string }>;
type AutomationRunApiDetailInput = Omit<AutomationRunItem, 'state' | 'admittedPresetPlacement'> & Readonly<{
    state: string;
    events?: readonly AutomationRunEventRow[];
    admittedPresetPlacement?: unknown;
    hostedDataViewArtifactId?: string;
    retainedReadinessHold?: AutomationRunReadinessHoldV1;
}>;

/** Sole public projection of immutable Run cause. */
export function toAutomationRunCauseApiDto(item: AutomationCauseRow) {
    return decodeAutomationRunCause(item);
}

export function toAutomationRunV3ListApiDto(item: AutomationRunApiListInput) {
    const triggerRetired = item.triggerId === null
        ? false
        : required(item.triggerRetired, "triggerRetired currentness projection");
    return AutomationV3RunListItemSchema.parse({
        id: item.id, automationId: item.automationId, revision: item.revision,
        triggerId: item.triggerId, triggerRetired,
        state: projectAutomationOccurrenceState(item.state), cause: toAutomationRunCauseApiDto(item), dueAt: item.dueAt.getTime(),
        ...(item.workflowCustodyState != null ? { workflowRunState: item.state } : {}),
        claimedAt: item.claimedAt?.getTime() ?? null, startedAt: item.startedAt?.getTime() ?? null,
        finishedAt: item.finishedAt?.getTime() ?? null, claimedByMachineId: item.claimedByMachineId,
        leaseExpiresAt: isTerminalAutomationRunState(item.state) ? null : item.leaseExpiresAt?.getTime() ?? null,
        attempt: item.attempt,
        errorCode: item.errorCode, producedSessionId: item.producedSessionId,
        executionDispatchState: item.executionDispatchState, executionAttempt: item.executionAttempt,
        replyHandoffState: item.replyHandoffState, replyHandoffAttempt: item.replyHandoffAttempt,
        replyHandoffDueAt: item.replyHandoffDueAt?.getTime() ?? null,
        createdAt: item.createdAt.getTime(), updatedAt: item.updatedAt.getTime(),
    });
}

function eventString(payload: Record<string, unknown> | null, key: string, max: number): string | null {
    const value = payload?.[key];
    return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
}

function eventInteger(payload: Record<string, unknown> | null, key: string): number | null {
    const value = payload?.[key];
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function projectRunEvents(events: readonly AutomationRunEventRow[] | undefined): readonly unknown[] {
    return [...(events ?? [])].reverse().map((event) => {
        const payload = event.payload && typeof event.payload === "object" && !Array.isArray(event.payload)
            ? event.payload as Record<string, unknown> : null;
        return {
            at: event.ts.getTime(), type: event.type.slice(0, 64),
            machineId: eventString(payload, "machineId", 128), errorCode: eventString(payload, "errorCode", 128),
            executionAttempt: eventInteger(payload, "executionAttempt"), outcome: eventString(payload, "outcome", 64),
            reason: eventString(payload, "reason", 128),
        };
    });
}

function storedResultDetail(raw: string | null, mode: "plain" | "e2ee") {
    if (raw === null) return { resultEnvelope: null, legacySummaryCiphertext: null };
    const parsed = parseAutomationRunResultStoredEnvelopeV1(raw);
    if (parsed === null) throw new AutomationStoredContentReadError("contentInvalid");
    const outer = validateAutomationReplyHandoffStoredEnvelopeOuterForModeV1({ content: "result", mode, envelope: parsed });
    if (outer.kind === "legacyUnsupported") {
        return { resultEnvelope: null, legacySummaryCiphertext: parsed.t === "legacySummaryCiphertext" ? parsed.c : null };
    }
    if (outer.kind !== "available") throw new AutomationStoredContentReadError(outer.kind === "modeMismatch" ? "modeMismatch" : "contentInvalid");
    return { resultEnvelope: raw, legacySummaryCiphertext: null };
}

export function storedFailureDetail(raw: string | null, mode: "plain" | "e2ee"): string | null {
    if (raw === null) return null;
    const envelope = parseAutomationRunFailureDetailStoredEnvelopeV1(raw);
    if (envelope === null) return null;
    const outer = validateAutomationRunFailureDetailStoredEnvelopeOuterForModeV1({ mode, envelope });
    if (outer.kind !== "available") throw new AutomationStoredContentReadError(outer.kind === "modeMismatch" ? "modeMismatch" : "contentInvalid");
    return raw;
}

/**
 * Whether a present user can do anything about a blocked Conversation reply
 * handoff. It asks the one dispatchability owner the claim path uses, so the
 * product never offers a recovery the server is guaranteed to refuse. Only a
 * `blocked` handoff answers this question; every other state is either still
 * moving or already settled.
 */
function isAutomationReplyHandoffRecoverable(
    item: AutomationRunApiDetailInput,
    mode: "plain" | "e2ee",
): boolean | null {
    if (item.replyHandoffState !== "blocked") return null;
    return classifyAutomationReplyHandoffDispatchability({
        facts: item,
        mode,
    }) === "dispatchable";
}

export function toAutomationRunV3DetailApiDto(
    item: AutomationRunApiDetailInput,
    mode: "plain" | "e2ee",
) {
    const listItem = toAutomationRunV3ListApiDto(item);
    const brokerRentalEndsAt = readAutomationRunPresetPlacement({ admittedPresetPlacement: item.admittedPresetPlacement })?.brokerRentalEndsAt;
    const common = {
        ...listItem,
        ...(brokerRentalEndsAt === undefined ? {} : { brokerRentalEndsAt }),
        replyHandoffRecoverable: isAutomationReplyHandoffRecoverable(item, mode),
        executionNativeRunId: item.executionNativeRunId,
        executionNativeCallId: item.executionNativeCallId,
        executionNativeSidechainId: item.executionNativeSidechainId,
        events: projectRunEvents(item.events),
        ...(item.retainedReadinessHold ? { retainedReadinessHold: item.retainedReadinessHold } : {}),
        ...(item.cloudJobKind === 'data_view_run' ? { hostedDataViewRun: true as const } : {}),
        ...(item.hostedDataViewArtifactId === undefined ? {} : { hostedDataViewArtifactId: item.hostedDataViewArtifactId }),
    };
    const cause = listItem.cause;
    const pluginCause = cause?.kind === 'trigger' && cause.triggerKind === 'pluginEvent' ? cause : null;
    const evidenceMode = pluginCause && (isHomeMonitorTransitionEventV1(pluginCause.evidence.eventRef)
        || isHomeViewCheckReachedEventV1(pluginCause.evidence.eventRef)) ? 'plain' : mode;
    if (item.workflowCustodyState != null) {
        // Workflow custody keeps the execution recipe separate. The exact Run
        // detail can still carry an Account-mode retained Event or Conversation
        // start (a PR comment's pull request lives only there) without opening it.
        const retainsEvidence = pluginCause ? evidenceMode === mode : cause?.kind === 'conversation';
        const triggerEvidenceEnvelope = retainsEvidence ? item.triggerEvidenceEnvelope : null;
        assertAutomationStoredContentEnvelopeOuterForMode({ raw: triggerEvidenceEnvelope, mode });
        if (item.resultEnvelope !== null) {
            try {
                assertWorkflowStoredEnvelopeOuterForMode({ raw: item.resultEnvelope, mode,
                    binding: { v: 1, purpose: "final_result", accountId: item.accountId, runId: item.id } });
            } catch (error) {
                if (!(error instanceof WorkflowStoredContentError)) throw error;
                throw new AutomationStoredContentReadError(error.code === "content_unavailable" ? "modeMismatch" : "contentInvalid");
            }
        }
        return AutomationV3RunDetailSchema.parse({
            ...common, ...(item.workflowAcceptedSnapshotEnvelope != null
                ? { workflowRun: { recipeKind: "workflow-v2" as const, workflowRunId: item.id } } : {}),
            triggerEvidenceEnvelope, executionInputEnvelope: null,
            resultEnvelope: item.resultEnvelope, legacySummaryCiphertext: null,
            errorDetailEnvelope: storedFailureDetail(item.errorMessage, mode),
        });
    }
    assertAutomationStoredContentEnvelopeOuterForMode({ raw: item.triggerEvidenceEnvelope, mode: evidenceMode });
    assertAutomationExecutionInputEnvelopeOuterForMode({
        raw: item.executionInputEnvelope, mode,
        retainedV2OriginKind: retainedV2OriginKindForRun(item),
    });
    return AutomationV3RunDetailSchema.parse({
        ...common, triggerEvidenceEnvelope: item.triggerEvidenceEnvelope,
        executionInputEnvelope: item.executionInputEnvelope,
        ...storedResultDetail(item.resultEnvelope, mode),
        errorDetailEnvelope: storedFailureDetail(item.errorMessage, mode),
    });
}
