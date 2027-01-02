import {
    HOME_VIEW_CHECK_REACHED_EVENT_REF_V1,
    isHomeViewCheckReachedEventV1, type HomeViewCheckLocatorV1,
    type StartHomeViewCheckResponseInputV1, type StartHomeViewCheckResponseResultV1,
    HomeViewCheckReachedEvidenceV1Schema, type HomeViewCheckInvestigationV1,
} from '@happier-dev/protocol/dataViews/homeViewCheckV1';
import { homeViewCheckSubjectKey, homeViewCheckSubjectKind, readStoredHomeViewCheckTrigger } from './homeViewCheckTrigger';
import type { BrokerEventWorkflowTriggerV1, BrokerRentalEventProofV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { DATABASE_FINDING_EVENT_REF, DATABASE_FINDING_SOURCE_CONTRACT_VERSION,
    databaseFindingEventOccurrenceId, databaseFindingEventSourceInstanceId, type CapturedDatabaseFindingV1 } from '@happier-dev/database-protocol';
import {
    readServiceDatabaseFindingEvidenceV1, serializeServiceDatabaseFindingEvidenceV1,
    type ServiceDatabaseFindingSealedReportV1,
} from '@happier-dev/protocol/automations/serviceDatabaseFindingEvidenceV1';
import type { DatabaseWorktreeTargetV1 } from '@happier-dev/protocol/databases/databaseTargetIdentityV1';
import type { BrokerWebhookFilterRejectedTriggerV1, BrokerWebhookTriggerOccurrenceV1 } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import { buildSep3415EventDedupeKeyV1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { AutomationEventAdmitHttpRequestV1Schema, AutomationEventTriggerDefinitionStoredPayloadV1Schema, evaluateAutomationEventFilterResultV1, isAutomationEventObservationFreshV1, isSameAutomationEventDeclarationReleaseV1, readAutomationEventFilterPolicyV1, type AutomationEventAdmitHostEvidenceV1, type AutomationEventAdmitPlainHostEvidenceV1, type AutomationEventTriggerDefinitionStoredPayloadV1 } from '@happier-dev/protocol/automations/event';
import { AutomationEventAdmitHttpResultV1Schema, type AutomationEventAdmitContinuationV1, type AutomationEventAdmitHttpInputV1, type AutomationEventAdmitItemResultV1, type AutomationEventAdmitHttpResultV1 } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { AutomationStoredContentEnvelopeV1Schema } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { readHomeViewCheckRunEvidenceV1, type AutomationRunPluginEventTriggerEvidenceV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { resolveArtifactAccessBatchInTx } from '@/app/artifacts/artifactAccessService';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { projectPluginAutomationSubjectsV1 } from '@happier-dev/protocol/automations/automationPluginSubjectV1';
import { automationSubjectMatchesV1, projectAdmittedEventWorkflowSubjectV1, projectAutomationDatabaseFindingSubjectV1, type WorkflowRunTriageSubjectIndexV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { readAdmittedAutomationMissedIssueEvidenceV1 } from '@happier-dev/protocol/automations/automationTriggerDispositionV1';
import type { AutomationTriggerReferenceV1 } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AutomationTriggerIdSchema, type AutomationTriggerId } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { AutomationOverlapPolicyV1 } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { DEPLOYMENT_RECEIPT_EVENT_REFS_V1, DeploymentReceiptChangedEventV1Schema, isDeploymentReceiptEventSourceV1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { AutomationOccurrenceEvidenceEqualityTagV1Schema, buildAutomationPluginEventOccurrenceEvidenceV1, buildHomeViewCheckReachedOccurrenceV1, deriveAutomationOccurrenceKeyV1, isAutomationEventOccurredAtEvidenceV1, type AutomationOccurrenceKeyV1, type AutomationPluginEventOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { isAutomationTriggerEvidenceCiphertextV1 } from '@happier-dev/protocol/automations/automationEventTriggerEvidence';
import { isValidPluginJsonSchemaValue } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { openAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationSourceSelectorIdV1Schema, type AutomationSourceSelectorIdV1 } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/publicTypes';
import { HOME_MONITOR_EVENT_REFS_V1, isHomeMonitorTransitionEventV1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { buildHomeMonitorIncidentPayloadV1, type HomeMonitorDefinitionV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import type { Prisma } from "@prisma/client";

import { resolveEffectiveMachineRoleInTx } from '@/app/machines/machineAccess';
import { acquireAccountEncryptionTransitionFenceInTx, type ReadyAccountEncryptionTransitionFence } from "@/app/encryption/accountEncryptionTransition";
import { acquireWorkflowPublicationLocksInTx } from "@/app/workflows/acquireWorkflowPublicationLocksInTx";
import { queuedScopedWorkflowRunsPublicationWhere } from '@/app/workflows/workflowPublicationAudience';
import { resolveWorkflowOverlapAdmissionV1, type WorkflowOverlapAdmissionResultV1 } from "@/app/workflows/workflowPreflightAndDedupe";
import { type DeclarationIntentIdentity } from "@/app/plugins/availability/declarationReadRows";
import {
    validateCurrentPluginWebhookInvocationReferenceTxV1,
    type PluginWebhookInvocationReferenceValidationResultV1,
} from "@/app/plugins/webhooks/claimStore";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { inTx, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

import { readActiveAutomationRunsByTriggerId } from "./automationActiveRuns";
import { fetchAutomationAccountCurrentnessWitnessTx, matchesAutomationAccountContentIdentityAtFence } from "./automationAccountCurrentness";
import {
    assertCurrentAutomationEventCallerMaterializationTx,
    readCurrentAutomationEventDurablePushEndpointTargetTxV1,
    readCurrentAutomationEventDurablePushWebhookContributionV1,
    resolveCurrentAutomationEventContributionTx,
    acceptsAutomationEventDurablePushWebhookContributionV1,
    AutomationEventCurrentnessError,
    type AutomationEventCallerMaterializationV1,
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
    toPreloadedAdmissionTrigger,
    matchesAutomationRunOccurrenceEvidenceEquality,
    type AutomationRunAdmissionIneligibleReason,
    type AutomationRunAdmissionRequest,
    type AutomationRunAdmissionResult,
    AutomationRunAdmissionFeatureDisabledError,
} from "./automationRunAdmissionService";
import {
    appendAutomationTriggerDispositionsInTx, filteredEventOccurrenceId, readEventOccurrenceDispositionsTx, eventOccurrenceDispositionId,
    type AutomationTriggerDispositionWrite, type EventOccurrence,
} from './automationTriggerDispositionStore';
import { isHomeMonitorTrigger } from '@/app/workers/homeMonitorStorage';
import { ManagedRefusalCodeV1Schema } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import type { MachineDaemonPresenceSocketServer } from '@/app/machines/machineDaemonPresence';
import { db } from '@/storage/db';
import { resolveAutomationPresetPoolSelections, type AutomationPresetPoolSelection } from './automationPresetPoolSelection';

/** The installed verifier already selected, authenticated and filtered these exact occurrences. */
export async function admitBrokerRentalWebhookEvents(params: Readonly<{
    accountId: string; endpointId: string; events: readonly BrokerRentalEventProofV1[]; now: Date;
    ordinaryOccurrenceId: string;
    triggerOccurrences: readonly BrokerWebhookTriggerOccurrenceV1[];
    onAcceptedTx?: (tx: Tx) => Promise<void>;
    rejection?: Readonly<{
        triggers: readonly BrokerWebhookFilterRejectedTriggerV1[];
        ordinaryTriggers: readonly BrokerEventWorkflowTriggerV1[];
        occurrenceId: string;
        occurredAt: number;
    }>;
}>) {
    const { accountId, endpointId, events, now, ordinaryOccurrenceId, rejection } = params;
    const occurrenceKeys = new Map(params.triggerOccurrences.map(({ triggerId, occurrenceKey }) => [triggerId, occurrenceKey]));
    const references = [...events.map(proof => proof.occurrence.trigger), ...(rejection?.triggers ?? [])];
    return await rejoinAutomationOccurrenceInsertRace(() => inTx(async tx => {
        await acquireWorkflowPublicationLocksInTx(tx, {
            accountId, automationIds: references.map(trigger => trigger.automationId),
        }, { intent: 'exclusive' });
        const accountFence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, 'exclusive');
        if (accountFence.status !== 'ready') return 'unavailable';
        const triggers = await tx.automationTrigger.findMany({
            where: { id: { in: references.map(trigger => trigger.triggerId) }, webhookEndpointId: endpointId,
                kind: 'pluginEvent', observationTransport: 'durablePush', enabled: true, deletedAt: null,
                automation: { accountId, enabled: true, deletedAt: null } },
            select: currentEventAdmissionTriggerSelect,
        });
        const byId = new Map(triggers.map(trigger => [trigger.id, trigger]));
        function currentTrigger(reference: BrokerWebhookFilterRejectedTriggerV1) {
            const trigger = byId.get(reference.triggerId);
            if (!trigger?.eventPluginId || !trigger.eventLocalId || !trigger.sourceSelectorId
                || trigger.automationId !== reference.automationId || trigger.revision !== reference.triggerRevision) return;
            return { ...trigger, eventPluginId: trigger.eventPluginId, eventLocalId: trigger.eventLocalId,
                sourceSelectorId: trigger.sourceSelectorId };
        }
        function eventIdentity(trigger: NonNullable<ReturnType<typeof currentTrigger>>, occurrenceId: string, occurredAt: number) {
            const triggerId = AutomationTriggerIdSchema.parse(trigger.id);
            const { automationId } = trigger;
            const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({
                eventRef: { pluginId: trigger.eventPluginId, localId: trigger.eventLocalId },
                sourceSelectorId: trigger.sourceSelectorId, occurredAt, occurrenceId, payload: {},
            });
            const rentalKey = deriveAutomationOccurrenceKeyV1({ triggerId, evidence });
            // The Broker reads the source, so it names the key that the person's own computer records for this event.
            // Without that name, a kept decision stands under the rental key or, for a source Home can read, the ordinary one.
            return { triggerId, automationId, evidence, occurrenceKey: occurrenceKeys.get(triggerId) ?? rentalKey,
                earlier: [rentalKey, deriveAutomationOccurrenceKeyV1({
                    triggerId, evidence: { ...evidence, occurrenceId: ordinaryOccurrenceId },
                })].map(occurrenceKey => ({ triggerId, automationId, occurrenceKey })) };
        }
        const starts = events.flatMap(proof => {
            const { occurrence } = proof;
            const trigger = currentTrigger(occurrence.trigger);
            if (!trigger || occurrence.ownerAccountId !== accountId) return [];
            const identity = eventIdentity(trigger, occurrence.eventId, occurrence.occurredAt);
            const { triggerId, occurrenceKey, evidence } = identity;
            return [{ trigger, ...identity, admission: { automationId: trigger.automationId, now, brokerRentalEvent: proof,
                // Only the private Broker and the started computer open this evidence, so the occurrence key is its equality tag.
                triggerEvidenceEnvelope: { kind: 'brokerRentalEvent', envelope: { t: 'encrypted', c: createCanonicalJsonSigningInput(occurrence.sealedEvidence) } },
                occurrenceEvidenceEqualityTag: AutomationOccurrenceEvidenceEqualityTagV1Schema.parse(occurrenceKey),
                cause: { kind: 'trigger', triggerId, triggerRevision: trigger.revision, triggerKind: 'pluginEvent',
                    occurrenceKey, occurredAt: occurrence.occurredAt,
                    evidence: { eventRef: evidence.eventRef, sourceSelectorId: evidence.sourceSelectorId } },
            } satisfies AutomationRunAdmissionRequest }];
        });
        const acceptedHere = new Set([
            ...starts.map(({ trigger }) => trigger.id),
            ...(rejection?.ordinaryTriggers ?? []).flatMap(reference => currentTrigger(reference)?.id ?? []),
        ]);
        const rejections = rejection ? rejection.triggers.flatMap(reference => {
            const trigger = currentTrigger(reference);
            if (!trigger || acceptedHere.has(trigger.id)) return [];
            return [{ trigger, ...eventIdentity(trigger, rejection.occurrenceId, rejection.occurredAt),
                filterRuleIndex: reference.filterRuleIndex }];
        }) : [];
        // Replays consume the kept decision before checking currently active Runs.
        const existingRuns = indexExistingOccurrenceRows(await findAutomationOccurrencesTx({
            tx, accountId, occurrences: [...starts, ...rejections].flatMap(item => [item, ...item.earlier]),
            select: existingEventOccurrenceSelect,
        }));
        const hasRun = ({ automationId, occurrenceKey }: { automationId: string; occurrenceKey: string }) =>
            existingRuns.has(occurrenceLookupKey(automationId, occurrenceKey));
        const pendingStarts = starts.filter(item => ![item, ...item.earlier].some(hasRun));
        const pendingRejections = rejections.filter(item => ![item, ...item.earlier].some(hasRun));
        const dispositions = await readEventOccurrenceDispositionsTx(tx,
            [...pendingStarts, ...pendingRejections].flatMap(item => [item, ...item.earlier]));
        const hasDisposition = (item: EventOccurrence & { earlier: readonly EventOccurrence[] }) =>
            [item, ...item.earlier].some(occurrence => dispositions.has(eventOccurrenceDispositionId(occurrence)));

        const entries: AutomationTriggerDispositionWrite[] = [];
        for (const item of pendingRejections) {
            if (hasDisposition(item)) continue;
            collectTriggerDisposition(entries, item.trigger, skipped('filtered'), {
                id: filteredEventOccurrenceId(item), filterRuleIndex: item.filterRuleIndex,
            });
        }
        const candidates = pendingStarts.filter(item => !hasDisposition(item));
        const activeRunsByTriggerId = await readActiveAutomationRunsByTriggerId(tx, [...new Set(
            candidates.filter(item => item.admission.brokerRentalEvent.occurrence.overlapPolicy !== 'allow_concurrent')
                .map(item => item.triggerId),
        )]);
        const admissible = candidates.flatMap(item => {
            const overlap = resolveWorkflowOverlapAdmissionV1({
                triggerKind: 'pluginEvent',
                scopeSessionId: item.trigger.automation.scopeSessionId,
                overlapPolicy: item.admission.brokerRentalEvent.occurrence.overlapPolicy,
                subjectKey: null,
                activeRuns: activeRunsByTriggerId.get(item.triggerId) ?? [],
            });
            if (overlap.action === 'skip') {
                collectTriggerDisposition(entries, item.trigger, skipped(overlap.skippedReason), { id: eventOccurrenceDispositionId(item) });
                return [];
            }
            return [{ ...item, admission: { ...item.admission, queuedRunDisposition: overlap.queuedRunDisposition } }];
        });
        const admitted = admissible.length ? await admitAutomationRunsTx({ tx, accountId, accountFence,
            preloadedTriggers: new Map(admissible.map(({ trigger }) => [trigger.id, toPreloadedAdmissionTrigger(trigger)])),
            admissions: admissible.map(start => start.admission),
        }) : [];
        for (const [index, result] of admitted.entries()) {
            if (result) collectTriggerRunDisposition(entries, admissible[index]!.trigger, result,
                { key: admissible[index]!.occurrenceKey });
        }
        await appendAutomationTriggerDispositionsInTx(tx, { accountId, observedAt: now, entries });
        if (admitted.some(result => result?.kind === 'ineligible' && result.reason === 'concurrentRunLimitReached')) return 'quotaExceeded';
        if (admitted.some(result => !result || result.kind === 'ineligible')) return 'unavailable';
        // Live references include replays of previously settled occurrences. Stale references settle nothing here.
        if (starts.length > 0 || rejections.length > 0) await params.onAcceptedTx?.(tx);
        return 'accepted';
    }, { transactionClass: 'automation-event-admit-webhook-ingress' }));
}

function encodePlainMissedIssueEvidence(params: Parameters<typeof readAdmittedAutomationMissedIssueEvidenceV1>[0]): string | undefined {
    const evidence = readAdmittedAutomationMissedIssueEvidenceV1(params);
    return evidence === undefined ? undefined : createCanonicalJsonSigningInput({ t: "plain", v: evidence });
}

function encodeExecutionTriggerEvidence(evidence: AutomationRunPluginEventTriggerEvidenceV1): string {
    return createCanonicalJsonSigningInput(AutomationStoredContentEnvelopeV1Schema.parse({ t: "plain", v: evidence }));
}

/** Home's settled deployment receipt is the source for Cloud SEO occurrences. */
export function readCloudSeoDeployTriggersInTx(tx: Tx, accountId: string, environmentId: string) {
    const eventRef = DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded;
    return tx.automationTrigger.findMany({
        where: { enabled: true, deletedAt: null, kind: 'pluginEvent',
            eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId, sourceContractVersion: 1,
            automation: { accountId, deploymentEnvironmentId: environmentId, cloudJobKind: 'seo_crawl', enabled: true, deletedAt: null } },
        select: { id: true, automationId: true, revision: true, sourceSelectorId: true, kind: true,
            eventPluginId: true, eventLocalId: true, automation: { select: { scopeSessionId: true } } },
    });
}

export async function admitCloudSeoDeployInTx(params: {
    tx: Tx; requesterAccountId: string; environmentId: string; deploymentId: string;
    targetLinkId: string; operation: string; receiptRevision: number; observedAt: number; now: Date;
    triggers: Awaited<ReturnType<typeof readCloudSeoDeployTriggersInTx>>;
}) {
    const { tx, requesterAccountId: accountId, now, environmentId, deploymentId, targetLinkId, operation, receiptRevision,
        observedAt, triggers } = params;
    if (triggers.length === 0) return;
    const eventRef = DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded;
    const payload = DeploymentReceiptChangedEventV1Schema.parse({
        environmentId, deploymentId, targetLinkId, receiptRevision, observedAt, state: 'succeeded', operation,
    });
    const admissions = triggers.map(trigger => {
        const triggerId = AutomationTriggerIdSchema.parse(trigger.id);
        const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({
            eventRef, sourceSelectorId: trigger.sourceSelectorId ?? '',
            occurrenceId: deploymentId, occurredAt: observedAt, payload,
        });
        return { automationId: trigger.automationId, now, homeDeploymentEnvironmentId: environmentId,
            triggerEvidenceEnvelope: encodePlainAutomationOccurrenceEvidence(evidence),
            cause: { kind: 'trigger' as const, triggerId, triggerRevision: trigger.revision, triggerKind: 'pluginEvent' as const,
                occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }), occurredAt: observedAt,
                evidence: { eventRef, sourceSelectorId: evidence.sourceSelectorId } } };
    });
    const results = await admitAutomationRunsTx({ tx, accountId, admissions });
    const entries: AutomationTriggerDispositionWrite[] = [];
    for (const [index, result] of results.entries()) {
        if (result) collectTriggerRunDisposition(entries, triggers[index]!, result, { key: admissions[index]!.cause.occurrenceKey });
    }
    await appendAutomationTriggerDispositionsInTx(tx, { accountId, observedAt: now, entries });
}

export function readHomeViewCheckTriggerCandidatesInTx(tx: Tx, accountId: string,
    source: Pick<HomeViewCheckLocatorV1, 'automationId' | 'triggerId'>) {
    const eventRef = HOME_VIEW_CHECK_REACHED_EVENT_REF_V1;
    return tx.automationTrigger.findMany({
        where: {
            enabled: true, deletedAt: null, kind: 'pluginEvent',
            eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId, sourceContractVersion: 1,
            subjectKind: homeViewCheckSubjectKind, subjectKey: homeViewCheckSubjectKey(source),
            automation: { accountId, workflowDefinitionId: { not: null }, cloudJobKind: null, enabled: true, deletedAt: null },
        },
        select: {
            id: true, automationId: true, revision: true, enabled: true, kind: true, scheduleKind: true,
            eventPluginId: true, eventLocalId: true, sourceSelectorId: true, definitionEnvelope: true,
            automation: { select: { scopeSessionId: true } },
        },
    });
}

export async function admitHomeViewCheckCrossingInTx(params: {
    tx: Tx; accountId: string; accountFence: ReadyAccountEncryptionTransitionFence;
    source: HomeViewCheckLocatorV1; now: Date;
    investigation: HomeViewCheckInvestigationV1;
    response?: AutomationTriggerReferenceV1 & Pick<StartHomeViewCheckResponseInputV1, 'occurrenceKey'>
        & Readonly<{ crossingSource: HomeViewCheckLocatorV1 }>;
}) {
    const { tx, accountId, accountFence, source, now, investigation, response } = params;
    const { at } = investigation;
    const mode = accountFence.account.currentness.encryptionMode;
    if (investigation.evidence.t !== (mode === 'plain' ? 'plain' : 'encrypted')) return;
    const eventRef = HOME_VIEW_CHECK_REACHED_EVENT_REF_V1;
    const candidates = await readHomeViewCheckTriggerCandidatesInTx(tx, accountId, source);
    if (!candidates.length) return;
    const triggers = candidates.filter(trigger => {
        if (response && (trigger.id !== response.triggerId || trigger.automationId !== response.automationId)) return false;
        const stored = readStoredHomeViewCheckTrigger(trigger.definitionEnvelope);
        return stored?.homeViewCheck.automationId === source.automationId && stored.homeViewCheck.triggerId === source.triggerId
            && stored.homeViewCheck.viewId === source.viewId && stored.homeViewCheck.viewRevision === source.viewRevision;
    });
    const starts = triggers.map(trigger => {
        const triggerId = AutomationTriggerIdSchema.parse(trigger.id);
        const { evidence, occurrenceKey } = buildHomeViewCheckReachedOccurrenceV1({
            source: response?.crossingSource ?? source, at, triggerId, sourceSelectorId: trigger.sourceSelectorId ?? '',
        });
        const retained = encodeExecutionTriggerEvidence({
            ...evidence, homeViewCheck: investigation, sourceInstanceId: source.triggerId, sourceContractVersion: 1,
            observationReceivedAt: now.getTime(), filter: { version: null, result: 'matched' },
        });
        return { trigger, occurrenceKey, admission: {
            automationId: trigger.automationId, now,
            queuedRunDisposition: resolveWorkflowOverlapAdmissionV1({
                triggerKind: 'pluginEvent', distinctOccurrence: true, activeRuns: [],
            }).queuedRunDisposition,
            triggerEvidenceEnvelope: retained,
            cause: { kind: 'trigger' as const, triggerId, triggerRevision: trigger.revision,
                triggerKind: 'pluginEvent' as const, occurrenceKey, occurredAt: at,
                evidence: { eventRef, sourceSelectorId: evidence.sourceSelectorId } },
        } };
    }).filter(start => !response || start.occurrenceKey === response.occurrenceKey);
    if (!starts.length) return;
    const results = await admitAutomationRunsTx({ tx, accountId, accountFence,
        admissions: starts.map(start => start.admission),
        preloadedTriggers: new Map(triggers.map(trigger => [trigger.id, toPreloadedAdmissionTrigger(trigger)])),
    });
    const entries: AutomationTriggerDispositionWrite[] = [];
    for (const [index, result] of results.entries()) {
        const { trigger, occurrenceKey, admission } = starts[index]!;
        if (result) collectTriggerRunDisposition(entries, trigger, result, {
            key: occurrenceKey,
            homeViewCheckEvidence: admission.triggerEvidenceEnvelope,
        });
    }
    await appendAutomationTriggerDispositionsInTx(tx, { accountId, observedAt: now, entries });
    return results[0];
}

/** Reopen the Run, or admit the exact crossing Home could not place on a Computer. */
export async function startHomeViewCheckResponse(params: Readonly<{
    accountId: string; authentication: SessionAccessAuthentication;
    trigger: AutomationTriggerReferenceV1; input: StartHomeViewCheckResponseInputV1;
}>): Promise<StartHomeViewCheckResponseResultV1 | null> {
    const { accountId, authentication, trigger: { automationId, triggerId }, input: { at, occurrenceKey } } = params;
    return rejoinAutomationOccurrenceInsertRace(() => inTx(async tx => {
        await acquireWorkflowPublicationLocksInTx(tx, { accountId, automationIds: [automationId] }, { intent: 'exclusive' });
        const eventRef = HOME_VIEW_CHECK_REACHED_EVENT_REF_V1;
        const trigger = await tx.automationTrigger.findFirst({
            where: { id: triggerId, automationId, kind: 'pluginEvent',
                eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId, automation: { accountId } },
            select: { definitionEnvelope: true },
        });
        if (!trigger) return null;
        const run = await tx.automationRun.findFirst({
            where: { accountId, automationId, triggerId, occurrenceKey, causeOccurredAt: new Date(at) }, select: { id: true },
        });
        if (run) return { kind: 'run', runId: run.id };
        const refused = await tx.automationTriggerDisposition.findFirst({
            where: { id: eventOccurrenceDispositionId({ triggerId, occurrenceKey }, 'noEnabledAssignment'),
                automationId, triggerId, runId: null, reasonCode: 'noEnabledAssignment' },
            select: { missedIssueEvidenceEnvelope: true },
        });
        if (!refused) return null;
        const source = readStoredHomeViewCheckTrigger(trigger.definitionEnvelope)?.homeViewCheck;
        if (!source || !refused.missedIssueEvidenceEnvelope) return null;
        let raw: unknown;
        try { raw = JSON.parse(refused.missedIssueEvidenceEnvelope); } catch { return null; }
        const envelope = AutomationStoredContentEnvelopeV1Schema.safeParse(raw);
        const retained = envelope.success ? readHomeViewCheckRunEvidenceV1(envelope.data) : null;
        const crossing = HomeViewCheckReachedEvidenceV1Schema.safeParse(retained?.payload);
        const investigation = retained?.homeViewCheck;
        if (!crossing.success || !investigation) return null;
        const crossingSource = crossing.data;
        if (investigation.at !== at || crossingSource.at !== at) return null;
        if (crossingSource.automationId !== source.automationId || crossingSource.triggerId !== source.triggerId) {
            return { kind: 'unavailable' };
        }
        const accountFence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, 'exclusive');
        if (accountFence.status !== 'ready') return { kind: 'unavailable' };
        const check = await tx.automationTrigger.findFirst({
            where: { id: source.triggerId, automationId: source.automationId, kind: 'schedule', deletedAt: null,
                automation: { accountId, deletedAt: null, cloudJobKind: 'data_view_run' } },
            select: { id: true },
        });
        if (!check) return { kind: 'unavailable' };
        const viewAccess = await resolveArtifactAccessBatchInTx(tx, {
            actorAccountId: accountId, authentication, artifactIds: [crossingSource.viewId, source.viewId],
        });
        if (!viewAccess.has(crossingSource.viewId) || !viewAccess.has(source.viewId)) return { kind: 'unavailable' };
        const result = await admitHomeViewCheckCrossingInTx({
            tx, accountId, accountFence, source, now: new Date(), investigation,
            response: { automationId, triggerId, occurrenceKey, crossingSource },
        });
        if (!result) return { kind: 'unavailable' };
        return result.kind === 'ineligible' ? { kind: 'blocked', reason: result.reason } : { kind: 'run', runId: result.run.id };
    }, { transactionClass: 'automation-event-admit' }));
}

/** Enter the same durable Event admission owner with Home-authored status metadata. Only a failure starts a Run.
 * The worker calls this after its conditional write on the due trigger has won. */
export async function admitHomeMonitorFailureInTx(params: {
    tx: Tx; accountId: string; accountFence: ReadyAccountEncryptionTransitionFence; trigger: {
        id: string; automationId: string; kind: string; eventPluginId: string | null;
        eventLocalId: string | null; revision: number; sourceSelectorId: string | null;
    }; scopeSessionId: string | null; definition: HomeMonitorDefinitionV1; due: Date; now: Date;
    presetPoolSelections?: ReadonlyMap<string, AutomationPresetPoolSelection>;
}) {
    const { tx, accountId, trigger, definition, due, now } = params;
    if (!isHomeMonitorTrigger(trigger)) throw new Error('Home monitor failure requires a Home trigger');
    const eventRef = definition.kind === 'daemon_offline'
        ? HOME_MONITOR_EVENT_REFS_V1.daemonOffline : HOME_MONITOR_EVENT_REFS_V1.failed;
    const triggerId = AutomationTriggerIdSchema.parse(trigger.id);
    const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({
        eventRef, sourceSelectorId: trigger.sourceSelectorId ?? '',
        occurrenceId: `${trigger.revision}:${due.getTime()}`,
        occurredAt: due.getTime(), payload: buildHomeMonitorIncidentPayloadV1(definition, 'failed'),
    });
    const occurrenceKey = deriveAutomationOccurrenceKeyV1({ triggerId, evidence });
    const [result] = await admitAutomationRunsTx({
        tx, accountId, accountFence: params.accountFence, presetPoolSelections: params.presetPoolSelections, admissions: [{ automationId: trigger.automationId, now,
            queuedRunDisposition: resolveWorkflowOverlapAdmissionV1({
                triggerKind: 'pluginEvent', scopeSessionId: params.scopeSessionId, activeRuns: [],
            }).queuedRunDisposition,
            triggerEvidenceEnvelope: encodePlainAutomationOccurrenceEvidence(evidence),
            executionTriggerEvidenceEnvelope: encodeExecutionTriggerEvidence({
                ...evidence, sourceInstanceId: trigger.id, sourceContractVersion: 1,
                observationReceivedAt: now.getTime(), filter: { version: null, result: 'matched' },
            }),
            cause: { kind: 'trigger', triggerId, triggerRevision: trigger.revision, triggerKind: 'pluginEvent',
                occurrenceKey, occurredAt: evidence.occurredAt,
                evidence: { eventRef, sourceSelectorId: evidence.sourceSelectorId },
            },
        }],
    });
    if (result) {
        const entries: AutomationTriggerDispositionWrite[] = [];
        collectTriggerRunDisposition(entries, trigger, result, { key: occurrenceKey });
        await appendAutomationTriggerDispositionsInTx(tx, { accountId, observedAt: now, entries });
    }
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
    scopeSessionId: string | null;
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
    sourceInstanceId: string;
    overlapPolicy?: AutomationOverlapPolicyV1;
}>;

type EventOverlapDecision = Pick<WorkflowOverlapAdmissionResultV1, "queuedRunDisposition">
    & Readonly<{ terminalSkippedReason?: "overlap_coalesced" }>;

function readEventOverlapDecision(overlap: WorkflowOverlapAdmissionResultV1): EventOverlapDecision {
    return {
        queuedRunDisposition: overlap.queuedRunDisposition,
        ...(overlap.action === "skip" ? { terminalSkippedReason: overlap.skippedReason } : {}),
    };
}

type EncryptedCandidate = Readonly<{
    group: DefinitionGroup<EncryptedDefinition>;
    automationId: string;
    scopeSessionId: string | null;
    triggerId: AutomationTriggerId;
    triggerRevision: number;
    occurrenceKey: AutomationOccurrenceKeyV1;
    sourceSelectorId: AutomationSourceSelectorIdV1;
    occurredAt: Date;
    workflowSubject?: WorkflowRunTriageSubjectIndexV1;
    overlapPolicy?: AutomationOverlapPolicyV1;
    occurrenceEvidenceEqualityTag: string;
    predecessorOccurrenceEvidenceEqualityTag?: string;
    triggerEvidenceEnvelope: NonNullable<AutomationRunAdmissionRequest["triggerEvidenceEnvelope"]>;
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
    automation: { select: {
        id: true, enabled: true, deletedAt: true, scopeSessionId: true, workflowDefinitionId: true,
        deploymentEnvironmentId: true, deploymentPreviewRole: true,
    } },
} satisfies Prisma.AutomationTriggerSelect;

type CurrentEventAdmissionTrigger = Prisma.AutomationTriggerGetPayload<{
    select: typeof currentEventAdmissionTriggerSelect;
}>;

function isIssueTransitionEvent(event: CurrentAutomationEventContributionV1): boolean {
    // The shared issue observer publishes one occurrence per transition. Exact
    // redeliveries already rejoin before overlap, even when the payload is private.
    return event.id === "issue-transition"
        && event.automation.source.supportedObservationTransports.includes("checkpointedPull");
}

function resolveEventOverlapPolicy(
    automation: CurrentEventAdmissionTrigger["automation"],
    authoredPolicy: AutomationOverlapPolicyV1 | undefined,
): AutomationOverlapPolicyV1 | undefined {
    // The preview Workflow must receive distinct lifecycle events while a Deploy
    // is active. Deployment decides which head to keep and when to apply Close.
    return automation.deploymentPreviewRole === "preview_admission" && automation.deploymentEnvironmentId !== null
        ? "allow_concurrent"
        : authoredPolicy;
}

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

function indexExistingOccurrenceRows(rows: readonly Prisma.AutomationRunGetPayload<{
    select: typeof existingEventOccurrenceSelect;
}>[]): ReadonlyMap<string, ExistingOccurrenceRow> {
    return new Map(rows.map((row) => {
        if (row.automationId === null || row.causeKind === null) {
            throw new Error("Stored Automation occurrence has invalid origin correspondence");
        }
        const occurrence = { ...row, automationId: row.automationId, causeKind: row.causeKind };
        return [occurrenceLookupKey(occurrence.automationId, occurrence.occurrenceKey!), occurrence] as const;
    }));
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
    if (run.errorCode === "bot_paused" || run.errorCode === "overlap_coalesced") {
        return { kind: "skipped", reason: run.errorCode, checkpointSafe: true, runId: run.id,
            ...(kind === "rejoined" ? { rejoined: true } : {}) };
    }
    return { kind, runId: run.id, checkpointSafe: true };
}

function refresh(reason: "definitionStale" | "observationTargetChanged"):
    AutomationEventAdmitItemResultV1 {
    return { kind: "refreshDefinition", reason, checkpointSafe: false };
}

/** The Account has no free Run place just now, or its limits can't be read. The same event may start its Run later. */
function awaitsFreeRunPlace(reason: AutomationRunAdmissionIneligibleReason): boolean {
    return reason === "concurrentRunLimitReached" || reason === "planConfigUnavailable";
}

function ineligibleAdmissionResult(
    reason: AutomationRunAdmissionIneligibleReason,
): AutomationEventAdmitItemResultV1 {
    if (reason === "concurrentRunLimitReached") return blocked("capacity");
    if (reason === "featureDisabled" || reason === "planConfigUnavailable") return blocked("temporarilyUnavailable");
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

function ineligibleHttpAdmissionResult(reason: AutomationRunAdmissionIneligibleReason): AutomationEventAdmitItemResultV1 {
    if (reason === "featureDisabled") throw new AutomationRunAdmissionFeatureDisabledError();
    return ineligibleAdmissionResult(reason);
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

function assignGroupResult(
    results: Array<AutomationEventAdmitItemResultV1 | undefined>,
    group: Readonly<{ indexes: readonly number[] }>,
    result: AutomationEventAdmitItemResultV1,
): void {
    for (const index of group.indexes) results[index] = result;
}

type EvaluatedTrigger = Readonly<{ id: string; automationId: string }>;

function collectFilteredEventDisposition(params: Readonly<{
    trigger: EvaluatedTrigger;
    occurrenceKey: AutomationOccurrenceKeyV1;
    group: Readonly<{ indexes: readonly number[] }>;
    evaluated: Map<number, EvaluatedTrigger>;
    entries: AutomationTriggerDispositionWrite[];
    subjectMismatch?: boolean;
    filterRuleIndex?: number;
}>): void {
    const { trigger, group } = params;
    const id = filteredEventOccurrenceId({ triggerId: trigger.id, occurrenceKey: params.occurrenceKey });
    params.evaluated.delete(group.indexes[0]!);
    params.entries.push({
        id, triggerId: trigger.id, automationId: trigger.automationId,
        disposition: params.subjectMismatch ? "no_matching_event" : "filter_rejected",
        reasonCode: "filtered", filterRuleIndex: params.filterRuleIndex,
    });
}

function collectTriggerDisposition(
    entries: AutomationTriggerDispositionWrite[],
    trigger: EvaluatedTrigger,
    result: AutomationEventAdmitItemResultV1,
    metadata?: Readonly<{ reasonCode?: string; filterRuleIndex?: number; id?: string; missedIssueEvidenceEnvelope?: string }>,
): void {
    const identity = { triggerId: trigger.id, automationId: trigger.automationId };
    switch (result.kind) {
        case "rejoined":
            return;
        case "admitted":
            entries.push({ ...identity, runId: result.runId });
            return;
        case "blocked":
        case "refreshDefinition":
            entries.push({ ...identity, disposition: "source_unavailable", reasonCode: metadata?.reasonCode ?? result.reason,
                ...(metadata?.id ? { id: metadata.id } : {}),
                ...(metadata?.missedIssueEvidenceEnvelope === undefined ? {} : {
                    missedIssueEvidenceEnvelope: metadata.missedIssueEvidenceEnvelope,
                }),
            });
            return;
        case "skipped":
            if (result.rejoined) return;
            entries.push({
                ...identity,
                ...(result.runId === undefined ? {} : { runId: result.runId }),
                disposition: result.reason === "filtered" ? "filter_rejected" : "no_matching_event",
                reasonCode: metadata?.reasonCode ?? result.reason,
                filterRuleIndex: metadata?.filterRuleIndex,
                ...(metadata?.id ? { id: metadata.id } : {}),
            });
            return;
        case "observed":
            entries.push({ ...identity, disposition: "no_matching_event", reasonCode: metadata?.reasonCode });
    }
}

function collectTriggerRunDisposition(
    entries: AutomationTriggerDispositionWrite[],
    trigger: EvaluatedTrigger,
    result: AutomationRunAdmissionResult,
    occurrence: Readonly<{
        key: string;
        missWithoutComputer?: boolean;
        readMissedIssueEvidenceEnvelope?: () => string | undefined;
        homeViewCheckEvidence?: string;
    }>,
): void {
    if (result.kind === "rejoined") return;
    if (result.kind === "ineligible") {
        const decision = ineligibleAdmissionResult(result.reason);
        const reasonCode = result.reason;
        const missed = occurrence.missWithoutComputer && reasonCode === "noEnabledAssignment";
        // A webhook's missed event settles that occurrence. Temporary refusals use
        // a cause-specific ID so they cannot mask a later webhook settlement.
        const id = decision.checkpointSafe ? undefined : eventOccurrenceDispositionId(
            { triggerId: trigger.id, occurrenceKey: occurrence.key },
            missed ? undefined : reasonCode,
        );
        collectTriggerDisposition(entries, trigger, decision, {
            reasonCode, id, missedIssueEvidenceEnvelope: reasonCode === "noEnabledAssignment" && occurrence.homeViewCheckEvidence
                ? occurrence.homeViewCheckEvidence : missed ? occurrence.readMissedIssueEvidenceEnvelope?.() : undefined,
        });
    } else {
        collectTriggerDisposition(entries, trigger, occurrenceResult(result.kind, result.run));
    }
}

function readMachineEventOccurrenceDispositionsTx(
    tx: Tx, occurrences: readonly EventOccurrence[], triggers: ReadonlyMap<string, CurrentEventAdmissionTrigger>,
): Promise<ReadonlyMap<string, string | null>> {
    return readEventOccurrenceDispositionsTx(tx, occurrences.filter(({ triggerId }) => triggers.has(triggerId)));
}

function isMissedDurablePushOccurrence(
    occurrence: EventOccurrence, dispositions: ReadonlyMap<string, string | null>,
    triggers: ReadonlyMap<string, CurrentEventAdmissionTrigger>,
): boolean {
    return triggers.get(occurrence.triggerId)?.observationTransport === "durablePush"
        && dispositions.get(eventOccurrenceDispositionId(occurrence)) === "noEnabledAssignment";
}

async function appendEvaluatedGroupDispositionsInTx(params: {
    tx: Tx;
    accountId: string;
    observedAt: Date;
    evaluated: ReadonlyMap<number, EvaluatedTrigger>;
    results: Array<AutomationEventAdmitItemResultV1 | undefined>;
    sourceMachineId: string;
    entries: AutomationTriggerDispositionWrite[];
}): Promise<void> {
    const { entries } = params;
    for (const [index, trigger] of params.evaluated) {
        collectTriggerDisposition(entries, trigger, params.results[index]!);
    }
    await appendAutomationTriggerDispositionsInTx(params.tx, {
        accountId: params.accountId, observedAt: params.observedAt, sourceMachineId: params.sourceMachineId, entries,
    });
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

function matchesStoredEventOccurrenceTime(
    retained: Date | null,
    observed: number,
    eventRef: Readonly<{ pluginId: string }>,
): boolean {
    return retained !== null && (!isAutomationEventOccurredAtEvidenceV1(eventRef) || retained.getTime() === observed);
}

/** A rented computer's Run keeps its occurrence key as the tag, because only the Broker and that computer open its evidence. */
function isBrokerRentalOccurrence({ occurrenceKey, occurrenceEvidenceEqualityTag }: ExistingOccurrenceRow): boolean {
    return occurrenceEvidenceEqualityTag !== null && occurrenceEvidenceEqualityTag === occurrenceKey;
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
        || !matchesStoredEventOccurrenceTime(params.row.causeOccurredAt, params.evidence.occurredAt, params.evidence.eventRef)
        || params.row.occurrenceKey !== params.occurrenceKey
        || params.row.causeSourceSelectorId !== params.sourceSelectorId
        || params.row.triggerEvidenceEnvelope === null
    ) return "mismatch";

    if (isBrokerRentalOccurrence(params.row)) return "match";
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
    serviceDatabaseFinding?: boolean;
}>): "match" | "mismatch" | "unavailable" {
    if (
        params.row.automationId !== params.automationId
        || params.row.triggerId !== params.triggerId
        || params.row.causeKind !== "trigger"
        || params.row.causeTriggerKind !== "pluginEvent"
        || params.row.causeEventPluginId !== params.eventRef.pluginId
        || params.row.causeEventLocalId !== params.eventRef.localId
        || !matchesStoredEventOccurrenceTime(params.row.causeOccurredAt, params.occurredAt, params.eventRef)
        || params.row.occurrenceKey !== params.occurrenceKey
        || params.row.causeSourceSelectorId !== params.sourceSelectorId
        || params.row.triggerEvidenceEnvelope === null
    ) return "mismatch";
    if (isBrokerRentalOccurrence(params.row)) return "match";
    if (!matchesAutomationRunOccurrenceEvidenceEquality(params.row.occurrenceEvidenceEqualityTag, params)) return "mismatch";
    const outer = validateAutomationStoredContentEnvelopeOuterForMode({
        raw: params.row.triggerEvidenceEnvelope,
        mode: "e2ee",
    });
    if (outer.kind !== "available" || outer.envelope.t !== "encrypted") return "unavailable";
    return (params.serviceDatabaseFinding
        ? readServiceDatabaseFindingEvidenceV1(outer.envelope.c) != null
        : isAutomationTriggerEvidenceCiphertextV1(outer.envelope.c)) ? "match" : "unavailable";
}

function selectedWatcherTargetMatchesCaller(
    trigger: Readonly<{
        observationTransport: string | null;
        watcherMachineId: string | null;
        watcherMachineInstallationId: string | null;
        watcherPluginId: string | null;
        watcherMaterializationId: string | null;
    }>,
    caller: Omit<AutomationEventAdmissionCallerV1, "sourceCustody">,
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
    caller: AutomationEventCallerMaterializationV1,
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
    caller: Omit<AutomationEventAdmissionCallerV1, "sourceCustody">;
    hostEvidence: Omit<Extract<AutomationEventAdmitHostEvidenceV1, Readonly<{ t: "encrypted" }>>,
        "adoptedRevision" | "eventDeclarationRelease"> & Partial<Pick<Extract<AutomationEventAdmitHostEvidenceV1,
        Readonly<{ t: "encrypted" }>>, "adoptedRevision" | "eventDeclarationRelease">>;
    serviceFinding?: Readonly<{ active: () => boolean; machineId: string }>;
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


        const results: Array<AutomationEventAdmitItemResultV1 | undefined> = Array<AutomationEventAdmitItemResultV1 | undefined>(
            params.hostEvidence.definitions.length,
        ).fill(undefined);
        const { groups, conflicting } = groupEncryptedDefinitionsForAdmission(params.hostEvidence.definitions);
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
        const existingByOccurrence = indexExistingOccurrenceRows(existingOccurrences);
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
                serviceDatabaseFinding: params.serviceFinding !== undefined,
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
            automationIds: missing.map(({ definition }) => definition.automationId),
            runWhere: queuedScopedWorkflowRunsPublicationWhere(params.accountId, missing.map(({ definition }) => definition.triggerId)),
        }, { intent: "exclusive" });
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

        if (!params.serviceFinding && (!params.hostEvidence.eventDeclarationRelease || !isSameAutomationEventDeclarationReleaseV1(
            params.hostEvidence.eventDeclarationRelease,
            eventDeclarationRelease,
        ))) {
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
        if (!params.serviceFinding && (catalog === null || catalog.eventSourceDefinitionsRevision.toString() !== params.hostEvidence.adoptedRevision)) {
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
        const recordedSkips = await readMachineEventOccurrenceDispositionsTx(tx, missing.map(({ definition }) => definition), currentTriggers);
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
        const changedFindingTriggers: AutomationTriggerDispositionWrite[] = [];
        const candidates: EncryptedCandidate[] = [];
        const entries: AutomationTriggerDispositionWrite[] = [];
        const evaluated = new Map<number, EvaluatedTrigger>();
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
                if (params.serviceFinding) changedFindingTriggers.push({
                    id: `database-finding-trigger-changed:${trigger.id}:${definition.triggerRevision}`,
                    automationId: trigger.automationId, triggerId: trigger.id,
                    disposition: "source_unavailable", reasonCode: "database_finding_trigger_changed",
                });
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
                    || !acceptsAutomationEventDurablePushWebhookContributionV1(
                        event,
                        validated.webhookContribution,
                    )
                    || !validatedWebhookTargetMatchesCaller(validated.target, params.caller)
                ) {
                    assignGroupResult(results, group, refresh("observationTargetChanged"));
                    continue;
                }
                const currentEndpoint = await durablePushCurrentness.readEndpoint(webhookEndpointId);
                if (
                    currentEndpoint === null
                    || !acceptsAutomationEventDurablePushWebhookContributionV1(
                        event,
                        currentEndpoint.webhookContribution,
                    )
                ) {
                    assignGroupResult(results, group, refresh("observationTargetChanged"));
                    continue;
                }
            } else {
                assignGroupResult(results, group, refresh("observationTargetChanged"));
                continue;
            }

            evaluated.set(group.indexes[0]!, trigger);
            if (precedesDeploymentTriggerCreation(trigger, params.hostEvidence.eventRef, definition.occurredAt)) {
                assignGroupResult(results, group, skipped("beforeObservationStart"));
                continue;
            }
            const priorSkip = recordedSkips.get(eventOccurrenceDispositionId(definition));
            if (priorSkip === "filtered" || priorSkip === "overlap_coalesced") {
                evaluated.delete(group.indexes[0]!);
                assignGroupResult(results, group, { kind: "observed", checkpointSafe: true });
                continue;
            }
            if (definition.outcome.kind === "skipped") {
                const { reason, filterRuleIndex } = definition.outcome;
                const subjectMismatch = reason === "subjectMismatch";
                assignGroupResult(results, group, skipped(subjectMismatch ? "filtered" : reason));
                if (reason === "filtered" || subjectMismatch) {
                    collectFilteredEventDisposition({
                        trigger, group, occurrenceKey: definition.occurrenceKey, evaluated, entries, subjectMismatch, filterRuleIndex,
                    });
                }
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
                scopeSessionId: automation.scopeSessionId,
                triggerId: AutomationTriggerIdSchema.parse(trigger.id),
                triggerRevision: trigger.revision,
                occurrenceKey: definition.occurrenceKey,
                sourceSelectorId: definition.sourceSelectorId,
                occurredAt: new Date(definition.occurredAt),
                workflowSubject: definition.workflowSubject,
                overlapPolicy: resolveEventOverlapPolicy(automation, definition.overlapPolicy),
                occurrenceEvidenceEqualityTag: definition.occurrenceEvidenceEqualityTag,
                predecessorOccurrenceEvidenceEqualityTag: definition.predecessorOccurrenceEvidenceEqualityTag,
                triggerEvidenceEnvelope: params.serviceFinding
                    ? { kind: "serviceDatabaseFinding", envelope: definition.triggerEvidenceEnvelope }
                    : createCanonicalJsonSigningInput(definition.triggerEvidenceEnvelope),
            });
        }

        const overlapTriggerIds = [...new Set(
            candidates
                .filter((candidate) => candidate.overlapPolicy !== "allow_concurrent")
                .map((candidate) => candidate.triggerId),
        )];
        const activeRunsByTriggerId = await readActiveAutomationRunsByTriggerId(tx, overlapTriggerIds);
        const distinctOccurrence = isIssueTransitionEvent(event);
        const settledCandidates = candidates.filter((candidate) => {
            if (!isMissedDurablePushOccurrence(candidate, recordedSkips, currentTriggers)) return true;
            evaluated.delete(candidate.group.indexes[0]!);
            assignGroupResult(results, candidate.group, skipped("occurrenceRejected"));
            return false;
        }).map((candidate) => {
            const subjectKey = candidate.workflowSubject?.subjectKey ?? null;
            const overlap = resolveWorkflowOverlapAdmissionV1({
                triggerKind: "pluginEvent",
                scopeSessionId: candidate.scopeSessionId,
                overlapPolicy: candidate.overlapPolicy,
                subjectKey,
                distinctOccurrence,
                activeRuns: activeRunsByTriggerId.get(candidate.triggerId) ?? [],
            });
            return { ...candidate, ...readEventOverlapDecision(overlap) };
        });

        const now = new Date();
        const preloadedTriggers = new Map(
            settledCandidates.flatMap((candidate) => {
                const trigger = currentTriggers.get(candidate.triggerId);
                if (!trigger) return [];
                return [[trigger.id, toPreloadedAdmissionTrigger(trigger)] as const];
            }),
        );
        if (params.serviceFinding) {
            if (!params.serviceFinding.active()) throw new AutomationEventAdmissionError("caller_materialization_not_current");
            if (changedFindingTriggers.length > 0) await appendAutomationTriggerDispositionsInTx(tx, {
                accountId: params.accountId, observedAt: now, entries: changedFindingTriggers,
                sourceMachineId: params.serviceFinding.machineId,
            });
            if (!params.serviceFinding.active()) throw new AutomationEventAdmissionError("caller_materialization_not_current");
        }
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
                queuedRunDisposition: candidate.queuedRunDisposition,
                ...(candidate.terminalSkippedReason ? { terminalSkippedReason: candidate.terminalSkippedReason } : {}),
            })),
        });
        for (const [index, candidate] of settledCandidates.entries()) {
            const admitted = admissions[index]!;
            if (admitted.kind === "ineligible") {
                const trigger = currentTriggers.get(candidate.triggerId);
                if (trigger && evaluated.delete(candidate.group.indexes[0]!)) {
                    collectTriggerRunDisposition(entries, trigger, admitted, {
                        key: candidate.occurrenceKey, missWithoutComputer: trigger.observationTransport === "durablePush",
                        readMissedIssueEvidenceEnvelope: () => {
                            const outcome = candidate.group.definition.outcome;
                            const envelope = outcome.kind === "matched" ? outcome.missedIssueEvidenceEnvelope : undefined;
                            return envelope === undefined ? undefined : createCanonicalJsonSigningInput(envelope);
                        },
                    });
                }
                assignGroupResult(
                    results,
                    candidate.group,
                    ineligibleHttpAdmissionResult(admitted.reason),
                );
                continue;
            }
            if (admitted.kind === "rejoined") evaluated.delete(candidate.group.indexes[0]!);
            assignGroupResult(results, candidate.group, occurrenceResult(admitted.kind, admitted.run));
        }

        await appendEvaluatedGroupDispositionsInTx({
            tx, accountId: params.accountId, observedAt: now, evaluated, results, sourceMachineId: params.caller.machineId, entries,
        });
        return assertAllResultsWithReadyContinuation({
            accountCurrentness: params.hostEvidence.accountCurrentness,
            results,
        });
    }, { transactionClass: "automation-event-admit-encrypted" }));
}

