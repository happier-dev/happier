import { randomBytes, randomUUID } from "node:crypto";
import { readIndexedBundledDeclarationManifest } from "../../../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs";
import { createAccountWorkflowTriggerActions } from "@happier-dev/protocol/actions/executor/workflowTriggerAccountHost";
import { createHostReviewedChildPortV1 } from "@happier-dev/protocol/actions/executor/deploymentRoleChild";
import { DEPLOYMENT_RECEIPT_EVENT_REFS_V1 } from "@happier-dev/protocol/deployments/deploymentReceiptEventsV1";
import { PluginManifestV2Schema } from "@happier-dev/protocol/plugins/manifest/v2";
import {
    AutomationDefinitionDetailSchema,
    AutomationDefinitionDetailsResponseSchema,
    AutomationDefinitionListResponseSchema,
    WorkflowTriggerWriteResultV1Schema,
    createActionExecutor,
    createWorkflowActionExecutor,
    createWorkflowDefinitionActions,
    type ActionExecutorContext,
} from "@happier-dev/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerAutomationV3Routes } from "@/app/api/routes/automations/registerAutomationV3Routes";
import { createReleaseLessDeclarationV1 } from "@/app/plugins/availability/currentDeclaration";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";

describe("observation-only pluginEvent trigger identity through real automation admission", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-observation-trigger-identity-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.automationTrigger.deleteMany(),
            () => db.automationAssignment.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.pluginMachineMaterialization.deleteMany(),
            () => db.accountPluginIntent.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("persists distinct triggers for two failure observers under one Link Action request and replays idempotently", async () => {
        const serverId = await getOrCreateServerIdentityId();
        const account = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const machineId = `machine-${randomUUID()}`;
        const installationId = `install-${randomUUID()}`;
        await db.machine.create({
            data: {
                id: machineId,
                accountId: account.id,
                installationId,
                metadata: "{}",
                active: true,
                lastActiveAt: new Date(),
                pluginMaterializationRevision: 1n,
            },
        });
        const manifest = PluginManifestV2Schema.parse(
            readIndexedBundledDeclarationManifest(
                new URL("../../../../cli/assets/bundled-plugin-manifests/machine-services.json", import.meta.url),
            ),
        );
        const declaration = createReleaseLessDeclarationV1(manifest);
        await db.accountPluginIntent.create({
            data: {
                accountId: account.id,
                pluginId: manifest.id,
                enabled: true,
                writableCollections: [],
                releaseLessDeclaration: declaration,
            },
        });
        const materializationId = "daemon-selected:happier.machine.services";
        await db.pluginMachineMaterialization.create({
            data: {
                accountId: account.id,
                serverIdentityId: serverId,
                machineId,
                materializationId,
                pluginId: manifest.id,
                version: manifest.version,
                sourceClass: "bundledFirstParty",
                portableRelease: false,
                archiveDigestSha256: declaration.manifestDigestSha256,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: new Date(),
            },
        });

        await withAuthenticatedTestApp(registerAutomationV3Routes, async (app) => {
            const headers = { "x-test-user-id": account.id };
            const unexpected = async (): Promise<never> => {
                throw new Error("Unexpected Artifact or saved Workflow access");
            };
            const definitions = createWorkflowDefinitionActions({
                artifactStore: {
                    read: unexpected,
                    list: unexpected,
                    create: unexpected,
                    update: unexpected,
                    delete: unexpected,
                },
                encodeListCursor: (row) => row.artifactId,
                assertDefinitionWriteAllowed: unexpected,
            });
            const createPayloads: unknown[] = [];
            const triggers = createAccountWorkflowTriggerActions({
                resolveEncryption: async () => ({
                    kind: "available",
                    witness: { mode: "plain", version: 1, contentKeyFingerprint: null },
                }),
                randomBytes,
                automations: {
                    create: async (input, beforeWrite) => {
                        await beforeWrite?.();
                        createPayloads.push(input);
                        const response = await app.inject({
                            method: "POST",
                            url: "/v3/automations",
                            headers,
                            payload: input,
                        });
                        if (response.statusCode !== 200) {
                            throw Object.assign(new Error(`create_failed:${response.statusCode}:${response.body}`), {
                                status: response.statusCode,
                                body: response.body,
                            });
                        }
                        return AutomationDefinitionDetailSchema.parse(response.json());
                    },
                    get: async (id) => {
                        const response = await app.inject({ method: "GET", url: `/v3/automations/${id}`, headers });
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationDefinitionDetailSchema.parse(response.json());
                    },
                    list: async (input) => {
                        const query = new URLSearchParams(
                            Object.entries(input).flatMap(([key, value]) => (value == null ? [] : [[key, String(value)]])),
                        );
                        const response = await app.inject({ method: "GET", url: `/v3/automations?${query}`, headers });
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationDefinitionListResponseSchema.parse(response.json());
                    },
                    listDetails: async (input) => {
                        const response = await app.inject({
                            method: "POST",
                            url: "/v3/automations/query",
                            headers,
                            payload: { ...input, details: true },
                        });
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationDefinitionDetailsResponseSchema.parse(response.json());
                    },
                    reconcile: async (id, input, _current, beforeWrite) => {
                        await beforeWrite?.();
                        const response = await app.inject({
                            method: "PUT",
                            url: `/v3/automations/${id}`,
                            headers,
                            payload: input,
                        });
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationDefinitionDetailSchema.parse(response.json());
                    },
                    delete: unexpected,
                },
                newId: () => randomUUID(),
                resolveWorkflow: unexpected,
            });
            const executor = createActionExecutor({
                workflowAction: createWorkflowActionExecutor({
                    isWorkflowFeatureEnabled: () => true,
                    definitions,
                    triggers,
                    runs: { execute: unexpected },
                }),
            });

            const linkRequestId = `link-req-${randomUUID()}`;
            const baseContext: ActionExecutorContext = {
                surface: "cli",
                authority: "account_automation",
                actionCaller: { kind: "host" },
                runtimeAccountId: account.id,
                actionRequestId: linkRequestId,
            };
            const port = createHostReviewedChildPortV1({
                actionId: "deployments.targets.link",
                input: { environmentId: "env-1", role: "runtime" },
                context: baseContext,
                plan: {
                    children: [{ action: "workflow.trigger.add", role: "platform-failure.enroll" }],
                },
                execute: (childInput, childContext, childActionId) =>
                    executor.execute(childActionId, childInput, childContext),
            });

            const buildEnrollInput = (eventRef: { pluginId: string; localId: string }) => ({
                includeEventDefinition: true,
                observationOnly: {
                    kind: "observationOnly" as const,
                },
                name: `Receipt ${eventRef.localId}`,
                trigger: {
                    kind: "pluginEvent" as const,
                    enabled: true,
                    eventRef,
                    sourceInstanceId: `deployment:${eventRef.localId}:env-1`,
                    sourceContractVersion: 1,
                    sourceConfig: {
                        v: 1,
                        serverId,
                        environmentId: "env-1",
                        targetLinkId: "link-1",
                        observingSince: 1000,
                    },
                    displayLabel: `Receipt ${eventRef.localId}`,
                    observationTransport: {
                        kind: "checkpointedPull" as const,
                        watcherMaterializationRef: {
                            machineId,
                            materializationId,
                            pluginId: eventRef.pluginId,
                        },
                    },
                    filter: null,
                    maximumObservationAgeMs: null,
                },
            });

            const failedInput = buildEnrollInput(DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed);
            const succeededInput = buildEnrollInput(DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded);

            // First Link attempt: both failure observers under the single Link Action request must persist.
            const firstFailed = await port.invoke({
                action: "workflow.trigger.add",
                role: "platform-failure.enroll",
                input: failedInput,
            });
            const firstSucceeded = await port.invoke({
                action: "workflow.trigger.add",
                role: "platform-failure.enroll",
                input: succeededInput,
            });

            expect(firstFailed, JSON.stringify(firstFailed)).toMatchObject({ ok: true });
            expect(firstSucceeded, JSON.stringify(firstSucceeded)).toMatchObject({ ok: true });
            if (!firstFailed.ok || !firstSucceeded.ok) {
                throw new Error("Expected both failure observer enrollments to succeed");
            }
            const firstFailedWrite = WorkflowTriggerWriteResultV1Schema.parse(firstFailed.result);
            const firstSucceededWrite = WorkflowTriggerWriteResultV1Schema.parse(firstSucceeded.result);
            expect(firstFailedWrite.set.automationId).not.toBe(firstSucceededWrite.set.automationId);
            expect(firstFailedWrite.triggerId).not.toBe(firstSucceededWrite.triggerId);

            const persistedAfterFirst = await db.automation.findMany({
                where: { accountId: account.id },
                include: { triggers: true },
            });
            expect(persistedAfterFirst).toHaveLength(2);
            expect(persistedAfterFirst.flatMap((row) => row.triggers)).toHaveLength(2);

            // Idempotent retry of the exact same Link Action request: must re-derive identical IDs and rejoin cleanly.
            const retryFailed = await port.invoke({
                action: "workflow.trigger.add",
                role: "platform-failure.enroll",
                input: failedInput,
            });
            const retrySucceeded = await port.invoke({
                action: "workflow.trigger.add",
                role: "platform-failure.enroll",
                input: succeededInput,
            });

            expect(retryFailed, JSON.stringify(retryFailed)).toMatchObject({ ok: true });
            expect(retrySucceeded, JSON.stringify(retrySucceeded)).toMatchObject({ ok: true });
            if (!retryFailed.ok || !retrySucceeded.ok) {
                throw new Error("Expected idempotent retry of both observers to succeed");
            }
            const retryFailedWrite = WorkflowTriggerWriteResultV1Schema.parse(retryFailed.result);
            const retrySucceededWrite = WorkflowTriggerWriteResultV1Schema.parse(retrySucceeded.result);
            expect(retryFailedWrite.set.automationId).toBe(firstFailedWrite.set.automationId);
            expect(retryFailedWrite.triggerId).toBe(firstFailedWrite.triggerId);
            expect(retrySucceededWrite.set.automationId).toBe(firstSucceededWrite.set.automationId);
            expect(retrySucceededWrite.triggerId).toBe(firstSucceededWrite.triggerId);

            // Verify real server-side tryRejoinAutomationCreateTx directly with the exact captured POST payloads.
            expect(createPayloads).toHaveLength(4);
            for (const payload of createPayloads.slice(0, 2)) {
                const rejoined = await app.inject({
                    method: "POST",
                    url: "/v3/automations",
                    headers,
                    payload: payload as Record<string, unknown>,
                });
                expect(rejoined.statusCode, rejoined.body).toBe(200);
            }

            const persistedAfterRetry = await db.automation.findMany({
                where: { accountId: account.id },
                include: { triggers: true },
            });
            expect(persistedAfterRetry).toHaveLength(2);
            expect(persistedAfterRetry.flatMap((row) => row.triggers)).toHaveLength(2);
        });
    });
});
