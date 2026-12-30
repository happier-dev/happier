import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { AccountEncryptionMigrateAutomationsDirectiveSchema } from '@happier-dev/protocol/account/encryptionMigrate';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { projectAutomationSessionLifecycleStructuralTrigger, type AutomationSessionLifecycleTrigger } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { sealAutomationRunFailureDetailStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationRunFailureDetailStoredContent';
import { serializeAutomationRunExecutionRecipeV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { expect } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";

import {
    matchAutomationAccountEncryptionMigrationPostStateInTx,
    migrateAutomationAccountEncryptionInTx,
} from "./automationCrudService";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";

import { encodeAutomationRunCause } from "./automationRunCauseCodec";
import { encodeAutomationSessionLifecycleConfiguration } from "./automationSessionLifecycleConfigurationCodec";

const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(
    "8a2e26d2-5b2b-4e9b-a57f-68ca5e575dc7",
);
const e2eeTag = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const triggerDefinitionMaterial = {
    type: "dataKey" as const,
    machineKey: new Uint8Array(32).fill(9),
};

const runContentSelect = {
    id: true,
    revision: true,
    triggerEvidenceEnvelope: true,
    occurrenceEvidenceEqualityTag: true,
    executionInputEnvelope: true,
    resultEnvelope: true,
    replyContextEnvelope: true,
    errorMessage: true,
    summaryCiphertext: true,
} as const;

function eventTriggerDefinitionEnvelope(params: Readonly<{
    automationId: string;
    triggerId: string;
    triggerRevision: number;
}>): string {
    const binding = {
        v: 1 as const,
        automationId: params.automationId,
        triggerId: AutomationTriggerIdSchema.parse(params.triggerId),
        triggerRevision: params.triggerRevision,
        triggerKind: "pluginEvent" as const,
        eventRef: {
            pluginId: "com.example.github",
            localId: "repository-event",
        },
        sourceSelectorId,
    };
    const definition = {
        v: 1,
        sourceInstanceId: "migration-repository",
        sourceConfig: { repositoryId: 42 },
        displayLabel: "Migration repository",
        filter: null,
        maximumObservationAgeMs: null,
    };
    return JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
        mode: "plain",
        binding,
        definition,
    }));
}

function eventEvidence() {
    return {
        v: 1 as const,
        kind: "pluginEvent" as const,
        eventRef: {
            pluginId: "com.example.github",
            localId: "repository-event",
        },
        sourceSelectorId,
        occurrenceId: "migration-event-1",
        occurredAt: 1_724_000_000_000,
        payload: { action: "opened", repository: { id: 42 } },
    };
}

function conversationEvidence() {
    return {
        v: 1 as const,
        kind: "conversation" as const,
        bindingId: "binding-account-encryption-migration",
        occurrenceId: "migration-conversation-1",
        occurredAt: 1_724_000_001_000,
        caller: {
            pluginId: "happier.channels",
            contributionLocalId: "provider/observation-ingest-v1",
            machineId: "machine-account-encryption-migration",
        },
        input: { text: "migrate this conversation" },
        replyContextIdentity: "reply-context-account-encryption-migration",
    };
}

function plainTemplate(prompt: string): string {
    return JSON.stringify({
        kind: "happier_automation_template_plain_v1",
        payload: { prompt },
    });
}

function encryptedTemplate(ciphertext: string): string {
    return JSON.stringify({
        kind: "happier_automation_template_encrypted_v1",
        payloadCiphertext: ciphertext,
    });
}

function strictExecutionInput(params: Readonly<{
    templateVersion: number;
    prompt: string;
    /** `null` is the exact shape every non-Event cause freezes. */
    evidence: unknown | null;
}>): string {
    const serialized = serializeAutomationRunExecutionRecipeV1({
        v: 1,
        templateVersion: params.templateVersion,
        template: { t: "plain", v: { v: 1, prompt: params.prompt } },
        triggerEvidence: params.evidence === null
            ? null
            : { t: "plain", v: params.evidence },
        target: {
            kind: "newSession",
            spawn: {
                executionTarget: {
                    serverId: "server-account-encryption-migration",
                    machineId: "machine-account-encryption-migration",
                },
                directory: { kind: "path", path: "/tmp/account-encryption-migration" },
                agentTarget: {
                    kind: "agent",
                    identity: {
                        pluginId: "happier.agent.codex",
                        localId: "codex",
                    },
                },
            },
        },
        assignmentMachineIds: ["machine-account-encryption-migration"],
    });
    if (serialized.kind !== "available") {
        throw new Error("All-cause migration fixture must use a strict Run recipe");
    }
    return serialized.serialized;
}

