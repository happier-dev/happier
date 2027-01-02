import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import {
    AutomationSourceSelectorIdV1Schema,
    AutomationTriggerIdSchema,
    PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1,
    sealAutomationTriggerDefinitionStoredEnvelopeV1,
    serializeAutomationRunExecutionRecipeV1,
    serializeAutomationStoredWorkflowDefinitionRecipeV2,
} from "@happier-dev/protocol";
import { PluginManifestV2Schema } from "@happier-dev/protocol/plugins/manifest/v2";
import { createPluginEventAutomationSetupResultV1JsonSchema } from "@happier-dev/protocol/automations/event-setup-result";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createPluginAvailabilityOperations } from "@/app/plugins/availability/operations";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import {
    createSignedPluginInstallationPublisherHeader,
    createTrustedMachineInstallation,
} from "@/testkit/pluginInstallationPublisherTestkit";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { automationRoutes } from "@/app/api/routes/automations/automationRoutes";
import { registerAutomationEventRoutes } from "@/app/api/routes/automations/registerAutomationEventRoutes";
import { enableMonitoring } from "@/app/api/utils/enableMonitoring";
import { AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1, AutomationEventActionHttpPathsV1 } from "@happier-dev/protocol/automations/event";
import { readAutomationEventStoredDefinitionsV1 } from "./automationEventStoredDefinitionService";
import { reportAutomationEventSourceStatusV1 } from "./automationEventSourceStatusService";
import { admitAutomationRunsTx } from "./automationRunAdmissionService";

type ObservedRequest = Readonly<{
    model: string | undefined;
    action: string;
    transactionId: string | undefined;
}>;

async function measureSqliteOps<T>(fn: () => Promise<T>): Promise<{
    result: T;
    ops: ObservedRequest[];
}> {
    const ops: ObservedRequest[] = [];
    const stop = observeSqliteRequests({
        before: (req) => {
            ops.push({ model: req.model, action: req.action, transactionId: req.transactionId });
        },
    });
    try {
        const result = await fn();
        return { result, ops };
    } finally {
        stop();
    }
}

function countOps(
    ops: readonly ObservedRequest[],
    model: string,
    actions?: readonly string[],
): number {
    return ops.filter((op) => (
        op.model === model
        && (actions === undefined || actions.includes(op.action))
    )).length;
}

function countReads(ops: readonly ObservedRequest[], model: string): number {
    return ops.filter((op) => (
        op.model === model
        && (op.action.startsWith("find") || op.action === "count" || op.action === "aggregate" || op.action === "groupBy")
    )).length;
}

