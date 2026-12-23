import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import tweetnacl from "tweetnacl";
import {
    AutomationTriggerIdSchema,
    deriveAutomationOccurrenceKeyV1,
    PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1,
    serializeAutomationRunExecutionRecipeV1,
} from "@happier-dev/protocol";
import {
    sealWorkflowCheckpointStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from "@happier-dev/protocol/workflows";

import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import {
    createSignedPluginInstallationPublisherHeader,
    createTrustedMachineInstallation,
} from "@/testkit/pluginInstallationPublisherTestkit";
import { claimAutomationRun } from "@/app/automations/automationClaimService";
import {
    DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES,
    resolveAutomationRunWorkerPublisher,
    resolveWorkflowAutomationWorkerPublisher,
} from "./automationWorkerPublisher";

function buildStrictRunRecipe(machineId: string): string {
    const serialized = serializeAutomationRunExecutionRecipeV1({
        v: 1,
        templateVersion: 1,
        template: { t: "plain", v: { v: 1, prompt: "sweep" } },
        triggerEvidence: null,
        assignmentMachineIds: [machineId],
        target: {
            kind: "newSession",
            spawn: {
                executionTarget: { serverId: "server-1", machineId },
                directory: { kind: "path", path: "/tmp/sweep" },
                agentTarget: {
                    kind: "agent",
                    identity: { pluginId: "happier.agent.codex", localId: "codex" },
                },
            },
        },
    });
    if (serialized.kind !== "available") throw new Error("Failed to serialize strict test recipe");
    return serialized.serialized;
}

describe("Automation worker publisher & claim discovery cost contracts (sqlite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w3b03-publisher-cost-",
            env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: "1" },
        });
    }, 120_000);

    afterAll(async () => await harness.close());

    it("resolves workflow and run worker publishers with a single Machine query and no redundant assignment/run pre-queries", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const custodian = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineId = `machine-${randomUUID()}`;
        const installationId = `inst-${randomUUID()}`;
        const keyPair = tweetnacl.sign.keyPair();
        await createTrustedMachineInstallation({
            accountId: custodian.id,
            machineId,
            installationId,
            keyPair,
        });
        const otherMachineId = `machine-other-${randomUUID()}`;
        await createTrustedMachineInstallation({
            accountId: owner.id,
            machineId: otherMachineId,
            installationId: `inst-other-${randomUUID()}`,
            keyPair: tweetnacl.sign.keyPair(),
        });

        const now = new Date();
        const workflowRun = await db.automationRun.create({
            data: {
                id: randomUUID(),
                accountId: owner.id, linkedAccountId: owner.id,
                originKind: "direct",
                causeKind: null,
                state: "claimed",
                claimedByMachineId: machineId,
                workflowCustodyState: "pending",
                workflowAcceptedSnapshotEnvelope: '{"t":"plain","v":{}}',
                scheduledAt: now,
                dueAt: now,
                assignments: {
                    create: {
                        machineId,
                        admittedMachineInstallationId: installationId,
                        admittedMachineRole: "member",
                    },
                },
            },
        });
        const unassignedWorkflowRun = await db.automationRun.create({
            data: {
                id: randomUUID(),
                accountId: custodian.id, linkedAccountId: custodian.id,
                originKind: "direct",
                causeKind: null,
                state: "claimed",
                claimedByMachineId: otherMachineId,
                workflowCustodyState: "pending",
                workflowAcceptedSnapshotEnvelope: '{"t":"plain","v":{}}',
                scheduledAt: now,
                dueAt: now,
                assignments: {
                    create: {
                        machineId: otherMachineId,
                        admittedMachineInstallationId: `inst-other-${randomUUID()}`,
                        admittedMachineRole: "owner",
                    },
                },
            },
        });
        const legacyAutomation = await db.automation.create({
            data: {
                accountId: custodian.id,
                name: "Legacy recipe",
                enabled: true,
                targetType: "new_session",
                templateVersion: 1,
                templateCiphertext: '{"kind":"happier_automation_template_plain_v1","payload":{"prompt":"hi"}}',
            },
        });
        const legacyRun = await db.automationRun.create({
            data: {
                id: randomUUID(),
                accountId: custodian.id, linkedAccountId: custodian.id,
                originKind: "automation",
                automationId: legacyAutomation.id,
                causeKind: "manual",
                causeOccurredAt: now,
                state: "claimed",
                claimedByMachineId: machineId,
                scheduledAt: now,
                dueAt: now,
            },
        });

        const measure = async <T>(fn: () => Promise<T>) => {
            const ops: Array<{ model: string | undefined; action: string }> = [];
            const stop = observeSqliteRequests({
                before: (req) => {
                    ops.push({ model: req.model, action: req.action });
                },
            });
            try {
                const result = await fn();
                return { result, ops };
            } finally {
                stop();
            }
        };

        // 1. resolveWorkflowAutomationWorkerPublisher(purpose: 'claim') -> 1 Machine query total
        const claimPath = "/v3/automations/runs/claim";
        const claimBody = { machineId, scope: "workflow", leaseDurationMs: 30_000 };
        const claimHeaders = {
            [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                keyPair,
                machineId,
                installationId,
                path: claimPath,
                body: claimBody,
                nonce: "nonce-claim-1",
            }),
        };
        const claimMeasured = await measure(() =>
            resolveWorkflowAutomationWorkerPublisher({
                dependencies: DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES,
                accountId: owner.id,
                machineId,
                purpose: "claim",
                path: claimPath,
                request: { method: "POST", headers: claimHeaders, body: claimBody },
            }),
        );
        expect(claimMeasured.result).toMatchObject({
            kind: "publisherProof",
            machineId,
            machineInstallationId: installationId,
            requestNonce: "nonce-claim-1",
        });
        expect(claimMeasured.ops.filter((o) => o.model === "Machine")).toHaveLength(1);
        expect(claimMeasured.ops).toHaveLength(1);

        // Wrong signature or mismatched machineId still refuses
        const wrongKeyHeader = {
            [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                keyPair: tweetnacl.sign.keyPair(),
                machineId,
                installationId,
                path: claimPath,
                body: claimBody,
                nonce: "nonce-bad-1",
            }),
        };
        expect(await resolveWorkflowAutomationWorkerPublisher({
            dependencies: DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES,
            accountId: owner.id,
            machineId,
            purpose: "claim",
            path: claimPath,
            request: { method: "POST", headers: wrongKeyHeader, body: claimBody },
        })).toBeNull();
        expect(await resolveWorkflowAutomationWorkerPublisher({
            dependencies: DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES,
            accountId: owner.id,
            machineId: otherMachineId,
            purpose: "claim",
            path: claimPath,
            request: { method: "POST", headers: claimHeaders, body: claimBody },
        })).toBeNull();

        // 2. resolveAutomationRunWorkerPublisher on cross-account Workflow Run -> 1 Machine + 1 Run/Assignment <= 2 queries
        const wfPath = `/v3/automations/runs/${encodeURIComponent(workflowRun.id)}/fail`;
        const wfBody = { machineId, attempt: 0 };
        const wfHeaders = {
            [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                keyPair,
                machineId,
                installationId,
                path: wfPath,
                body: wfBody,
                nonce: "nonce-wf-1",
            }),
        };
        const wfMeasured = await measure(() =>
            resolveAutomationRunWorkerPublisher({
                dependencies: DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES,
                accountId: owner.id,
                machineId,
                runId: workflowRun.id,
                path: wfPath,
                request: { method: "POST", headers: wfHeaders, body: wfBody },
            }),
        );
        expect(wfMeasured.result).toMatchObject({
            kind: "publisherProof",
            machineId,
            machineInstallationId: installationId,
        });
        expect(wfMeasured.ops.filter((o) => o.model === "Machine")).toHaveLength(1);
        expect(wfMeasured.ops.length).toBeLessThanOrEqual(2);

        // Unauthorized unassigned workflow Run must still fail closed (401 -> null)
        const deniedPath = `/v3/automations/runs/${encodeURIComponent(unassignedWorkflowRun.id)}/start`;
        const deniedHeaders = {
            [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                keyPair,
                machineId,
                installationId,
                path: deniedPath,
                body: wfBody,
                nonce: "nonce-denied-1",
            }),
        };
        expect(await resolveAutomationRunWorkerPublisher({
            dependencies: DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES,
            accountId: custodian.id,
            machineId,
            runId: unassignedWorkflowRun.id,
            path: deniedPath,
            request: { method: "POST", headers: deniedHeaders, body: wfBody },
        })).toBeNull();

        // 3. resolveAutomationRunWorkerPublisher on legacy Run -> 1 Machine + 1 AutomationRun, 0 AutomationRunAssignment
        const legacyPath = `/v3/automations/runs/${encodeURIComponent(legacyRun.id)}/start`;
        const legacyHeaders = {
            [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                keyPair,
                machineId,
                installationId,
                path: legacyPath,
                body: wfBody,
                nonce: "nonce-legacy-1",
            }),
        };
        const legacyMeasured = await measure(() =>
            resolveAutomationRunWorkerPublisher({
                dependencies: DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES,
                accountId: custodian.id,
                machineId,
                runId: legacyRun.id,
                path: legacyPath,
                request: { method: "POST", headers: legacyHeaders, body: wfBody },
            }),
        );
        expect(legacyMeasured.result).toMatchObject({
            kind: "publisherProof",
            machineId,
            machineInstallationId: installationId,
        });
        expect(legacyMeasured.ops.filter((o) => o.model === "Machine")).toHaveLength(1);
        expect(legacyMeasured.ops.filter((o) => o.model === "AutomationRunAssignment")).toHaveLength(0);
        expect(legacyMeasured.ops.length).toBeLessThanOrEqual(2);

        // 4. resolveAutomationRunWorkerPublisher on missing Run (same custodian) -> still returns proof so route answers 404
        const missingRunId = randomUUID();
        const missingPath = `/v3/automations/runs/${encodeURIComponent(missingRunId)}/start`;
        const missingHeaders = {
            [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                keyPair,
                machineId,
                installationId,
                path: missingPath,
                body: wfBody,
                nonce: "nonce-missing-1",
            }),
        };
        const missingMeasured = await measure(() =>
            resolveAutomationRunWorkerPublisher({
                dependencies: DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES,
                accountId: custodian.id,
                machineId,
                runId: missingRunId,
                path: missingPath,
                request: { method: "POST", headers: missingHeaders, body: wfBody },
            }),
        );
        expect(missingMeasured.result).toMatchObject({ machineId, machineInstallationId: installationId });
        expect(missingMeasured.ops.filter((o) => o.model === "Machine")).toHaveLength(1);
        expect(missingMeasured.ops.length).toBeLessThanOrEqual(2);
    });

    it("avoids duplicate checkpoint reads and pre-lock heavy envelope selection during queued claim discovery", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineId = `machine-${randomUUID()}`;
        const installationId = `inst-${randomUUID()}`;
        await createTrustedMachineInstallation({
            accountId: account.id,
            machineId,
            installationId,
            keyPair: tweetnacl.sign.keyPair(),
        });
        const session = await db.session.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                tag: `scope-${randomUUID()}`,
                metadata: "{}",
                active: true,
            },
        });
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const recipe = buildStrictRunRecipe(machineId);
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: "Scoped Sweep",
                enabled: true,
                scopeSessionId: session.id,
                targetType: "new_session",
                templateVersion: 1,
                templateCiphertext: recipe,
                assignments: { create: { machineId, enabled: true } },
                triggers: {
                    create: {
                        id: triggerId,
                        kind: "schedule",
                        scheduleKind: "interval",
                        enabled: true,
                        revision: 1,
                        everyMs: 60_000,
                    },
                },
            },
        });
        const prevRunId = randomUUID();
        const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(
            sealWorkflowCheckpointStoredEnvelopeV1({
                mode: "plain",
                binding: { v: 1, purpose: "checkpoint", accountId: account.id, runId: prevRunId },
                checkpoint: {
                    kind: "happier.workflow-checkpoint.v1",
                    rootRecordId: randomUUID(),
                    nextSequence: "2",
                    frontier: { nextBlockOrdinal: 1, paused: false },
                },
            }),
        );
        const baseNow = Date.now();
        await db.automationRun.create({
            data: {
                id: prevRunId,
                accountId: account.id, linkedAccountId: account.id,
                originKind: "automation",
                automationId: automation.id,
                triggerId,
                causeKind: "trigger",
                causeTriggerKind: "schedule",
                causeTriggerRevision: 1,
                causeOccurredAt: new Date(baseNow - 120_000),
                causeScheduledFor: new Date(baseNow - 120_000),
                occurrenceKey: deriveAutomationOccurrenceKeyV1({
                    triggerId,
                    evidence: { v: 1, kind: "schedule", scheduledFor: baseNow - 120_000 },
                }),
                executionInputEnvelope: recipe,
                workflowCheckpointEnvelope: checkpointEnvelope,
                state: "succeeded",
                scheduledAt: new Date(baseNow - 120_000),
                dueAt: new Date(baseNow - 120_000),
                finishedAt: new Date(baseNow - 90_000),
                assignments: { create: { machineId } },
            },
        });
        for (let i = 0; i < 3; i += 1) {
            const scheduledFor = baseNow - (30 - i) * 1000;
            await db.automationRun.create({
                data: {
                    id: randomUUID(),
                    accountId: account.id, linkedAccountId: account.id,
                    originKind: "automation",
                    automationId: automation.id,
                    triggerId,
                    causeKind: "trigger",
                    causeTriggerKind: "schedule",
                    causeTriggerRevision: 1,
                    causeOccurredAt: new Date(scheduledFor),
                    causeScheduledFor: new Date(scheduledFor),
                    occurrenceKey: deriveAutomationOccurrenceKeyV1({
                        triggerId,
                        evidence: { v: 1, kind: "schedule", scheduledFor },
                    }),
                    executionInputEnvelope: recipe,
                    state: "queued",
                    scheduledAt: new Date(scheduledFor),
                    dueAt: new Date(scheduledFor),
                    assignments: { create: { machineId, admittedMachineInstallationId: installationId, admittedMachineRole: "owner" } },
                },
            });
        }

        const runRequests: Array<{ action: string; args: Record<string, unknown> }> = [];
        const stop = observeSqliteRequests({
            before: (req) => {
                if (req.model === "AutomationRun") {
                    runRequests.push({ action: req.action, args: (req.args ?? {}) as Record<string, unknown> });
                }
            },
        });
        let claimed: Awaited<ReturnType<typeof claimAutomationRun>>;
        try {
            claimed = await claimAutomationRun({
                accountId: account.id,
                machineId,
                leaseDurationMs: 30_000,
                scope: "session_scoped",
                recipeFeaturePolicy: { workflowsEnabled: true },
            });
        } finally {
            stop();
        }

        expect(claimed.run).not.toBeNull();
        expect(claimed.run?.lastSucceededRun).toEqual({
            runId: prevRunId,
            checkpointEnvelope,
        });

        // Pre-lock candidate discovery must select IDs only, not heavy envelopes
        const discoveryQueries = runRequests.filter(
            (r) => r.action === "findMany" && !(r.args.where && typeof r.args.where === "object" && "id" in r.args.where),
        );
        expect(discoveryQueries).toHaveLength(1);
        const discoverySelect = (discoveryQueries[0]!.args.select ?? {}) as Record<string, unknown>;
        expect(discoverySelect.executionInputEnvelope).toBeFalsy();
        expect(discoverySelect.workflowAcceptedSnapshotEnvelope).toBeFalsy();

        // readLastSucceededTriggerRunTx + readSucceededCheckpointTx fused into 1 succeeded checkpoint query
        const succeededCheckpointReads = runRequests.filter(
            (r) => r.action === "findFirst"
                && r.args.where
                && typeof r.args.where === "object"
                && (r.args.where as Record<string, unknown>).state === "succeeded",
        );
        expect(succeededCheckpointReads).toHaveLength(1);
    });
});
