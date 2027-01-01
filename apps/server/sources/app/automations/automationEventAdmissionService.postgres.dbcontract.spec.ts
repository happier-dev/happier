import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
    serializeAutomationStoredWorkflowDefinitionRecipeV2,
    AutomationSourceSelectorIdV1Schema,
    AutomationTriggerIdSchema,
    buildAutomationPluginEventOccurrenceEvidenceV1,
    deriveAutomationOccurrenceKeyV1,
    normalizePluginReleaseFactsV1,
    serializeAutomationStoredDefinitionExecutionRecipeV1,
    sealAutomationTriggerDefinitionStoredEnvelopeV1,
    type AutomationSourceSelectorIdV1,
    type PluginJsonValueV2,
} from "@happier-dev/protocol";
import { buildAutomationRunSummaryChangeEntityIdV1 } from "@happier-dev/protocol/changes";
import { createPluginEventAutomationSetupResultV1JsonSchema } from "@happier-dev/protocol/automations/event-setup-result";

import { eventRouter } from "@/app/events/eventRouter";
import { db, initDbPostgres } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { setEligibleMachineAccessGrantInTx } from "@/testkit/machineAccessGrant.testkit";
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from "@happier-dev/protocol/machines/machineStoredContent";
import { updateAutomation } from "./automationCrudService";

import { admitAutomationEventV1 } from "./automationEventAdmissionService";
import { applyAccountEncryptionTransitionInTx } from "@/app/encryption/accountEncryptionTransition";
import { initEncrypt } from "@/modules/encrypt";
import { settleCloudAutomationRun } from "./automationCloudClaimService";
import { createAutomation, createAutomationTrigger, getAutomation, reconcileAutomationDefinition } from "./automationCrudService";
import { toAutomationDefinitionDetailApiDto, toAutomationDefinitionListItemApiDto } from "./automationApiProjection";
import { AutomationDefinitionCreateRequestSchema } from "@happier-dev/protocol/automations/automationApiV3";
import { HOME_VIEW_CHECK_REACHED_EVENT_REF_V1 } from "@happier-dev/protocol/dataViews/homeViewCheckV1";

const provider = String(
    process.env.HAPPIER_DB_PROVIDER ?? process.env.HAPPY_DB_PROVIDER ?? "",
).trim().toLowerCase();
const SERVER_IDENTITY_ID = `srv_eventAdmissionPg${randomUUID().split("-").join("")}`;
const PLUGIN_ID = "com.happier.postgres-event-admission-contract";
const PLUGIN_VERSION = "1.0.0";
const EVENT_LOCAL_ID = "repository-event";
const SETUP_ACTION_LOCAL_ID = "setup-repository-source";

function releaseFacts() {
    const sourceConfigSchema = { type: "object", additionalProperties: false } as const;
    return normalizePluginReleaseFactsV1({
        ref: { pluginId: PLUGIN_ID, version: PLUGIN_VERSION },
        archiveDigestSha256: `sha256:${"a".repeat(64)}`,
        normalizedManifest: {
            schemaVersion: 2,
            id: PLUGIN_ID,
            version: PLUGIN_VERSION,
            displayName: "PostgreSQL Event admission contract fixture",
            engines: { happier: "^1.0.0" },
            runtime: { apiVersion: 1 },
            entrypoints: { daemon: "./dist/index.js" },
            contributes: {
                actions: [{
                    id: SETUP_ACTION_LOCAL_ID,
                    title: "Set up repository source",
                    scopes: ["global"],
                    surfaces: ["plugin"],
                    dangerLevel: "safe",
                    execution: { target: "daemon" },
                    inputSchema: sourceConfigSchema,
                    resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(1, sourceConfigSchema),
                }],
                events: [{
                    id: EVENT_LOCAL_ID,
                    kind: "event",
                    title: "Repository event",
                    payloadSchema: {
                        type: "object",
                        properties: { action: { type: "string" } },
                        required: ["action"],
                        additionalProperties: false,
                    },
                    automation: {
                        v: 1,
                        eligible: true,
                        source: {
                            sourceContractVersion: 1,
                            supportedObservationTransports: ["checkpointedPull"],
                            sourceConfigSchema,
                            setupActionRef: { pluginId: PLUGIN_ID, localId: SETUP_ACTION_LOCAL_ID },
                        },
                    },
                }],
                webhooks: [],
            },
        },
        collectionContracts: [],
        uiSlots: [],
        packageAssetArchive: {
            archiveDigestSha256: `sha256:${"d".repeat(64)}`,
            resources: [],
        },
    });
}

