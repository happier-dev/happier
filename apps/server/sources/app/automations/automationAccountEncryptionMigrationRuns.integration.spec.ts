import { randomUUID } from "node:crypto";
import {
    admitAccountWritePolicy,
    sealEncryptedDataKeyEnvelopeV1,
    AccountEncryptionMigrateAutomationsDirectiveSchema,
    AutomationOccurrenceEvidenceEqualityTagV1Schema,
    type AutomationPluginEventOccurrenceEvidenceV1,
    AutomationRunPluginEventTriggerEvidenceV1Schema,
    AutomationTriggerIdSchema,
    deriveAutomationOccurrenceKeyV1,
    AutomationSourceSelectorIdV1Schema,
    sealAutomationTriggerDefinitionStoredEnvelopeV1,
    sealAutomationRunFailureDetailStoredEnvelopeV1,
    WorkflowAcceptedSnapshotV1Schema,
    serializeAutomationRunExecutionRecipeV1,
    type PluginJsonValueV2,
} from "@happier-dev/protocol";
import { sealWorkflowRunAcceptedEnvelopesV1 } from "@happier-dev/protocol/workflows";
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
    matchAutomationAccountEncryptionMigrationPostStateInTx,
    migrateAutomationAccountEncryptionInTx,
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

function buildWorkflowRunEnvelopes(params: Readonly<{
    mode: "plain" | "e2ee";
    accountId: string;
    runId: string;
    machineId: string;
    origin: { kind: "direct" } | { kind: "automation"; automationId: string };
}>): ReturnType<typeof sealWorkflowRunAcceptedEnvelopesV1> {
    const mode = params.mode === "plain" ? { mode: params.mode } as const : {
        mode: params.mode,
        runDataKey: WORKFLOW_TRANSITION_RUN_DATA_KEY,
        randomBytes: workflowTransitionRandomBytes,
    } as const;
    return sealWorkflowRunAcceptedEnvelopesV1({
        ...mode,
        accountId: params.accountId,
        runId: params.runId,
        acceptedSnapshot: WorkflowAcceptedSnapshotV1Schema.parse({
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
        }),
    });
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
                const snapshot = (mode: "e2ee" | "plain") => buildWorkflowRunEnvelopes({
                    ...scope, mode, machineId: "retained-workflow-machine", origin: { kind: "direct" },
                });
                const { acceptedEnvelope: sourceAcceptedSnapshotEnvelope, displayEnvelope: sourceDisplaySummaryEnvelope } = snapshot("e2ee");
                const { acceptedEnvelope: acceptedSnapshotEnvelope, displayEnvelope: displaySummaryEnvelope } = snapshot("plain");
                const run = await db.automationRun.create({
                    data: {
                        id: runId, accountId: account.id, linkedAccountId: account.id, originKind: "direct",
                        causeKind: null, state: "succeeded", workflowCustodyState: "settled",
                        workflowAcceptedSnapshotEnvelope: sourceAcceptedSnapshotEnvelope,
                        workflowDisplaySummaryEnvelope: sourceDisplaySummaryEnvelope,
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
                        sourceAcceptedSnapshotEnvelope, acceptedSnapshotEnvelope, displaySummaryEnvelope,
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
                select: { id: true, revision: true, workflowAcceptedSnapshotEnvelope: true, workflowDisplaySummaryEnvelope: true },
            });
            expect(migrated).toHaveLength(count);
            const targets = new Map<string, (typeof runs)[number]>(runs.map(run => [run.runId, run]));
            for (const row of migrated) {
                const target = targets.get(row.id);
                if (!target) throw new Error(`Unexpected migrated Workflow Run: ${row.id}`);
                expect(row.revision).toBe(target.expectedRunRevision + 1);
                expect(row.workflowAcceptedSnapshotEnvelope).toBe(target.workflow.acceptedSnapshotEnvelope);
                expect(row.workflowDisplaySummaryEnvelope).toBe(target.workflow.displaySummaryEnvelope);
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
        )).rejects.toBeInstanceOf(AutomationAccountEncryptionMigrationConflictError);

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
        )).rejects.toBeInstanceOf(AutomationAccountEncryptionMigrationConflictError);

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

});
