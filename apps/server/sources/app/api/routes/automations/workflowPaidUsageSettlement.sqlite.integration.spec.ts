import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/database-protocol/v1';
import { deserializeUsageCostUsd, remainingUsageCostUsd } from '@happier-dev/protocol/usage/usageMoney';
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import tweetnacl from "tweetnacl";
import { deriveAutomationOccurrenceKeyV1, PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1, WORKFLOW_RUN_STORAGE_HTTP_PATH } from "@happier-dev/protocol";
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1,
    sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from "@happier-dev/protocol/workflows";

import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from '@happier-dev/protocol/actions/externalActionLimits';
import { AutomationRunCauseSchema } from "@happier-dev/protocol/automations/run-cause";

import { encodeAutomationRunCause } from "@/app/automations/automationRunCauseCodec";
import { db } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { materializeWorkflowAcceptedSnapshotFixture } from "@/testkit/workflowAcceptedSnapshot";
import { createSignedPluginInstallationPublisherHeader, createTrustedMachineInstallation } from "@/testkit/pluginInstallationPublisherTestkit";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { accountUsageRoutePaths } from "@/app/api/routes/account/accountUsageRoutePaths";
import { registerAccountUsageRoutes } from "@/app/api/routes/account/registerAccountUsageRoutes";
import { readUsageCountState, settleUsageCount } from "@/app/usage/counted/usageCount";
import { discoverFirstUsageCountPage, initializeUsageCount } from "@/app/usage/counted/usageCountProgress";
import { readSettledPaidAutomaticWorkMonthInTx } from "@/app/usage/usageQueryService";
import { PAID_AUTOMATIC_WORK_USAGE_SOURCE } from "@/app/usage/usageSourceClassifier";
import { automationRoutes } from "./automationRoutes";