function strictEventDefinitionRecipe(machineId: string): string {
    const serialized = serializeAutomationStoredDefinitionExecutionRecipeV1({
        v: 1,
        templateVersion: 1,
        template: { t: "plain", v: { v: 1, prompt: "native PostgreSQL Event contract" } },
        triggerEvidence: null,
        target: {
            kind: "newSession",
            spawn: {
                executionTarget: { serverId: "server-postgres-event-admission", machineId },
                directory: { kind: "path", path: "/tmp/postgres-event-admission" },
                agentTarget: {
                    kind: "agent",
                    identity: { pluginId: "happier.agent.codex", localId: "codex" },
                },
            },
        },
    });
    if (serialized.kind !== "available") {
        throw new Error("PostgreSQL Event admission fixture must use a strict recipe");
    }
    return serialized.serialized;
}

function triggerDefinitionEnvelope(params: Readonly<{
    automationId: string;
    triggerId: string;
    triggerRevision: number;
    sourceSelectorId: AutomationSourceSelectorIdV1;
}>): string {
    const definition: PluginJsonValueV2 = {
        v: 1,
        sourceInstanceId: "postgres-event-admission-repository",
        sourceConfig: {},
        displayLabel: "Postgres event repository",
        filter: null,
        maximumObservationAgeMs: null,
    };
    return JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
        mode: "plain",
        binding: {
            v: 1,
            automationId: params.automationId,
            triggerId: AutomationTriggerIdSchema.parse(params.triggerId),
            triggerRevision: params.triggerRevision,
            triggerKind: "pluginEvent",
            eventRef: { pluginId: PLUGIN_ID, localId: EVENT_LOCAL_ID },
            sourceSelectorId: params.sourceSelectorId,
        },
        definition,
    }));
}