function encryptedStrictExecutionInput(params: Readonly<{
    runId: string;
    templateVersion: number;
    retainsTriggerEvidence?: boolean;
}>): string {
    const serialized = serializeAutomationRunExecutionRecipeV1({
        v: 1,
        templateVersion: params.templateVersion,
        template: {
            t: "encrypted",
            c: "replacement-encrypted-execution-input-" + params.runId,
        },
        triggerEvidence: params.retainsTriggerEvidence === false
            ? null
            : {
                t: "encrypted",
                c: "replacement-encrypted-evidence-" + params.runId,
            },
        target: {
            kind: "newSession",
            spawn: {
                executionTarget: {
                    serverId: "server-account-encryption-migration",
                    machineId: "machine-account-encryption-migration",
                },
                directory: { kind: "path", path: "/tmp/account-encryption-migration" },
                agentTarget: {
                    kind: "agent",
                    identity: {
                        pluginId: "happier.agent.codex",
                        localId: "codex",
                    },
                },
            },
        },
        assignmentMachineIds: ["machine-account-encryption-migration"],
    });
    if (serialized.kind !== "available") {
        throw new Error("All-cause migration fixture must use a strict encrypted Run recipe");
    }
    return serialized.serialized;
}

function executionInput(params: Readonly<{
    templateCiphertext: string;
    retainedV2Origin: Readonly<{ kind: "scheduled"; scheduledFor: number }>
        | Readonly<{ kind: "manual"; invokedAt: number }>;
}>): string {
    return JSON.stringify({
        kind: "happier_automation_run_execution_input_v1",
        targetType: "new_session",
        templateVersion: 1,
        templateCiphertext: params.templateCiphertext,
        origin: params.retainedV2Origin,
    });
}

function plainResultEnvelope(params: Readonly<{
    accountId: string;
    automationId: string;
    runId: string;
    handoffId: string;
}>): string {
    return JSON.stringify({
        t: "plain",
        v: {
            v: 1,
            correspondence: params,
            result: { v: 1, kind: "text", text: "Automation completed" },
        },
    });
}

function plainReplyContextEnvelope(params: Readonly<{
    automationId: string;
    occurrenceKey: string;
}>): string {
    return JSON.stringify({
        t: "plain",
        v: {
            v: 1,
            correspondence: params,
            opaqueContext: {
                conversationId: "conversation-account-encryption-migration",
            },
        },
    });
}

