import { randomUUID } from "node:crypto";
import {
    admitAccountWritePolicy,
    sealEncryptedDataKeyEnvelopeV1,
    AccountEncryptionMigrateAutomationsDirectiveSchema,
    AutomationOccurrenceEvidenceEqualityTagV1Schema,
    AutomationPluginEventOccurrenceEvidenceV1Schema,
    type AutomationPluginEventOccurrenceEvidenceV1,
    AutomationRunPluginEventTriggerEvidenceV1Schema,
    AutomationTriggerIdSchema,
    deriveAutomationOccurrenceKeyV1,
    AutomationSourceSelectorIdV1Schema,
    sealAutomationTriggerDefinitionStoredEnvelopeV1,
    sealAutomationConversationReplyContextStoredEnvelopeV1,
    sealAutomationRunFailureDetailStoredEnvelopeV1,
    WorkflowAcceptedSnapshotStoredBindingV1Schema,
    WorkflowAcceptedSnapshotV1Schema,
    WorkflowCheckpointStoredBindingV1Schema,
    WorkflowCheckpointEnvelopeV1Schema,
    WorkflowFinalResultStoredBindingV1Schema,
    WorkflowFinalResultV1Schema,
    sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
    sealWorkflowCheckpointStoredEnvelopeV1,
    sealWorkflowFinalResultStoredEnvelopeV1,
    serializeAutomationRunExecutionRecipeV1,
    type PluginJsonValueV2,
} from "@happier-dev/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { verifyAccountContentKeyBindingForAccountPublicKey } from "@/app/encryption/accountContentKeyAdmission";
import { applyAccountEncryptionTransitionInTx } from "@/app/encryption/accountEncryptionTransition";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import {
    AutomationAccountEncryptionMigrationConflictError,
    applyAutomationAccountEncryptionTransitionStageInTx,
    inspectAutomationAccountEncryptionTransitionInTx,
    matchAutomationAccountEncryptionMigrationPostStateInTx,
    migrateAutomationAccountEncryptionInTx,
    validateAutomationAccountEncryptionTransitionStageInTx,
    type AutomationAccountEncryptionTransitionStageItem,
} from "./automationCrudService";
import { claimAutomationRun, heartbeatAutomationRun } from "./automationClaimService";
import { cancelAutomationRun } from "./automationRunService";
import { assertAllCauseAutomationRunMigrationToE2ee } from "./automationAccountEncryptionMigrationRuns.testkit";

const SOURCE_SELECTOR_ID = AutomationSourceSelectorIdV1Schema.parse(
    "8a2e26d2-5b2b-4e9b-a57f-68ca5e575dc7",
);
const E2EE_TAG = AutomationOccurrenceEvidenceEqualityTagV1Schema.parse(
    "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
);
const TRIGGER_DEFINITION_MATERIAL = {
    type: "dataKey" as const,
    machineKey: new Uint8Array(32).fill(9),
};

function buildTriggerDefinitionEnvelope(params: Readonly<{
    automationId: string;
    triggerId: string;
    triggerRevision: number;
    mode: "plain" | "e2ee";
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
        sourceSelectorId: SOURCE_SELECTOR_ID,
    };
    const definition: PluginJsonValueV2 = {
        v: 1,
        sourceInstanceId: "migration-repository",
        sourceConfig: { repositoryId: 42 },
        displayLabel: "Migration repository",
        filter: null,
        maximumObservationAgeMs: null,
    };
    return JSON.stringify(params.mode === "plain"
        ? sealAutomationTriggerDefinitionStoredEnvelopeV1({
            mode: "plain",
            binding,
            definition,
        })
        : sealAutomationTriggerDefinitionStoredEnvelopeV1({
            mode: "e2ee",
            binding,
            definition,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: TRIGGER_DEFINITION_MATERIAL,
            randomBytes: (length) => new Uint8Array(length).fill(6),
        }));
}

function buildPlainEventEvidence() {
    return {
        v: 1 as const,
        kind: "pluginEvent" as const,
        eventRef: {
            pluginId: "com.example.github",
            localId: "repository-event",
        },
        sourceSelectorId: SOURCE_SELECTOR_ID,
        occurrenceId: "migration-event-1",
        occurredAt: 1_724_000_000_000,
        payload: { action: "opened", repository: { id: 42 } },
    };
}