describe("Workflow paid automatic work settlement (SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-workflow-paid-usage-", observeSetup: phase => process.stdout.write(phase + "\n"),
            env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: "1" },
        });
    }, 300_000);

    afterAll(async () => { await harness?.close(); });

    it.each([
        { recipeKind: "workflow-v2", stopMode: "active" },
        { recipeKind: "workflow-v2", stopMode: "recovered" },
        { recipeKind: "action-v1", stopMode: null },
    ] as const)("settles signed $recipeKind for the requester with $stopMode Stop", async ({ recipeKind, stopMode }) => {
        const requester = await db.account.create({ data: { encryptionMode: "plain" } });
        const custodian = await db.account.create({ data: { encryptionMode: "plain" } });
        const originSession = await db.session.create({
            data: { accountId: requester.id, tag: randomUUID(), encryptionMode: "plain", metadata: "{}", active: true },
        });
        const machineId = randomUUID();
        const installationId = randomUUID();
        const keyPair = tweetnacl.sign.keyPair();
        await createTrustedMachineInstallation({ accountId: custodian.id, machineId, installationId, keyPair });

        const now = new Date();
        const runId = randomUUID();
        const rootId = randomUUID();
        const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
            definition: { version: 1, inputs: [], blocks: [{ kind: "wait", id: "step",
                document: { text: "Check the report", references: [], attachments: [] } }] },
            context: { source: { kind: "inline" }, inputs: {}, machineId, executionTarget: { kind: "session" },
                workspaceTarget: { project: { machineId, directory: "/repo", checkoutRootPath: "/repo" } },
                origin: { kind: "direct" }, authorization: { principal: { kind: "host" } } },
        });
        const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: "plain", binding: { v: 1, purpose: "accepted_snapshot", accountId: requester.id, runId }, acceptedSnapshot,
        }));
        const triggerId = randomUUID();
        const automation = await db.automation.create({ data: {
            accountId: requester.id, name: "Scheduled SQL", enabled: true, scopeSessionId: originSession.id,
            targetType: "new_session", templateVersion: 1, templateCiphertext: "{}",
            assignments: { create: { machineId, enabled: true } },
            triggers: { create: { id: triggerId, kind: "schedule", scheduleKind: "interval", enabled: true, revision: 1, everyMs: 60_000 } },
        } });
        const occurredAt = now.getTime();
        const cause = AutomationRunCauseSchema.parse({
            kind: "trigger", triggerKind: "schedule", triggerRevision: 1, triggerId, occurredAt,
            evidence: { scheduledFor: occurredAt },
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId,
                evidence: { v: 1, kind: "schedule", scheduledFor: occurredAt } }),
        });
        const template = { t: "plain", v: { v: 1, prompt: "", actionInput: { kind: "literal", value: {
            operation: "statement.run", mode: "read",
            savedQuery: { ownerAccountId: requester.id, rowId: "fixture-query", revision: 1 }, parameters: [],
        } } } };
        const definitionEnvelope = recipeKind === "action-v1" ? JSON.stringify({
            v: 1, templateVersion: 1, assignmentMachineIds: [machineId], triggerEvidence: null, template,
            target: { kind: "contributedAction", action: parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1) },
        }) : JSON.stringify({ t: "plain", v: { inlineDefinition: acceptedSnapshot.authoredDefinition,
            workspace: { directory: "/repo" }, executionTarget: { kind: "session" } } });
        // The signed claim takes custody of an existing scheduled occurrence.
        await db.automationRun.create({
            data: { id: runId, accountId: requester.id, originKind: "automation", automationId: automation.id,
                ...encodeAutomationRunCause(cause),
                originSessionId: originSession.id, scheduledAt: now, dueAt: now, executionInputEnvelope: definitionEnvelope,
                ...(recipeKind === "action-v1" ? {} : {
                    workflowCustodyState: "pending", workflowAcceptedSnapshotEnvelope: acceptedEnvelope,
                }),
                assignments: { create: { machineId, admittedMachineInstallationId: installationId, admittedMachineRole: "member" } },
            },
        });
        const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
            mode: "plain", binding: { v: 1, purpose: "checkpoint", accountId: requester.id, runId },
            checkpoint: { kind: "happier.workflow-checkpoint.v1", rootRecordId: rootId, nextSequence: "1",
                frontier: { nextBlockOrdinal: 0, paused: false } },
        }));
        const rootEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: "plain", binding: { v: 1, purpose: "invocation_progress", accountId: requester.id, runId,
                recordId: rootId, sequence: "0", parentRecordId: null, memberOrdinal: "0", attempt: "0" },
            progress: { kind: "happier.workflow-progress.v1", invocationPath: { blockId: "$root", scope: [] },
                blockKind: "root", attempt: "0", logicalInvocationRecordId: rootId },
        }));

        await withAuthenticatedTestApp(app => { automationRoutes(app); registerAccountUsageRoutes(app); }, async app => {
            const postSigned = (path: string, payload: Record<string, unknown>, accountId = requester.id) => app.inject({
                method: "POST", url: path, payload, headers: {
                    "x-test-user-id": accountId,
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                        machineId, installationId, keyPair, path, body: payload, nonce: randomUUID(),
                    }),
                },
            });
            const claimRun = () => postSigned("/v3/automations/runs/claim", {
                machineId, scope: "workflow", leaseDurationMs: 30_000,
            });
            const claim = await claimRun();
            expect(claim.statusCode, claim.body).toBe(200);
            const claimed = claim.json();
            expect(claimed.run).toMatchObject({ id: runId, recipeKind });
            let expectedRevision = claimed.run.revision;
            let parentAttempt = claimed.run.attempt;
            if (recipeKind === "action-v1") {
                const month = { operation: "usage.month", publisherMachineId: machineId, runId,
                    parentAttempt };
                const headroom = await postSigned(WORKFLOW_RUN_STORAGE_HTTP_PATH, month);
                expect(headroom.statusCode, headroom.body).toBe(200);
                expect(headroom.json()).toEqual({ settledUsd: { units: "0", scale: 0 } });
                expect((await postSigned(WORKFLOW_RUN_STORAGE_HTTP_PATH, month, custodian.id)).statusCode).toBe(401);
                const unresolvedSettlement = await postSigned(WORKFLOW_RUN_STORAGE_HTTP_PATH, {
                    ...month, operation: "usage.settle",
                    observation: { id: "bigquery:unsigned-effect", observedAt: now.getTime(), reportedCostUsd: 1 },
                });
                expect(unresolvedSettlement.statusCode).toBe(401);
                const resolveSnapshot = { operation: "accepted-snapshot.resolve", publisherMachineId: machineId,
                    runId, automationId: automation.id, definitionEnvelope, acceptedEnvelope, expectedRevision,
                    expectedAttempt: claimed.run.attempt, accountCurrentness: claimed.accountCurrentness,
                    originSessionId: originSession.id };
                const accepted = await postSigned(WORKFLOW_RUN_STORAGE_HTTP_PATH, resolveSnapshot);
                expect(accepted.statusCode, accepted.body).toBe(200);
                expect(accepted.json()).toMatchObject({ disposition: "created", acceptedEnvelope });
                const replay = await postSigned(WORKFLOW_RUN_STORAGE_HTTP_PATH, resolveSnapshot);
                expect(replay.statusCode, replay.body).toBe(200);
                expect(replay.json()).toMatchObject({ disposition: "existing", acceptedEnvelope });
                expectedRevision = accepted.json().run.revision;
                const stored = await db.automationRun.findUniqueOrThrow({ where: { id: runId } });
                expect(stored.workflowCustodyState).toBe("pending");
                expect(JSON.parse(stored.executionInputEnvelope!)).toEqual(template);
                // Reclaim with the incumbent claim reader after losing this worker before initialize.
                await db.automationRun.update({ where: { id: runId }, data: { leaseExpiresAt: new Date(0) } });
                const reclaim = await claimRun();
                expect(reclaim.statusCode, reclaim.body).toBe(200);
                expect(reclaim.json().run).toMatchObject({
                    id: runId, recipeKind: "workflow-v2", attempt: parentAttempt + 1,
                    workflowAcceptedSnapshotEnvelope: acceptedEnvelope,
                });
                parentAttempt = reclaim.json().run.attempt;
                expectedRevision = reclaim.json().run.revision;
            }
            const initialized = await postSigned(WORKFLOW_RUN_STORAGE_HTTP_PATH, {
                operation: "initialize", publisherMachineId: machineId, runId, parentAttempt,
                expectedRevision, accountCurrentness: claimed.accountCurrentness,
                checkpointEnvelope, rootInvocation: { id: rootId, contentEnvelope: rootEnvelope }, rootLifecycle: "running",
            });
            expect(initialized.statusCode, initialized.body).toBe(200);

            const settlement = {
                operation: "usage.settle", publisherMachineId: machineId, runId, parentAttempt,
                observation: { id: "bigquery:test-project:US:provider-job-1", observedAt: now.getTime(), reportedCostUsd: 0.1 },
            };
            const first = await postSigned(WORKFLOW_RUN_STORAGE_HTTP_PATH, settlement);
            expect(first.statusCode, first.body).toBe(200);
            const replay = await postSigned(WORKFLOW_RUN_STORAGE_HTTP_PATH, settlement);
            expect(replay.statusCode, replay.body).toBe(200);
            expect(replay.json()).toEqual(first.json());
            const persisted = await db.usageEvent.findUnique({ where: { id: first.json().eventId },
                select: { accountId: true, sessionId: true, source: true, externalKey: true } });
            expect(persisted).toEqual({ accountId: requester.id, sessionId: originSession.id,
                source: PAID_AUTOMATIC_WORK_USAGE_SOURCE, externalKey: settlement.observation.id });
            const foreign = await postSigned(WORKFLOW_RUN_STORAGE_HTTP_PATH, settlement, custodian.id);
            expect(foreign.statusCode).toBe(401);
            const month = await postSigned(WORKFLOW_RUN_STORAGE_HTTP_PATH, {
                operation: "usage.month", publisherMachineId: machineId, runId, parentAttempt,
            });
            expect(month.statusCode, month.body).toBe(200);
            expect(month.json()).toEqual({ settledUsd: { units: "1", scale: 1 } });
            expect(remainingUsageCostUsd(0.13, deserializeUsageCostUsd(month.json().settledUsd))).toEqual({ units: 3n, scale: 2 });
            const second = await postSigned(WORKFLOW_RUN_STORAGE_HTTP_PATH, {
                ...settlement, observation: { ...settlement.observation,
                    id: "bigquery:test-project:US:provider-job-2", reportedCostUsd: 0.19999999999999998 },
            });
            expect(second.statusCode, second.body).toBe(200);
            const exactMonth = () => postSigned(WORKFLOW_RUN_STORAGE_HTTP_PATH, {
                operation: "usage.month", publisherMachineId: machineId, runId, parentAttempt,
            });
            const precise = await exactMonth();
            expect(precise.statusCode, precise.body).toBe(200);
            expect(precise.json()).toEqual({ settledUsd: { units: "29999999999999998", scale: 17 } });
            expect(remainingUsageCostUsd(0.3, deserializeUsageCostUsd(precise.json().settledUsd))).toEqual({ units: 2n, scale: 17 });

            if (recipeKind === "action-v1") {
                expect(await readUsageCountState(requester.id)).toEqual({ complete: false });
                await initializeUsageCount();
                expect(await discoverFirstUsageCountPage()).toBe(true);
                expect(await readUsageCountState(requester.id)).toEqual({ complete: false });
                const during = await exactMonth();
                expect(during.statusCode, during.body).toBe(200);
                expect(during.json()).toEqual(precise.json());
                while (await discoverFirstUsageCountPage()) {
                    // Advance remaining discovery pages before settling this requester.
                }
                await settleUsageCount(requester.id);
                expect(await readUsageCountState(requester.id)).toEqual({ complete: true });
                const after = await exactMonth();
                expect(after.statusCode, after.body).toBe(200);
                expect(after.json()).toEqual(precise.json());
            }

            const ordinaryUsage = await app.inject({
                method: "POST", url: accountUsageRoutePaths.analyticsEventsIngest,
                headers: { "x-test-user-id": requester.id },
                payload: { sessionId: originSession.id, observedAt: now.getTime(), agentId: "codex",
                    source: PAID_AUTOMATIC_WORK_USAGE_SOURCE, scope: "turn_delta", isCumulative: false,
                    tokens: { input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null, total: null },
                    cost: { reportedUsd: 1, estimatedUsd: null, currency: "USD" },
                },
            });
            expect(ordinaryUsage.statusCode, ordinaryUsage.body).toBe(400);
            const readMonth = (accountId: string) => inReadSnapshot(tx => readSettledPaidAutomaticWorkMonthInTx(tx, { accountId, now }));
            expect(await readMonth(requester.id)).toMatchObject({ settledUsd: { units: 29999999999999998n, scale: 17 } });
            expect(await readMonth(custodian.id)).toMatchObject({ settledUsd: { units: 0n, scale: 0 } });

            if (stopMode) {
                if (stopMode === "recovered") {
                    await db.automationRun.update({ where: { id: runId }, data: { leaseExpiresAt: new Date(0) } });
                }
                const stop = await app.inject({
                    method: "POST", url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
                    headers: { "x-test-user-id": requester.id },
                    payload: { operation: "cancel", runId, expectedRevision: initialized.json().run.revision },
                });
                expect(stop.statusCode, stop.body).toBe(200);
                if (stopMode === "recovered") {
                    expect(stop.json()).toMatchObject({ intent: "cancelled",
                        run: { id: runId, state: "cancelled", workflowCustodyState: "pending" } });
                    const recovery = await postSigned(WORKFLOW_RUN_STORAGE_HTTP_PATH, {
                        operation: "recovery.list", publisherMachineId: machineId, runId,
                        pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
                    });
                    expect(recovery.statusCode, recovery.body).toBe(200);
                    expect(recovery.json().candidates).toContainEqual(expect.objectContaining({
                        run: expect.objectContaining({ id: runId, state: "cancelled", workflowCustodyState: "pending" }),
                        parentAttempt,
                    }));
                } else expect(stop.json()).toMatchObject({ intent: "cancel_requested" });
                const newAdmission = await postSigned(WORKFLOW_RUN_STORAGE_HTTP_PATH, {
                    operation: "usage.month", publisherMachineId: machineId, runId, parentAttempt,
                });
                expect(newAdmission.statusCode, newAdmission.body).toBe(403);
                const late = { ...settlement, observation: { ...settlement.observation,
                    id: "bigquery:test-project:US:provider-job-late", reportedCostUsd: 0.0625 } };
                const foreignLate = await postSigned(WORKFLOW_RUN_STORAGE_HTTP_PATH, late, custodian.id);
                expect(foreignLate.statusCode, foreignLate.body).toBe(401);
                const staleLate = await postSigned(WORKFLOW_RUN_STORAGE_HTTP_PATH, { ...late, parentAttempt: parentAttempt - 1 });
                expect(staleLate.statusCode, staleLate.body).toBe(403);
                const settledLate = await postSigned(WORKFLOW_RUN_STORAGE_HTTP_PATH, late);
                expect(settledLate.statusCode, settledLate.body).toBe(200);
                const replayLate = await postSigned(WORKFLOW_RUN_STORAGE_HTTP_PATH, late);
                expect(replayLate.statusCode, replayLate.body).toBe(200);
                expect(replayLate.json()).toEqual(settledLate.json());
                expect(await db.usageEvent.count({ where: { accountId: requester.id, sessionId: originSession.id,
                    source: PAID_AUTOMATIC_WORK_USAGE_SOURCE, externalKey: late.observation.id } })).toBe(1);
                if (stopMode === "recovered") return;
                const root = await db.workflowRunInvocation.findUniqueOrThrow({ where: { id: rootId } });
                const completeStop = await postSigned(WORKFLOW_RUN_STORAGE_HTTP_PATH, {
                    operation: "transition", publisherMachineId: machineId, runId, parentAttempt,
                    expectedRevision: stop.json().run.revision, accountCurrentness: claimed.accountCurrentness,
                    state: "cancelled", checkpointEnvelope, settleCustodyWhenClear: true,
                    invocationTransitions: [{ id: rootId, expectedLifecycle: "cancel_requested",
                        expectedContentRevision: root.contentRevision.toString(), lifecycle: "cancelled" }],
                });
                expect(completeStop.statusCode, completeStop.body).toBe(200);
                expect(completeStop.json()).toMatchObject({ state: "cancelled", workflowCustodyState: "settled" });
                const afterStop = await postSigned(WORKFLOW_RUN_STORAGE_HTTP_PATH, late);
                expect(afterStop.statusCode, afterStop.body).toBe(403);
            }
        });
    });
});