async function seedAllCauseRuns(onAccountCreated?: (accountId: string) => void) {
    const account = await db.account.create({
        data: { encryptionMode: "plain" },
        select: { id: true },
    });
    onAccountCreated?.(account.id);
    const eventAutomationId = "automation-account-encryption-migration-event";
    const lifecycleDefinition = {
        kind: "sessionLifecycle",
        subject: {
            kind: "session",
            serverId: await getOrCreateServerIdentityId(),
            sessionId: "session-account-encryption-migration",
        },
        events: ["userActionRequired"],
        policy: { kind: "nextMatches", count: 2 },
    } satisfies AutomationSessionLifecycleTrigger;
    const lifecycleBinding = {
        v: 1,
        automationId: eventAutomationId,
        triggerId: AutomationTriggerIdSchema.parse("trigger-account-encryption-migration-lifecycle"),
        triggerRevision: 0,
        triggerKind: "sessionLifecycle",
    } as const;
    const eventAutomation = await db.automation.create({
        data: {
            id: eventAutomationId,
            accountId: account.id,
            name: "Event evidence migration",
            enabled: false,
            triggers: {
                create: [
                    {
                        id: "trigger-account-encryption-migration-event",
                        kind: "pluginEvent",
                        eventPluginId: "com.example.github",
                        eventLocalId: "repository-event",
                        sourceSelectorId,
                        sourceContractVersion: 1,
                        observationTransport: "checkpointedPull",
                        definitionEnvelope: eventTriggerDefinitionEnvelope({
                            automationId: eventAutomationId,
                            triggerId: "trigger-account-encryption-migration-event",
                            triggerRevision: 0,
                        }),
                    },
                    {
                        id: "trigger-account-encryption-migration-schedule",
                        kind: "schedule",
                        scheduleKind: "interval",
                        everyMs: 60_000,
                    },
                    {
                        id: lifecycleBinding.triggerId,
                        kind: "sessionLifecycle",
                        ...encodeAutomationSessionLifecycleConfiguration(projectAutomationSessionLifecycleStructuralTrigger(lifecycleDefinition)),
                        remainingOccurrences: 1,
                        definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                            mode: "plain",
                            binding: lifecycleBinding,
                            definition: lifecycleDefinition,
                        })),
                    },
                ],
            },
            targetType: "new_session",
            templateCiphertext: plainTemplate("migrate Event Run"),
            templateVersion: 4,
        },
        select: {
            id: true,
            templateVersion: true,
            templateCiphertext: true,
            triggers: { select: { id: true, kind: true, revision: true } },
        },
    });
    const eventTrigger = eventAutomation.triggers.find((trigger) => trigger.kind === "pluginEvent")!;
    const scheduleTrigger = eventAutomation.triggers.find((trigger) => trigger.kind === "schedule")!;
    const lifecycleTrigger = eventAutomation.triggers.find(
        (trigger) => trigger.kind === "sessionLifecycle",
    )!;
    const conversationAutomationId = "automation-account-encryption-migration-conversation";
    const conversationAutomation = await db.automation.create({
        data: {
            id: conversationAutomationId,
            accountId: account.id,
            name: "Conversation evidence migration",
            enabled: false,
            // Conversation is a direct Run cause, so no trigger row is needed.
            targetType: "new_session",
            templateCiphertext: plainTemplate("migrate Conversation Run"),
            templateVersion: 6,
        },
        select: { id: true, templateVersion: true, templateCiphertext: true },
    });
    const replyMachine = await db.machine.create({
        data: {
            id: "machine-account-encryption-migration",
            accountId: account.id,
            metadata: "{}",
        },
        select: { id: true },
    });
    const event = eventEvidence();
    const eventRunEvidence = {
        ...event,
        sourceInstanceId: "migration-repository",
        sourceContractVersion: 1,
        observationReceivedAt: event.occurredAt,
        filter: { version: null, result: "matched" as const },
    };
    const eventRunId = "run-account-encryption-event";
    const eventOccurrenceKey = deriveAutomationOccurrenceKeyV1({
        triggerId: eventTrigger.id,
        evidence: event,
    });
    const eventRun = await db.automationRun.create({
        data: {
            id: eventRunId,
            automationId: eventAutomation.id,
            accountId: account.id, linkedAccountId: account.id,
            state: "failed",
            ...encodeAutomationRunCause(AutomationRunCauseSchema.parse({
                kind: "trigger",
                triggerId: eventTrigger.id,
                triggerRevision: eventTrigger.revision,
                triggerKind: "pluginEvent",
                occurrenceKey: eventOccurrenceKey,
                occurredAt: event.occurredAt,
                evidence: { eventRef: event.eventRef, sourceSelectorId },
            })),
            occurrenceEvidenceEqualityTag: null,
            triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: {
                ...event,
                retainedExtension: true,
                eventRef: { ...event.eventRef, retainedExtension: true },
            } }),
            executionInputEnvelope: strictExecutionInput({
                templateVersion: eventAutomation.templateVersion,
                prompt: "migrate Event Run",
                evidence: eventRunEvidence,
            }),
            resultEnvelope: plainResultEnvelope({
                accountId: account.id,
                automationId: eventAutomation.id,
                runId: eventRunId,
                handoffId: "handoff-account-encryption-event",
            }),
            errorCode: "provider_failed",
            errorMessage: JSON.stringify(sealAutomationRunFailureDetailStoredEnvelopeV1({
                mode: "plain",
                correspondence: {
                    automationId: eventAutomation.id,
                    runId: eventRunId,
                },
                detail: "private Event provider failure detail",
            })),
            scheduledAt: new Date("2026-08-10T10:00:00.000Z"),
            dueAt: new Date("2026-08-10T10:00:00.000Z"),
            finishedAt: new Date("2026-08-10T10:00:30.000Z"),
            assignments: { create: [{ machineId: replyMachine.id, priority: 0 }] },
        },
        select: runContentSelect,
    });
    const conversation = conversationEvidence();
    const conversationRunEvidence = {
        ...conversation,
        observationReceivedAt: conversation.occurredAt,
    };
    const conversationRunId = "run-account-encryption-conversation";
    const conversationCorrespondence = {
        accountId: account.id,
        automationId: conversationAutomation.id,
        runId: conversationRunId,
        handoffId: "handoff-account-encryption-conversation",
    };
    const conversationOccurrenceKey = deriveAutomationOccurrenceKeyV1(conversation);
    const conversationRun = await db.automationRun.create({
        data: {
            id: conversationRunId,
            automationId: conversationAutomation.id,
            accountId: account.id, linkedAccountId: account.id,
            state: "succeeded",
            ...encodeAutomationRunCause({
                kind: "conversation",
                occurrenceKey: conversationOccurrenceKey,
                occurredAt: conversation.occurredAt,
            }),
            occurrenceEvidenceEqualityTag: null,
            triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: {
                ...conversation,
                retainedExtension: true,
                caller: { ...conversation.caller, retainedExtension: true },
            } }),
            executionInputEnvelope: strictExecutionInput({
                templateVersion: conversationAutomation.templateVersion,
                prompt: "migrate Conversation Run",
                evidence: conversationRunEvidence,
            }),
            resultEnvelope: plainResultEnvelope(conversationCorrespondence),
            replyContextEnvelope: plainReplyContextEnvelope(
                {
                    automationId: conversationCorrespondence.automationId,
                    occurrenceKey: conversationOccurrenceKey,
                },
            ),
            replyHandoffActionPluginId: "happier.channels",
            replyHandoffActionLocalId: "automation/result-deliver-v1",
            replyHandoffTargetMachineId: replyMachine.id,
            replyHandoffTargetMachineInstallationId: "installation-account-encryption-migration",
            replyHandoffTargetMaterializationId: "materialization-account-encryption-migration",
            replyHandoffId: conversationCorrespondence.handoffId,
            replyHandoffState: "accepted",
            scheduledAt: new Date("2026-08-10T10:01:00.000Z"),
            dueAt: new Date("2026-08-10T10:01:00.000Z"),
            finishedAt: new Date("2026-08-10T10:02:00.000Z"),
            assignments: { create: [{ machineId: replyMachine.id, priority: 0 }] },
        },
        select: runContentSelect,
    });
    const scheduledFor = new Date("2026-08-10T10:03:00.000Z");
    const scheduleOccurrenceKey = deriveAutomationOccurrenceKeyV1({
        triggerId: scheduleTrigger.id,
        evidence: { v: 1, kind: "schedule", scheduledFor: scheduledFor.getTime() },
    });
    const scheduledRun = await db.automationRun.create({
        data: {
            id: "run-account-encryption-scheduled",
            automationId: eventAutomation.id,
            accountId: account.id, linkedAccountId: account.id,
            state: "queued",
            ...encodeAutomationRunCause(AutomationRunCauseSchema.parse({
                kind: "trigger",
                triggerId: scheduleTrigger.id,
                triggerRevision: scheduleTrigger.revision,
                triggerKind: "schedule",
                occurrenceKey: scheduleOccurrenceKey,
                occurredAt: scheduledFor.getTime(),
                evidence: { scheduledFor: scheduledFor.getTime() },
            })),
            executionInputEnvelope: executionInput({
                templateCiphertext: eventAutomation.templateCiphertext,
                retainedV2Origin: {
                    kind: "scheduled",
                    scheduledFor: scheduledFor.getTime(),
                },
            }),
            scheduledAt: scheduledFor,
            dueAt: scheduledFor,
            assignments: { create: [{ machineId: replyMachine.id, priority: 0 }] },
        },
        select: runContentSelect,
    });
    const lifecycleOccurrence = {
        v: 1 as const,
        kind: "sessionLifecycle" as const,
        event: "userActionRequired" as const,
        sourceSessionId: lifecycleDefinition.subject.sessionId,
        sourceTurnId: "turn-account-encryption-migration",
        requestId: "request-account-encryption-migration",
        requestKind: "permission" as const,
        occurredAt: new Date("2026-08-10T10:06:00.000Z").getTime(),
    };
    const lifecycleRun = await db.automationRun.create({
        data: {
            id: "run-account-encryption-lifecycle",
            automationId: eventAutomation.id,
            accountId: account.id, linkedAccountId: account.id,
            state: "queued",
            ...encodeAutomationRunCause(AutomationRunCauseSchema.parse({
                kind: "trigger",
                triggerId: lifecycleTrigger.id,
                triggerRevision: lifecycleTrigger.revision,
                triggerKind: "sessionLifecycle",
                occurrenceKey: deriveAutomationOccurrenceKeyV1({
                    triggerId: lifecycleTrigger.id,
                    evidence: lifecycleOccurrence,
                }),
                occurredAt: lifecycleOccurrence.occurredAt,
                evidence: {
                    event: lifecycleOccurrence.event,
                    sourceSessionId: lifecycleOccurrence.sourceSessionId,
                    sourceTurnId: lifecycleOccurrence.sourceTurnId,
                    requestId: lifecycleOccurrence.requestId,
                    requestKind: lifecycleOccurrence.requestKind,
                    policy: { kind: "nextMatches", count: 2 },
                },
            })),
            // The lifecycle occurrence is content-free, so the Run retains a
            // strict recipe with no trigger evidence and no equality tag.
            executionInputEnvelope: strictExecutionInput({
                templateVersion: eventAutomation.templateVersion,
                prompt: "migrate Session lifecycle Run",
                evidence: null,
            }),
            scheduledAt: new Date(lifecycleOccurrence.occurredAt),
            dueAt: new Date(lifecycleOccurrence.occurredAt),
            assignments: { create: [{ machineId: replyMachine.id, priority: 0 }] },
        },
        select: runContentSelect,
    });
    const manualRun = await db.automationRun.create({
        data: {
            id: "run-account-encryption-manual",
            automationId: eventAutomation.id,
            accountId: account.id, linkedAccountId: account.id,
            state: "succeeded",
            ...encodeAutomationRunCause({ kind: "manual", invokedAt: 1_723_247_201_000 }),
            executionInputEnvelope: executionInput({
                templateCiphertext: eventAutomation.templateCiphertext,
                retainedV2Origin: { kind: "manual", invokedAt: 1_723_247_201_000 },
            }),
            resultEnvelope: JSON.stringify({
                t: "legacySummaryCiphertext",
                c: "manual-predecessor-summary",
                retainedExtension: true,
            }),
            summaryCiphertext: "manual-predecessor-summary",
            scheduledAt: new Date("2026-08-10T10:04:00.000Z"),
            dueAt: new Date("2026-08-10T10:04:00.000Z"),
            finishedAt: new Date("2026-08-10T10:05:00.000Z"),
            assignments: { create: [{ machineId: replyMachine.id, priority: 0 }] },
        },
        select: runContentSelect,
    });
    return {
        account,
        eventAutomation,
        eventTrigger,
        lifecycleBinding,
        lifecycleDefinition,
        conversationAutomation,
        eventRun,
        conversationRun,
        scheduledRun,
        lifecycleRun,
        manualRun,
    };
}