describe.skipIf(provider !== "postgres" && provider !== "postgresql")(
    "PostgreSQL Automation Event admission contract",
    () => {
        let dbConnected = false;
        let accountId: string | null = null;
        const originalServerIdentityId = process.env.HAPPIER_SERVER_IDENTITY_ID;

        beforeAll(async () => {
            if (!process.env.DATABASE_URL) {
                throw new Error(
                    "Missing DATABASE_URL (required for the PostgreSQL Event admission contract).",
                );
            }
            process.env.HAPPIER_SERVER_IDENTITY_ID = SERVER_IDENTITY_ID;
            await initEncrypt("home-view-check-postgres-contract");
            initDbPostgres();
            await db.$connect();
            dbConnected = true;
        });

        afterEach(async () => {
            vi.restoreAllMocks();
            if (!accountId) return;
            await db.accountChange.deleteMany({ where: { accountId } });
            await db.automationRun.deleteMany({ where: { accountId } });
            await db.automation.deleteMany({ where: { accountId } });
            await db.dataView.deleteMany({ where: { accountId } });
            await db.artifact.deleteMany({ where: { accountId } });
            await db.pluginMachineMaterialization.deleteMany({ where: { accountId } });
            await db.accountPluginIntent.deleteMany({ where: { accountId } });
            await db.accountPluginRelease.deleteMany({ where: { accountId } });
            await db.machine.deleteMany({ where: { accountId } });
            await db.account.deleteMany({ where: { id: accountId } });
            accountId = null;
        });

        afterAll(async () => {
            if (originalServerIdentityId === undefined) {
                delete process.env.HAPPIER_SERVER_IDENTITY_ID;
            } else {
                process.env.HAPPIER_SERVER_IDENTITY_ID = originalServerIdentityId;
            }
            if (dbConnected) await db.$disconnect();
        });

        it("admits a Home crossing once and keeps future crossings stopped after either withdrawal", async () => {
            const owner = await db.account.create({ data: {
                encryptionMode: "plain", encryptionModeUpdatedAt: new Date(0),
            } });
            accountId = owner.id;
            const view = await db.dataView.create({ data: {
                accountId, viewArtifactId: randomUUID(), sourceKind: "broker_delivery",
                sourceRef: {}, revision: 1, hostedSourceCiphertext: Buffer.alloc(0),
                rowLimit: 1000, outputBytesLimit: 65536,
            } });
            const due = new Date(Date.now() - 10_000);
            const checkTriggerId = AutomationTriggerIdSchema.parse(randomUUID());
            const cloudDataView = { dataViewId: view.id, revision: view.revision };
            const authentication = { authenticationAuthority: "present_user" } as const;
            const observationOnly = {
                kind: "observationOnly", templateVersion: 1, brokerDeliveryReview: "YQ",
                brokerDelivery: {
                    brokerId: "schedule-broker",
                    permission: { permissionId: randomUUID(), permissionDigest: Buffer.alloc(32, 0xaa).toString("base64url") },
                    input: { sealedOperand: { keyId: "broker-key", ciphertext: "YQ" } },
                },
            } as const;
            const schedule = { kind: "interval", scheduleExpr: null, everyMs: 900_000, timezone: null } as const;
            const check = await createAutomation({ accountId, authentication, input: AutomationDefinitionCreateRequestSchema.parse({
                automationId: randomUUID(), name: "Home check", enabled: true, cloudDataView, assignments: [], observationOnly,
                triggers: [{ triggerId: checkTriggerId, trigger: { kind: "schedule", enabled: true, schedule } }],
            }) });
            const workflowId = randomUUID();
            await db.artifact.create({ data: { id: workflowId, accountId,
                header: Buffer.from(encodePlainArtifactStoredContent({ kind: "workflow-definition.v1" }), "base64"),
                body: Buffer.from(encodePlainArtifactStoredContent({}), "base64"),
                dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, "base64"),
            } });
            const machine = await db.machine.create({ data: { id: randomUUID(), accountId, metadata: "{}" } });
            const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
                v: 2, templateVersion: 1, triggerEvidence: null,
                workflow: { t: "plain", v: { workspace: { directory: "/repo" }, executionTarget: { kind: "session" } } },
            });
            if (recipe.kind !== "available") throw new Error("Expected a Workflow execution recipe");
            const workflow = await db.automation.create({ data: {
                accountId, name: "Look into the Home check", workflowDefinitionId: workflowId,
                templateCiphertext: recipe.serialized, templateVersion: 1,
                assignments: { create: { machineId: machine.id, enabled: true } },
            } });
            const homeViewCheck = { automationId: check.id, triggerId: checkTriggerId, viewId: view.viewArtifactId, viewRevision: view.revision };
            await createAutomationTrigger({ accountId, authentication, automationId: workflow.id, triggerId: randomUUID(),
                trigger: { kind: "pluginEvent", enabled: true, eventRef: HOME_VIEW_CHECK_REACHED_EVENT_REF_V1,
                    sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(randomUUID()), sourceContractVersion: 1,
                    observationTransport: { kind: "checkpointedPull" },
                    homeViewCheck,
                },
            });
            const configuredWorkflow = await getAutomation({ accountId, automationId: workflow.id });
            if (!configuredWorkflow) throw new Error("Expected the saved Workflow");
            const currentness = { mode: "plain", version: 0, contentKeyFingerprint: null } as const;
            expect(toAutomationDefinitionListItemApiDto(configuredWorkflow, null).triggers).toMatchObject([{ homeViewCheck }]);
            expect(toAutomationDefinitionDetailApiDto(configuredWorkflow, currentness, null).triggers).toMatchObject([{
                homeViewCheck, triggerDefinitionEnvelope: JSON.stringify({ homeViewCheck }),
            }]);
            const workerId = randomUUID();
            const attempt = 1;
            const crossing = due.getTime() - 1000;
            async function seedAttempt(ordinal: number) {
                const checkTrigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: checkTriggerId },
                    select: { id: true, revision: true } });
                const scheduledAt = new Date(due.getTime() + ordinal);
                return await db.automationRun.create({ data: {
                    accountId: owner.id, linkedAccountId: owner.id, automationId: check.id,
                    cloudJobKind: "data_view_run", cloudDataViewId: view.id, cloudDataViewRevision: view.revision,
                    triggerId: checkTrigger.id, causeTriggerRevision: checkTrigger.revision,
                    causeKind: "trigger", causeTriggerKind: "schedule", causeOccurredAt: scheduledAt,
                    causeScheduledFor: scheduledAt, scheduledAt, dueAt: scheduledAt,
                    occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: checkTrigger.id,
                        evidence: { v: 1, kind: "schedule", scheduledFor: scheduledAt.getTime() } }),
                    state: "running", startedAt: scheduledAt, claimedByWorkerId: workerId, attempt,
                    leaseExpiresAt: new Date(Date.now() + 60_000),
                } });
            }
            const settle = (runId: string, periodEnd: number) => {
                const settlement = { runId, workerId, attempt, outcome: { kind: "succeeded", alertObservation: { conditionFingerprint: "alert-condition",
                        signal: "active", lastDeliveredAt: null, lastObservedPeriodTo: periodEnd } } as const,
                    investigation: { at: periodEnd, evidence: { t: 'plain' as const, v: { period: { from: periodEnd - 1000, to: periodEnd }, value: 4, limit: 5, chart: { points: [{ periodStart: periodEnd - 1000, periodEnd: periodEnd, value: 4 }], pointIndex: 0 } } } } };
                return settleCloudAutomationRun(settlement);
            };
            const first = await seedAttempt(1);
            const repeat = await seedAttempt(2);
            await expect(Promise.all([settle(first.id, crossing), settle(repeat.id, crossing)])).resolves.toEqual([true, true]);
            const admitted = await db.automationRun.findMany({ where: { automationId: workflow.id }, select: { id: true, state: true } });
            expect(admitted).toHaveLength(1);

            async function saveCheck(enabled: boolean, reviewed = false) {
                const saved = await db.automation.findUniqueOrThrow({ where: { id: check.id }, select: { templateVersion: true } });
                const currentTrigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: checkTriggerId }, select: { revision: true } });
                return await reconcileAutomationDefinition({ accountId: owner.id, authentication, automationId: check.id, input: {
                    expectedTemplateVersion: saved.templateVersion, name: "Home check", description: null, enabled,
                    cloudDataView, assignments: [], removedTriggers: [],
                    ...(reviewed ? { observationOnly: { ...observationOnly, templateVersion: saved.templateVersion + 1 } } : {}),
                    triggers: [{ kind: "existing", triggerId: checkTriggerId, expectedRevision: currentTrigger.revision,
                        ...(reviewed ? { enabled: true, trigger: { kind: "schedule", schedule, advanceRevision: true } } : {}) }],
                } });
            }
            await saveCheck(false);
            const afterStop = await seedAttempt(3);
            await expect(settle(afterStop.id, crossing + 1)).resolves.toBe(true);
            expect(await db.automationRun.count({ where: { automationId: workflow.id } })).toBe(1);

            await saveCheck(true);
            const afterResume = await seedAttempt(4);
            await expect(settle(afterResume.id, crossing + 2)).resolves.toBe(true);
            expect(await db.automationRun.count({ where: { automationId: workflow.id } })).toBe(1);

            await saveCheck(true, true);
            const afterSave = await seedAttempt(5);
            await expect(settle(afterSave.id, crossing + 3)).resolves.toBe(true);
            expect(await db.automationRun.count({ where: { automationId: workflow.id } })).toBe(2);

            for (const toMode of ["e2ee", "plain"] as const) {
                const account = await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { seq: true } });
                await inTx(tx => applyAccountEncryptionTransitionInTx(tx, {
                    accountId: owner.id, expectedVersion: account.seq, toMode, contentKey: { kind: "preserve" },
                }));
            }
            const afterSwitch = await seedAttempt(6);
            await expect(settle(afterSwitch.id, crossing + 4)).resolves.toBe(true);
            expect(await db.automationRun.count({ where: { automationId: workflow.id } })).toBe(2);
            expect(await db.automationRun.findUnique({ where: { id: admitted[0]!.id }, select: { state: true } }))
                .toEqual({ state: admitted[0]!.state });
        });

        it("admits and rejoins a verified webhook for a Workflow with a direct Artifact reader", async () => {
            const owner = await db.account.create({ data: { encryptionMode: "plain" } });
            accountId = owner.id;
            const reader = await db.account.create({ data: { encryptionMode: "plain" } });
            const workflowId = randomUUID();
            try {
                await db.artifact.create({ data: { id: workflowId, accountId: owner.id,
                    header: Buffer.from(encodePlainArtifactStoredContent({ kind: "workflow-definition.v1" }), "base64"),
                    body: Buffer.from(encodePlainArtifactStoredContent({}), "base64"),
                    dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, "base64") } });
                await db.artifactGrant.create({ data: { artifactId: workflowId, accountId: reader.id,
                    principalKind: "account", accessLevel: "view", createdByAccountId: owner.id } });
                const machineId = randomUUID();
                await db.machine.create({ data: { id: machineId, accountId: owner.id, metadata: "{}" } });
                const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
                    v: 2, templateVersion: 1, triggerEvidence: null,
                    workflow: { t: "plain", v: { workspace: { directory: "/repo" }, executionTarget: { kind: "session" } } },
                });
                if (recipe.kind !== "available") throw new Error("Expected a Workflow execution recipe");
                const automationId = randomUUID();
                const endpointId = randomUUID();
                const triggerId = randomUUID();
                const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(randomUUID());
                await db.automation.create({ data: { id: automationId, accountId: owner.id, name: "Shared Workflow",
                    workflowDefinitionId: workflowId, templateCiphertext: recipe.serialized, templateVersion: 1,
                    assignments: { create: { machineId, enabled: true } },
                    triggers: { create: { id: triggerId, kind: "pluginEvent", enabled: true, revision: 1,
                        eventPluginId: PLUGIN_ID, eventLocalId: EVENT_LOCAL_ID, sourceSelectorId, sourceContractVersion: 1,
                        observationTransport: "durablePush", webhookEndpointId: endpointId, observationStartsAt: new Date(0),
                        definitionEnvelope: triggerDefinitionEnvelope({ automationId, triggerId, triggerRevision: 1, sourceSelectorId }) } } } });
                const now = Date.now();
                const admit = () => admitAutomationEventV1({ kind: "verifiedSep3415Webhook", accountId: owner.id,
                    event: { endpointId, sourceIdentity: "webhook-source", routingSourceInstanceId: "webhook-source",
                        eventId: "event", occurredAt: now, observationReceivedAt: now, payload: { action: "opened" } } });
                const first = await admit();
                expect(first).toMatchObject({ kind: "admitted", runIds: [expect.any(String)] });
                await expect(admit()).resolves.toMatchObject({ ...first, kind: "rejoined" });
                await expect(db.automationRun.count({ where: { automationId } })).resolves.toBe(1);
            } finally {
                await db.accountChange.deleteMany({ where: { accountId: reader.id } });
                await db.artifactGrant.deleteMany({ where: { artifactId: workflowId } });
                await db.account.delete({ where: { id: reader.id } });
            }
        });

        it("replaces a queued scoped webhook Run after moving its trigger to a different Machine", async () => {
            const owner = await db.account.create({ data: { encryptionMode: "plain" } });
            accountId = owner.id;
            const formerCustodian = await db.account.create({ data: { encryptionMode: "plain" } });
            const createMachine = (ownerAccountId: string) => db.machine.create({ data: {
                id: randomUUID(), accountId: ownerAccountId, installationId: randomUUID(),
                metadata: encodePlainMachineStoredContent({ host: "webhook-host", platform: "linux", happyCliVersion: "test",
                    homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }),
                dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64"),
            } });
            const session = await db.session.create({ data: {
                accountId: owner.id, tag: randomUUID(), encryptionMode: "plain", metadata: "{}",
            } });
            const automationId = randomUUID();
            try {
                const formerMachine = await createMachine(formerCustodian.id);
                const currentMachine = await createMachine(owner.id);
                expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
                    actorAccountId: formerCustodian.id, machineId: formerMachine.id,
                    principal: { kind: "account", accountId: owner.id }, level: "view",
                }))).toMatchObject({ kind: "saved" });
                const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
                    v: 2, templateVersion: 1, triggerEvidence: null,
                    workflow: { t: "plain", v: { workspace: { directory: "/repo" }, executionTarget: { kind: "session" } } },
                });
                if (recipe.kind !== "available") throw new Error("Expected a Workflow execution recipe");
                const endpointId = randomUUID();
                const triggerId = randomUUID();
                const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(randomUUID());
                await db.automation.create({ data: {
                    id: automationId, accountId: owner.id, name: "Scoped Workflow", scopeSessionId: session.id,
                    templateCiphertext: recipe.serialized, templateVersion: 1,
                    assignments: { create: { machineId: formerMachine.id, enabled: true } },
                    triggers: { create: { id: triggerId, kind: "pluginEvent", enabled: true, revision: 1,
                        eventPluginId: PLUGIN_ID, eventLocalId: EVENT_LOCAL_ID, sourceSelectorId, sourceContractVersion: 1,
                        observationTransport: "durablePush", webhookEndpointId: endpointId, observationStartsAt: new Date(0),
                        definitionEnvelope: triggerDefinitionEnvelope({ automationId, triggerId, triggerRevision: 1, sourceSelectorId }) } },
                } });
                const now = Date.now();
                const admit = (eventId: string) => admitAutomationEventV1({ kind: "verifiedSep3415Webhook", accountId: owner.id,
                    event: { endpointId, sourceIdentity: "webhook-source", routingSourceInstanceId: "webhook-source",
                        eventId, occurredAt: now, observationReceivedAt: now, payload: { action: "opened" } } });
                expect(await admit("event")).toMatchObject({ kind: "admitted", runIds: [expect.any(String)] });
                const previous = await db.automationRun.findFirstOrThrow({
                    where: { automationId }, select: { id: true, state: true, assignments: { select: { machineId: true } } },
                });
                expect(previous).toMatchObject({ state: "queued", assignments: [{ machineId: formerMachine.id }] });
                await expect(updateAutomation({ accountId: owner.id, automationId,
                    input: { assignments: [{ machineId: currentMachine.id }] } }))
                    .resolves.toMatchObject({ enabled: true, assignments: [{ machineId: currentMachine.id }] });

                await expect(admit("replacement")).resolves.toMatchObject({ kind: "admitted", runIds: [expect.any(String)] });
                await expect(db.automationRun.findUniqueOrThrow({
                    where: { id: previous.id }, select: { state: true, errorCode: true },
                })).resolves.toEqual({ state: "skipped", errorCode: "superseded_by_newer_occurrence" });
                await expect(db.automationRun.findMany({ where: { automationId, state: "queued" },
                    select: { assignments: { select: { machineId: true } } },
                })).resolves.toEqual([{ assignments: [{ machineId: currentMachine.id }] }]);
            } finally {
                await db.automationRun.deleteMany({ where: { automationId } });
                await db.automation.deleteMany({ where: { id: automationId } });
                await db.session.deleteMany({ where: { id: session.id } });
                await db.machine.deleteMany({ where: { accountId: formerCustodian.id } });
                await db.accountChange.deleteMany({ where: { accountId: formerCustodian.id } });
                await db.account.delete({ where: { id: formerCustodian.id } });
            }
        });

        it("serializes concurrent exact occurrences and admits one Run per same-source trigger", async () => {
            const suffix = randomUUID();
            const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(randomUUID());
            const machineId = `postgres-event-admission-machine-${suffix}`;
            const machineInstallationId = `postgres-event-admission-installation-${suffix}`;
            const materializationId = `postgres-event-admission-materialization-${suffix}`;
            const automationId = `postgres-event-admission-automation-${suffix}`;
            const triggerId = `postgres-event-admission-trigger-${suffix}`;
            const secondTriggerId = `postgres-event-admission-trigger-second-${suffix}`;
            const account = await db.account.create({
                data: { publicKey: null, encryptionMode: "plain" },
                select: { id: true },
            });
            accountId = account.id;
            const release = releaseFacts();
            await db.machine.create({
                data: {
                    id: machineId,
                    accountId: account.id,
                    metadata: "{}",
                    installationId: machineInstallationId,
                    pluginMaterializationRevision: 1n,
                },
            });
            await db.accountPluginIntent.create({
                data: {
                    accountId: account.id,
                    pluginId: PLUGIN_ID,
                    desiredVersion: PLUGIN_VERSION,
                    enabled: true,
                    writableCollections: [],
                },
            });
            await db.accountPluginRelease.create({
                data: {
                    accountId: account.id,
                    pluginId: PLUGIN_ID,
                    version: PLUGIN_VERSION,
                    archiveDigestSha256: release.archiveDigestSha256,
                    normalizedManifest: release.normalizedManifest,
                    collectionContracts: [],
                    uiSlots: [],
                    packageAssetArchive: release.packageAssetArchive,
                },
            });
            await db.pluginMachineMaterialization.create({
                data: {
                    accountId: account.id,
                    serverIdentityId: SERVER_IDENTITY_ID,
                    machineId,
                    materializationId,
                    pluginId: PLUGIN_ID,
                    version: PLUGIN_VERSION,
                    sourceClass: "registryPackage",
                    portableRelease: true,
                    archiveDigestSha256: release.archiveDigestSha256,
                    uiArtifacts: [],
                    enabled: true,
                    trustState: "trusted",
                    observedAt: new Date("2026-08-10T00:00:00.000Z"),
                },
            });
            await db.automation.create({
                data: {
                    id: automationId,
                    accountId: account.id,
                    name: "PostgreSQL Event admission contract",
                    enabled: true,
                    targetType: "new_session",
                    templateCiphertext: strictEventDefinitionRecipe(machineId),
                    templateVersion: 1,
                },
            });
            const createTrigger = async (params: Readonly<{
                triggerId: string;
                sourceSelectorId: AutomationSourceSelectorIdV1;
            }>) => await db.automationTrigger.create({
                data: {
                    id: params.triggerId,
                    automationId,
                    kind: "pluginEvent",
                    enabled: true,
                    revision: 1,
                    eventPluginId: PLUGIN_ID,
                    eventLocalId: EVENT_LOCAL_ID,
                    sourceSelectorId: params.sourceSelectorId,
                    sourceContractVersion: 1,
                    observationTransport: "checkpointedPull",
                    watcherMachineId: machineId,
                    watcherMachineInstallationId: machineInstallationId,
                    watcherPluginId: PLUGIN_ID,
                    watcherMaterializationId: materializationId,
                    definitionEnvelope: triggerDefinitionEnvelope({
                        automationId,
                        triggerId: params.triggerId,
                        triggerRevision: 1,
                        sourceSelectorId: params.sourceSelectorId,
                    }),
                },
            });
            await createTrigger({ triggerId, sourceSelectorId });
            await db.automationAssignment.create({
                data: { automationId, machineId, enabled: true },
            });
            const currentness = async () => {
                const current = await db.account.findUniqueOrThrow({
                    where: { id: account.id },
                    select: { seq: true },
                });
                return {
                    v: 1,
                    t: "plain" as const,
                    accountCurrentness: {
                        mode: "plain" as const,
                        version: current.seq,
                        contentKeyFingerprint: null,
                    },
                };
            };
            const eventInput = (
                action: string,
                definitions: readonly Readonly<{
                    automationId: string;
                    triggerId: string;
                    triggerRevision: number;
                    sourceSelectorId: AutomationSourceSelectorIdV1;
                }>[] = [{
                    automationId,
                    triggerId,
                    triggerRevision: 1,
                    sourceSelectorId,
                }],
            ) => ({
                eventRef: { pluginId: PLUGIN_ID, localId: EVENT_LOCAL_ID },
                occurrenceId: `postgres-event-admission-delivery-${suffix}`,
                occurredAt: 1_723_247_200_000,
                observationReceivedAt: 1_723_247_201_000,
                payload: { action },
                definitions,
            });
            const caller = {
                pluginId: PLUGIN_ID,
                occurrenceId: `postgres-event-admission-caller-occurrence-${suffix}`,
                machineId,
                machineInstallationId,
                materializationId,
                sourceCustody: {
                    kind: "managed" as const,
                    immutableGenerationId: `generation-${suffix}`,
                    installSource: "archive" as const,
                },
            };
            const admit = async (params: Readonly<{
                input: ReturnType<typeof eventInput>;
                hostEvidence: Awaited<ReturnType<typeof currentness>>;
            }>) => await admitAutomationEventV1({
                accountId: account.id,
                caller,
                request: {
                    v: 1,
                    caller: {
                        pluginId: caller.pluginId,
                        occurrenceId: caller.occurrenceId,
                        sourceCustody: caller.sourceCustody,
                        materialization: {
                            pluginId: caller.pluginId,
                            machineId: caller.machineId,
                            materializationId: caller.materializationId,
                        },
                    },
                    input: params.input,
                    hostEvidence: params.hostEvidence,
                },
            });
            const emitUpdate = vi.spyOn(eventRouter, "emitUpdate").mockImplementation(() => {});
            const concurrentHostEvidence = await currentness();
            const [first, second] = await Promise.all([
                admit({
                    input: eventInput("opened"),
                    hostEvidence: concurrentHostEvidence,
                }),
                admit({
                    input: eventInput("opened"),
                    hostEvidence: concurrentHostEvidence,
                }),
            ]);

            const results = [first.results[0]!, second.results[0]!];
            expect(results.map((result) => result.kind).sort()).toEqual([
                "admitted",
                "rejoined",
            ]);
            expect(results.every((result) => result.checkpointSafe)).toBe(true);
            const runIds = results.flatMap((result) => (
                result.kind === "admitted" || result.kind === "rejoined" ? [result.runId] : []
            ));
            expect(new Set(runIds).size).toBe(1);
            const runId = runIds[0];
            if (!runId) {
                throw new Error("PostgreSQL concurrent admission must return one Run ID");
            }
            expect(await db.automationRun.count({ where: { accountId: account.id } })).toBe(1);
            const occurrenceEvidence = buildAutomationPluginEventOccurrenceEvidenceV1({
                eventRef: { pluginId: PLUGIN_ID, localId: EVENT_LOCAL_ID },
                sourceSelectorId,
                occurrenceId: `postgres-event-admission-delivery-${suffix}`,
                occurredAt: 1_723_247_200_000,
                payload: { action: "opened" },
            });
            await expect(db.automationRun.findUniqueOrThrow({
                where: { id: runId },
                select: {
                    state: true,
                    revision: true,
                    triggerId: true,
                    causeKind: true,
                    causeTriggerKind: true,
                    causeTriggerRevision: true,
                    causeEventPluginId: true,
                    causeEventLocalId: true,
                    causeOccurredAt: true,
                    occurrenceKey: true,
                    occurrenceEvidenceEqualityTag: true,
                    causeSourceSelectorId: true,
                    triggerEvidenceEnvelope: true,
                },
            })).resolves.toEqual({
                state: "queued",
                revision: 0,
                triggerId,
                causeKind: "trigger",
                causeTriggerKind: "pluginEvent",
                causeTriggerRevision: 1,
                causeEventPluginId: PLUGIN_ID,
                causeEventLocalId: EVENT_LOCAL_ID,
                causeOccurredAt: new Date(1_723_247_200_000),
                occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: occurrenceEvidence }),
                occurrenceEvidenceEqualityTag: null,
                causeSourceSelectorId: sourceSelectorId,
                triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: occurrenceEvidence }),
            });
            expect((await currentness()).accountCurrentness.version).toBe(
                concurrentHostEvidence.accountCurrentness.version + 1,
            );
            expect(await db.accountChange.count({
                where: { accountId: account.id, kind: "automation", entityId: buildAutomationRunSummaryChangeEntityIdV1(automationId, runId) },
            })).toBe(1);
            expect(emitUpdate).toHaveBeenCalledTimes(4);
            expect(emitUpdate).toHaveBeenCalledWith(expect.objectContaining({
                userId: account.id,
                payload: expect.objectContaining({
                    body: expect.objectContaining({
                        t: "automation-run-updated",
                        runId,
                        automationId,
                        state: "queued",
                    }),
                }),
                recipientFilter: { type: "user-scoped-only" },
            }));
            expect(emitUpdate).toHaveBeenCalledWith(expect.objectContaining({
                userId: account.id,
                payload: expect.objectContaining({
                    body: expect.objectContaining({
                        t: "automation-run-updated",
                        runId,
                        automationId,
                        state: "queued",
                        targetMachineId: machineId,
                    }),
                }),
                recipientFilter: { type: "machine-only", machineId },
            }));

            emitUpdate.mockClear();
            await createTrigger({
                triggerId: secondTriggerId,
                sourceSelectorId,
            });
            const secondAdmission = await admit({
                input: eventInput("opened", [{
                    automationId,
                    triggerId: secondTriggerId,
                    triggerRevision: 1,
                    sourceSelectorId,
                }]),
                hostEvidence: await currentness(),
            });
            expect(secondAdmission.results).toEqual([
                expect.objectContaining({ kind: "admitted", checkpointSafe: true }),
            ]);
            const secondResult = secondAdmission.results[0];
            if (!secondResult || secondResult.kind !== "admitted") {
                throw new Error("same-source second trigger admission must create a Run");
            }
            const secondRunId = secondResult.runId;
            expect(secondRunId).not.toBe(runId);
            expect(await db.automationRun.findMany({
                where: { accountId: account.id },
                select: { automationId: true, triggerId: true, occurrenceKey: true, causeSourceSelectorId: true },
                orderBy: { triggerId: "asc" },
            })).toEqual([
                {
                    automationId,
                    triggerId,
                    occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: occurrenceEvidence }),
                    causeSourceSelectorId: sourceSelectorId,
                },
                {
                    automationId,
                    triggerId: secondTriggerId,
                    occurrenceKey: deriveAutomationOccurrenceKeyV1({
                        triggerId: secondTriggerId,
                        evidence: buildAutomationPluginEventOccurrenceEvidenceV1({
                            eventRef: { pluginId: PLUGIN_ID, localId: EVENT_LOCAL_ID },
                            sourceSelectorId,
                            occurrenceId: `postgres-event-admission-delivery-${suffix}`,
                            occurredAt: 1_723_247_200_000,
                            payload: { action: "opened" },
                        }),
                    }),
                    causeSourceSelectorId: sourceSelectorId,
                },
            ]);

            await expect(admit({
                input: eventInput("opened", [
                    { automationId, triggerId, triggerRevision: 1, sourceSelectorId },
                    {
                        automationId,
                        triggerId: secondTriggerId,
                        triggerRevision: 1,
                        sourceSelectorId,
                    },
                ]),
                hostEvidence: await currentness(),
            })).resolves.toEqual({
                results: [
                    { kind: "rejoined", runId, checkpointSafe: true },
                    { kind: "rejoined", runId: secondRunId, checkpointSafe: true },
                ],
                continuation: {
                    kind: "ready",
                    accountCurrentness: (await currentness()).accountCurrentness,
                },
            });

            await expect(admit({
                input: eventInput("closed"),
                hostEvidence: await currentness(),
            })).resolves.toEqual({
                results: [{
                    kind: "blocked",
                    reason: "occurrenceConflict",
                    checkpointSafe: false,
                }],
                continuation: {
                    kind: "ready",
                    accountCurrentness: (await currentness()).accountCurrentness,
                },
            });
            expect(await db.automationRun.count({ where: { accountId: account.id } })).toBe(2);
        });
    },
);
