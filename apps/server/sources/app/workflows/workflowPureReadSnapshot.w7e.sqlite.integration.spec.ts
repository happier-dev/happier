import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as privacyKit from "privacy-kit";
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
} from "@happier-dev/protocol";
import {
    sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
    type WorkflowDefinitionV1,
} from "@happier-dev/protocol/workflows";

import * as inTxModule from "@/storage/inTx";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerWorkflowRunStorageRoutes } from "@/app/api/routes/automations/registerWorkflowRunStorageRoutes";
import { materializeWorkflowAcceptedSnapshotFixture } from "@/testkit/workflowAcceptedSnapshot";
import { listAutomationAttachedTriggers } from "@/app/automations/automationAttachedTriggerQuery";
import { readSharedWorkflowTriggerSummaries } from "@/app/automations/automationSharedWorkflowSummaries";
import { loadAutomationEventPayloadSchemas } from "@/app/automations/automationEventPayloadSchemaProjection";
import { getAutomation } from "@/app/automations/automationCrudService";
import {
    getCurrentWorkflowRunInvocation,
    getWorkflowRunControl,
    listWorkflowRunInvocations,
    summarizeWorkflowRuns,
    waitWorkflowRun,
} from "./workflowRunService";

describe("W7-04 pure-read server functions use inReadSnapshot (real SQLite)", () => {
    let harness: LightSqliteHarness;
    let ownerId: string;
    let artifactId: string;
    let automationId: string;
    let machineId: string;
    let sessionId: string;
    let runId: string;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w7e-read-snapshot-",
            initEncrypt: true,
        });

        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        ownerId = owner.id;

        const artifact = await db.artifact.create({
            data: {
                id: randomUUID(),
                accountId: ownerId,
                header: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: "workflow-definition.v1" }))),
                body: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({}))),
                dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)),
            },
        });
        artifactId = artifact.id;

        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: ownerId,
                installationId: randomUUID(),
                metadata: encodePlainMachineStoredContent({
                    host: "w7e-test",
                    platform: "linux",
                    happyCliVersion: "test",
                    homeDir: "/home/test",
                    happyHomeDir: "/home/test/.happier",
                }),
                metadataVersion: 1,
                dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
            },
        });
        machineId = machine.id;

        const session = await db.session.create({
            data: {
                id: randomUUID(),
                accountId: ownerId,
                tag: `w7e-session-${randomUUID()}`,
                metadata: "{}",
                active: true,
            },
        });
        sessionId = session.id;

        const automation = await db.automation.create({
            data: {
                id: randomUUID(),
                accountId: ownerId,
                name: "W7E Pure Read Automation",
                enabled: true,
                targetType: "new_session",
                templateCiphertext: JSON.stringify({ t: "plain", v: { prompt: "hello" } }),
                workflowDefinitionId: artifactId,
            },
        });
        automationId = automation.id;

        runId = randomUUID();
        const definition: WorkflowDefinitionV1 = {
            version: 1,
            inputs: [],
            defaults: {},
            blocks: [
                {
                    kind: "wait",
                    id: "answer",
                    document: { text: "Answer", references: [], attachments: [] },
                    result: { kind: "text" },
                },
            ],
        };
        const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(
            sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                mode: "plain",
                binding: { v: 1, purpose: "accepted_snapshot", accountId: ownerId, runId },
                acceptedSnapshot: await materializeWorkflowAcceptedSnapshotFixture({
                    definition,
                    context: {
                        source: { kind: "inline", sourceArtifactId: artifactId },
                        inputs: {},
                        machineId,
                        executionTarget: { kind: "session" },
                        workspaceTarget: { project: { machineId, directory: "/repo", checkoutRootPath: "/repo" } },
                        origin: { kind: "direct" },
                        authorization: { principal: { kind: "host" } },
                    },
                }),
            }),
        );
        await db.automationRun.create({
            data: {
                id: runId,
                accountId: ownerId, linkedAccountId: ownerId,
                originKind: "direct",
                causeKind: null,
                sourceArtifactId: artifactId,
                state: "queued",
                scheduledAt: new Date(),
                dueAt: new Date(),
                workflowAcceptedSnapshotEnvelope: acceptedEnvelope,
                workflowCustodyState: "pending",
                assignments: { create: { machineId, priority: 0 } },
            },
        });
    }, 180_000);

    beforeEach(() => {
        vi.restoreAllMocks();
    });

    afterAll(async () => {
        if (harness) await harness.close();
    });

    async function assertPureReadUsesInReadSnapshot<T>(
        run: () => Promise<T>,
        expectedTransactionClass?: string,
    ): Promise<T> {
        const inReadSnapshotSpy = vi.spyOn(inTxModule, "inReadSnapshot");
        const inTxSpy = vi.spyOn(inTxModule, "inTx");
        const result = await run();
        expect(inTxSpy).not.toHaveBeenCalled();
        expect(inReadSnapshotSpy).toHaveBeenCalledTimes(1);
        if (expectedTransactionClass !== undefined) {
            expect(inReadSnapshotSpy).toHaveBeenCalledWith(
                expect.any(Function),
                expect.objectContaining({ transactionClass: expectedTransactionClass }),
            );
        }
        return result;
    }

    it("1. listAutomationAttachedTriggers uses inReadSnapshot", async () => {
        const page = await assertPureReadUsesInReadSnapshot(
            () => listAutomationAttachedTriggers({
                accountId: ownerId,
                subject: { kind: "session", serverId: "srv_test_w7e", sessionId },
            }),
            "automation-attached-trigger-list",
        );
        expect(page.attached).toEqual([]);
        expect(page.nextCursor).toBeNull();
    });

    it("2. readSharedWorkflowTriggerSummaries uses inReadSnapshot", async () => {
        const summaries = await assertPureReadUsesInReadSnapshot(
            () => readSharedWorkflowTriggerSummaries({
                accountId: ownerId,
                workflowDefinitionIds: [artifactId],
            }),
        );
        expect(summaries).toEqual([]);
    });

    it("3. loadAutomationEventPayloadSchemas uses inReadSnapshot", async () => {
        const schemas = await assertPureReadUsesInReadSnapshot(
            () => loadAutomationEventPayloadSchemas([{
                triggerId: "trig-1",
                accountId: ownerId,
                pluginId: "plugin.test",
                eventLocalId: "event.test",
                machineId,
                materializationId: "mat-1",
            }]),
        );
        expect(schemas.size).toBe(0);
    });

    it("4. getAutomation uses inReadSnapshot", async () => {
        const automation = await assertPureReadUsesInReadSnapshot(
            () => getAutomation({ accountId: ownerId, automationId }),
            "automation-definition-get",
        );
        expect(automation?.id).toBe(automationId);
    });

    it("5. getWorkflowRunControl uses inReadSnapshot", async () => {
        const control = await assertPureReadUsesInReadSnapshot(
            () => getWorkflowRunControl({ accountId: ownerId, runId, projection: "control" }),
            "workflow-get-run-control",
        );
        expect(control.run.state).toBe("queued");
    });

    it("6. summarizeWorkflowRuns (sourceArtifactIds) uses inReadSnapshot", async () => {
        const summary = await assertPureReadUsesInReadSnapshot(
            () => summarizeWorkflowRuns({
                accountId: ownerId,
                sourceArtifactIds: [artifactId],
                recent: 5,
                pageByteLimit: 65_536,
            }),
            "workflow-summarize-runs",
        );
        expect(summary.summaries).toHaveLength(1);
        expect(summary.summaries[0]?.sourceArtifactId).toBe(artifactId);
    });

    it("7. listWorkflowRunInvocations uses inReadSnapshot", async () => {
        const list = await assertPureReadUsesInReadSnapshot(
            () => listWorkflowRunInvocations({
                accountId: ownerId,
                runId,
                pageByteLimit: 65_536,
            }),
            "workflow-list-run-invocations",
        );
        expect(list.invocations).toEqual([]);
    });

    it("8. getCurrentWorkflowRunInvocation uses inReadSnapshot", async () => {
        const member = await assertPureReadUsesInReadSnapshot(
            () => getCurrentWorkflowRunInvocation({
                accountId: ownerId,
                runId,
                parentRecordId: "parent-root",
                memberOrdinal: 0n,
            }),
            "workflow-get-current-run-invocation",
        );
        expect(member.invocation).toBeNull();
    });

    it("9. readWorkflowRunWaitObservation (via waitWorkflowRun) uses inReadSnapshot", async () => {
        const wait = await assertPureReadUsesInReadSnapshot(
            () => waitWorkflowRun({
                accountId: ownerId,
                runId,
                timeoutSeconds: 0,
            }),
            "workflow-read-run-wait-observation",
        );
        expect(wait.observation).toBe("timeout");
        expect(wait.run.id).toBe(runId);
    });

    it("10. registerWorkflowRunStorageRoutes run-key.census uses inReadSnapshot", async () => {
        await withAuthenticatedTestApp(
            (app) => registerWorkflowRunStorageRoutes(app),
            async (app) => {
                const res = await assertPureReadUsesInReadSnapshot(
                    () => app.inject({
                        method: "POST",
                        url: "/v3/automations/runs/workflow-storage",
                        headers: { "x-test-user-id": ownerId },
                        payload: {
                            operation: "run-key.census",
                            runId,
                            sourceArtifactId: artifactId,
                        },
                    }),
                    "workflow-run-key-census",
                );
                expect(res.statusCode, res.body).toBe(200);
                expect(res.json().ownerAccountId).toBe(ownerId);
            },
        );
    });

    it("11. registerWorkflowRunStorageRoutes get with prepareAdmission fallback uses inReadSnapshot", async () => {
        await withAuthenticatedTestApp(
            (app) => registerWorkflowRunStorageRoutes(app),
            async (app) => {
                const inReadSnapshotSpy = vi.spyOn(inTxModule, "inReadSnapshot");
                const inTxSpy = vi.spyOn(inTxModule, "inTx");
                const missingRunId = randomUUID();
                const res = await app.inject({
                    method: "POST",
                    url: "/v3/automations/runs/workflow-storage",
                    headers: { "x-test-user-id": ownerId },
                    payload: {
                        operation: "get",
                        runId: missingRunId,
                        prepareAdmission: {
                            sourceArtifactId: artifactId,
                        },
                    },
                });
                expect(res.statusCode, res.body).toBe(200);
                expect(res.json().run).toBeNull();
                expect(res.json().keyCensus.ownerAccountId).toBe(ownerId);
                expect(inTxSpy).not.toHaveBeenCalled();
                expect(inReadSnapshotSpy).toHaveBeenCalledWith(
                    expect.any(Function),
                    expect.objectContaining({ transactionClass: "workflow-run-key-census" }),
                );
            },
        );
    });
});