function migrationItem(params: Readonly<{
    runId: string;
    automationId: string;
    expectedRunRevision: number;
    runKind: "pluginEvent" | "conversation" | "sessionLifecycle" | "scheduled" | "manual";
    templateVersion: number;
    retainsOccurrenceEvidence: boolean;
    resultEnvelope: string | null;
    replyContextEnvelope: string | null;
    failureDetailEnvelope: string | null;
}>) {
    return {
        runId: params.runId,
        expectedRunRevision: params.expectedRunRevision,
        triggerEvidenceEnvelope: params.retainsOccurrenceEvidence
            ? JSON.stringify({
                t: "encrypted",
                c: "replacement-encrypted-evidence-" + params.runId,
            })
            : null,
        occurrenceEvidenceEqualityTag: params.retainsOccurrenceEvidence ? e2eeTag : null,
        executionInputEnvelope:
            params.runKind === "pluginEvent"
                || params.runKind === "conversation"
                || params.runKind === "sessionLifecycle"
                ? encryptedStrictExecutionInput({
                    runId: params.runId,
                    templateVersion: params.templateVersion,
                    retainsTriggerEvidence: params.retainsOccurrenceEvidence,
                })
                : executionInput({
                    templateCiphertext: encryptedTemplate(
                        "replacement-encrypted-execution-input-" + params.runId,
                    ),
                    retainedV2Origin: params.runKind === "scheduled"
                        ? {
                            kind: "scheduled",
                            scheduledFor: new Date("2026-08-10T10:03:00.000Z").getTime(),
                        }
                        : { kind: "manual", invokedAt: 1_723_247_201_000 },
                }),
        resultEnvelope: params.resultEnvelope === null
            ? null
            : JSON.stringify({
                t: "encrypted",
                c: "replacement-encrypted-result-" + params.runId,
            }),
        replyContextEnvelope: params.replyContextEnvelope === null
            ? null
            : JSON.stringify({
                t: "encrypted",
                c: "replacement-encrypted-reply-context-" + params.runId,
            }),
        failureDetailEnvelope: params.failureDetailEnvelope === null
            ? null
            : JSON.stringify(sealAutomationRunFailureDetailStoredEnvelopeV1({
                mode: "e2ee",
                correspondence: {
                    automationId: params.automationId,
                    runId: params.runId,
                },
                detail: "private Event provider failure detail",
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: triggerDefinitionMaterial,
                randomBytes: (length) => new Uint8Array(length).fill(7),
            })),
    };
}