export type VerifiedSep3415WebhookEventInputV1 = Readonly<{
    endpointId: string;
    brokerTriggers?: readonly BrokerEventWorkflowTriggerV1[];
    sourceMachineId?: string;
    sourceIdentity: string;
    routingSourceInstanceId: string;
    eventId: string;
    occurredAt: number;
    observationReceivedAt: number;
    payload: Readonly<Record<string, unknown>>;
}>;

export type VerifiedSep3415WebhookEventAdmissionResultV1 =
    | Readonly<{ kind: "admitted" | "rejoined"; runIds: readonly string[]; occurrenceKey: AutomationOccurrenceKeyV1 }>
    | Readonly<{ kind: "noMatchingTrigger" }>
    | Readonly<{ kind: "skipped"; reason: "filtered" | "outsideFreshness" | "beforeObservationStart" | "overlap_coalesced" | "observationTargetChanged" | "temporarilyUnavailable" }>
    | Readonly<{ kind: "refused"; reason: "accountUnavailable" | "occurrenceConflict" }>
    | Readonly<{ kind: "ineligible"; reason: AutomationRunAdmissionIneligibleReason }>;

/** Computers for the Workflows on a Machine Pool that listen to this endpoint, chosen before the event's transaction. */
export async function prepareSep3415WebhookPoolSelections(params: Readonly<{
    accountId: string;
    endpointId: string;
    eventId: string;
    io: MachineDaemonPresenceSocketServer;
}>): Promise<ReadonlyMap<string, AutomationPresetPoolSelection>> {
    const triggers = await db.automationTrigger.findMany({
        where: { webhookEndpointId: params.endpointId, kind: "pluginEvent", enabled: true, deletedAt: null,
            automation: { accountId: params.accountId, enabled: true, deletedAt: null } },
        select: { id: true, automationId: true },
    });
    return await resolveAutomationPresetPoolSelections({ accountId: params.accountId, io: params.io,
        requests: triggers.map(trigger => ({ automationId: trigger.automationId, requestKey: `${trigger.id}:${params.eventId}` })) });
}