function buildPlainConversationEvidence() {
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

function buildPlainTemplate(prompt: string): string {
    return JSON.stringify({
        kind: "happier_automation_template_plain_v1",
        payload: { prompt },
    });
}

function buildEncryptedTemplate(ciphertext: string): string {
    return JSON.stringify({
        kind: "happier_automation_template_encrypted_v1",
        payloadCiphertext: ciphertext,
    });
}

function buildStrictExecutionInput(recipe: unknown): string {
    const serialized = serializeAutomationRunExecutionRecipeV1(recipe);
    if (serialized.kind !== "available") {
        throw new Error("Migration fixture must use a valid strict Run recipe");
    }
    return serialized.serialized;
}

function strictRunTarget() {
    return {
        kind: "newSession" as const,
        spawn: {
            executionTarget: {
                serverId: "server-account-encryption-migration",
                machineId: "machine-account-encryption-migration",
            },
            directory: { kind: "path" as const, path: "/tmp/account-encryption-migration" },
            agentTarget: {
                kind: "agent" as const,
                identity: {
                    pluginId: "happier.agent.codex",
                    localId: "codex",
                },
            },
        },
    };
}

function buildStrictPlainExecutionInput(params: Readonly<{
    templateVersion: number;
    prompt: string;
    evidence:
        | AutomationPluginEventOccurrenceEvidenceV1
        | ReturnType<typeof buildPlainConversationEvidence>
        | null;
    assignmentMachineIds?: readonly string[];
}>): string {
    const evidence = params.evidence?.kind === "pluginEvent"
        ? AutomationRunPluginEventTriggerEvidenceV1Schema.parse({
            ...params.evidence,
            sourceInstanceId: "migration-repository",
            sourceContractVersion: 1,
            observationReceivedAt: params.evidence.occurredAt,
            filter: { version: null, result: "matched" },
        })
        : params.evidence;
    return buildStrictExecutionInput({
        v: 1,
        templateVersion: params.templateVersion,
        template: { t: "plain", v: { v: 1, prompt: params.prompt } },
        triggerEvidence: evidence === null
            ? null
            : { t: "plain", v: evidence },
        target: strictRunTarget(),
        assignmentMachineIds: [...(params.assignmentMachineIds ?? [])],
    });
}

function buildStrictEncryptedExecutionInput(params: Readonly<{
    runId: string;
    templateVersion: number;
    retainsOccurrenceEvidence: boolean;
}>): string {
    return buildStrictExecutionInput({
        v: 1,
        templateVersion: params.templateVersion,
        template: {
            t: "encrypted",
            c: "replacement-encrypted-execution-input-" + params.runId,
        },
        triggerEvidence: params.retainsOccurrenceEvidence
            ? {
                t: "encrypted",
                c: "replacement-encrypted-evidence-" + params.runId,
            }
            : null,
        target: strictRunTarget(),
        assignmentMachineIds: ["machine-account-encryption-migration"],
    });
}

function buildPlainResultEnvelope(params: Readonly<{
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

function buildPlainReplyContextEnvelope(params: Readonly<{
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

const WORKFLOW_TRANSITION_MATERIAL = {
    type: "dataKey" as const,
    machineKey: new Uint8Array(32).fill(23),
};
const workflowTransitionRandomBytes = (length: number) =>
    new Uint8Array(length).fill(29);
const WORKFLOW_TRANSITION_RUN_DATA_KEY = new Uint8Array(32).fill(31);
const workflowTransitionDefinition = {
    version: 1 as const,
    inputs: [],
    defaults: {},
    blocks: [{
        kind: "step" as const,
        id: "step-1",
        document: { text: "Run the transition fixture", references: [], attachments: [] },
        input: [],
        result: { kind: "text" as const },
    }],
};

function workflowTransitionSealMode(mode: "plain" | "e2ee") {
    return mode === "plain"
        ? { mode } as const
        : {
            mode,
            writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null }),
            material: WORKFLOW_TRANSITION_MATERIAL,
            randomBytes: workflowTransitionRandomBytes,
        } as const;
}

function buildWorkflowStoredEnvelope(params: Readonly<{
    mode: "plain" | "e2ee";
    kind:
        | "workflow_accepted_snapshot"
        | "workflow_checkpoint"
        | "workflow_final_result";
    binding: Readonly<Record<string, unknown>>;
    content: unknown;
}>): string {
    const mode = params.mode === "plain" ? { mode: params.mode } as const : {
        mode: params.mode,
        runDataKey: WORKFLOW_TRANSITION_RUN_DATA_KEY,
        randomBytes: workflowTransitionRandomBytes,
    } as const;
    switch (params.kind) {
        case "workflow_accepted_snapshot": return JSON.stringify(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
            ...mode,
            binding: WorkflowAcceptedSnapshotStoredBindingV1Schema.parse(params.binding),
            acceptedSnapshot: WorkflowAcceptedSnapshotV1Schema.parse(params.content),
        }));
        case "workflow_checkpoint": return JSON.stringify(sealWorkflowCheckpointStoredEnvelopeV1({
            ...mode,
            binding: WorkflowCheckpointStoredBindingV1Schema.parse(params.binding),
            checkpoint: WorkflowCheckpointEnvelopeV1Schema.parse(params.content),
        }));
        case "workflow_final_result": return JSON.stringify(sealWorkflowFinalResultStoredEnvelopeV1({
            ...mode,
            binding: WorkflowFinalResultStoredBindingV1Schema.parse(params.binding),
            finalResult: WorkflowFinalResultV1Schema.parse(params.content),
        }));
    }
}

function buildWorkflowAcceptedSnapshotEnvelope(params: Readonly<{
    mode: "plain" | "e2ee";
    accountId: string;
    runId: string;
    machineId: string;
    origin: { kind: "direct" } | { kind: "automation"; automationId: string };
}>): string {
    const binding = {
                v: 1,
                purpose: "accepted_snapshot",
                accountId: params.accountId,
                runId: params.runId,
            } as const;
    return buildWorkflowStoredEnvelope({
        mode: params.mode,
        kind: "workflow_accepted_snapshot",
        binding,
        content: {
                definition: workflowTransitionDefinition,
                authoredDefinition: workflowTransitionDefinition,
                metadata: null,
                startedBy: params.origin.kind === "automation" ? "trigger" : "user",
                workDepth: 0,
                materializedLeaves: [],
                frozenChildren: {},
                source: params.origin.kind === "automation"
                    ? { kind: "automation", automationId: params.origin.automationId }
                    : { kind: "inline" },
                inputs: {},
                machineId: params.machineId,
                executionTarget: { kind: "session" },
                workspaceTarget: {
                    project: {
                        machineId: params.machineId,
                        directory: "/repo",
                        checkoutRootPath: "/repo",
                    },
                },
                ...(params.origin.kind === "direct"
                    ? { origin: params.origin }
                    : {}),
                authorization: {
                    admittedPermissionCeiling: "default",
                    principal: { kind: "host" },
                },
        },
    });
}

function buildWorkflowCheckpointEnvelope(params: Readonly<{
    mode: "plain" | "e2ee";
    accountId: string;
    runId: string;
}>): string {
    const binding = {
                v: 1,
                purpose: "checkpoint",
                accountId: params.accountId,
                runId: params.runId,
            } as const;
    return buildWorkflowStoredEnvelope({
        mode: params.mode,
        kind: "workflow_checkpoint",
        binding,
        content: {
                kind: "happier.workflow-checkpoint.v1",
                rootRecordId: `root-${params.runId}`,
                nextSequence: "1",
                frontier: { nextBlockOrdinal: 1, paused: false },
        },
    });
}

function buildWorkflowFinalResultEnvelope(params: Readonly<{
    mode: "plain" | "e2ee";
    accountId: string;
    runId: string;
}>): string {
    const binding = {
                v: 1,
                purpose: "final_result",
                accountId: params.accountId,
                runId: params.runId,
            } as const;
    return buildWorkflowStoredEnvelope({
        mode: params.mode,
        kind: "workflow_final_result",
        binding,
        content: {
                kind: "happier.workflow-final-result.v1",
                result: { kind: "text", value: "transition complete" },
                producerInvocation: { recordId: "workflow-final-producer" },
        },
    });
}

function buildWorkflowDefinitionEnvelope(mode: "plain" | "e2ee"): string {
    return mode === "plain"
        ? JSON.stringify({ t: "plain", v: { inlineDefinition: workflowTransitionDefinition,
            workspace: { directory: "/repo" }, executionTarget: { kind: "session" } } })
        : JSON.stringify({ t: "encrypted", c: "workflow-definition-ciphertext" });
}

function buildWorkflowTransitionReplyContextEnvelope(params: Readonly<{
    mode: "plain" | "e2ee";
    automationId: string;
    occurrenceKey: ReturnType<typeof deriveAutomationOccurrenceKeyV1>;
}>): string {
    return JSON.stringify(sealAutomationConversationReplyContextStoredEnvelopeV1({
        ...workflowTransitionSealMode(params.mode),
        correspondence: {
            automationId: params.automationId,
            occurrenceKey: params.occurrenceKey,
        },
        opaqueContext: { conversationId: "workflow-transition-conversation" },
    }));
}

function buildWorkflowTransitionFailureDetailEnvelope(params: Readonly<{
    mode: "plain" | "e2ee";
    automationId: string;
    runId: string;
}>): string {
    return JSON.stringify(sealAutomationRunFailureDetailStoredEnvelopeV1({
        ...workflowTransitionSealMode(params.mode),
        correspondence: {
            automationId: params.automationId,
            runId: params.runId,
        },
        detail: "workflow transition failure detail",
    }));
}

const migrationRunContentSelect = {
    id: true,
    revision: true,
    triggerEvidenceEnvelope: true,
    occurrenceEvidenceEqualityTag: true,
    executionInputEnvelope: true,
    resultEnvelope: true,
    replyContextEnvelope: true,
    summaryCiphertext: true,
} as const;

async function seedAutomationRuns() {
    const account = await db.account.create({
        data: { encryptionMode: "plain" },
        select: { id: true },
    });
    const eventAutomationId = "automation-account-encryption-migration-event";
    const eventTriggerId = "trigger-account-encryption-migration-event";
    const scheduleTriggerId = "trigger-account-encryption-migration-schedule";
    const eventAutomation = await db.automation.create({
        data: {
            id: eventAutomationId,
            accountId: account.id,
            name: "Event evidence migration",
            enabled: false,
            triggers: {
                create: [
                    {
                        id: eventTriggerId,
                        kind: "pluginEvent",
                        eventPluginId: "com.example.github",
                        eventLocalId: "repository-event",
                        sourceSelectorId: SOURCE_SELECTOR_ID,
                        sourceContractVersion: 1,
                        observationTransport: "checkpointedPull",
                        definitionEnvelope: buildTriggerDefinitionEnvelope({
                            automationId: eventAutomationId,
                            triggerId: eventTriggerId,
                            triggerRevision: 0,
                            mode: "plain",
                        }),
                    },
                    {
                        id: scheduleTriggerId,
                        kind: "schedule",
                        scheduleKind: "interval",
                        everyMs: 60_000,
                    },
                ],
            },
            targetType: "new_session",
            templateCiphertext: buildPlainTemplate("migrate Event Run"),
            templateVersion: 4,
        },
        select: {
            id: true,
            templateVersion: true,
            templateCiphertext: true,
            triggers: { select: { id: true, kind: true, revision: true } },
        },
    });
    const eventTrigger = eventAutomation.triggers.find(
        (trigger) => trigger.id === eventTriggerId,
    );
    const scheduleTrigger = eventAutomation.triggers.find(
        (trigger) => trigger.id === scheduleTriggerId,
    );
    if (!eventTrigger || !scheduleTrigger) {
        throw new Error("Missing exact seeded Automation triggers");
    }
    const conversationAutomationId = "automation-account-encryption-migration-conversation";
    const conversationAutomation = await db.automation.create({
        data: {
            id: conversationAutomationId,
            accountId: account.id,
            name: "Conversation evidence migration",
            enabled: false,
            // Conversation is a direct Run cause, so no trigger row is needed.
            targetType: "new_session",
            templateCiphertext: buildPlainTemplate("migrate Conversation Run"),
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
    const eventEvidence = buildPlainEventEvidence();
    const eventRunId = "run-account-encryption-event";
    const eventRun = await db.automationRun.create({
        data: {
            id: eventRunId,
            automationId: eventAutomation.id,
            accountId: account.id,
            state: "queued",
            triggerId: eventTrigger.id,
            causeKind: "trigger",
            causeTriggerKind: "pluginEvent",
            causeTriggerRevision: eventTrigger.revision,
            causeEventPluginId: "com.example.github",
            causeEventLocalId: "repository-event",
            causeOccurredAt: new Date(eventEvidence.occurredAt),
            occurrenceKey: deriveAutomationOccurrenceKeyV1({
                triggerId: eventTrigger.id,
                evidence: eventEvidence,
            }),
            occurrenceEvidenceEqualityTag: null,
            causeSourceSelectorId: SOURCE_SELECTOR_ID,
            triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: eventEvidence }),
            executionInputEnvelope: buildStrictPlainExecutionInput({
                templateVersion: eventAutomation.templateVersion,
                prompt: "migrate Event Run",
                evidence: eventEvidence,
            }),
            resultEnvelope: buildPlainResultEnvelope({
                accountId: account.id,
                automationId: eventAutomation.id,
                runId: eventRunId,
                handoffId: "handoff-account-encryption-event",
            }),
            scheduledAt: new Date("2026-08-10T10:00:00.000Z"),
            dueAt: new Date("2026-08-10T10:00:00.000Z"),
            assignments: { create: [{ machineId: replyMachine.id, priority: 0 }] },
        },
        select: migrationRunContentSelect,
    });
    const conversationEvidence = buildPlainConversationEvidence();
    const conversationRunEvidence = {
        ...conversationEvidence,
        observationReceivedAt: conversationEvidence.occurredAt,
    };
    const conversationRunId = "run-account-encryption-conversation";
    const conversationCorrespondence = {
        accountId: account.id,
        automationId: conversationAutomation.id,
        runId: conversationRunId,
        handoffId: "handoff-account-encryption-conversation",
    };
    const conversationOccurrenceKey = deriveAutomationOccurrenceKeyV1(conversationEvidence);
    const conversationRun = await db.automationRun.create({
        data: {
            id: conversationRunId,
            automationId: conversationAutomation.id,
            accountId: account.id,
            state: "succeeded",
            triggerId: null,
            causeKind: "conversation",
            legacyManualIdempotencyKey: null,
            causeOccurredAt: new Date(conversationEvidence.occurredAt),
            occurrenceKey: conversationOccurrenceKey,
            occurrenceEvidenceEqualityTag: null,
            triggerEvidenceEnvelope: JSON.stringify({
                t: "plain",
                v: conversationEvidence,
            }),
            executionInputEnvelope: buildStrictPlainExecutionInput({
                templateVersion: conversationAutomation.templateVersion,
                prompt: "migrate Conversation Run",
                evidence: conversationRunEvidence,
                assignmentMachineIds: [replyMachine.id],
            }),
            resultEnvelope: buildPlainResultEnvelope(conversationCorrespondence),
            replyContextEnvelope: buildPlainReplyContextEnvelope(
                {
                    automationId: conversationCorrespondence.automationId,
                    occurrenceKey: conversationOccurrenceKey,
                },
            ),
            replyHandoffActionPluginId: "happier.channels",
            replyHandoffActionLocalId: "automation/result-deliver-v1",
            replyHandoffTargetMachineId: replyMachine.id,
            replyHandoffTargetMachineInstallationId:
                "installation-account-encryption-migration",
            replyHandoffTargetMaterializationId:
                "materialization-account-encryption-migration",
            replyHandoffId: conversationCorrespondence.handoffId,
            replyHandoffState: "accepted",
            scheduledAt: new Date("2026-08-10T10:01:00.000Z"),
            dueAt: new Date("2026-08-10T10:01:00.000Z"),
            finishedAt: new Date("2026-08-10T10:02:00.000Z"),
            assignments: { create: [{ machineId: replyMachine.id, priority: 0 }] },
        },
        select: migrationRunContentSelect,
    });
    const scheduledRun = await db.automationRun.create({
        data: {
            id: "run-account-encryption-scheduled",
            automationId: eventAutomation.id,
            accountId: account.id,
            state: "queued",
            triggerId: scheduleTrigger.id,
            causeKind: "trigger",
            causeTriggerKind: "schedule",
            causeTriggerRevision: scheduleTrigger.revision,
            causeOccurredAt: new Date("2026-08-10T10:03:00.000Z"),
            causeScheduledFor: new Date("2026-08-10T10:03:00.000Z"),
            occurrenceKey: deriveAutomationOccurrenceKeyV1({
                triggerId: scheduleTrigger.id,
                evidence: {
                    v: 1,
                    kind: "schedule",
                    scheduledFor: new Date("2026-08-10T10:03:00.000Z").getTime(),
                },
            }),
            executionInputEnvelope: buildStrictPlainExecutionInput({
                templateVersion: eventAutomation.templateVersion,
                prompt: "migrate Event Run",
                evidence: null,
                assignmentMachineIds: [replyMachine.id],
            }),
            scheduledAt: new Date("2026-08-10T10:03:00.000Z"),
            dueAt: new Date("2026-08-10T10:03:00.000Z"),
            assignments: { create: [{ machineId: replyMachine.id, priority: 0 }] },
        },
        select: migrationRunContentSelect,
    });
    const manualRun = await db.automationRun.create({
        data: {
            id: "run-account-encryption-manual",
            automationId: eventAutomation.id,
            accountId: account.id,
            state: "succeeded",
            triggerId: null,
            causeKind: "manual",
            causeOccurredAt: new Date(1_723_247_201_000),
            executionInputEnvelope: buildStrictPlainExecutionInput({
                templateVersion: eventAutomation.templateVersion,
                prompt: "migrate Event Run",
                evidence: null,
                assignmentMachineIds: [replyMachine.id],
            }),
            resultEnvelope: JSON.stringify({
                t: "legacySummaryCiphertext",
                c: "manual-predecessor-summary",
            }),
            summaryCiphertext: "manual-predecessor-summary",
            scheduledAt: new Date("2026-08-10T10:04:00.000Z"),
            dueAt: new Date("2026-08-10T10:04:00.000Z"),
            finishedAt: new Date("2026-08-10T10:05:00.000Z"),
            assignments: { create: [{ machineId: replyMachine.id, priority: 0 }] },
        },
        select: migrationRunContentSelect,
    });

    return {
        account,
        eventAutomation,
        eventTrigger,
        scheduleTrigger,
        conversationAutomation,
        eventRun,
        conversationRun,
        scheduledRun,
        manualRun,
    };
}

function buildEncryptedRunMigrationItem(params: Readonly<{
    runId: string;
    expectedRunRevision: number;
    runKind: "pluginEvent" | "conversation" | "scheduled" | "manual";
    templateVersion: number;
    retainsOccurrenceEvidence: boolean;
    resultEnvelope: string | null;
    replyContextEnvelope: string | null;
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
        occurrenceEvidenceEqualityTag: params.retainsOccurrenceEvidence
            ? E2EE_TAG
            : null,
        executionInputEnvelope: buildStrictEncryptedExecutionInput({
            runId: params.runId,
            templateVersion: params.templateVersion,
            retainsOccurrenceEvidence: params.retainsOccurrenceEvidence,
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
        failureDetailEnvelope: null,
    };
}

function buildDirective(params: Readonly<{
    automations: ReadonlyArray<{
        automationId: string;
        expectedTemplateVersion: number;
        triggerDefinitionEnvelopes?: ReadonlyArray<{
            triggerId: string;
            triggerRevision: number;
            envelope: string;
        }>;
    }>;
    runs?: ReadonlyArray<ReturnType<typeof buildEncryptedRunMigrationItem>>;
}>) {
    const directive = AccountEncryptionMigrateAutomationsDirectiveSchema.parse({
        action: "migrate",
        templates: params.automations.map((automation) => ({
            automationId: automation.automationId,
            expectedTemplateVersion: automation.expectedTemplateVersion,
            templateCiphertext: JSON.stringify({
                kind: "happier_automation_template_encrypted_v1",
                payloadCiphertext:
                    "replacement-encrypted-template-" + automation.automationId,
            }),
            triggerDefinitionEnvelopes: automation.triggerDefinitionEnvelopes ?? [],
        })),
        runs: params.runs ?? [],
    });
    if (directive.action !== "migrate") {
        throw new Error("Expected the migration fixture to parse as a migrate directive");
    }
    return directive;
}

async function createPlainPluginEventAutomation(params: Readonly<{
    accountId: string;
    automationId: string;
    enabled: boolean;
    deletedAt?: Date | null;
    triggerEnabled?: boolean;
}>) {
    const triggerId = `${params.automationId}-event-trigger`;
    return await db.automation.create({
        data: {
            id: params.automationId,
            accountId: params.accountId,
            name: "Catalog revision migration " + params.automationId,
            enabled: params.enabled,
            deletedAt: params.deletedAt ?? null,
            triggers: {
                create: {
                    id: triggerId,
                    kind: "pluginEvent",
                    enabled: params.triggerEnabled ?? true,
                    eventPluginId: "com.example.github",
                    eventLocalId: "repository-event",
                    sourceSelectorId: SOURCE_SELECTOR_ID,
                    sourceContractVersion: 1,
                    observationTransport: "checkpointedPull",
                    definitionEnvelope: buildTriggerDefinitionEnvelope({
                        automationId: params.automationId,
                        triggerId,
                        triggerRevision: 0,
                        mode: "plain",
                    }),
                },
            },
            targetType: "new_session",
            templateCiphertext: buildPlainTemplate(
                "catalog revision migration " + params.automationId,
            ),
            templateVersion: 1,
        },
        select: {
            id: true,
            templateVersion: true,
            triggers: { select: { id: true, revision: true } },
        },
    });
}

function buildPluginEventMigrationItem(params: Readonly<{
    id: string;
    templateVersion: number;
    triggers: ReadonlyArray<{ id: string; revision: number }>;
}>) {
    const triggerId = `${params.id}-event-trigger`;
    const trigger = params.triggers.find((candidate) => candidate.id === triggerId);
    if (!trigger) {
        throw new Error(`Missing exact Event trigger ${triggerId}`);
    }
    return {
        automationId: params.id,
        expectedTemplateVersion: params.templateVersion,
        triggerDefinitionEnvelopes: [{
            triggerId: trigger.id,
            triggerRevision: trigger.revision,
            envelope: buildTriggerDefinitionEnvelope({
                automationId: params.id,
                triggerId: trigger.id,
                triggerRevision: trigger.revision,
                mode: "e2ee",
            }),
        }],
    };
}

function buildMigrationDirectiveForSeed(
    seeded: Awaited<ReturnType<typeof seedAutomationRuns>>,
) {
    return buildDirective({
        automations: [
            {
                automationId: seeded.eventAutomation.id,
                expectedTemplateVersion: seeded.eventAutomation.templateVersion,
                triggerDefinitionEnvelopes: [{
                    triggerId: seeded.eventTrigger.id,
                    triggerRevision: seeded.eventTrigger.revision,
                    envelope: buildTriggerDefinitionEnvelope({
                        automationId: seeded.eventAutomation.id,
                        triggerId: seeded.eventTrigger.id,
                        triggerRevision: seeded.eventTrigger.revision,
                        mode: "e2ee",
                    }),
                }],
            },
            {
                automationId: seeded.conversationAutomation.id,
                expectedTemplateVersion:
                    seeded.conversationAutomation.templateVersion,
            },
        ],
        runs: [
            buildEncryptedRunMigrationItem({
                runId: seeded.eventRun.id,
                expectedRunRevision: seeded.eventRun.revision,
                runKind: "pluginEvent",
                templateVersion: seeded.eventAutomation.templateVersion,
                retainsOccurrenceEvidence: true,
                resultEnvelope: seeded.eventRun.resultEnvelope,
                replyContextEnvelope: seeded.eventRun.replyContextEnvelope,
            }),
            buildEncryptedRunMigrationItem({
                runId: seeded.conversationRun.id,
                expectedRunRevision: seeded.conversationRun.revision,
                runKind: "conversation",
                templateVersion: seeded.conversationAutomation.templateVersion,
                retainsOccurrenceEvidence: true,
                resultEnvelope: seeded.conversationRun.resultEnvelope,
                replyContextEnvelope: seeded.conversationRun.replyContextEnvelope,
            }),
            buildEncryptedRunMigrationItem({
                runId: seeded.scheduledRun.id,
                expectedRunRevision: seeded.scheduledRun.revision,
                runKind: "scheduled",
                templateVersion: seeded.eventAutomation.templateVersion,
                retainsOccurrenceEvidence: false,
                resultEnvelope: seeded.scheduledRun.resultEnvelope,
                replyContextEnvelope: seeded.scheduledRun.replyContextEnvelope,
            }),
            buildEncryptedRunMigrationItem({
                runId: seeded.manualRun.id,
                expectedRunRevision: seeded.manualRun.revision,
                runKind: "manual",
                templateVersion: seeded.eventAutomation.templateVersion,
                retainsOccurrenceEvidence: false,
                resultEnvelope: seeded.manualRun.resultEnvelope,
                replyContextEnvelope: seeded.manualRun.replyContextEnvelope,
            }),
        ],
    });
}

describe("Automation account-encryption Run migration directive", () => {
    it("uses a monotonic Run revision rather than a timestamp witness", () => {
        const baseRun = {
            runId: "run-1",
            triggerEvidenceEnvelope: JSON.stringify({
                t: "encrypted",
                c: "replacement-encrypted-evidence",
            }),
            occurrenceEvidenceEqualityTag: E2EE_TAG,
            executionInputEnvelope: null,
            resultEnvelope: null,
            replyContextEnvelope: null,
            failureDetailEnvelope: null,
        };

        expect({
            revision: AccountEncryptionMigrateAutomationsDirectiveSchema.safeParse({
                action: "migrate",
                templates: [],
                runs: [{ ...baseRun, expectedRunRevision: 0 }],
            }).success,
            timestamp: AccountEncryptionMigrateAutomationsDirectiveSchema.safeParse({
                action: "migrate",
                templates: [],
                runs: [{ ...baseRun, expectedUpdatedAt: 0 }],
            }).success,
        }).toEqual({ revision: true, timestamp: false });
    });
});

describe("Automation account-encryption Run migration (integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-automation-account-encryption-runs-",
            env: { HAPPIER_SQL_TELEMETRY: "1" },
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.automationEventCatalogState.deleteMany(),
            () => db.automationRunEvent.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automationAssignment.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("rejects mode-incompatible inherited Workflow Run content before mutating either origin", async () => {
        const results: Array<{ status: string }> = [];
        for (const [fromMode, toMode] of [
            ["plain", "e2ee"],
            ["e2ee", "plain"],
        ] as const) {
            const account = await db.account.create({
                data: fromMode === "plain"
                    ? { encryptionMode: "plain" }
                    : { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" },
                select: { id: true },
            });
            const automation = await db.automation.create({
                data: {
                    accountId: account.id,
                    name: `Workflow transition ${fromMode}`,
                    enabled: false,
                    targetType: "new_session",
                    templateCiphertext: fromMode === "plain"
                        ? buildPlainTemplate("workflow transition")
                        : buildEncryptedTemplate("workflow-transition-template"),
                    templateVersion: 1,
                },
                select: { id: true },
            });
            const baseEvidence = buildPlainConversationEvidence();
            const evidenceFor = (index: number) => ({
                ...baseEvidence,
                occurrenceId: `${baseEvidence.occurrenceId}-${index}`,
            });
            const machineId = `machine-workflow-transition-${fromMode}`;
            const automationCases = [
                "triggerEvidenceEnvelope",
                "occurrenceEvidenceEqualityTag",
                "executionInputEnvelope",
                "replyContextEnvelope",
                "failureDetailEnvelope",
            ] as const;
            const runIds = [
                ...automationCases.map(() => randomUUID()),
                randomUUID(),
            ];
            const sourceAutomationContent = (runId: string, index: number) => {
                const evidence = evidenceFor(index);
                const occurrenceKey = deriveAutomationOccurrenceKeyV1(evidence);
                return {
                triggerEvidenceEnvelope: fromMode === "plain"
                    ? JSON.stringify({ t: "plain", v: evidence })
                    : JSON.stringify({ t: "encrypted", c: "workflow-trigger-evidence" }),
                occurrenceEvidenceEqualityTag: fromMode === "plain" ? null : E2EE_TAG,
                executionInputEnvelope: buildWorkflowDefinitionEnvelope(fromMode),
                workflowAcceptedSnapshotEnvelope: buildWorkflowAcceptedSnapshotEnvelope({
                    mode: fromMode,
                    accountId: account.id,
                    runId,
                    machineId,
                    origin: { kind: "automation", automationId: automation.id },
                }),
                workflowCheckpointEnvelope: buildWorkflowCheckpointEnvelope({
                    mode: fromMode,
                    accountId: account.id,
                    runId,
                }),
                resultEnvelope: buildWorkflowFinalResultEnvelope({
                    mode: fromMode,
                    accountId: account.id,
                    runId,
                }),
                replyContextEnvelope: buildWorkflowTransitionReplyContextEnvelope({
                    mode: fromMode,
                    automationId: automation.id,
                    occurrenceKey,
                }),
                failureDetailEnvelope: buildWorkflowTransitionFailureDetailEnvelope({
                    mode: fromMode,
                    automationId: automation.id,
                    runId,
                }),
                summaryCiphertext: null,
                };
            };
            for (const [index, field] of automationCases.entries()) {
                const runId = runIds[index]!;
                const evidence = evidenceFor(index);
                const occurrenceKey = deriveAutomationOccurrenceKeyV1(evidence);
                const source = sourceAutomationContent(runId, index);
                await db.automationRun.create({
                    data: {
                        id: runId,
                        accountId: account.id,
                        automationId: automation.id,
                        originKind: "automation",
                        state: "running",
                        causeKind: "conversation",
                        causeOccurredAt: new Date(evidence.occurredAt),
                        occurrenceKey,
                        triggerEvidenceEnvelope: source.triggerEvidenceEnvelope,
                        occurrenceEvidenceEqualityTag: source.occurrenceEvidenceEqualityTag,
                        executionInputEnvelope: source.executionInputEnvelope,
                        workflowAcceptedSnapshotEnvelope:
                            source.workflowAcceptedSnapshotEnvelope,
                        workflowCheckpointEnvelope: source.workflowCheckpointEnvelope,
                        workflowCustodyState: "pending",
                        resultEnvelope: source.resultEnvelope,
                        replyContextEnvelope: source.replyContextEnvelope,
                        replyHandoffActionPluginId: "happier.channels",
                        replyHandoffActionLocalId: "automation/result-deliver-v1",
                        replyHandoffTargetMachineId: machineId,
                        replyHandoffTargetMachineInstallationId:
                            `installation-workflow-transition-${fromMode}`,
                        replyHandoffTargetMaterializationId:
                            `materialization-workflow-transition-${fromMode}`,
                        replyHandoffId: `handoff-${runId}`,
                        replyHandoffState: "awaitingResult",
                        errorMessage: source.failureDetailEnvelope,
                        scheduledAt: new Date(evidence.occurredAt),
                        dueAt: new Date(evidence.occurredAt),
                    },
                });
            }
            const directRunId = runIds.at(-1)!;
            const directAcceptedSource = buildWorkflowAcceptedSnapshotEnvelope({
                mode: fromMode,
                accountId: account.id,
                runId: directRunId,
                machineId,
                origin: { kind: "direct" },
            });
            await db.automationRun.create({
                data: {
                    id: directRunId,
                    accountId: account.id,
                    automationId: null,
                    originKind: "direct",
                    causeKind: null,
                    state: "running",
                    executionInputEnvelope: directAcceptedSource,
                    workflowAcceptedSnapshotEnvelope: directAcceptedSource,
                    workflowCheckpointEnvelope: buildWorkflowCheckpointEnvelope({
                        mode: fromMode,
                        accountId: account.id,
                        runId: directRunId,
                    }),
                    workflowCustodyState: "pending",
                    resultEnvelope: buildWorkflowFinalResultEnvelope({
                        mode: fromMode,
                        accountId: account.id,
                        runId: directRunId,
                    }),
                    scheduledAt: new Date(baseEvidence.occurredAt),
                    dueAt: new Date(baseEvidence.occurredAt),
                },
            });
            const before = await db.automationRun.findMany({
                where: { id: { in: runIds } },
                orderBy: { id: "asc" },
                select: {
                    id: true,
                    revision: true,
                    triggerEvidenceEnvelope: true,
                    occurrenceEvidenceEqualityTag: true,
                    executionInputEnvelope: true,
                    workflowAcceptedSnapshotEnvelope: true,
                    workflowCheckpointEnvelope: true,
                    resultEnvelope: true,
                    replyContextEnvelope: true,
                    errorMessage: true,
                },
            });
            const inspected = await inTx(async (tx) =>
                await inspectAutomationAccountEncryptionTransitionInTx({
                    tx,
                    accountId: account.id,
                    sourceMode: fromMode,
                }),
            );
            expect(inspected.status).toBe("complete");
            if (inspected.status !== "complete") {
                throw new Error("Expected a complete Workflow Run transition census");
            }
            const runItems = new Map(inspected.page.items
                .filter((item) => item.kind === "run")
                .map((item) => [item.runId, item]));
            for (const [index, field] of automationCases.entries()) {
                const runId = runIds[index]!;
                const evidence = evidenceFor(index);
                const occurrenceKey = deriveAutomationOccurrenceKeyV1(evidence);
                const item = runItems.get(runId);
                if (
                    !item
                    || item.kind !== "run"
                    || item.origin.kind !== "automation"
                    || !("cause" in item)
                ) {
                    throw new Error(`Missing Automation Workflow Run ${runId}`);
                }
                const target = sourceAutomationContent(runId, index);
                const targetModeContent = {
                    ...target,
                    triggerEvidenceEnvelope: toMode === "plain"
                        ? JSON.stringify({ t: "plain", v: evidence })
                        : JSON.stringify({ t: "encrypted", c: "target-workflow-trigger-evidence" }),
                    occurrenceEvidenceEqualityTag: toMode === "plain" ? null : E2EE_TAG,
                    executionInputEnvelope: buildWorkflowDefinitionEnvelope(toMode),
                    workflowAcceptedSnapshotEnvelope: buildWorkflowAcceptedSnapshotEnvelope({
                        mode: toMode,
                        accountId: account.id,
                        runId,
                        machineId,
                        origin: { kind: "automation", automationId: automation.id },
                    }),
                    workflowCheckpointEnvelope: buildWorkflowCheckpointEnvelope({
                        mode: toMode,
                        accountId: account.id,
                        runId,
                    }),
                    resultEnvelope: buildWorkflowFinalResultEnvelope({
                        mode: toMode,
                        accountId: account.id,
                        runId,
                    }),
                    replyContextEnvelope: buildWorkflowTransitionReplyContextEnvelope({
                        mode: toMode,
                        automationId: automation.id,
                        occurrenceKey,
                    }),
                    failureDetailEnvelope: buildWorkflowTransitionFailureDetailEnvelope({
                        mode: toMode,
                        automationId: automation.id,
                        runId,
                    }),
                };
                const invalidTarget = { ...targetModeContent, [field]: target[field] };
                results.push(await inTx(async (tx) =>
                    await applyAutomationAccountEncryptionTransitionStageInTx({
                        tx,
                        accountId: account.id,
                        fromMode,
                        toMode,
                        items: [{
                            kind: "run",
                            runId,
                            origin: item.origin,
                            expectedRevision: item.revision,
                            cause: item.cause,
                            source: item.source,
                            target: invalidTarget,
                        }],
                    }),
                ).catch(() => ({ status: "threw" })));
            }
            const directItem = runItems.get(directRunId);
            if (
                !directItem
                || directItem.kind !== "run"
                || directItem.origin.kind !== "direct"
                || "cause" in directItem
            ) {
                throw new Error(`Missing direct Workflow Run ${directRunId}`);
            }
            const directAcceptedTarget = buildWorkflowAcceptedSnapshotEnvelope({
                mode: toMode,
                accountId: account.id,
                runId: directRunId,
                machineId,
                origin: { kind: "direct" },
            });
            results.push(await inTx(async (tx) =>
                await applyAutomationAccountEncryptionTransitionStageInTx({
                    tx,
                    accountId: account.id,
                    fromMode,
                    toMode,
                    items: [{
                        kind: "run",
                        runId: directRunId,
                        origin: directItem.origin,
                        expectedRevision: directItem.revision,
                        source: directItem.source,
                        target: {
                            triggerEvidenceEnvelope: null,
                            occurrenceEvidenceEqualityTag: null,
                            // Direct Runs bind this inherited physical field to
                            // the accepted-snapshot purpose, not a generic blob.
                            executionInputEnvelope: directAcceptedSource,
                            workflowAcceptedSnapshotEnvelope: directAcceptedTarget,
                            workflowCheckpointEnvelope: buildWorkflowCheckpointEnvelope({
                                mode: toMode,
                                accountId: account.id,
                                runId: directRunId,
                            }),
                            resultEnvelope: buildWorkflowFinalResultEnvelope({
                                mode: toMode,
                                accountId: account.id,
                                runId: directRunId,
                            }),
                            replyContextEnvelope: null,
                            failureDetailEnvelope: null,
                            summaryCiphertext: null,
                        },
                    }],
                }),
            ).catch(() => ({ status: "threw" })));
            await expect(db.automationRun.findMany({
                where: { id: { in: runIds } },
                orderBy: { id: "asc" },
                select: {
                    id: true,
                    revision: true,
                    triggerEvidenceEnvelope: true,
                    occurrenceEvidenceEqualityTag: true,
                    executionInputEnvelope: true,
                    workflowAcceptedSnapshotEnvelope: true,
                    workflowCheckpointEnvelope: true,
                    resultEnvelope: true,
                    replyContextEnvelope: true,
                    errorMessage: true,
                },
            })).resolves.toEqual(before);
        }
        expect(results).toEqual(Array.from({ length: 12 }, () => ({
            status: "invalid_content",
        })));
    });

    it("fails closed before clearing Automations for an inconsistent E2EE Account", async () => {
        const binding = createSignedAccountContentBinding();
        const account = await db.account.create({
            data: {
                publicKey: binding.publicKey,
                encryptionMode: "e2ee",
            },
            select: { id: true },
        });
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: "Inconsistent Account migration",
                enabled: true,
                triggers: {
                    create: {
                        kind: "schedule",
                        scheduleKind: "interval",
                        everyMs: 60_000,
                    },
                },
                targetType: "new_session",
                templateCiphertext: buildEncryptedTemplate("private-migration-template-sentinel"),
                templateVersion: 1,
            },
            select: { id: true },
        });

        await expect(inTx(async (tx) =>
            await migrateAutomationAccountEncryptionInTx({
                tx,
                accountId: account.id,
                toMode: "plain",
                directive: { action: "clear" },
            }),
        )).resolves.toMatchObject({ status: "invalid_content" });
        await expect(db.automation.findUnique({
            where: { id: automation.id },
            select: { id: true },
        })).resolves.toEqual({ id: automation.id });
    });

    it("rewrites one batch of retained Workflow Runs and their keys with a fixed statement count", async () => {
        harness.resetEnv({ HAPPIER_SQL_TELEMETRY: "1" });
        const measure = async (count: number) => {
            const account = await db.account.create({
                data: { encryptionMode: "e2ee", ...createSignedAccountContentBinding() },
            });
            const encryptedDataKey = Buffer.from(sealEncryptedDataKeyEnvelopeV1({
                suite: "self",
                purpose: "workflow-run",
                contentRoot: new Uint8Array(32).fill(7),
                dataKey: WORKFLOW_TRANSITION_RUN_DATA_KEY,
                randomBytes: workflowTransitionRandomBytes,
            }));
            const runs = [];
            for (let index = 0; index < count; index += 1) {
                const runId = randomUUID();
                const scope = { accountId: account.id, runId };
                const snapshot = (mode: "e2ee" | "plain") => buildWorkflowAcceptedSnapshotEnvelope({
                    ...scope, mode, machineId: "retained-workflow-machine", origin: { kind: "direct" },
                });
                const sourceAcceptedSnapshotEnvelope = snapshot("e2ee");
                const acceptedSnapshotEnvelope = snapshot("plain");
                const run = await db.automationRun.create({
                    data: {
                        id: runId, accountId: account.id, linkedAccountId: account.id, originKind: "direct",
                        causeKind: null, state: "succeeded", workflowCustodyState: "settled",
                        workflowAcceptedSnapshotEnvelope: sourceAcceptedSnapshotEnvelope,
                        scheduledAt: new Date(0), dueAt: new Date(0),
                    },
                });
                await db.workflowRunDataKeyEnvelope.create({
                    data: { runId, recipientAccountId: account.id, encryptedDataKey, recipientContentPublicKeyFingerprint: "fixture" },
                });
                runs.push({
                    runId, expectedRunRevision: run.revision, executionInputEnvelope: null,
                    triggerEvidenceEnvelope: null, occurrenceEvidenceEqualityTag: null, resultEnvelope: null,
                    replyContextEnvelope: null, failureDetailEnvelope: null,
                    workflow: {
                        sourceAcceptedSnapshotEnvelope, acceptedSnapshotEnvelope,
                        sourceCheckpointEnvelope: null, checkpointEnvelope: null,
                        expectedDataEncryptionKey: encryptedDataKey.toString("base64"), recipientKeyEnvelopes: [], invocations: [],
                    },
                });
            }
            const directive = AccountEncryptionMigrateAutomationsDirectiveSchema.parse({ action: "migrate", templates: [], runs });
            const migration = await captureSqlTelemetry(() => inTx(tx => migrateAutomationAccountEncryptionInTx({
                tx, accountId: account.id, toMode: "plain", directive,
            })));
            expect(migration.result).toEqual({ status: "applied" });
            const migrated = await db.automationRun.findMany({
                where: { accountId: account.id },
                select: { id: true, revision: true, workflowAcceptedSnapshotEnvelope: true },
            });
            expect(migrated).toHaveLength(count);
            const targets = new Map(runs.map(run => [run.runId, run]));
            for (const row of migrated) {
                expect(row.revision).toBe(targets.get(row.id)!.expectedRunRevision + 1);
                expect(row.workflowAcceptedSnapshotEnvelope).toBe(targets.get(row.id)!.workflow.acceptedSnapshotEnvelope);
            }
            expect(await db.workflowRunDataKeyEnvelope.count({ where: { recipientAccountId: account.id } })).toBe(0);
            expect(migration.summary?.sqlCount).toBeGreaterThan(0);
            return migration.summary!.sqlCount;
        };
        const four = await measure(4);
        const sixteen = await measure(16);
        expect(sixteen, `SQL statements for four Runs: ${four}, sixteen Runs: ${sixteen}`).toBe(four);
    });

    it("atomically migrates every retained Run-cause private envelope and converts a predecessor result", async () => {
        await assertAllCauseAutomationRunMigrationToE2ee();
    });

    it("migrates a current failure detail through E2EE rekey and E2EE to plain", async () => {
        const binding = createSignedAccountContentBinding();
        const account = await db.account.create({
            data: {
                encryptionMode: "e2ee",
                ...binding,
            },
            select: { id: true },
        });
        const machine = await db.machine.create({
            data: {
                id: "machine-account-encryption-migration",
                accountId: account.id,
                metadata: "{}",
            },
            select: { id: true },
        });
        const automation = await db.automation.create({
            data: {
                id: "automation-account-encryption-failure-detail-directions",
                accountId: account.id,
                name: "Failure-detail migration directions",
                enabled: false,
                targetType: "new_session",
                templateCiphertext: buildEncryptedTemplate(
                    "failure-detail-source-template",
                ),
                templateVersion: 1,
            },
            select: { id: true, templateVersion: true },
        });
        const runId = "run-account-encryption-failure-detail-directions";
        const sourceFailureDetail = JSON.stringify(
            sealAutomationRunFailureDetailStoredEnvelopeV1({
                mode: "e2ee",
                correspondence: { automationId: automation.id, runId },
                detail: "source encrypted failure detail",
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: TRIGGER_DEFINITION_MATERIAL,
                randomBytes: (length) => new Uint8Array(length).fill(4),
            }),
        );
        const run = await db.automationRun.create({
            data: {
                id: runId,
                automationId: automation.id,
                accountId: account.id,
                state: "failed",
                causeKind: "manual",
                causeOccurredAt: new Date("2026-08-10T11:00:00.000Z"),
                executionInputEnvelope: buildStrictEncryptedExecutionInput({
                    runId,
                    templateVersion: automation.templateVersion,
                    retainsOccurrenceEvidence: false,
                }),
                errorCode: "provider_failed",
                errorMessage: sourceFailureDetail,
                scheduledAt: new Date("2026-08-10T11:00:00.000Z"),
                dueAt: new Date("2026-08-10T11:00:00.000Z"),
                finishedAt: new Date("2026-08-10T11:00:30.000Z"),
                assignments: { create: [{ machineId: machine.id, priority: 0 }] },
            },
            select: { id: true, revision: true },
        });

        const rekeyedFailureDetail = JSON.stringify(
            sealAutomationRunFailureDetailStoredEnvelopeV1({
                mode: "e2ee",
                correspondence: { automationId: automation.id, runId: run.id },
                detail: "rekeyed encrypted failure detail",
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: TRIGGER_DEFINITION_MATERIAL,
                randomBytes: (length) => new Uint8Array(length).fill(5),
            }),
        );
        const rekeyedExecutionInput = buildStrictEncryptedExecutionInput({
            runId: run.id,
            templateVersion: automation.templateVersion,
            retainsOccurrenceEvidence: false,
        });
        const rekeyDirective = AccountEncryptionMigrateAutomationsDirectiveSchema.parse({
            action: "migrate",
            templates: [{
                automationId: automation.id,
                expectedTemplateVersion: automation.templateVersion,
                templateCiphertext: buildEncryptedTemplate(
                    "failure-detail-rekeyed-template",
                ),
                triggerDefinitionEnvelopes: [],
            }],
            runs: [{
                runId: run.id,
                expectedRunRevision: run.revision,
                triggerEvidenceEnvelope: null,
                occurrenceEvidenceEqualityTag: null,
                executionInputEnvelope: rekeyedExecutionInput,
                resultEnvelope: null,
                replyContextEnvelope: null,
                failureDetailEnvelope: rekeyedFailureDetail,
            }],
        });
        await expect(inTx(async (tx) =>
            await migrateAutomationAccountEncryptionInTx({
                tx,
                accountId: account.id,
                toMode: "e2ee",
                directive: rekeyDirective,
            }),
        )).resolves.toEqual({ status: "applied" });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: run.id },
            select: {
                revision: true,
                executionInputEnvelope: true,
                errorMessage: true,
            },
        })).resolves.toEqual({
            revision: run.revision + 1,
            executionInputEnvelope: rekeyedExecutionInput,
            errorMessage: rekeyedFailureDetail,
        });

        const plainFailureDetail = JSON.stringify(
            sealAutomationRunFailureDetailStoredEnvelopeV1({
                mode: "plain",
                correspondence: { automationId: automation.id, runId: run.id },
                detail: "plain failure detail",
            }),
        );
        const plainExecutionInput = buildStrictPlainExecutionInput({
            templateVersion: automation.templateVersion,
            prompt: "plain failure-detail target",
            evidence: null,
            assignmentMachineIds: [machine.id],
        });
        const toPlainDirective = AccountEncryptionMigrateAutomationsDirectiveSchema.parse({
            action: "migrate",
            templates: [{
                automationId: automation.id,
                expectedTemplateVersion: automation.templateVersion + 1,
                templateCiphertext: buildPlainTemplate(
                    "plain failure-detail target",
                ),
                triggerDefinitionEnvelopes: [],
            }],
            runs: [{
                runId: run.id,
                expectedRunRevision: run.revision + 1,
                triggerEvidenceEnvelope: null,
                occurrenceEvidenceEqualityTag: null,
                executionInputEnvelope: plainExecutionInput,
                resultEnvelope: null,
                replyContextEnvelope: null,
                failureDetailEnvelope: plainFailureDetail,
            }],
        });
        await expect(inTx(async (tx) =>
            await migrateAutomationAccountEncryptionInTx({
                tx,
                accountId: account.id,
                toMode: "plain",
                directive: toPlainDirective,
            }),
        )).resolves.toEqual({ status: "applied" });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: run.id },
            select: {
                revision: true,
                executionInputEnvelope: true,
                errorMessage: true,
            },
        })).resolves.toEqual({
            revision: run.revision + 2,
            executionInputEnvelope: plainExecutionInput,
            errorMessage: plainFailureDetail,
        });
    });

    it("fails closed before any mutation when a current Run has malformed failure-detail content", async () => {
        const seeded = await seedAutomationRuns();
        const directive = buildMigrationDirectiveForSeed(seeded);
        await db.automationRun.update({
            where: { id: seeded.eventRun.id },
            data: { errorMessage: "malformed-current-failure-detail" },
        });

        await expect(inTx(async (tx) =>
            await migrateAutomationAccountEncryptionInTx({
                tx,
                accountId: seeded.account.id,
                toMode: "e2ee",
                directive,
            }),
        )).resolves.toMatchObject({ status: "invalid_content" });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: seeded.eventRun.id },
            select: { revision: true, errorMessage: true },
        })).resolves.toEqual({
            revision: seeded.eventRun.revision,
            errorMessage: "malformed-current-failure-detail",
        });
        await expect(db.automation.findUniqueOrThrow({
            where: { id: seeded.eventAutomation.id },
            select: { templateVersion: true, templateCiphertext: true },
        })).resolves.toEqual({
            templateVersion: seeded.eventAutomation.templateVersion,
            templateCiphertext: seeded.eventAutomation.templateCiphertext,
        });
    });

    it("advances the Event catalog revision exactly once when migration rewrites visible enabled Event definitions", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });
        await db.automationEventCatalogState.create({
            data: {
                accountId: account.id,
                eventSourceDefinitionsRevision: 17n,
            },
        });
        const first = await createPlainPluginEventAutomation({
            accountId: account.id,
            automationId: "automation-catalog-migrate-first",
            enabled: true,
        });
        const second = await createPlainPluginEventAutomation({
            accountId: account.id,
            automationId: "automation-catalog-migrate-second",
            enabled: true,
        });

        await expect(inTx(async (tx) =>
            await migrateAutomationAccountEncryptionInTx({
                tx,
                accountId: account.id,
                toMode: "e2ee",
                directive: buildDirective({
                    automations: [
                        buildPluginEventMigrationItem(first),
                        buildPluginEventMigrationItem(second),
                    ],
                }),
            }),
        )).resolves.toEqual({ status: "applied" });

        await expect(db.automationEventCatalogState.findUniqueOrThrow({
            where: { accountId: account.id },
            select: { eventSourceDefinitionsRevision: true },
        })).resolves.toEqual({ eventSourceDefinitionsRevision: 18n });
    });

    it("advances the Event catalog revision exactly once when clear removes visible enabled Event definitions", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });
        await db.automationEventCatalogState.create({
            data: {
                accountId: account.id,
                eventSourceDefinitionsRevision: 23n,
            },
        });
        await createPlainPluginEventAutomation({
            accountId: account.id,
            automationId: "automation-catalog-clear-first",
            enabled: true,
        });
        await createPlainPluginEventAutomation({
            accountId: account.id,
            automationId: "automation-catalog-clear-second",
            enabled: true,
        });

        await expect(inTx(async (tx) =>
            await migrateAutomationAccountEncryptionInTx({
                tx,
                accountId: account.id,
                toMode: "e2ee",
                directive: { action: "clear" },
            }),
        )).resolves.toEqual({ status: "applied" });

        await expect(db.automationEventCatalogState.findUniqueOrThrow({
            where: { accountId: account.id },
            select: { eventSourceDefinitionsRevision: true },
        })).resolves.toEqual({ eventSourceDefinitionsRevision: 24n });
    });

    it("advances clear once for live Event triggers regardless of enablement but not for soft-deleted or tombstoned rows", async () => {
        const migrationAccount = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });
        await db.automationEventCatalogState.create({
            data: {
                accountId: migrationAccount.id,
                eventSourceDefinitionsRevision: 31n,
            },
        });
        const disabledEvent = await createPlainPluginEventAutomation({
            accountId: migrationAccount.id,
            automationId: "automation-catalog-disabled-migrate",
            enabled: false,
        });
        const deletedEvent = await createPlainPluginEventAutomation({
            accountId: migrationAccount.id,
            automationId: "automation-catalog-deleted-migrate",
            enabled: true,
            deletedAt: new Date("2026-08-13T00:00:00.000Z"),
        });
        const schedule = await db.automation.create({
            data: {
                id: "automation-catalog-schedule-migrate",
                accountId: migrationAccount.id,
                name: "Catalog revision schedule migration",
                enabled: true,
                triggers: {
                    create: {
                        kind: "schedule",
                        scheduleKind: "interval",
                        everyMs: 60_000,
                    },
                },
                targetType: "new_session",
                templateCiphertext: buildPlainTemplate("catalog revision schedule"),
                templateVersion: 1,
            },
            select: { id: true, templateVersion: true },
        });

        await expect(inTx(async (tx) =>
            await migrateAutomationAccountEncryptionInTx({
                tx,
                accountId: migrationAccount.id,
                toMode: "e2ee",
                directive: buildDirective({
                    automations: [
                        buildPluginEventMigrationItem(disabledEvent),
                        buildPluginEventMigrationItem(deletedEvent),
                        {
                            automationId: schedule.id,
                            expectedTemplateVersion: schedule.templateVersion,
                        },
                    ],
                }),
            }),
        )).resolves.toEqual({ status: "applied" });
        await expect(db.automationEventCatalogState.findUniqueOrThrow({
            where: { accountId: migrationAccount.id },
            select: { eventSourceDefinitionsRevision: true },
        })).resolves.toEqual({ eventSourceDefinitionsRevision: 31n });

        const clearAccount = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });
        await db.automationEventCatalogState.create({
            data: {
                accountId: clearAccount.id,
                eventSourceDefinitionsRevision: 37n,
            },
        });
        await createPlainPluginEventAutomation({
            accountId: clearAccount.id,
            automationId: "automation-catalog-disabled-clear",
            enabled: false,
        });
        await createPlainPluginEventAutomation({
            accountId: clearAccount.id,
            automationId: "automation-catalog-disabled-trigger-clear",
            enabled: true,
            triggerEnabled: false,
        });
        await createPlainPluginEventAutomation({
            accountId: clearAccount.id,
            automationId: "automation-catalog-deleted-clear",
            enabled: true,
            deletedAt: new Date("2026-08-13T00:00:00.000Z"),
        });
        const tombstonedTriggerAutomation = await createPlainPluginEventAutomation({
            accountId: clearAccount.id,
            automationId: "automation-catalog-tombstoned-trigger-clear",
            enabled: true,
        });
        await db.automationTrigger.update({
            where: { id: tombstonedTriggerAutomation.triggers[0]!.id },
            data: {
                enabled: false,
                deletedAt: new Date("2026-08-13T00:00:00.000Z"),
                definitionEnvelope: null,
                observationTransport: null,
            },
        });
        await db.automation.create({
            data: {
                id: "automation-catalog-schedule-clear",
                accountId: clearAccount.id,
                name: "Catalog revision schedule clear",
                enabled: true,
                triggers: {
                    create: {
                        kind: "schedule",
                        scheduleKind: "interval",
                        everyMs: 60_000,
                    },
                },
                targetType: "new_session",
                templateCiphertext: buildPlainTemplate("catalog revision clear"),
                templateVersion: 1,
            },
        });
        await expect(inTx(async (tx) =>
            await migrateAutomationAccountEncryptionInTx({
                tx,
                accountId: clearAccount.id,
                toMode: "e2ee",
                directive: { action: "clear" },
            }),
        )).resolves.toEqual({ status: "applied" });
        await expect(db.automationEventCatalogState.findUniqueOrThrow({
            where: { accountId: clearAccount.id },
            select: { eventSourceDefinitionsRevision: true },
        })).resolves.toEqual({ eventSourceDefinitionsRevision: 38n });

        const emptyAccount = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });
        await db.automationEventCatalogState.create({
            data: {
                accountId: emptyAccount.id,
                eventSourceDefinitionsRevision: 41n,
            },
        });
        await expect(inTx(async (tx) =>
            await migrateAutomationAccountEncryptionInTx({
                tx,
                accountId: emptyAccount.id,
                toMode: "e2ee",
                directive: { action: "assert_empty" },
            }),
        )).resolves.toEqual({ status: "applied" });
        await expect(db.automationEventCatalogState.findUniqueOrThrow({
            where: { accountId: emptyAccount.id },
            select: { eventSourceDefinitionsRevision: true },
        })).resolves.toEqual({ eventSourceDefinitionsRevision: 41n });
    });

    it("migrates one bound Event definition with its template in both directions and rekey, and leaves both untouched on invalid or stale targets", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });
        const automationId = "automation-account-encryption-paired-definition";
        const triggerId = "trigger-account-encryption-paired-definition";
        const sourceEnvelope = buildTriggerDefinitionEnvelope({
            automationId,
            triggerId,
            triggerRevision: 0,
            mode: "plain",
        });
        const automation = await db.automation.create({
            data: {
                id: automationId,
                accountId: account.id,
                name: "Paired trigger-definition migration",
                enabled: false,
                triggers: {
                    create: {
                        id: triggerId,
                        kind: "pluginEvent",
                        eventPluginId: "com.example.github",
                        eventLocalId: "repository-event",
                        sourceSelectorId: SOURCE_SELECTOR_ID,
                        sourceContractVersion: 1,
                        observationTransport: "checkpointedPull",
                        definitionEnvelope: sourceEnvelope,
                    },
                },
                targetType: "new_session",
                templateCiphertext: buildPlainTemplate("paired definition source"),
                templateVersion: 1,
            },
            select: {
                id: true,
                templateCiphertext: true,
                templateVersion: true,
                triggers: { select: { id: true, revision: true } },
            },
        });
        const trigger = automation.triggers.find(
            (candidate) => candidate.id === triggerId,
        );
        if (!trigger) throw new Error(`Missing exact Event trigger ${triggerId}`);

        const encryptedTemplate = buildEncryptedTemplate("paired-encrypted-template");
        const encryptedEnvelope = buildTriggerDefinitionEnvelope({
            automationId: automation.id,
            triggerId: trigger.id,
            triggerRevision: trigger.revision,
            mode: "e2ee",
        });
        const missingDefinitionTarget = AccountEncryptionMigrateAutomationsDirectiveSchema.parse({
            runs: [],
            action: "migrate",
            templates: [{
                automationId: automation.id,
                expectedTemplateVersion: automation.templateVersion,
                templateCiphertext: encryptedTemplate,
                triggerDefinitionEnvelopes: [],
            }],
        });
        await expect(inTx(async (tx) =>
            await migrateAutomationAccountEncryptionInTx({
                tx,
                accountId: account.id,
                toMode: "e2ee",
                directive: missingDefinitionTarget,
            }),
        )).resolves.toEqual({ status: "migration_incomplete" });
        await expect(db.automation.findUniqueOrThrow({
            where: { id: automation.id },
            select: {
                templateCiphertext: true,
                templateVersion: true,
                triggers: { select: { definitionEnvelope: true } },
            },
        })).resolves.toEqual({
            templateCiphertext: automation.templateCiphertext,
            templateVersion: automation.templateVersion,
            triggers: [{ definitionEnvelope: sourceEnvelope }],
        });
        const invalidTarget = AccountEncryptionMigrateAutomationsDirectiveSchema.parse({
            runs: [],
            action: "migrate",
            templates: [{
                automationId: automation.id,
                expectedTemplateVersion: automation.templateVersion,
                templateCiphertext: encryptedTemplate,
                triggerDefinitionEnvelopes: [{
                    triggerId: trigger.id,
                    triggerRevision: trigger.revision,
                    envelope: JSON.stringify({
                        t: "encrypted",
                        c: "wrong-purpose-definition-target",
                    }),
                }],
            }],
        });
        await expect(inTx(async (tx) =>
            await migrateAutomationAccountEncryptionInTx({
                tx,
                accountId: account.id,
                toMode: "e2ee",
                directive: invalidTarget,
            }),
        )).resolves.toMatchObject({ status: "invalid_content" });
        await expect(db.automation.findUniqueOrThrow({
            where: { id: automation.id },
            select: {
                templateCiphertext: true,
                templateVersion: true,
                triggers: { select: { definitionEnvelope: true } },
            },
        })).resolves.toEqual({
            templateCiphertext: automation.templateCiphertext,
            templateVersion: automation.templateVersion,
            triggers: [{ definitionEnvelope: sourceEnvelope }],
        });

        const toEncrypted = AccountEncryptionMigrateAutomationsDirectiveSchema.parse({
            runs: [],
            action: "migrate",
            templates: [{
                automationId: automation.id,
                expectedTemplateVersion: automation.templateVersion,
                templateCiphertext: encryptedTemplate,
                triggerDefinitionEnvelopes: [{
                    triggerId: trigger.id,
                    triggerRevision: trigger.revision,
                    envelope: encryptedEnvelope,
                }],
            }],
        });
        await expect(inTx(async (tx) =>
            await migrateAutomationAccountEncryptionInTx({
                tx,
                accountId: account.id,
                toMode: "e2ee",
                directive: toEncrypted,
            }),
        )).resolves.toEqual({ status: "applied" });
        await expect(db.automation.findUniqueOrThrow({
            where: { id: automation.id },
            select: {
                templateCiphertext: true,
                templateVersion: true,
                triggers: { select: { definitionEnvelope: true } },
            },
        })).resolves.toEqual({
            templateCiphertext: encryptedTemplate,
            templateVersion: 2,
            triggers: [{ definitionEnvelope: encryptedEnvelope }],
        });

        await db.account.update({
            where: { id: account.id },
            data: {
                encryptionMode: "e2ee",
                ...createSignedAccountContentBinding(),
            },
        });
        const rekeyTemplate = buildEncryptedTemplate("paired-rekey-template");
        const rekeyEnvelope = buildTriggerDefinitionEnvelope({
            automationId: automation.id,
            triggerId: trigger.id,
            triggerRevision: trigger.revision,
            mode: "e2ee",
        });
        const rekey = AccountEncryptionMigrateAutomationsDirectiveSchema.parse({
            runs: [],
            action: "migrate",
            templates: [{
                automationId: automation.id,
                expectedTemplateVersion: 2,
                templateCiphertext: rekeyTemplate,
                triggerDefinitionEnvelopes: [{
                    triggerId: trigger.id,
                    triggerRevision: trigger.revision,
                    envelope: rekeyEnvelope,
                }],
            }],
        });
        await expect(inTx(async (tx) =>
            await migrateAutomationAccountEncryptionInTx({
                tx,
                accountId: account.id,
                toMode: "e2ee",
                directive: rekey,
            }),
        )).resolves.toEqual({ status: "applied" });
        await expect(db.automation.findUniqueOrThrow({
            where: { id: automation.id },
            select: {
                templateCiphertext: true,
                templateVersion: true,
                triggers: { select: { definitionEnvelope: true } },
            },
        })).resolves.toEqual({
            templateCiphertext: rekeyTemplate,
            templateVersion: 3,
            triggers: [{ definitionEnvelope: rekeyEnvelope }],
        });
        const plainTemplate = buildPlainTemplate("paired plain target");
        const plainEnvelope = buildTriggerDefinitionEnvelope({
            automationId: automation.id,
            triggerId: trigger.id,
            triggerRevision: trigger.revision,
            mode: "plain",
        });
        const toPlain = AccountEncryptionMigrateAutomationsDirectiveSchema.parse({
            runs: [],
            action: "migrate",
            templates: [{
                automationId: automation.id,
                expectedTemplateVersion: 3,
                templateCiphertext: plainTemplate,
                triggerDefinitionEnvelopes: [{
                    triggerId: trigger.id,
                    triggerRevision: trigger.revision,
                    envelope: plainEnvelope,
                }],
            }],
        });
        await expect(inTx(async (tx) =>
            await migrateAutomationAccountEncryptionInTx({
                tx,
                accountId: account.id,
                toMode: "plain",
                directive: toPlain,
            }),
        )).resolves.toEqual({ status: "applied" });
        await expect(db.automation.findUniqueOrThrow({
            where: { id: automation.id },
            select: {
                templateCiphertext: true,
                templateVersion: true,
                triggers: { select: { definitionEnvelope: true } },
            },
        })).resolves.toEqual({
            templateCiphertext: plainTemplate,
            templateVersion: 4,
            triggers: [{ definitionEnvelope: plainEnvelope }],
        });

        await db.automation.update({
            where: { id: automation.id },
            data: { templateVersion: 5 },
        });
        const staleTarget = AccountEncryptionMigrateAutomationsDirectiveSchema.parse({
            runs: [],
            action: "migrate",
            templates: [{
                automationId: automation.id,
                expectedTemplateVersion: 4,
                templateCiphertext: encryptedTemplate,
                triggerDefinitionEnvelopes: [{
                    triggerId: trigger.id,
                    triggerRevision: trigger.revision,
                    envelope: buildTriggerDefinitionEnvelope({
                        automationId: automation.id,
                        triggerId: trigger.id,
                        triggerRevision: trigger.revision,
                        mode: "e2ee",
                    }),
                }],
            }],
        });
        await expect(inTx(async (tx) =>
            await migrateAutomationAccountEncryptionInTx({
                tx,
                accountId: account.id,
                toMode: "e2ee",
                directive: staleTarget,
            }),
        )).rejects.toBeInstanceOf(AutomationAccountEncryptionMigrationConflictError);
        await expect(db.automation.findUniqueOrThrow({
            where: { id: automation.id },
            select: {
                templateCiphertext: true,
                templateVersion: true,
                triggers: { select: { definitionEnvelope: true } },
            },
        })).resolves.toEqual({
            templateCiphertext: plainTemplate,
            templateVersion: 5,
            triggers: [{ definitionEnvelope: plainEnvelope }],
        });
    });

    it("rejects an exact migration replay after a canonical heartbeat advances a migrated Run revision", async () => {
        const seeded = await seedAutomationRuns();
        const directive = buildMigrationDirectiveForSeed(seeded);

        await expect(inTx(async (tx) =>
            await migrateAutomationAccountEncryptionInTx({
                tx,
                accountId: seeded.account.id,
                toMode: "e2ee",
                directive,
            }),
        )).resolves.toEqual({ status: "applied" });

        const nextAccountBinding = createSignedAccountContentBinding();
        const verifiedNextAccountBinding = verifyAccountContentKeyBindingForAccountPublicKey({
            accountPublicKeyHex: nextAccountBinding.publicKey,
            contentPublicKey: nextAccountBinding.contentPublicKey,
            contentPublicKeySignature: nextAccountBinding.contentPublicKeySig,
        });
        if (!verifiedNextAccountBinding) {
            throw new Error("Expected a valid Account content-key binding");
        }
        await inTx(async (tx) => {
            const account = await tx.account.findUniqueOrThrow({
                where: { id: seeded.account.id },
                select: { seq: true },
            });
            await applyAccountEncryptionTransitionInTx(tx, {
                accountId: seeded.account.id,
                expectedVersion: account.seq,
                toMode: "e2ee",
                accountPublicKeyHex: nextAccountBinding.publicKey,
                contentKey: {
                    kind: "migration_replace",
                    binding: verifiedNextAccountBinding,
                },
            });
        });

        await db.automation.update({
            where: { id: seeded.eventAutomation.id },
            data: { enabled: true },
        });
        await db.automationAssignment.create({
            data: {
                automationId: seeded.eventAutomation.id,
                machineId: "machine-account-encryption-migration",
                enabled: true,
            },
        });
        await db.automationRun.update({
            where: { id: seeded.eventRun.id },
            data: { dueAt: new Date(0) },
        });

        const claim = await claimAutomationRun({
            accountId: seeded.account.id,
            machineId: "machine-account-encryption-migration",
            leaseDurationMs: 30_000,
            expectedTriggerKind: "pluginEvent",
        });
        expect(claim.run?.id).toBe(seeded.eventRun.id);
        if (!claim.run) throw new Error("Expected the migrated Event Run to be claimed");

        await expect(heartbeatAutomationRun({
            accountId: seeded.account.id,
            runId: claim.run.id,
            machineId: "machine-account-encryption-migration",
            attempt: claim.run.attempt,
            leaseDurationMs: 30_000,
            expectedTriggerKind: "pluginEvent",
        })).resolves.toEqual({
            ok: true,
            leaseExpiresAt: expect.any(Date),
        });

        await expect(inTx(async (tx) =>
            await matchAutomationAccountEncryptionMigrationPostStateInTx({
                tx,
                accountId: seeded.account.id,
                toMode: "e2ee",
                directive,
            }),
        )).resolves.toEqual({ status: "mismatch" });
    });

    it("rejects a schedule Run candidate that carries trigger evidence instead of the required null pair", async () => {
        const seeded = await seedAutomationRuns();
        const directive = buildMigrationDirectiveForSeed(seeded);
        const invalidDirective = AccountEncryptionMigrateAutomationsDirectiveSchema.parse({
            ...directive,
            runs: directive.runs!.map((run) => run.runId === seeded.scheduledRun.id
                ? {
                    ...run,
                    triggerEvidenceEnvelope: JSON.stringify({
                        t: "encrypted",
                        c: "schedule-runs-must-not-carry-trigger-evidence",
                    }),
                    occurrenceEvidenceEqualityTag: E2EE_TAG,
                }
                : run),
        });

        await expect(inTx(async (tx) =>
            await migrateAutomationAccountEncryptionInTx({
                tx,
                accountId: seeded.account.id,
                toMode: "e2ee",
                directive: invalidDirective,
            }),
        )).resolves.toMatchObject({ status: "invalid_content" });

        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: seeded.eventRun.id },
            select: migrationRunContentSelect,
        })).resolves.toEqual(seeded.eventRun);
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: seeded.conversationRun.id },
            select: migrationRunContentSelect,
        })).resolves.toEqual(seeded.conversationRun);
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: seeded.scheduledRun.id },
            select: migrationRunContentSelect,
        })).resolves.toEqual(seeded.scheduledRun);
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: seeded.manualRun.id },
            select: migrationRunContentSelect,
        })).resolves.toEqual(seeded.manualRun);
    });

    it("refuses an older signed migration inventory that omits any retained Run cause", async () => {
        const seeded = await seedAutomationRuns();
        const directive = buildDirective({
            automations: [
                {
                    automationId: seeded.eventAutomation.id,
                    expectedTemplateVersion:
                        seeded.eventAutomation.templateVersion,
                },
                {
                    automationId: seeded.conversationAutomation.id,
                    expectedTemplateVersion:
                        seeded.conversationAutomation.templateVersion,
                },
            ],
        });

        await expect(inTx(async (tx) =>
            await migrateAutomationAccountEncryptionInTx({
                tx,
                accountId: seeded.account.id,
                toMode: "e2ee",
                directive,
            }),
        )).resolves.toEqual({ status: "migration_incomplete" });

        await expect(db.automation.findUniqueOrThrow({
            where: { id: seeded.eventAutomation.id },
            select: { templateCiphertext: true, templateVersion: true },
        })).resolves.toEqual({
            templateCiphertext: seeded.eventAutomation.templateCiphertext,
            templateVersion: seeded.eventAutomation.templateVersion,
        });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: seeded.eventRun.id },
            select: migrationRunContentSelect,
        })).resolves.toEqual(seeded.eventRun);
    });

    it("refuses an incomplete directive for 501 retained Runs without mutation", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true, encryptionMode: true },
        });
        const automation = await db.automation.create({
            data: {
                id: "automation-account-encryption-too-large",
                accountId: account.id,
                name: "Oversized retained Run inventory",
                enabled: false,
                triggers: {
                    create: {
                        id: "trigger-account-encryption-too-large",
                        kind: "schedule",
                        scheduleKind: "interval",
                        everyMs: 60_000,
                    },
                },
                targetType: "new_session",
                templateCiphertext: buildPlainTemplate("oversized migration"),
                templateVersion: 1,
            },
            select: {
                id: true,
                templateCiphertext: true,
                templateVersion: true,
                triggers: { select: { id: true, revision: true } },
            },
        });
        const scheduleTrigger = automation.triggers.find(
            (candidate) => candidate.id === "trigger-account-encryption-too-large",
        );
        if (!scheduleTrigger) throw new Error("Missing exact oversized schedule trigger");
        await db.automationRun.createMany({
            data: Array.from({
                length: 501,
            }, (_, index) => ({
                id: `run-account-encryption-too-large-${index}`,
                automationId: automation.id,
                accountId: account.id,
                state: "queued" as const,
                triggerId: scheduleTrigger.id,
                causeKind: "trigger" as const,
                causeTriggerKind: "schedule" as const,
                causeTriggerRevision: scheduleTrigger.revision,
                causeOccurredAt: new Date(index),
                causeScheduledFor: new Date(index),
                occurrenceKey: deriveAutomationOccurrenceKeyV1({
                    triggerId: scheduleTrigger.id,
                    evidence: { v: 1, kind: "schedule", scheduledFor: index },
                }),
                executionInputEnvelope: buildStrictPlainExecutionInput({
                    templateVersion: automation.templateVersion,
                    prompt: "oversized migration",
                    evidence: null,
                }),
                scheduledAt: new Date(index),
                dueAt: new Date(index),
            })),
        });
        const directive = buildDirective({
            automations: [{
                automationId: automation.id,
                expectedTemplateVersion: automation.templateVersion,
            }],
            runs: [],
        });

        await expect(inTx(async (tx) =>
            await migrateAutomationAccountEncryptionInTx({
                tx,
                accountId: account.id,
                toMode: "e2ee",
                directive,
            }),
        )).resolves.toEqual({ status: "migration_incomplete" });

        await expect(db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: { encryptionMode: true },
        })).resolves.toEqual({ encryptionMode: account.encryptionMode });
        await expect(db.automation.findUniqueOrThrow({
            where: { id: automation.id },
            select: { templateCiphertext: true, templateVersion: true },
        })).resolves.toEqual({
            templateCiphertext: automation.templateCiphertext,
            templateVersion: automation.templateVersion,
        });
        await expect(db.automationRun.count({
            where: { accountId: account.id },
        })).resolves.toBe(
            501,
        );
    });

    it("includes failure-detail-only Runs in the transition census without treating legacy error text as private content", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: "Failure-detail-only transition census",
                enabled: false,
                targetType: "new_session",
                templateCiphertext: buildPlainTemplate("failure-detail-only census"),
                templateVersion: 1,
            },
            select: { id: true },
        });
        const occurredAt = new Date("2026-08-27T10:00:00.000Z");
        const failureOnlyRunId = "run-failure-detail-only-census";
        const failureDetailEnvelope = JSON.stringify(
            sealAutomationRunFailureDetailStoredEnvelopeV1({
                mode: "plain",
                correspondence: {
                    automationId: automation.id,
                    runId: failureOnlyRunId,
                },
                detail: "private failure detail without another Run envelope",
            }),
        );
        await db.automationRun.createMany({
            data: [
                {
                    id: failureOnlyRunId,
                    accountId: account.id,
                    automationId: automation.id,
                    state: "failed",
                    causeKind: "manual",
                    causeOccurredAt: occurredAt,
                    errorCode: "worker_failed",
                    errorMessage: failureDetailEnvelope,
                    scheduledAt: occurredAt,
                    dueAt: occurredAt,
                    finishedAt: occurredAt,
                },
                {
                    id: "run-legacy-public-error-census",
                    accountId: account.id,
                    automationId: automation.id,
                    state: "failed",
                    causeKind: "manual",
                    causeOccurredAt: occurredAt,
                    errorCode: "legacy_failure",
                    errorMessage: "released V2 public error text",
                    scheduledAt: occurredAt,
                    dueAt: occurredAt,
                    finishedAt: occurredAt,
                },
            ],
        });

        const inspected = await inTx(async (tx) =>
            await inspectAutomationAccountEncryptionTransitionInTx({
                tx,
                accountId: account.id,
                sourceMode: "plain",
            }),
        );

        expect(inspected.status).toBe("complete");
        if (inspected.status !== "complete") {
            throw new Error("Expected failure-detail-only census inspection to complete");
        }
        const runItems = inspected.page.items.filter((item) => item.kind === "run");
        expect(runItems).toHaveLength(1);
        expect(runItems[0]).toMatchObject({
            runId: failureOnlyRunId,
            source: { failureDetailEnvelope },
        });
        expect(inspected.page.runCount).toBe(1);
        expect(inspected.page.nextCursor).toBeUndefined();
    });

    it("pages more than 500 current retained Runs and reapplies exact Event and Conversation evidence witnesses", async () => {
        const account = await db.account.create({
            data: {
                id: "account-encryption-transition-current-pages",
                ...createSignedAccountContentBinding(),
                encryptionMode: "e2ee",
            },
            select: { id: true },
        });
        const eventAutomationId = "automation-encryption-transition-current-pages-event";
        const eventTriggerId = "trigger-encryption-transition-current-pages-event";
        const eventAutomation = await db.automation.create({
            data: {
                id: eventAutomationId,
                accountId: account.id,
                name: "Current Event source page",
                enabled: false,
                triggers: {
                    create: {
                        id: eventTriggerId,
                        kind: "pluginEvent",
                        eventPluginId: "com.example.github",
                        eventLocalId: "repository-event",
                        sourceSelectorId: SOURCE_SELECTOR_ID,
                        sourceContractVersion: 1,
                        observationTransport: "checkpointedPull",
                        definitionEnvelope: buildTriggerDefinitionEnvelope({
                            automationId: eventAutomationId,
                            triggerId: eventTriggerId,
                            triggerRevision: 0,
                            mode: "e2ee",
                        }),
                    },
                },
                targetType: "new_session",
                templateCiphertext: buildEncryptedTemplate("current-page-event-template"),
                templateVersion: 1,
            },
            select: { id: true, triggers: { select: { id: true, revision: true } } },
        });
        const eventTrigger = eventAutomation.triggers.find(
            (candidate) => candidate.id === eventTriggerId,
        );
        if (!eventTrigger) throw new Error(`Missing exact Event trigger ${eventTriggerId}`);
        const conversationAutomation = await db.automation.create({
            data: {
                id: "automation-encryption-transition-current-pages-conversation",
                accountId: account.id,
                name: "Current Conversation source page",
                enabled: false,
                // Conversation admission remains direct and creates no trigger row.
                targetType: "new_session",
                templateCiphertext: buildEncryptedTemplate("current-page-conversation-template"),
                templateVersion: 1,
            },
            select: { id: true },
        });
        const occurredAt = new Date("2026-08-12T00:00:00.000Z");
        const eventEvidence = JSON.stringify({
            t: "encrypted",
            c: "exact-event-evidence-witness-bytes",
        });
        const conversationEvidence = JSON.stringify({
            t: "encrypted",
            c: "exact-conversation-evidence-witness-bytes",
        });
        // A SHA-256 base64url tag's final sextet has four significant bits.
        // Keep this witness distinct from E2EE_TAG while retaining canonical
        // base64url encoding.
        const conversationTag = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA";
        const eventFailureDetail = JSON.stringify(
            sealAutomationRunFailureDetailStoredEnvelopeV1({
                mode: "e2ee",
                correspondence: {
                    automationId: eventAutomation.id,
                    runId: "run-current-page-event-witness",
                },
                detail: "exact current-page failure detail",
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: TRIGGER_DEFINITION_MATERIAL,
                randomBytes: (length) => new Uint8Array(length).fill(8),
            }),
        );
        await db.automationRun.createMany({
            data: [
                ...Array.from({ length: 499 }, (_, index) => ({
                    id: `run-current-page-event-${String(index).padStart(3, "0")}`,
                    accountId: account.id,
                    automationId: eventAutomation.id,
                    state: "queued" as const,
                    triggerId: eventTrigger.id,
                    causeKind: "trigger" as const,
                    causeTriggerKind: "pluginEvent" as const,
                    causeTriggerRevision: eventTrigger.revision,
                    causeEventPluginId: "com.example.github",
                    causeEventLocalId: "repository-event",
                    causeOccurredAt: new Date(occurredAt.getTime() + index),
                    occurrenceKey: deriveAutomationOccurrenceKeyV1({
                        triggerId: eventTrigger.id,
                        evidence: {
                            ...buildPlainEventEvidence(),
                            occurrenceId: `current-page-event-${index}`,
                        },
                    }),
                    occurrenceEvidenceEqualityTag: E2EE_TAG,
                    causeSourceSelectorId: SOURCE_SELECTOR_ID,
                    triggerEvidenceEnvelope: JSON.stringify({
                        t: "encrypted",
                        c: `current-page-event-evidence-${index}`,
                    }),
                    executionInputEnvelope: buildStrictEncryptedExecutionInput({
                        runId: `run-current-page-event-${String(index).padStart(3, "0")}`,
                        templateVersion: 1,
                        retainsOccurrenceEvidence: true,
                    }),
                    scheduledAt: occurredAt,
                    dueAt: occurredAt,
                })),
                {
                    id: "run-current-page-event-witness",
                    accountId: account.id,
                    automationId: eventAutomation.id,
                    state: "queued" as const,
                    triggerId: eventTrigger.id,
                    causeKind: "trigger" as const,
                    causeTriggerKind: "pluginEvent" as const,
                    causeTriggerRevision: eventTrigger.revision,
                    causeEventPluginId: "com.example.github",
                    causeEventLocalId: "repository-event",
                    causeOccurredAt: occurredAt,
                    occurrenceKey: deriveAutomationOccurrenceKeyV1({
                        triggerId: eventTrigger.id,
                        evidence: {
                            ...buildPlainEventEvidence(),
                            occurrenceId: "current-page-event-witness",
                        },
                    }),
                    occurrenceEvidenceEqualityTag: E2EE_TAG,
                    causeSourceSelectorId: SOURCE_SELECTOR_ID,
                    triggerEvidenceEnvelope: eventEvidence,
                    executionInputEnvelope: buildStrictEncryptedExecutionInput({
                        runId: "run-current-page-event-witness",
                        templateVersion: 1,
                        retainsOccurrenceEvidence: true,
                    }),
                    errorMessage: eventFailureDetail,
                    scheduledAt: occurredAt,
                    dueAt: occurredAt,
                },
                {
                    id: "run-current-page-conversation-witness",
                    accountId: account.id,
                    automationId: conversationAutomation.id,
                    state: "queued" as const,
                    triggerId: null,
                    causeKind: "conversation" as const,
                    legacyManualIdempotencyKey: null,
                    causeOccurredAt: occurredAt,
                    occurrenceKey: deriveAutomationOccurrenceKeyV1({
                        ...buildPlainConversationEvidence(),
                        occurrenceId: "current-page-conversation-witness",
                    }),
                    occurrenceEvidenceEqualityTag: conversationTag,
                    triggerEvidenceEnvelope: conversationEvidence,
                    executionInputEnvelope: buildStrictEncryptedExecutionInput({
                        runId: "run-current-page-conversation-witness",
                        templateVersion: 1,
                        retainsOccurrenceEvidence: true,
                    }),
                    replyContextEnvelope: JSON.stringify({
                        t: "encrypted",
                        c: "current-page-conversation-reply-context",
                    }),
                    replyHandoffActionPluginId: "happier.channels",
                    replyHandoffActionLocalId: "automation/result-deliver-v1",
                    replyHandoffTargetMachineId: "machine-account-encryption-migration",
                    replyHandoffTargetMachineInstallationId: "installation-account-encryption-migration",
                    replyHandoffTargetMaterializationId: "materialization-account-encryption-migration",
                    replyHandoffId: "handoff-current-page-conversation-witness",
                    replyHandoffState: "awaitingResult" as const,
                    scheduledAt: occurredAt,
                    dueAt: occurredAt,
                },
            ],
        });

        const first = await inTx(async (tx) => (
            await inspectAutomationAccountEncryptionTransitionInTx({
                tx,
                accountId: account.id,
                sourceMode: "e2ee",
            })
        ));
        expect(first.status).toBe("complete");
        if (first.status !== "complete" || !first.page.nextCursor) {
            throw new Error("Expected the first retained Run source page to continue");
        }
        expect(first.page.runCount).toBe(498);
        expect(first.page.nextCursor.kind).toBe("run");

        const second = await inTx(async (tx) => (
            await inspectAutomationAccountEncryptionTransitionInTx({
                tx,
                accountId: account.id,
                sourceMode: "e2ee",
                cursor: first.page.nextCursor,
            })
        ));
        expect(second.status).toBe("complete");
        if (second.status !== "complete") {
            throw new Error("Expected the second retained Run source page to complete");
        }
        expect(second.page.runCount).toBe(3);
        expect(second.page.nextCursor).toBeUndefined();

        const currentRuns = [
            ...first.page.items,
            ...second.page.items,
        ].filter((item) => item.kind === "run");
        expect(currentRuns).toHaveLength(501);
        const eventWitness = currentRuns.find(
            (item) => item.runId === "run-current-page-event-witness",
        );
        const conversationWitness = currentRuns.find(
            (item) => item.runId === "run-current-page-conversation-witness",
        );
        if (!eventWitness || !conversationWitness) {
            throw new Error("Expected both retained Event and Conversation witnesses");
        }
        if (
            eventWitness.origin.kind !== "automation"
            || conversationWitness.origin.kind !== "automation"
            || !("cause" in eventWitness)
            || !("cause" in conversationWitness)
        ) {
            throw new Error("Expected Automation-origin retained Run witnesses");
        }
        expect(eventWitness.source).toMatchObject({
            triggerEvidenceEnvelope: eventEvidence,
            occurrenceEvidenceEqualityTag: E2EE_TAG,
            failureDetailEnvelope: eventFailureDetail,
        });
        expect(conversationWitness.source).toMatchObject({
            triggerEvidenceEnvelope: conversationEvidence,
            occurrenceEvidenceEqualityTag: conversationTag,
        });
        const rekeyedEventFailureDetail = JSON.stringify(
            sealAutomationRunFailureDetailStoredEnvelopeV1({
                mode: "e2ee",
                correspondence: {
                    automationId: eventAutomation.id,
                    runId: "run-current-page-event-witness",
                },
                detail: "rekeyed current-page failure detail",
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: TRIGGER_DEFINITION_MATERIAL,
                randomBytes: (length) => new Uint8Array(length).fill(9),
            }),
        );
        const stageItems = [eventWitness, conversationWitness].map((item) => ({
            kind: "run" as const,
            runId: item.runId,
            origin: item.origin,
            expectedRevision: item.revision,
            cause: item.cause,
            source: item.source,
            target: {
                triggerEvidenceEnvelope: item.source.triggerEvidenceEnvelope,
                occurrenceEvidenceEqualityTag:
                    item.source.occurrenceEvidenceEqualityTag,
                executionInputEnvelope: item.source.executionInputEnvelope,
                workflowAcceptedSnapshotEnvelope:
                    item.source.workflowAcceptedSnapshotEnvelope,
                workflowCheckpointEnvelope:
                    item.source.workflowCheckpointEnvelope,
                resultEnvelope: item.source.resultEnvelope,
                replyContextEnvelope: item.source.replyContextEnvelope,
                failureDetailEnvelope:
                    item.runId === eventWitness.runId
                        ? rekeyedEventFailureDetail
                        : item.source.failureDetailEnvelope,
                summaryCiphertext: null,
            },
        }));
        await expect(inTx(async (tx) => (
            await validateAutomationAccountEncryptionTransitionStageInTx({
                tx,
                accountId: account.id,
                fromMode: "e2ee",
                toMode: "e2ee",
                items: stageItems,
            })
        ))).resolves.toEqual({ status: "validated" });
        await expect(inTx(async (tx) => (
            await applyAutomationAccountEncryptionTransitionStageInTx({
                tx,
                accountId: account.id,
                fromMode: "e2ee",
                toMode: "e2ee",
                items: stageItems,
            })
        ))).resolves.toEqual({ status: "applied" });
        const retainedWitnesses = await db.automationRun.findMany({
            where: { id: { in: stageItems.map((item) => item.runId) } },
            orderBy: { id: "asc" },
            select: {
                id: true,
                triggerEvidenceEnvelope: true,
                occurrenceEvidenceEqualityTag: true,
                errorMessage: true,
            },
        });
        expect(retainedWitnesses).toEqual([
            {
                id: "run-current-page-conversation-witness",
                triggerEvidenceEnvelope: conversationEvidence,
                occurrenceEvidenceEqualityTag: conversationTag,
                errorMessage: null,
            },
            {
                id: "run-current-page-event-witness",
                triggerEvidenceEnvelope: eventEvidence,
                occurrenceEvidenceEqualityTag: E2EE_TAG,
                errorMessage: rekeyedEventFailureDetail,
            },
        ]);

        const rekeyedEventStageItem = stageItems.find(
            (item) => item.runId === eventWitness.runId,
        );
        if (!rekeyedEventStageItem) {
            throw new Error("Expected the rekeyed Event stage item");
        }
        const plainEventFailureDetail = JSON.stringify(
            sealAutomationRunFailureDetailStoredEnvelopeV1({
                mode: "plain",
                correspondence: {
                    automationId: eventAutomation.id,
                    runId: eventWitness.runId,
                },
                detail: "plain current-page failure detail",
            }),
        );
        const plainEventEvidenceValue = {
            ...buildPlainEventEvidence(),
            occurrenceId: "current-page-event-witness",
        };
        const plainEventEvidence = JSON.stringify({
            t: "plain",
            v: plainEventEvidenceValue,
        });
        const plainEventExecutionInput = buildStrictPlainExecutionInput({
            templateVersion: 1,
            prompt: "plain current-page Event execution",
            evidence: plainEventEvidenceValue,
            assignmentMachineIds: ["machine-account-encryption-migration"],
        });
        const toPlainStageItem = {
            kind: "run" as const,
            runId: eventWitness.runId,
            origin: eventWitness.origin,
            expectedRevision: eventWitness.revision + 1,
            cause: eventWitness.cause,
            source: {
                ...rekeyedEventStageItem.target,
                summaryCiphertext: null,
            },
            target: {
                triggerEvidenceEnvelope: plainEventEvidence,
                occurrenceEvidenceEqualityTag: null,
                executionInputEnvelope: plainEventExecutionInput,
                workflowAcceptedSnapshotEnvelope: null,
                workflowCheckpointEnvelope: null,
                resultEnvelope: null,
                replyContextEnvelope: null,
                failureDetailEnvelope: plainEventFailureDetail,
                summaryCiphertext: null,
            },
        } satisfies AutomationAccountEncryptionTransitionStageItem;
        await expect(inTx(async (tx) => (
            await validateAutomationAccountEncryptionTransitionStageInTx({
                tx,
                accountId: account.id,
                fromMode: "e2ee",
                toMode: "plain",
                items: [toPlainStageItem],
            })
        ))).resolves.toEqual({ status: "validated" });
        await expect(inTx(async (tx) => (
            await applyAutomationAccountEncryptionTransitionStageInTx({
                tx,
                accountId: account.id,
                fromMode: "e2ee",
                toMode: "plain",
                items: [toPlainStageItem],
            })
        ))).resolves.toEqual({ status: "applied" });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: eventWitness.runId },
            select: {
                revision: true,
                triggerEvidenceEnvelope: true,
                occurrenceEvidenceEqualityTag: true,
                errorMessage: true,
            },
        })).resolves.toEqual({
            revision: eventWitness.revision + 2,
            triggerEvidenceEnvelope: plainEventEvidence,
            occurrenceEvidenceEqualityTag: null,
            errorMessage: plainEventFailureDetail,
        });
    });

    it("rejects a migration after canonical cancellation advances the Run revision", async () => {
        const seeded = await seedAutomationRuns();
        const directive = buildMigrationDirectiveForSeed(seeded);

        await expect(cancelAutomationRun({
            accountId: seeded.account.id,
            runId: seeded.eventRun.id,
        })).resolves.toMatchObject({
            id: seeded.eventRun.id,
            state: "cancelled",
        });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: seeded.eventRun.id },
            select: { revision: true },
        })).resolves.toEqual({ revision: seeded.eventRun.revision + 1 });

        await expect(inTx(async (tx) =>
            await migrateAutomationAccountEncryptionInTx({
                tx,
                accountId: seeded.account.id,
                toMode: "e2ee",
                directive,
            }),
        )).rejects.toBeInstanceOf(AutomationAccountEncryptionMigrationConflictError);

        await expect(db.automation.findUniqueOrThrow({
            where: { id: seeded.eventAutomation.id },
            select: { templateCiphertext: true, templateVersion: true },
        })).resolves.toEqual({
            templateCiphertext: seeded.eventAutomation.templateCiphertext,
            templateVersion: seeded.eventAutomation.templateVersion,
        });
    });

    it("exempts verified_webhook_delivery_v1 Run evidence during e2ee <-> plain Account migration and rejects extra keys or target tampering", async () => {
        const account = await db.account.create({
            data: {
                ...createSignedAccountContentBinding(),
                encryptionMode: "e2ee",
            },
        });
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const runId = randomUUID();
        const webhookPayload = {
            kind: "verified_webhook_delivery_v1" as const,
            deliveryId: "wh_del_1",
            endpointId: "wh_ep_1",
            routeId: "wh_route_1",
            pluginId: "com.example.github",
            verifierKind: "github_hmac_sha256_v1",
            webhookContributionId: "github-repository-webhook",
            handlerActionId: "com.example.github/ingest",
            sourceInstanceId: "github:org/repo",
            providerDeliveryId: "gh-delivery-1",
            deliveryIdentityDigest: "sha256:abcdef0123456789",
            payloadKind: "json",
            receivedAtMs: 1_724_000_005_000,
        };
        const webhookEvidence = AutomationPluginEventOccurrenceEvidenceV1Schema.parse({
            v: 1,
            kind: "pluginEvent",
            eventRef: {
                pluginId: "com.example.github",
                localId: "repository-event",
            },
            sourceSelectorId: SOURCE_SELECTOR_ID,
            occurrenceId: "webhook-delivery-1",
            occurredAt: 1_724_000_005_000,
            payload: webhookPayload,
        });
        const occurrenceKey = deriveAutomationOccurrenceKeyV1({
            triggerId,
            evidence: webhookEvidence,
        });
        const plainWebhookEnvelope = JSON.stringify({ t: "plain", v: webhookEvidence });
        const e2eeExecutionInput = buildStrictEncryptedExecutionInput({
            runId,
            templateVersion: 1,
            retainsOccurrenceEvidence: true,
        });
        const plainExecutionInput = buildStrictPlainExecutionInput({
            templateVersion: 1,
            prompt: "plain webhook exec",
            evidence: webhookEvidence,
            assignmentMachineIds: ["machine-account-encryption-migration"],
        });

        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: "Webhook E2EE Migration",
                enabled: false,
                targetType: "new_session",
                templateCiphertext: buildEncryptedTemplate("e2ee-webhook-template"),
                templateVersion: 1,
            },
        });
        const run = await db.automationRun.create({
            data: {
                id: runId,
                automationId: automation.id,
                accountId: account.id,
                state: "succeeded",
                scheduledAt: new Date("2026-12-09T00:00:00.000Z"),
                dueAt: new Date("2026-12-09T00:00:00.000Z"),
                triggerId,
                causeKind: "trigger",
                causeTriggerKind: "pluginEvent",
                causeTriggerRevision: 1,
                causeEventPluginId: "com.example.github",
                causeEventLocalId: "repository-event",
                causeSourceSelectorId: SOURCE_SELECTOR_ID,
                occurrenceKey,
                causeOccurredAt: new Date(webhookEvidence.occurredAt),
                triggerEvidenceEnvelope: plainWebhookEnvelope,
                occurrenceEvidenceEqualityTag: null,
                executionInputEnvelope: e2eeExecutionInput,
                revision: 1,
            },
        });

        const inspectedE2ee = await inTx(async (tx) => (
            await inspectAutomationAccountEncryptionTransitionInTx({
                tx,
                accountId: account.id,
                sourceMode: "e2ee",
            })
        ));
        expect(inspectedE2ee.status).toBe("complete");
        if (inspectedE2ee.status !== "complete") throw new Error("expected complete inspection");
        const e2eeWitness = inspectedE2ee.page.items.find(
            (item) => item.kind === "run" && item.runId === run.id,
        );
        if (!e2eeWitness || e2eeWitness.kind !== "run" || !("cause" in e2eeWitness)) throw new Error("expected run witness");

        const toPlainStageItem = {
            kind: "run" as const,
            runId: run.id,
            origin: e2eeWitness.origin,
            expectedRevision: e2eeWitness.revision,
            cause: e2eeWitness.cause,
            source: e2eeWitness.source,
            target: {
                triggerEvidenceEnvelope: plainWebhookEnvelope,
                occurrenceEvidenceEqualityTag: null,
                executionInputEnvelope: plainExecutionInput,
                workflowAcceptedSnapshotEnvelope: null,
                workflowCheckpointEnvelope: null,
                resultEnvelope: null,
                replyContextEnvelope: null,
                failureDetailEnvelope: null,
                summaryCiphertext: null,
            },
        } satisfies AutomationAccountEncryptionTransitionStageItem;

        await expect(inTx(async (tx) => (
            await validateAutomationAccountEncryptionTransitionStageInTx({
                tx,
                accountId: account.id,
                fromMode: "e2ee",
                toMode: "plain",
                items: [toPlainStageItem],
            })
        ))).resolves.toEqual({ status: "validated" });

        await db.account.update({
            where: { id: account.id },
            data: { encryptionMode: "plain", contentPublicKey: null, contentPublicKeySig: null },
        });
        await db.automation.update({
            where: { id: automation.id },
            data: { templateCiphertext: buildPlainTemplate("plain-webhook-template") },
        });
        await db.automationRun.update({
            where: { id: run.id },
            data: { executionInputEnvelope: plainExecutionInput },
        });

        const inspectedPlain = await inTx(async (tx) => (
            await inspectAutomationAccountEncryptionTransitionInTx({
                tx,
                accountId: account.id,
                sourceMode: "plain",
            })
        ));
        expect(inspectedPlain.status).toBe("complete");
        if (inspectedPlain.status !== "complete") throw new Error("expected complete plain inspection");
        const plainWitness = inspectedPlain.page.items.find(
            (item) => item.kind === "run" && item.runId === run.id,
        );
        if (!plainWitness || plainWitness.kind !== "run" || !("cause" in plainWitness)) throw new Error("expected plain run witness");

        const toE2eeStageItem = {
            kind: "run" as const,
            runId: run.id,
            origin: plainWitness.origin,
            expectedRevision: plainWitness.revision,
            cause: plainWitness.cause,
            source: plainWitness.source,
            target: {
                triggerEvidenceEnvelope: plainWebhookEnvelope,
                occurrenceEvidenceEqualityTag: null,
                executionInputEnvelope: e2eeExecutionInput,
                workflowAcceptedSnapshotEnvelope: null,
                workflowCheckpointEnvelope: null,
                resultEnvelope: null,
                replyContextEnvelope: null,
                failureDetailEnvelope: null,
                summaryCiphertext: null,
            },
        } satisfies AutomationAccountEncryptionTransitionStageItem;

        await expect(inTx(async (tx) => (
            await validateAutomationAccountEncryptionTransitionStageInTx({
                tx,
                accountId: account.id,
                fromMode: "plain",
                toMode: "e2ee",
                items: [toE2eeStageItem],
            })
        ))).resolves.toEqual({ status: "validated" });

        // Negative (b): tampering with target.triggerEvidenceEnvelope (even with same occurrenceKey) must be rejected on plain -> e2ee.
        const tamperedTargetEnvelope = JSON.stringify({
            t: "plain",
            v: {
                ...webhookEvidence,
                payload: {
                    ...webhookPayload,
                    deliveryId: "wh_del_tampered",
                },
            },
        });
        await expect(inTx(async (tx) => (
            await validateAutomationAccountEncryptionTransitionStageInTx({
                tx,
                accountId: account.id,
                fromMode: "plain",
                toMode: "e2ee",
                items: [{
                    ...toE2eeStageItem,
                    target: {
                        ...toE2eeStageItem.target,
                        triggerEvidenceEnvelope: tamperedTargetEnvelope,
                    },
                }],
            })
        ))).resolves.toEqual({ status: "invalid_content" });

        // Negative (a): extra/arbitrary keys in verified_webhook_delivery_v1 must NOT be exempted.
        const extraKeyEvidence = {
            ...webhookEvidence,
            payload: {
                ...webhookPayload,
                secretLeak: "should-not-be-plain",
            },
        };
        const extraKeyEnvelope = JSON.stringify({ t: "plain", v: extraKeyEvidence });
        await db.automationRun.update({
            where: { id: run.id },
            data: {
                triggerEvidenceEnvelope: extraKeyEnvelope,
                occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: extraKeyEvidence }),
            },
        });
        await expect(inTx(async (tx) => (
            await validateAutomationAccountEncryptionTransitionStageInTx({
                tx,
                accountId: account.id,
                fromMode: "plain",
                toMode: "e2ee",
                items: [{
                    ...toE2eeStageItem,
                    source: {
                        ...toE2eeStageItem.source,
                        triggerEvidenceEnvelope: extraKeyEnvelope,
                    },
                    target: {
                        ...toE2eeStageItem.target,
                        triggerEvidenceEnvelope: extraKeyEnvelope,
                    },
                }],
            })
        ))).resolves.toEqual({ status: "invalid_content" });
    });
});