function buildDirective(seeded: Awaited<ReturnType<typeof seedAllCauseRuns>>) {
    const directive = AccountEncryptionMigrateAutomationsDirectiveSchema.parse({
        action: "migrate",
        templates: [
            {
                automationId: seeded.eventAutomation.id,
                expectedTemplateVersion: seeded.eventAutomation.templateVersion,
                templateCiphertext: encryptedTemplate(
                    "replacement-encrypted-template-" + seeded.eventAutomation.id,
                ),
                triggerDefinitionEnvelopes: [{
                    triggerId: seeded.eventTrigger.id,
                    triggerRevision: seeded.eventTrigger.revision,
                    envelope: JSON.stringify(
                    sealAutomationTriggerDefinitionStoredEnvelopeV1({
                        mode: "e2ee",
                        binding: {
                            v: 1,
                            automationId: seeded.eventAutomation.id,
                            triggerId: AutomationTriggerIdSchema.parse(seeded.eventTrigger.id),
                            triggerRevision: seeded.eventTrigger.revision,
                            triggerKind: "pluginEvent",
                            eventRef: {
                                pluginId: "com.example.github",
                                localId: "repository-event",
                            },
                            sourceSelectorId,
                        },
                        definition: {
                            v: 1,
                            sourceInstanceId: "migration-repository",
                            sourceConfig: { repositoryId: 42 },
                            displayLabel: "Migration repository",
                            filter: null,
                            maximumObservationAgeMs: null,
                        },
                        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: triggerDefinitionMaterial,
                        randomBytes: (length) => new Uint8Array(length).fill(6),
                    }),
                    ),
                }, {
                    triggerId: seeded.lifecycleBinding.triggerId,
                    triggerRevision: seeded.lifecycleBinding.triggerRevision,
                    envelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                        mode: "e2ee",
                        binding: seeded.lifecycleBinding,
                        definition: seeded.lifecycleDefinition,
                        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: triggerDefinitionMaterial,
                        randomBytes: (length) => new Uint8Array(length).fill(8),
                    })),
                }],
            },
            {
                automationId: seeded.conversationAutomation.id,
                expectedTemplateVersion: seeded.conversationAutomation.templateVersion,
                templateCiphertext: encryptedTemplate(
                    "replacement-encrypted-template-" + seeded.conversationAutomation.id,
                ),
                triggerDefinitionEnvelopes: [],
            },
        ],
        runs: [
            migrationItem({
                runId: seeded.eventRun.id,
                automationId: seeded.eventAutomation.id,
                expectedRunRevision: seeded.eventRun.revision,
                runKind: "pluginEvent",
                templateVersion: seeded.eventAutomation.templateVersion,
                retainsOccurrenceEvidence: true,
                resultEnvelope: seeded.eventRun.resultEnvelope,
                replyContextEnvelope: seeded.eventRun.replyContextEnvelope,
                failureDetailEnvelope: seeded.eventRun.errorMessage,
            }),
            migrationItem({
                runId: seeded.conversationRun.id,
                automationId: seeded.conversationAutomation.id,
                expectedRunRevision: seeded.conversationRun.revision,
                runKind: "conversation",
                templateVersion: seeded.conversationAutomation.templateVersion,
                retainsOccurrenceEvidence: true,
                resultEnvelope: seeded.conversationRun.resultEnvelope,
                replyContextEnvelope: seeded.conversationRun.replyContextEnvelope,
                failureDetailEnvelope: seeded.conversationRun.errorMessage,
            }),
            migrationItem({
                runId: seeded.scheduledRun.id,
                automationId: seeded.eventAutomation.id,
                expectedRunRevision: seeded.scheduledRun.revision,
                runKind: "scheduled",
                templateVersion: seeded.eventAutomation.templateVersion,
                retainsOccurrenceEvidence: false,
                resultEnvelope: seeded.scheduledRun.resultEnvelope,
                replyContextEnvelope: seeded.scheduledRun.replyContextEnvelope,
                failureDetailEnvelope: seeded.scheduledRun.errorMessage,
            }),
            migrationItem({
                runId: seeded.lifecycleRun.id,
                automationId: seeded.eventAutomation.id,
                expectedRunRevision: seeded.lifecycleRun.revision,
                runKind: "sessionLifecycle",
                templateVersion: seeded.eventAutomation.templateVersion,
                retainsOccurrenceEvidence: false,
                resultEnvelope: seeded.lifecycleRun.resultEnvelope,
                replyContextEnvelope: seeded.lifecycleRun.replyContextEnvelope,
                failureDetailEnvelope: seeded.lifecycleRun.errorMessage,
            }),
            migrationItem({
                runId: seeded.manualRun.id,
                automationId: seeded.eventAutomation.id,
                expectedRunRevision: seeded.manualRun.revision,
                runKind: "manual",
                templateVersion: seeded.eventAutomation.templateVersion,
                retainsOccurrenceEvidence: false,
                resultEnvelope: seeded.manualRun.resultEnvelope,
                replyContextEnvelope: seeded.manualRun.replyContextEnvelope,
                failureDetailEnvelope: seeded.manualRun.errorMessage,
            }),
        ],
    });
    if (directive.action !== "migrate") {
        throw new Error("Expected all-cause migration directive");
    }
    return directive;
}