describe("Wave 5 server consolidation & query cost contracts (sqlite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w5-server-cost-",
            env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: "1", HAPPIER_SQL_TELEMETRY: "1" },
        });
    }, 120_000);

    afterAll(async () => await harness.close());

    it("W5-BE-02: Workflow Run admission writes body and custody in initial create with zero updateMany, self-re-reads, or lifecycle scans", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineId = `machine-w5be02-${randomUUID()}`;
        await createTrustedMachineInstallation({
            accountId: account.id,
            machineId,
            installationId: `inst-${randomUUID()}`,
            keyPair: installationKeyPairFixture(),
        });
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
            v: 2,
            templateVersion: 1,
            triggerEvidence: null,
            workflow: {
                t: "plain",
                v: {
                    workspace: { directory: "/repo" },
                    executionTarget: { kind: "session" },
                    inlineDefinition: {
                        version: 1,
                        blocks: [{
                            kind: "action",
                            id: "notice",
                            actionId: "notifications.notify_me",
                            input: { message: { kind: "literal", value: "Wave 5 check" } },
                        }],
                    },
                },
            },
        });
        if (recipe.kind !== "available") throw new Error("Expected valid Workflow recipe");

        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: "W5-BE-02 workflow rule",
                enabled: true,
                templateVersion: 1,
                templateCiphertext: recipe.serialized,
                assignments: { create: { machineId, enabled: true } },
            },
        });

        const now = new Date();
        const measured = await measureSqliteOps(() => inTx((tx) => admitAutomationRunsTx({
            tx,
            accountId: account.id,
            admissions: [{
                automationId: automation.id,
                now,
                cause: { kind: "manual", invokedAt: now.getTime() },
            }],
        })));

        expect(measured.result).toHaveLength(1);
        expect(measured.result[0]).toMatchObject({ kind: "admitted" });
        const run = measured.result[0]!.kind === "admitted" ? measured.result[0]!.run : null;
        expect(run?.workflowCustodyState).toBe("pending");
        expect(JSON.parse(run?.executionInputEnvelope ?? "null")).toMatchObject(recipe.recipe.workflow);

        expect(countOps(measured.ops, "AutomationRun", ["updateMany"])).toBe(0);
        // The created row is carried through; nothing reads it back.
        expect(countOps(measured.ops, "AutomationRun", ["findUniqueOrThrow"])).toBe(0);
        expect(countOps(measured.ops, "AutomationRun", ["findUnique"])).toBe(0);
        expect(countOps(measured.ops, "WorkflowRunInvocation")).toBe(0);
        expect(countOps(measured.ops, "AutomationTrigger", ["findMany"])).toBe(0);
    });

    it("W5-BE-03: HTTP /v3/automations/runs/claim reads Machine 1x per claim, plus the share of another person's claimed start, and preserves maxConcurrentRuns = 1 post-lock enforcement", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineId = `machine-w5be03-${randomUUID()}`;
        const installationId = `inst-${randomUUID()}`;
        const keyPair = installationKeyPairFixture();
        await createTrustedMachineInstallation({
            accountId: account.id,
            machineId,
            installationId,
            keyPair,
        });

        const machine2Id = `machine-w5be03-b-${randomUUID()}`;
        const installation2Id = `inst-${randomUUID()}`;
        const keyPair2 = installationKeyPairFixture();
        await createTrustedMachineInstallation({
            accountId: account.id,
            machineId: machine2Id,
            installationId: installation2Id,
            keyPair: keyPair2,
        });

        const execRecipe = serializeAutomationRunExecutionRecipeV1({
            v: 1,
            templateVersion: 1,
            template: { t: "plain", v: { v: 1, prompt: "run execution" } },
            triggerEvidence: null,
            assignmentMachineIds: [machineId, machine2Id],
            target: {
                kind: "existingSession",
                sessionId: "session-w5be03",
            },
        });
        if (execRecipe.kind !== "available") throw new Error("Failed recipe");

        const cappedAutomation = await db.automation.create({
            data: {
                accountId: account.id,
                name: "Capped Claim Rule",
                enabled: true,
                maxConcurrentRuns: 1,
                targetType: "existing_session",
                templateVersion: 1,
                templateCiphertext: execRecipe.serialized,
                assignments: {
                    create: [
                        { machineId, enabled: true },
                        { machineId: machine2Id, enabled: true },
                    ],
                },
            },
        });
        const now = new Date();
        const run1Id = randomUUID();
        const run2Id = randomUUID();
        for (const runId of [run1Id, run2Id]) {
            await db.automationRun.create({
                data: {
                    id: runId,
                    accountId: account.id, linkedAccountId: account.id,
                    originKind: "automation",
                    automationId: cappedAutomation.id,
                    causeKind: "manual",
                    causeOccurredAt: now,
                    occurrenceKey: `manual:${runId}`,
                    executionInputEnvelope: execRecipe.serialized,
                    executionDispatchState: "notStarted",
                    state: "queued",
                    scheduledAt: now,
                    dueAt: now,
                    assignments: {
                        create: [
                            { machineId },
                            { machineId: machine2Id },
                        ],
                    },
                },
            });
        }

        // Cross-custodian / workflow claim test (shared persistent machine owned by custodian)
        const custodian = await db.account.create({ data: { encryptionMode: "plain" } });
        const wfMachineId = `machine-w5be03-wf-${randomUUID()}`;
        const wfInstallationId = `inst-wf-${randomUUID()}`;
        const wfKeyPair = installationKeyPairFixture();
        await createTrustedMachineInstallation({
            accountId: custodian.id,
            machineId: wfMachineId,
            installationId: wfInstallationId,
            keyPair: wfKeyPair,
        });
        const wfRecipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
            v: 2,
            templateVersion: 1,
            triggerEvidence: null,
            workflow: {
                t: "plain",
                v: {
                    workspace: { directory: "/repo" },
                    executionTarget: { kind: "session" },
                    inlineDefinition: {
                        version: 1,
                        blocks: [{
                            kind: "action",
                            id: "notice",
                            actionId: "notifications.notify_me",
                            input: { message: { kind: "literal", value: "hi" } },
                        }],
                    },
                },
            },
        });
        if (wfRecipe.kind !== "available") throw new Error("Failed workflow recipe");
        const wfAutomation = await db.automation.create({
            data: {
                accountId: account.id,
                name: "Shared Workflow Claim",
                enabled: true,
                templateVersion: 1,
                templateCiphertext: wfRecipe.serialized,
            },
        });
        const wfRunId = randomUUID();
        await db.automationRun.create({
            data: {
                id: wfRunId,
                accountId: account.id, linkedAccountId: account.id,
                originKind: "automation",
                automationId: wfAutomation.id,
                causeKind: "manual",
                causeOccurredAt: now,
                occurrenceKey: `manual:${wfRunId}`,
                executionInputEnvelope: JSON.stringify(wfRecipe.recipe.workflow),
                workflowCustodyState: "pending",
                state: "queued",
                scheduledAt: now,
                dueAt: now,
                assignments: {
                    create: {
                        machineId: wfMachineId,
                        admittedMachineInstallationId: wfInstallationId,
                        admittedMachineRole: "use",
                    },
                },
            },
        });

        await withAuthenticatedTestApp(automationRoutes, async (app) => {
            const claimPath = "/v3/automations/runs/claim";
            const body1 = { machineId, leaseDurationMs: 30_000 };
            const claim1Measured = await measureSqliteOps(() => app.inject({
                method: "POST",
                url: claimPath,
                headers: {
                    "x-test-user-id": account.id,
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                        keyPair,
                        machineId,
                        installationId,
                        path: claimPath,
                        body: body1,
                        nonce: "nonce-w5be03-1",
                    }),
                },
                payload: body1,
            }));
            expect(claim1Measured.result.statusCode).toBe(200);
            expect(claim1Measured.result.json().run?.id).toBeTruthy();
            expect(countReads(claim1Measured.ops, "Machine")).toBe(1);

            // Second machine tries to claim run2 while run1 occupies the cap = 1 slot -> must claim null!
            const body2 = { machineId: machine2Id, leaseDurationMs: 30_000 };
            const claim2 = await app.inject({
                method: "POST",
                url: claimPath,
                headers: {
                    "x-test-user-id": account.id,
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                        keyPair: keyPair2,
                        machineId: machine2Id,
                        installationId: installation2Id,
                        path: claimPath,
                        body: body2,
                        nonce: "nonce-w5be03-2",
                    }),
                },
                payload: body2,
            });
            expect(claim2.statusCode).toBe(200);
            expect(claim2.json().run).toBeNull();

            // Workflow claim with cross-custodian persistent machine, across route + service.
            const wfBody = { machineId: wfMachineId, scope: "workflow", leaseDurationMs: 30_000 };
            const wfMeasured = await measureSqliteOps(() => app.inject({
                method: "POST",
                url: claimPath,
                headers: {
                    "x-test-user-id": account.id,
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                        keyPair: wfKeyPair,
                        machineId: wfMachineId,
                        installationId: wfInstallationId,
                        path: claimPath,
                        body: wfBody,
                        nonce: "nonce-w5be03-wf-1",
                    }),
                },
                payload: wfBody,
            }));
            expect(wfMeasured.result.statusCode).toBe(200);
            expect(wfMeasured.result.json().run?.id).toBe(wfRunId);
            expect(wfMeasured.result.json().run?.machineAdmission).toMatchObject({
                machineId: wfMachineId,
                installationId: wfInstallationId,
                custodianAccountId: custodian.id,
                role: "use",
            });
            // One read verifies the computer; a claimed start of another person also reads their current share.
            expect(countReads(wfMeasured.ops, "Machine")).toBe(2);

            // Asking again with nothing waiting stays at the one verifying read.
            const idle = await measureSqliteOps(() => app.inject({
                method: "POST",
                url: claimPath,
                headers: {
                    "x-test-user-id": account.id,
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                        keyPair: wfKeyPair,
                        machineId: wfMachineId,
                        installationId: wfInstallationId,
                        path: claimPath,
                        body: wfBody,
                        nonce: "nonce-w5be03-wf-2",
                    }),
                },
                payload: wfBody,
            }));
            expect(idle.result.statusCode).toBe(200);
            expect(idle.result.json().run).toBeNull();
            expect(countReads(idle.ops, "Machine")).toBe(1);
        });
    });

    it("W5-BE-09: reuses caller declarationIntent in readAutomationEventStoredDefinitionsV1 and reportAutomationEventSourceStatusV1 without duplicate AccountPluginIntent queries", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineId = `machine-w5be09-${randomUUID()}`;
        const installationId = `inst-w5be09-${randomUUID()}`;
        const materializationId = `mat-w5be09-${randomUUID()}`;
        const pluginId = "com.acme.w5be09";
        const version = "1.0.0";
        const eventLocalId = "message-received";
        const serverIdentityId = await getOrCreateServerIdentityId();
        const keyPair = installationKeyPairFixture();

        await db.machine.create({
            data: {
                id: machineId,
                accountId: account.id,
                installationId,
                installationMlDsa65PublicKey: Buffer.from(keyPair.publicKey),
                metadata: "{}",
                pluginMaterializationRevision: 1n,
            },
        });
        await db.pluginMachineMaterialization.create({
            data: {
                accountId: account.id,
                serverIdentityId,
                machineId,
                materializationId,
                pluginId,
                version,
                sourceClass: "bundledFirstParty",
                portableRelease: false,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: new Date(),
            },
        });

        const sourceConfigSchema = { type: "object", additionalProperties: true } as const;
        const manifest = PluginManifestV2Schema.parse({
            schemaVersion: 2,
            id: pluginId,
            version,
            displayName: "W5-BE-09 Event Plugin",
            engines: { happier: "^1.0.0" },
            contributes: {
                actions: [{
                    id: "setup-message-source",
                    title: "Set up message source",
                    scopes: ["global"],
                    surfaces: ["plugin"],
                    dangerLevel: "safe",
                    execution: { target: "daemon" },
                    inputSchema: sourceConfigSchema,
                    resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(1, sourceConfigSchema),
                }],
                events: [{
                    kind: "event",
                    id: eventLocalId,
                    title: "Message received",
                    payloadSchema: { type: "object", additionalProperties: true },
                    automation: {
                        v: 1,
                        eligible: true,
                        source: {
                            sourceContractVersion: 1,
                            supportedObservationTransports: ["checkpointedPull"],
                            sourceConfigSchema,
                            setupActionRef: { pluginId, localId: "setup-message-source" },
                        },
                    },
                }],
            },
        });

        const operations = createPluginAvailabilityOperations({ resolveHostingCapability: () => ({ enabled: false }) });
        await operations.claimCollectionWriters({
            accountId: account.id,
            input: { manifest },
            publisher: { machineId, installationId },
        });

        const automationId = randomUUID();
        const triggerId = AutomationTriggerIdSchema.parse(`trigger-w5be09-${randomUUID()}`);
        const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse("11111111-1111-4111-8111-111111111111");
        await db.automation.create({
            data: {
                id: automationId,
                accountId: account.id,
                name: "W5-BE-09 event rule",
                enabled: true,
                targetType: "new_session",
                templateCiphertext: JSON.stringify({
                    kind: "happier_automation_template_plain_v1",
                    payload: { prompt: "react" },
                }),
                templateVersion: 1,
            },
        });
        await db.automationTrigger.create({
            data: {
                id: triggerId,
                automationId,
                kind: "pluginEvent",
                enabled: true,
                revision: 1,
                eventPluginId: pluginId,
                eventLocalId,
                sourceSelectorId,
                sourceContractVersion: 1,
                observationTransport: "checkpointedPull",
                watcherMachineId: machineId,
                watcherMachineInstallationId: installationId,
                watcherPluginId: pluginId,
                watcherMaterializationId: materializationId,
                definitionEnvelope: JSON.stringify(
                    sealAutomationTriggerDefinitionStoredEnvelopeV1({
                        mode: "plain",
                        binding: {
                            v: 1,
                            automationId,
                            triggerId,
                            triggerRevision: 1,
                            triggerKind: "pluginEvent",
                            eventRef: { pluginId, localId: eventLocalId },
                            sourceSelectorId,
                        },
                        definition: {
                            v: 1,
                            sourceInstanceId: "source-w5be09",
                            sourceConfig: {},
                            displayLabel: "W5-BE-09 Source",
                            filter: null,
                            maximumObservationAgeMs: null,
                        },
                    }),
                ),
            },
        });

        const caller = {
            pluginId,
            machineId,
            machineInstallationId: installationId,
            materializationId,
            sourceCustody: {
                kind: "managed" as const,
                immutableGenerationId: "gen-w5be09",
                installSource: "archive" as const,
            },
        };

        const countIntentIdentityQueries = async (fn: () => Promise<unknown>): Promise<number> => {
            let intentIdentityReads = 0;
            const stop = observeSqliteRequests({
                before: (request) => {
                    if (request.action !== "queryRaw") return;
                    const serialized = JSON.stringify(request.args);
                    if (serialized.includes("AccountPluginIntent") && !serialized.includes("AccountPluginDeclarationBody")) {
                        intentIdentityReads += 1;
                    }
                },
            });
            try {
                await fn();
                return intentIdentityReads;
            } finally {
                stop();
            }
        };

        const storedDefReads = await countIntentIdentityQueries(() => readAutomationEventStoredDefinitionsV1({
            accountId: account.id,
            caller,
            input: {
                transport: { kind: "checkpointedPull" },
                pageSize: 10,
            },
        }));
        expect(storedDefReads).toBe(1);

        const statusReportReads = await countIntentIdentityQueries(() => reportAutomationEventSourceStatusV1({
            accountId: account.id,
            caller,
            input: {
                kind: "source",
                automationId,
                triggerId,
                triggerRevision: 1,
                eventRef: { pluginId, localId: eventLocalId },
                sourceSelectorId,
                state: "observing",
                code: "none",
                lastObservedAt: Date.now(),
                lastDispositionAt: Date.now(),
                nextRetryAt: null,
                observedDelta: 1,
                admittedDelta: 0,
                skippedDelta: 1,
            },
        }));
        expect(statusReportReads).toBe(1);

        await withAuthenticatedTestApp((app) => {
            enableMonitoring(app);
            registerAutomationEventRoutes(app);
        }, async (app) => {
            const post = async (path: string, input: unknown) => {
                const body = { v: 1, caller: {
                    pluginId, occurrenceId: "occurrence", sourceCustody: caller.sourceCustody,
                    materialization: { pluginId, machineId, materializationId },
                }, input };
                const response = await app.inject({
                    method: "POST", url: path, payload: body,
                    headers: {
                        "x-test-user-id": account.id,
                        [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                            keyPair, machineId, installationId, path, body, nonce: randomUUID(),
                        }),
                    },
                });
                expect(response.statusCode, response.body).toBe(200);
                const stats = String(response.headers["x-happier-sql-stats"]);
                expect(stats).toMatch(/^orm=\d+;sql=[1-9]\d*;tx=\d+$/u);
                return { body: response.json(), sql: Number(stats.match(/;sql=(\d+);/u)?.[1]) };
            };
            const definitions = await post(AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1, {
                transport: { kind: "checkpointedPull" }, pageSize: 10,
            });
            expect(definitions.body).toMatchObject({ kind: "page", definitions: [{ triggerId }] });
            const unchanged = await post(AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1, {
                transport: { kind: "checkpointedPull" }, pageSize: 10, knownRevision: definitions.body.revision,
            });
            expect(unchanged.body).toMatchObject({ kind: "unchanged", revision: definitions.body.revision });
            const status = await post(AutomationEventActionHttpPathsV1["automation.event.source.status.report"], {
                kind: "source", automationId, triggerId, triggerRevision: 1,
                eventRef: { pluginId, localId: eventLocalId }, sourceSelectorId,
                state: "observing", code: "none", nextRetryAt: null,
                observedDelta: 0, admittedDelta: 0, skippedDelta: 0,
            });
            expect(status.body).toEqual({});
            expect.soft(definitions.sql, "stored definition page physical SQL").toBe(10);
            expect.soft(unchanged.sql, "unchanged stored definition physical SQL").toBe(7);
            expect.soft(status.sql, "unchanged source status physical SQL").toBe(9);
        });
    });
});