async function admitVerifiedSep3415WebhookEventInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    event: VerifiedSep3415WebhookEventInputV1;
    presetPoolSelections?: ReadonlyMap<string, AutomationPresetPoolSelection>;
}>): Promise<VerifiedSep3415WebhookEventAdmissionResultV1> {
    const { tx, accountId, event } = params;
    if (!event.endpointId) return { kind: "noMatchingTrigger" };
    const where = {
        webhookEndpointId: event.endpointId,
        ...(event.brokerTriggers ? { OR: event.brokerTriggers.map(({ automationId, triggerId, triggerRevision }) => ({
            automationId, id: triggerId, revision: triggerRevision,
        })) } : {}),
        kind: "pluginEvent",
        observationTransport: "durablePush",
        enabled: true,
        deletedAt: null,
        automation: {
            accountId,
            enabled: true,
            deletedAt: null,
        },
    } satisfies Prisma.AutomationTriggerWhereInput;
    const matches = await tx.automationTrigger.findMany({ where, select: { id: true, automationId: true,
        automation: { select: { scopeSessionId: true } } } });
    if (matches.length > 0) {
        await acquireWorkflowPublicationLocksInTx(tx, {
            accountId, automationIds: matches.map(trigger => trigger.automationId),
            runWhere: queuedScopedWorkflowRunsPublicationWhere(accountId,
                matches.flatMap(trigger => trigger.automation.scopeSessionId === null ? [] : [trigger.id])),
        }, { intent: "exclusive" });
    }
    const accountFence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, "exclusive");
    if (accountFence.status !== "ready" || accountFence.account.currentness.encryptionMode !== "plain") {
        // Fail closed for E2EE / unavailable accounts: never reinterpret encrypted
        // trigger definitions as plain or emit plaintext evidence on Home.
        return { kind: "refused", reason: "accountUnavailable" };
    }

    const triggers = matches.length === 0 ? [] : await tx.automationTrigger.findMany({
        // Only Workflows locked above. The next event picks up one that starts matching in between.
        where: { ...where, automationId: { in: matches.map(trigger => trigger.automationId) } },
        select: currentEventAdmissionTriggerSelect,
        orderBy: [{ automationId: "asc" }, { id: "asc" }],
    });
    if (triggers.length === 0) return { kind: "noMatchingTrigger" };

    const occurrenceId = buildSep3415EventDedupeKeyV1(event.sourceIdentity, event.eventId);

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
    const existingByOccurrence = indexExistingOccurrenceRows(existingOccurrences);

    const runIds: string[] = [];
    let firstOccurrenceKey: AutomationOccurrenceKeyV1 | null = null;
    type SepCandidate = Readonly<{
        item: (typeof prepared)[number];
        sourceInstanceId: string;
        filterVersion: NonNullable<AutomationEventTriggerDefinitionStoredPayloadV1['filter']>['v'] | null;
        overlapPolicy?: AutomationOverlapPolicyV1;
    }>;
    const candidates: SepCandidate[] = [];
    const overlapSkips: SepCandidate["item"][] = [];
    const entries: AutomationTriggerDispositionWrite[] = [];
    type SkipReason = Extract<VerifiedSep3415WebhookEventAdmissionResultV1, { kind: "skipped" }>["reason"];
    let firstSkipReason: SkipReason | undefined;
    let retryable = false;
    function skipTrigger(trigger: EvaluatedTrigger, reason: SkipReason, filter?: Readonly<{ occurrenceKey: string; filterRuleIndex?: number }>): void {
        firstSkipReason ??= reason;
        retryable ||= reason === "temporarilyUnavailable";
        const result = reason === "temporarilyUnavailable"
            ? blocked(reason)
            : reason === "observationTargetChanged"
                ? refresh(reason)
                : skipped(reason);
        collectTriggerDisposition(entries, trigger, result, filter && {
            id: filteredEventOccurrenceId({ triggerId: trigger.id, occurrenceKey: filter.occurrenceKey }),
            filterRuleIndex: filter.filterRuleIndex,
        });
    }

    const recordedSkips = await readEventOccurrenceDispositionsTx(tx, prepared.filter(item =>
        !existingByOccurrence.has(occurrenceLookupKey(item.trigger.automationId, item.occurrenceKey))));
    let firstIneligible: AutomationRunAdmissionIneligibleReason | null = null;
    for (const item of prepared) {
        const existing = existingByOccurrence.get(occurrenceLookupKey(
            item.trigger.automationId,
            item.occurrenceKey,
        )) ?? null;
        if (existing !== null) {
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
            firstOccurrenceKey ??= item.occurrenceKey;
            continue;
        }

        const priorSkip = recordedSkips.get(eventOccurrenceDispositionId(item));
        if (priorSkip === "noEnabledAssignment") {
            firstIneligible = priorSkip;
            continue;
        }
        if (priorSkip === "filtered" || priorSkip === "overlap_coalesced") {
            firstSkipReason ??= priorSkip;
            continue;
        }

        const observationStartsAt = item.trigger.observationStartsAt?.getTime();
        if (observationStartsAt !== undefined && event.observationReceivedAt <= observationStartsAt) {
            skipTrigger(item.trigger, "beforeObservationStart");
            continue;
        }

        if (item.trigger.definitionEnvelope === null) {
            skipTrigger(item.trigger, "temporarilyUnavailable");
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
            skipTrigger(item.trigger, "temporarilyUnavailable");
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
            skipTrigger(item.trigger, "temporarilyUnavailable");
            continue;
        }
        if (
            triggerDefinition.data.webhookRoutingSourceInstanceId !== undefined
            && triggerDefinition.data.webhookRoutingSourceInstanceId !== event.routingSourceInstanceId
        ) {
            firstSkipReason ??= "observationTargetChanged";
            continue;
        }
        if (!isAutomationEventObservationFreshV1({
            occurredAt: event.occurredAt,
            observationReceivedAt: event.observationReceivedAt,
            maximumObservationAgeMs: triggerDefinition.data.maximumObservationAgeMs,
        })) {
            skipTrigger(item.trigger, "outsideFreshness");
            continue;
        }
        const filter = triggerDefinition.data.filter;
        const filterResult = evaluateAutomationEventFilterResultV1(filter, event.payload,
            readAutomationEventFilterPolicyV1(item.trigger.automation.workflowDefinitionId, item.eventRef));
        if (!filterResult.matched) {
            skipTrigger(item.trigger, "filtered", {
                occurrenceKey: item.occurrenceKey,
                filterRuleIndex: filterResult.filterRuleIndex,
            });
            continue;
        }
        candidates.push({
            item,
            sourceInstanceId: triggerDefinition.data.sourceInstanceId,
            filterVersion: filter?.v ?? null,
            overlapPolicy: resolveEventOverlapPolicy(item.trigger.automation, triggerDefinition.data.overlapPolicy),
        });
    }

    const overlapTriggerIds = [...new Set(
        candidates
            .filter((candidate) => candidate.overlapPolicy !== undefined && candidate.overlapPolicy !== "allow_concurrent")
            .map((candidate) => candidate.item.triggerId),
    )];
    const activeRunsByTriggerId = await readActiveAutomationRunsByTriggerId(tx, overlapTriggerIds);

    const admissibleCandidates: Array<SepCandidate & Pick<WorkflowOverlapAdmissionResultV1, 'queuedRunDisposition'>> = [];
    for (const candidate of candidates) {
        const overlap = resolveWorkflowOverlapAdmissionV1({
            triggerKind: "pluginEvent",
            scopeSessionId: candidate.item.trigger.automation.scopeSessionId,
            overlapPolicy: candidate.overlapPolicy,
            subjectKey: null,
            activeRuns: activeRunsByTriggerId.get(candidate.item.triggerId) ?? [],
        });
        if (overlap.action === "skip") {
            firstSkipReason ??= "overlap_coalesced";
            overlapSkips.push(candidate.item);
            continue;
        }
        admissibleCandidates.push({ ...candidate, queuedRunDisposition: overlap.queuedRunDisposition });
    }

    let anyAdmitted = false;
    let waiting: AutomationRunAdmissionIneligibleReason | null = null;
    if (admissibleCandidates.length > 0) {
        const now = new Date(event.observationReceivedAt);
        const preloadedTriggers = new Map(admissibleCandidates.map((candidate) => [candidate.item.trigger.id, toPreloadedAdmissionTrigger(candidate.item.trigger)] as const));
        const admissions = await admitAutomationRunsTx({
            tx,
            accountId,
            accountFence,
            presetPoolSelections: params.presetPoolSelections,
            preloadedTriggers,
            knownAbsentOccurrences: true,
            admissions: admissibleCandidates.map((candidate) => ({
                automationId: candidate.item.trigger.automationId,
                now,
                queuedRunDisposition: candidate.queuedRunDisposition,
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
            collectTriggerRunDisposition(entries, candidate.item.trigger, admitted, {
                key: candidate.item.occurrenceKey, missWithoutComputer: true,
                readMissedIssueEvidenceEnvelope: () => encodePlainMissedIssueEvidence({
                    pluginId: candidate.item.eventRef.pluginId,
                    payload: event.payload.data,
                    sourceInstanceId: candidate.sourceInstanceId,
                }),
            });
            if (admitted.kind === "ineligible") {
                // A Workflow without a computer mustn't hide a sibling that can still start later.
                if (firstIneligible === null || firstIneligible === "noEnabledAssignment") firstIneligible = admitted.reason;
                if (awaitsFreeRunPlace(admitted.reason)) waiting ??= admitted.reason;
                if (admitted.reason === "controller_unavailable") retryable = true;
                continue;
            }
            if (admitted.kind === "admitted") anyAdmitted = true;
            runIds.push(admitted.run.id);
            firstOccurrenceKey ??= candidate.item.occurrenceKey;
        }
    }

    for (const item of overlapSkips) {
        collectTriggerDisposition(entries, item.trigger, skipped("overlap_coalesced"), { id: eventOccurrenceDispositionId(item) });
    }
    await appendAutomationTriggerDispositionsInTx(tx, {
        accountId, observedAt: new Date(event.observationReceivedAt), entries, sourceMachineId: event.sourceMachineId,
    });
    // One Workflow still waits for a place: ask for the event again. Its started siblings rejoin their Runs.
    if (waiting !== null) return { kind: "ineligible", reason: waiting };
    if (retryable) return { kind: "skipped", reason: "temporarilyUnavailable" };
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

type ServiceDatabaseFindingScope = Readonly<{
    accountId: string;
    machineId: string;
    member: DatabaseWorktreeTargetV1;
    serviceSignal: AbortSignal;
    connectionSignal: AbortSignal;
    io?: MachineDaemonPresenceSocketServer;
}>;

/** Created only by the authenticated installation connection while Start is admitted. */
export function createServiceDatabaseFindingAdmission(scope: ServiceDatabaseFindingScope) {
    const { accountId, machineId, member, serviceSignal, connectionSignal } = scope;
    const sourceScope = { serverId: member.workspace.serverId, machineId };
    const subject = projectAutomationDatabaseFindingSubjectV1(sourceScope.serverId, member);
    const exactSource = databaseFindingEventSourceInstanceId({ v: 1, subject, sourceScope });
    const anyDatabaseSource = databaseFindingEventSourceInstanceId({ v: 1, sourceScope });
    let withdrawn = false;
    const active = () => !withdrawn && !serviceSignal.aborted && !connectionSignal.aborted;
    return async (finding: CapturedDatabaseFindingV1 | ServiceDatabaseFindingSealedReportV1) => {
        if (!active()) return { kind: "closed" as const };
        if (!await resolveEffectiveMachineRoleInTx(db, { machineId, actorAccountId: accountId })) {
            withdrawn = true;
            return { kind: "closed" as const };
        }
        const sealed = 'kind' in finding;
        if (!sealed && (finding.checkpointSource !== undefined
            || databaseFindingEventSourceInstanceId({ v: 1, subject: finding.subject, sourceScope: finding.observation.sourceScope }) !== exactSource)) {
            return { kind: "rejected" as const };
        }
        const accountCurrentness = await fetchAutomationAccountCurrentnessWitnessTx(db, accountId);
        if (accountCurrentness?.mode !== (sealed ? "e2ee" : "plain")) return { kind: "closed" as const };
        const eventRef = DATABASE_FINDING_EVENT_REF;
        const triggers = await db.automationTrigger.findMany({
            where: { kind: "pluginEvent", eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId,
                observationTransport: "checkpointedPull", sourceContractVersion: DATABASE_FINDING_SOURCE_CONTRACT_VERSION,
                enabled: true, deletedAt: null, automation: { accountId, enabled: true, deletedAt: null },
                ...(sealed ? { id: { in: finding.triggers.map(({ binding }) => binding.triggerId) } } : {}) },
            select: { id: true, automationId: true, revision: true, sourceSelectorId: true,
                watcherMachineId: true, watcherMachineInstallationId: true, watcherMaterializationId: true },
        });
        const groups = new Map<string, {
            caller: Omit<AutomationEventAdmissionCallerV1, "sourceCustody">;
            definitions: AutomationEventAdmitHttpInputV1["definitions"][number][];
            sealedDefinitions: EncryptedDefinition[];
        }>();
        const reports = sealed ? new Map(finding.triggers.map(report => [report.binding.triggerId, report])) : undefined;
        for (const trigger of triggers) {
            const sourceSelectorId = AutomationSourceSelectorIdV1Schema.safeParse(trigger.sourceSelectorId);
            if (!trigger.watcherMachineId || !trigger.watcherMachineInstallationId || !trigger.watcherMaterializationId
                || !sourceSelectorId.success) continue;
            // A bundled materialization ID is stable per Computer and can be shared across Computers.
            const key = JSON.stringify([trigger.watcherMachineId, trigger.watcherMachineInstallationId, trigger.watcherMaterializationId]);
            let group = groups.get(key);
            if (!group) {
                group = { caller: { pluginId: eventRef.pluginId, machineId: trigger.watcherMachineId,
                    machineInstallationId: trigger.watcherMachineInstallationId, materializationId: trigger.watcherMaterializationId },
                    definitions: [], sealedDefinitions: [] };
                groups.set(key, group);
            }
            if (!sealed) {
                group.definitions.push({ automationId: trigger.automationId, triggerId: AutomationTriggerIdSchema.parse(trigger.id),
                    triggerRevision: trigger.revision, sourceSelectorId: sourceSelectorId.data });
                continue;
            }
            const report = reports?.get(AutomationTriggerIdSchema.parse(trigger.id));
            const binding = report?.binding;
            if (!binding || binding.triggerKind !== 'pluginEvent' || binding.automationId !== trigger.automationId
                || binding.eventRef.pluginId !== eventRef.pluginId || binding.eventRef.localId !== eventRef.localId
                || (binding.triggerRevision === trigger.revision && binding.sourceSelectorId !== trigger.sourceSelectorId)) continue;
            const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({
                eventRef, sourceSelectorId: binding.sourceSelectorId, occurrenceId: finding.findingId,
                occurredAt: finding.occurredAt, payload: null,
            });
            const occurrenceKey = deriveAutomationOccurrenceKeyV1({ triggerId: binding.triggerId, evidence });
            // A recipient envelope has no sender equality assertion. This subtype rejoins by the
            // immutable finding identity authenticated inside the recipient context at takeover.
            group.sealedDefinitions.push({
                automationId: binding.automationId, triggerId: binding.triggerId, triggerRevision: binding.triggerRevision,
                sourceSelectorId: binding.sourceSelectorId, observationTransport: 'checkpointedPull',
                sourceContractVersion: DATABASE_FINDING_SOURCE_CONTRACT_VERSION,
                occurrenceKey, occurredAt: finding.occurredAt,
                occurrenceEvidenceEqualityTag: AutomationOccurrenceEvidenceEqualityTagV1Schema.parse(occurrenceKey),
                triggerEvidenceEnvelope: serializeServiceDatabaseFindingEvidenceV1(finding.findingId, report.box ?? '-'),
                outcome: report.box === undefined ? { kind: 'skipped', reason: 'filtered' } : { kind: 'matched' },
            });
        }
        for (const { caller, definitions, sealedDefinitions } of groups.values()) {
            if (!active()) return { kind: "closed" as const };
            try {
                if (sealed) {
                    if (sealedDefinitions.length === 0) continue;
                    const presetPoolSelections = scope.io ? await resolveAutomationPresetPoolSelections({
                        accountId, io: scope.io, requests: sealedDefinitions.map(definition => ({
                            automationId: definition.automationId, requestKey: definition.occurrenceKey,
                        })),
                    }) : new Map<string, AutomationPresetPoolSelection>();
                    await admitEncryptedAutomationEventV1({
                        accountId, caller, presetPoolSelections, serverIdentityId: sourceScope.serverId,
                        serviceFinding: { active, machineId },
                        hostEvidence: { v: 1, t: 'encrypted', accountCurrentness, eventRef, definitions: sealedDefinitions },
                    });
                    continue;
                }
                await admitPlainAutomationEventV1({ accountId, caller, io: scope.io,
                    serverIdentityId: sourceScope.serverId, serviceFinding: { active, exactSource, anyDatabaseSource },
                    hostEvidence: { v: 1, t: "plain", accountCurrentness },
                    input: { eventRef, definitions, occurrenceId: databaseFindingEventOccurrenceId(finding.observation),
                        occurredAt: finding.observation.observedWindow.toMs, observationReceivedAt: finding.observationReceivedAt,
                        payload: PluginJsonValueV2Schema.parse({ subject, observation: finding.observation }),
                        subjectContexts: [{ role: "operand", subject }] },
                });
            } catch (error) {
                if (!(error instanceof AutomationEventAdmissionError)) throw error;
            }
        }
        return { kind: "reported" as const };
    };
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
}>): Promise<AutomationEventAdmitHttpResultV1>;
export async function admitAutomationEventV1(params: Readonly<{
    kind: "verifiedSep3415Webhook";
    tx?: Tx;
    accountId: string;
    event: VerifiedSep3415WebhookEventInputV1;
    presetPoolSelections?: ReadonlyMap<string, AutomationPresetPoolSelection>;
}>): Promise<VerifiedSep3415WebhookEventAdmissionResultV1>;
export async function admitAutomationEventV1(
    params:
        | Readonly<{
            accountId: string;
            caller: AutomationEventAdmissionCallerV1;
            request: unknown;
            io?: MachineDaemonPresenceSocketServer;
        }>
        | Readonly<{
            kind: "verifiedSep3415Webhook";
            tx?: Tx;
            accountId: string;
            event: VerifiedSep3415WebhookEventInputV1;
            presetPoolSelections?: ReadonlyMap<string, AutomationPresetPoolSelection>;
        }>,
): Promise<AutomationEventAdmitHttpResultV1 | VerifiedSep3415WebhookEventAdmissionResultV1> {
    if ("kind" in params) {
        if (params.tx) {
            return await admitVerifiedSep3415WebhookEventInTx({
                tx: params.tx,
                accountId: params.accountId,
                event: params.event,
                presetPoolSelections: params.presetPoolSelections,
            });
        }
        return await rejoinAutomationOccurrenceInsertRace(() => inTx(async (tx) => (
            await admitVerifiedSep3415WebhookEventInTx({
                tx,
                accountId: params.accountId,
                event: params.event,
                presetPoolSelections: params.presetPoolSelections,
            })
        ), { transactionClass: "automation-event-admit-webhook-ingress" }));
    }
    const admission = AutomationEventAdmitHttpRequestV1Schema.parse(params.request);
    const eventRef = 'input' in admission ? admission.input.eventRef : admission.hostEvidence.eventRef;
    if (isHomeMonitorTransitionEventV1(eventRef) || isHomeViewCheckReachedEventV1(eventRef)) {
        throw new AutomationEventAdmissionError('event_contribution_not_current');
    }
    const serverIdentityId = await getOrCreateServerIdentityId(process.env);
    if (!("input" in admission)) {
        const presetPoolSelections = params.io ? await resolveAutomationPresetPoolSelections({
            accountId: params.accountId,
            requests: admission.hostEvidence.definitions.map((definition) => ({
                automationId: definition.automationId,
                requestKey: definition.occurrenceKey,
            })),
            io: params.io,
        }) : new Map<string, AutomationPresetPoolSelection>();
        return await admitEncryptedAutomationEventV1({
            accountId: params.accountId,
            caller: params.caller,
            hostEvidence: admission.hostEvidence,
            serverIdentityId,
            presetPoolSelections,
        });
    }
    return await admitPlainAutomationEventV1({
        ...params, serverIdentityId, hostEvidence: admission.hostEvidence, input: admission.input,
    });
}

async function admitPlainAutomationEventV1(params: Readonly<{
    accountId: string;
    caller: Omit<AutomationEventAdmissionCallerV1, "sourceCustody">;
    input: AutomationEventAdmitHttpInputV1;
    hostEvidence: AutomationEventAdmitPlainHostEvidenceV1;
    serverIdentityId: string;
    io?: MachineDaemonPresenceSocketServer;
    serviceFinding?: Readonly<{ active: () => boolean; exactSource: string; anyDatabaseSource: string }>;
}>): Promise<AutomationEventAdmitHttpResultV1> {
    const { input, hostEvidence, serverIdentityId, serviceFinding } = params;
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
    const presetPoolSelections = params.io ? await resolveAutomationPresetPoolSelections({
        accountId: params.accountId,
        requests: groups.map((group) => ({
            automationId: group.definition.automationId,
            requestKey: occurrenceByGroupKey.get(group.key)!.occurrenceKey,
        })),
        io: params.io,
    }) : new Map<string, AutomationPresetPoolSelection>();

    return await rejoinAutomationOccurrenceInsertRace(() => inTx(async (tx) => {
        let callerVersion: string;
        let callerDeclarationIntent: DeclarationIntentIdentity | undefined;
        try {
            if (serviceFinding && !serviceFinding.active()) throw new AutomationEventAdmissionError("caller_materialization_not_current");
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


        const results: Array<AutomationEventAdmitItemResultV1 | undefined> = Array<AutomationEventAdmitItemResultV1 | undefined>(
            input.definitions.length,
        ).fill(undefined);
        const candidates: Candidate[] = [];
        const evaluated = new Map<number, EvaluatedTrigger>();
        const entries: AutomationTriggerDispositionWrite[] = [];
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
        const existingByOccurrence = indexExistingOccurrenceRows(existingOccurrences);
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
            automationIds: missingGroups.map(({ definition }) => definition.automationId),
            runWhere: queuedScopedWorkflowRunsPublicationWhere(params.accountId, missingGroups.map(({ definition }) => definition.triggerId)),
        }, { intent: "exclusive" });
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
        const recordedSkips = await readMachineEventOccurrenceDispositionsTx(tx, missingGroups.map(group => ({
            triggerId: group.definition.triggerId, occurrenceKey: occurrenceByGroupKey.get(group.key)!.occurrenceKey,
        })), currentTriggers);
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
                    || !acceptsAutomationEventDurablePushWebhookContributionV1(
                        event,
                        validated.webhookContribution,
                    )
                    || !validatedWebhookTargetMatchesCaller(validated.target, params.caller)
                ) {
                    assignGroupResult(results, group, refresh("observationTargetChanged"));
                    continue;
                }
                const currentEndpoint = await durablePushCurrentness.readEndpoint(webhookEndpointId);
                if (
                    currentEndpoint === null
                    || !acceptsAutomationEventDurablePushWebhookContributionV1(
                        event,
                        currentEndpoint.webhookContribution,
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
                    evaluated.set(group.indexes[0]!, trigger);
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
            evaluated.set(group.indexes[0]!, trigger);
            if (precedesDeploymentTriggerCreation(trigger, input.eventRef, input.occurredAt)) {
                assignGroupResult(results, group, skipped("beforeObservationStart"));
                continue;
            }
            const { evidence, occurrenceKey } = occurrenceByGroupKey.get(group.key)!;
            if (recordedSkips.get(eventOccurrenceDispositionId({ triggerId: trigger.id, occurrenceKey })) === "filtered") {
                evaluated.delete(group.indexes[0]!);
                assignGroupResult(results, group, { kind: "observed", checkpointSafe: true });
                continue;
            }
            if (!payloadValid) {
                assignGroupResult(results, group, skipped("occurrenceRejected"));
                continue;
            }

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
            if (serviceFinding
                && triggerDefinition.data.sourceInstanceId !== serviceFinding.exactSource
                && triggerDefinition.data.sourceInstanceId !== serviceFinding.anyDatabaseSource) {
                evaluated.delete(group.indexes[0]!);
                assignGroupResult(results, group, skipped("filtered"));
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
                evaluated.delete(group.indexes[0]!);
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
            const subjectMatches = automationSubjectMatchesV1(triggerDefinition.data.subject, subjectContexts);
            const filterResult = subjectMatches ? evaluateAutomationEventFilterResultV1(triggerDefinition.data.filter, input.payload,
                readAutomationEventFilterPolicyV1(automation.workflowDefinitionId, input.eventRef)) : null;
            if (!filterResult?.matched) {
                assignGroupResult(results, group, skipped("filtered"));
                collectFilteredEventDisposition({
                    trigger, group, occurrenceKey, evaluated, entries,
                    subjectMismatch: !subjectMatches, filterRuleIndex: filterResult?.filterRuleIndex,
                });
                continue;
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
                scopeSessionId: automation.scopeSessionId,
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
                sourceInstanceId: triggerDefinition.data.sourceInstanceId,
                overlapPolicy: resolveEventOverlapPolicy(automation, triggerDefinition.data.overlapPolicy),
            });
        }

        const groupsByKey = new Map(groups.map((group) => [group.key, group]));
        const overlapTriggerIds = [...new Set(
            candidates
                .filter((candidate) => candidate.overlapPolicy !== "allow_concurrent")
                .map((candidate) => candidate.triggerId),
        )];
        const activeRunsByTriggerId = await readActiveAutomationRunsByTriggerId(tx, overlapTriggerIds);
        const distinctOccurrence = isIssueTransitionEvent(event);
        const admissibleCandidates: Array<Candidate & EventOverlapDecision> = [];
        for (const candidate of candidates) {
            if (isMissedDurablePushOccurrence(candidate, recordedSkips, currentTriggers)) {
                const group = groupsByKey.get(candidate.groupKey)!;
                evaluated.delete(group.indexes[0]!);
                assignGroupResult(results, group, skipped("occurrenceRejected"));
                continue;
            }
            const overlap = resolveWorkflowOverlapAdmissionV1({
                triggerKind: "pluginEvent",
                scopeSessionId: candidate.scopeSessionId,
                overlapPolicy: candidate.overlapPolicy,
                subjectKey: candidate.workflowSubject?.subjectKey ?? null,
                distinctOccurrence,
                activeRuns: activeRunsByTriggerId.get(candidate.triggerId) ?? [],
            });
            admissibleCandidates.push({ ...candidate, ...readEventOverlapDecision(overlap) });
        }

        const now = new Date();
        const preloadedTriggers = new Map(
            admissibleCandidates.flatMap((candidate) => {
                const trigger = currentTriggers.get(candidate.triggerId);
                if (!trigger) return [];
                return [[trigger.id, toPreloadedAdmissionTrigger(trigger)] as const];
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
                queuedRunDisposition: candidate.queuedRunDisposition,
                ...(candidate.terminalSkippedReason ? { terminalSkippedReason: candidate.terminalSkippedReason } : {}),
            })),
        });
        for (const [index, candidate] of admissibleCandidates.entries()) {
            const group = groupsByKey.get(candidate.groupKey)!;
            const admitted = admissions[index]!;
            if (admitted.kind === "ineligible") {
                const trigger = currentTriggers.get(candidate.triggerId);
                if (trigger && evaluated.delete(group.indexes[0]!)) {
                    collectTriggerRunDisposition(entries, trigger, admitted, {
                        key: candidate.occurrenceKey, missWithoutComputer: trigger.observationTransport === "durablePush",
                        readMissedIssueEvidenceEnvelope: () => encodePlainMissedIssueEvidence({
                            pluginId: input.eventRef.pluginId, payload: input.payload, sourceInstanceId: candidate.sourceInstanceId,
                        }),
                    });
                }
                assignGroupResult(
                    results,
                    group,
                    ineligibleHttpAdmissionResult(admitted.reason),
                );
                continue;
            }
            if (admitted.kind === "rejoined") evaluated.delete(group.indexes[0]!);
            assignGroupResult(results, group, occurrenceResult(admitted.kind, admitted.run));
        }

        await appendEvaluatedGroupDispositionsInTx({
            tx, accountId: params.accountId, observedAt: now, evaluated, results, sourceMachineId: params.caller.machineId, entries,
        });
        return assertAllResultsWithReadyContinuation({
            accountCurrentness: hostEvidence.accountCurrentness,
            results,
        });
    }, { transactionClass: "automation-event-admit" }));
}