function expectedMigratedRun(
    source: Readonly<{ id: string; revision: number }>,
    target: NonNullable<ReturnType<typeof buildDirective>["runs"]>[number],
) {
    return {
        id: source.id,
        revision: source.revision + 1,
        triggerEvidenceEnvelope: target.triggerEvidenceEnvelope,
        occurrenceEvidenceEqualityTag: target.occurrenceEvidenceEqualityTag,
        executionInputEnvelope: target.executionInputEnvelope,
        resultEnvelope: target.resultEnvelope,
        replyContextEnvelope: target.replyContextEnvelope,
        errorMessage: target.failureDetailEnvelope,
        summaryCiphertext: null,
    };
}

/**
 * The canonical all-cause retained-Run migration-participant assertion. Both
 * SQLite integration and the native DB-contract suite call this exact scenario.
 */
export async function assertAllCauseAutomationRunMigrationToE2ee(params?: Readonly<{
    onAccountCreated?: (accountId: string) => void;
}>) {
    const seeded = await seedAllCauseRuns(params?.onAccountCreated);
    const errorCode = "directory_approval_required";
    const errorMessage = "Directory creation requires approval: /fixtures/retained-directory";
    await db.automationRun.update({
        where: { id: seeded.scheduledRun.id },
        data: { state: "failed", errorCode, errorMessage },
    });
    const textOnlyRun = await db.automationRun.create({
        data: {
            automationId: seeded.eventAutomation.id,
            accountId: seeded.account.id, linkedAccountId: seeded.account.id,
            state: "failed",
            ...encodeAutomationRunCause({ kind: "manual", invokedAt: 1_723_247_202_000 }),
            scheduledAt: new Date("2026-08-10T10:08:00.000Z"),
            dueAt: new Date("2026-08-10T10:08:00.000Z"),
            finishedAt: new Date("2026-08-10T10:09:00.000Z"),
            errorCode,
            errorMessage,
        },
    });
    const directive = buildDirective(seeded);
    const targetsByRunId = new Map(directive.runs!.map((target) => [target.runId, target] as const));
    const eventTarget = targetsByRunId.get(seeded.eventRun.id)!;
    const conversationTarget = targetsByRunId.get(seeded.conversationRun.id)!;
    const scheduledTarget = targetsByRunId.get(seeded.scheduledRun.id)!;
    const lifecycleTarget = targetsByRunId.get(seeded.lifecycleRun.id)!;
    const manualTarget = targetsByRunId.get(seeded.manualRun.id)!;
    const templatesByAutomationId = new Map(
        directive.templates.map((template) => [template.automationId, template] as const),
    );
    const eventTemplate = templatesByAutomationId.get(seeded.eventAutomation.id)!;
    const conversationTemplate = templatesByAutomationId.get(seeded.conversationAutomation.id)!;
    await expect(inTx(async (tx) =>
        await migrateAutomationAccountEncryptionInTx({
            tx,
            accountId: seeded.account.id,
            toMode: "e2ee",
            directive,
        }),
    )).resolves.toEqual({ status: "applied" });

    await expect(db.automationRun.findUniqueOrThrow({
        where: { id: seeded.eventRun.id },
        select: runContentSelect,
    })).resolves.toEqual(expectedMigratedRun(seeded.eventRun, eventTarget!));
    await expect(db.automationRun.findUniqueOrThrow({
        where: { id: seeded.conversationRun.id },
        select: runContentSelect,
    })).resolves.toEqual(expectedMigratedRun(seeded.conversationRun, conversationTarget!));
    await expect.soft(db.automationRun.findUniqueOrThrow({
        where: { id: seeded.scheduledRun.id },
        select: runContentSelect,
    })).resolves.toEqual(expectedMigratedRun(seeded.scheduledRun, scheduledTarget!));
    const failedRuns = await db.automationRun.findMany({
        where: { id: { in: [seeded.scheduledRun.id, textOnlyRun.id] } },
        select: { state: true, errorCode: true, errorMessage: true },
    });
    expect(failedRuns).toEqual([
        { state: "failed", errorCode, errorMessage: null },
        { state: "failed", errorCode, errorMessage: null },
    ]);
    // A Session lifecycle Run is a full cause participant: its immutable
    // policy/request columns must survive the transition census, the staged
    // source match, and the exact cause-guarded update.
    await expect(db.automationRun.findUniqueOrThrow({
        where: { id: seeded.lifecycleRun.id },
        select: runContentSelect,
    })).resolves.toEqual(expectedMigratedRun(seeded.lifecycleRun, lifecycleTarget!));
    await expect(db.automationRun.findUniqueOrThrow({
        where: { id: seeded.manualRun.id },
        select: runContentSelect,
    })).resolves.toEqual(expectedMigratedRun(seeded.manualRun, manualTarget!));
    await expect(db.automation.findUniqueOrThrow({
        where: { id: seeded.eventAutomation.id },
        select: {
            templateCiphertext: true,
            templateVersion: true,
            triggers: {
                orderBy: { id: "asc" },
                select: { id: true, definitionEnvelope: true },
            },
        },
    })).resolves.toEqual({
        templateCiphertext: eventTemplate.templateCiphertext,
        templateVersion: seeded.eventAutomation.templateVersion + 1,
        triggers: [
            ...(eventTemplate.triggerDefinitionEnvelopes ?? []).map(({ triggerId, envelope }) => ({
                id: triggerId, definitionEnvelope: envelope,
            })),
            { id: "trigger-account-encryption-migration-schedule", definitionEnvelope: null },
        ],
    });
    await expect(db.automation.findUniqueOrThrow({
        where: { id: seeded.conversationAutomation.id },
        select: {
            templateCiphertext: true,
            templateVersion: true,
            triggers: { select: { definitionEnvelope: true } },
        },
    })).resolves.toEqual({
        templateCiphertext: conversationTemplate.templateCiphertext,
        templateVersion: seeded.conversationAutomation.templateVersion + 1,
        triggers: [],
    });
    await expect(inTx(async (tx) =>
        await matchAutomationAccountEncryptionMigrationPostStateInTx({
            tx,
            accountId: seeded.account.id,
            toMode: "e2ee",
            directive,
        }),
    )).resolves.toEqual({ status: "matched" });

}
