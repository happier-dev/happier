import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { admitAccountWritePolicy, AutomationTriggerIdSchema, buildAutomationPluginEventOccurrenceEvidenceV1,
    deriveAutomationOccurrenceKeyV1, deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1, EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
    sealAutomationOccurrenceTriggerEvidenceEnvelopeV1, sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1, WorkflowRunSummaryV1Schema } from "@happier-dev/protocol";
import { db, prismaRuntime } from "@/storage/db";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { createAutomationWorkflowRecipeFixture } from "@/testkit/automationWorkflowRecipe";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { materializeWorkflowAcceptedSnapshotFixture } from "@/testkit/workflowAcceptedSnapshot";
import { buildInboxWorkGroups } from "../../../../ui/sources/activity/presentation/buildInboxWorkGroups";
import { buildInboxItems } from "../../../../ui/sources/components/inbox/inboxItems";
import { workflowRunRowFromSummary } from "../../../../ui/sources/sync/store/domains/workflowRuns";
import type { Session } from "../../../../ui/sources/sync/domains/state/storageTypes";
import { projectSessionAwarenessV1 } from "@happier-dev/protocol/sessions/awareness/projectV1";
import type { InboxSessionAttentionEntry } from "../../../../ui/sources/activity/presentation/buildInboxSessionPresentation";
import { createAutomation, listAutomationRuns } from "../automations/automationCrudService";
import { readAutomationRunClaimExclusionsInTx } from "../automations/automationRunClaimEligibility";
import { runAutomationScheduleWorkerPass } from "../automations/automationScheduleWorker";
import { workflowRunAttentionSql, workflowRunAttentionWhere, workflowRunSqlIdentifier } from "./workflowRunAttention";
import { deleteWorkflowRun, listWorkflowRuns, setWorkflowRunReadState } from "./workflowRunService";

describe("workflow Run attention to Inbox through SQLite", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: "happier-workflow-attention-",
        env: { HAPPIER_SQL_TELEMETRY: "1", HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1" } }); }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it.each([undefined, "keep_latest", "allow_concurrent", "queue_all"] as const)(
        "lets an interrupted Run release its schedule and its preset computer (%s)", async overlapPolicy => {
            const { id: accountId } = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
            const { id: machineId } = await db.machine.create({ data: { id: randomUUID(), accountId, metadata: "{}",
                active: true, installationId: randomUUID() } });
            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
            const firstDue = new Date("2026-10-24T10:00:00.000Z");
            const secondDue = new Date(firstDue.getTime() + 60_000);
            const automation = await createAutomation({ accountId, input: {
                automationId: randomUUID(), name: "Preset occupancy", enabled: true, assignments: [{ machineId }],
                executionRecipe: createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/repo", prompt: "Check" }),
                triggers: [{ triggerId, trigger: { kind: "schedule", enabled: true, ...(overlapPolicy ? { overlapPolicy } : {}),
                    schedule: { kind: "interval", everyMs: 60_000, scheduleExpr: null, timezone: null } } }],
            } });
            await db.automationTrigger.update({ where: { id: triggerId }, data: { nextRunAt: firstDue,
                ...(overlapPolicy === undefined ? { schedulePolicyEnvelope: null } : {}) } });
            await runAutomationScheduleWorkerPass({ now: firstDue });
            const first = await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id, triggerId } });
            const managed = await db.managedMachine.create({ data: { homeId: randomUUID(), custodianAccountId: accountId,
                admittedActionRequestId: first.id, admittedInput: {}, launch: {}, enrolledMachineId: machineId,
                retention: { kind: "unused", afterMs: 60_000, effect: "stop" }, wakeOnAcceptedMessage: true } });
            await db.automationRun.update({ where: { id: first.id },
                data: { state: "interrupted", workflowCustodyState: "pending", managedCreationId: managed.id } });
            // An interruption wakes the worker to release the parked legacy cursor.
            const wake = await runAutomationScheduleWorkerPass({ now: firstDue });
            expect(wake.failed).toBe(false);
            expect(wake.nextDueAt).toEqual(secondDue);
            await runAutomationScheduleWorkerPass({ now: secondDue });
            const next = await db.automationRun.findFirstOrThrow({ where: { triggerId, causeScheduledFor: secondDue } });
            expect(next).toMatchObject({ state: "queued" });
            await db.automationRun.update({ where: { id: next.id }, data: { managedCreationId: managed.id } });
            const waiting = async () => (await readAutomationRunClaimExclusionsInTx(db, { accountId })).waitingRunIds;
            expect(await waiting()).not.toContain(next.id);
            await db.automationRun.update({ where: { id: first.id }, data: { state: "running" } });
            expect(await waiting()).toContain(next.id);
        },
    );

    it("indexes only human attention and keeps SQL summaries consistent with relational membership", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: "{}" } });
        const finishedAt = new Date('2026-10-23T10:00:00.000Z');
        const scenarios: ReadonlyArray<{ state: string; lifecycle: string; attention: boolean; seen?: Date | null; finishedAt?: Date }> = [
            { state: "cancelled", lifecycle: "cancel_requested", attention: false },
            { state: "cancelled", lifecycle: "waiting_for_review", attention: false },
            { state: "interrupted", lifecycle: "running", attention: false },
            { state: "interrupted", lifecycle: "cancel_requested", attention: false },
            { state: "interrupted", lifecycle: "needs_attention", attention: true },
            { state: "interrupted", lifecycle: "outcome_uncertain", attention: true },
            { state: "running", lifecycle: "waiting_for_review", attention: true },
            { state: "running", lifecycle: "waiting_for_approval", attention: true },
            { state: "failed", lifecycle: "failed", attention: true },
            { state: "failed", lifecycle: "failed", attention: false, seen: finishedAt, finishedAt },
            { state: "failed", lifecycle: "failed", attention: true, seen: finishedAt, finishedAt: new Date('2026-10-23T11:00:00.000Z') },
            { state: "failed", lifecycle: "waiting_for_approval", attention: true, seen: finishedAt, finishedAt },
            { state: "succeeded", lifecycle: "completed", attention: false },
        ];
        const expectedIds = new Set<string>();
        const expectedHeldCounts = new Map<string, number>();
        for (const scenario of scenarios) {
            const runId = randomUUID();
            const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
                definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: "wait", id: "human",
                    document: { text: "Review", references: [], attachments: [] } }] },
                context: { source: { kind: "inline" }, inputs: {}, machineId: machine.id, executionTarget: { kind: "session" },
                    workspaceTarget: { project: { machineId: machine.id, directory: "/repo", checkoutRootPath: "/repo" } },
                    origin: { kind: "direct" }, authorization: { principal: { kind: "host" } } },
            });
            const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                mode: "plain", binding: { v: 1, purpose: "accepted_snapshot", accountId: account.id, runId }, acceptedSnapshot,
            }));
            const run = await db.automationRun.create({ data: { id: runId, accountId: account.id, originKind: "direct",
                automationId: null, causeKind: null, causeOccurredAt: null,
                workflowAcceptedSnapshotEnvelope: acceptedEnvelope,
                state: scenario.state, scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: "pending",
                finishedAt: scenario.finishedAt ?? (scenario.state === 'failed' ? finishedAt : null), attentionSeenFailureAt: scenario.seen ?? null,
                assignments: { create: { machineId: machine.id, priority: 0 } } } });
            await db.workflowRunInvocation.create({ data: { id: randomUUID(), runId: run.id, sequence: 0n,
                memberOrdinal: 0n, lifecycle: scenario.lifecycle, contentEnvelope: "unopened-private-progress" } });
            if (scenario.attention) expectedIds.add(run.id);
            expectedHeldCounts.set(run.id, scenario.state !== "cancelled" && scenario.lifecycle === "waiting_for_review" ? 1 : 0);
        }
        const relational = await db.automationRun.findMany({ where: { accountId: account.id,
            AND: [workflowRunAttentionWhere(account.id)] }, select: { id: true } });
        const id = workflowRunSqlIdentifier;
        const sql = await db.$queryRaw<Array<{ id: string }>>(prismaRuntime.sql`
            SELECT r.${id("id")} AS ${id("id")} FROM ${id("AutomationRun")} r
            WHERE r.${id("accountId")} = ${account.id} AND ${workflowRunAttentionSql(account.id)}`);
        expect(new Set(relational.map(run => run.id))).toEqual(expectedIds);
        expect(new Set(sql.map(run => run.id))).toEqual(expectedIds);
        // Exercise the actual Run projection, rather than a hand-written summary
        // fixture, through the exact strict consumer used by UI and Actions.
        const page = await listWorkflowRuns({ accountId: account.id, pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES });
        expect(page.runs).toHaveLength(scenarios.length);
        for (const produced of page.runs) {
            const consumed = WorkflowRunSummaryV1Schema.parse(produced);
            expect(consumed.heldCount).toBe(expectedHeldCounts.get(consumed.id));
            expect(consumed.attentionRequired).toBe(expectedIds.has(consumed.id));
            expect(WorkflowRunSummaryV1Schema.safeParse({ ...produced, unknown: true }).success).toBe(false);
        }
        const needsYou = await listWorkflowRuns({ accountId: account.id, attention: "required",
            pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES });
        expect(new Set(needsYou.runs.map(run => run.id))).toEqual(expectedIds);
        const inbox = buildInboxWorkGroups({ workflowRuns: needsYou.runs.map(run => workflowRunRowFromSummary(run, null)),
            sessionEntries: [], automationRuns: [], automationServerId: "home", openApprovals: [], stalledSessions: [],
            landings: [], snoozed: [], resolveSession: () => null, resolveOriginRunId: () => null });
        const runItems = inbox.flatMap(group => group.items).filter(item => item.kind === "workflow_run");
        expect(new Set(runItems.map(item => item.runId))).toEqual(expectedIds);
        expect(runItems.filter(item => item.row.summary?.heldCount === 1)).toHaveLength(1);
    });

    it.each([
        { mode: "plain", cause: "schedule" },
        { mode: "e2ee", cause: "schedule" },
        { mode: "plain", cause: "sessionLifecycle" },
        { mode: "plain", cause: "issueEvent" },
        { mode: "e2ee", cause: "webhook" },
    ] as const)("refreshes only the owner's current $cause failure in a $mode Account", async ({ mode, cause }) => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: mode } });
        const other = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: mode } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: "{}" } });
        const automation = await db.automation.create({ data: { accountId: account.id, name: "Workflow",
            templateCiphertext: "unopened-private-definition" } });
        const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
            definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: "wait", id: "step",
                document: { text: "Review", references: [], attachments: [] } }] },
            context: { source: { kind: "automation", automationId: automation.id }, inputs: {}, machineId: machine.id,
                executionTarget: { kind: "session" }, workspaceTarget: { project: { machineId: machine.id, directory: "/repo",
                    checkoutRootPath: "/repo" } }, authorization: { principal: { kind: "host" } } },
        });
        const failureAt = new Date("2026-10-23T10:00:00.000Z");
        const createRun = async (cause: "manual" | "schedule" | "sessionLifecycle" | "issueEvent" | "webhook", lifecycle: "failed" | "running") => {
            const runId = randomUUID();
            const binding = { v: 1, purpose: "accepted_snapshot", accountId: account.id, runId } as const;
            const envelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1(
                mode === "plain" ? { mode, acceptedSnapshot, binding }
                    : { mode, acceptedSnapshot, binding, runDataKey: randomBytes(32), randomBytes },
            ));
            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
            const evidence = cause === "issueEvent" || cause === "webhook" ? buildAutomationPluginEventOccurrenceEvidenceV1({
                eventRef: { pluginId: "fixture.events", localId: cause === "issueEvent" ? "issue-opened" : "webhook-received" },
                sourceSelectorId: randomUUID(), occurrenceId: randomUUID(), occurredAt: failureAt.getTime(), payload: {},
            }) : null;
            const material = { type: "legacy" as const, secret: randomBytes(32) };
            const triggerEvidenceEnvelope = evidence === null ? null : JSON.stringify(mode === "plain" ? { t: "plain", v: evidence }
                : sealAutomationOccurrenceTriggerEvidenceEnvelopeV1({
                    writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }), material, evidence, randomBytes,
                }));
            const run = await db.automationRun.create({ data: { id: runId, accountId: account.id,
                originKind: "automation", automationId: automation.id, causeOccurredAt: failureAt,
                ...(cause === "manual" ? { causeKind: "manual" } : {
                    causeKind: "trigger", triggerId, causeTriggerRevision: 0,
                    occurrenceKey: evidence === null ? randomBytes(32).toString("base64url")
                        : deriveAutomationOccurrenceKeyV1({ triggerId, evidence }),
                    ...(cause === "schedule" ? { causeTriggerKind: "schedule" as const, causeScheduledFor: failureAt } : cause === "sessionLifecycle" ? {
                        causeTriggerKind: "sessionLifecycle" as const,
                        causeSessionLifecycleEvent: "sessionStarted", causeSourceSessionId: randomUUID(),
                        causeSessionLifecyclePolicyKind: "everyMatch",
                    } : {
                        causeTriggerKind: "pluginEvent" as const, causeEventPluginId: evidence?.eventRef.pluginId,
                        causeEventLocalId: evidence?.eventRef.localId, causeSourceSelectorId: evidence?.sourceSelectorId,
                        triggerEvidenceEnvelope,
                        occurrenceEvidenceEqualityTag: evidence !== null && mode === "e2ee"
                            ? deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1({
                                material, accountId: account.id, automationId: automation.id, triggerId, evidence,
                            }) : null,
                    }),
                }),
                workflowAcceptedSnapshotEnvelope: envelope, workflowCustodyState: "pending", state: "interrupted",
                scheduledAt: failureAt, dueAt: failureAt, assignments: { create: { machineId: machine.id, priority: 0 } } } });
            const root = await db.workflowRunInvocation.create({ data: { id: randomUUID(), runId, sequence: 0n,
                memberOrdinal: 0n, lifecycle: "running", contentEnvelope: "unopened-root-progress" } });
            const step = await db.workflowRunInvocation.create({ data: { id: randomUUID(), runId, sequence: 1n,
                parentRecordId: root.id, memberOrdinal: 0n, lifecycle, contentEnvelope: "unopened-private-progress", updatedAt: failureAt } });
            return { run, step };
        };
        const manual = await createRun("manual", "failed");
        const { run, step } = await createRun(cause, "failed");
        const otherFailures = [manual.run.id];
        const allFailures = [...otherFailures, run.id];
        await createRun("manual", "running");

        const request = { accountId: account.id, attention: "required" as const, projection: "membership" as const,
            pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES };
        const attention = () => listWorkflowRuns(request);
        const sqlAttention = async () => {
            const id = workflowRunSqlIdentifier;
            return (await db.$queryRaw<Array<{ id: string }>>(prismaRuntime.sql`
                SELECT r.${id("id")} AS ${id("id")} FROM ${id("AutomationRun")} r
                WHERE r.${id("accountId")} = ${account.id} AND ${workflowRunAttentionSql(account.id)}`)).map(row => row.id);
        };
        const measured = await captureSqlTelemetry(attention);
        const firstPage = measured.result;
        expect(new Set(firstPage.runs.map(row => row.id))).toEqual(new Set(allFailures));
        const observed = WorkflowRunSummaryV1Schema.parse(firstPage.runs.find(row => row.id === run.id));
        expect(observed.interruptedFailureAt).toBe(failureAt.toISOString());
        expect(new Set(await sqlAttention())).toEqual(new Set(allFailures));
        expect((await listWorkflowRuns({ ...request, accountId: other.id })).runs).toEqual([]);

        const workGroups = buildInboxWorkGroups({ workflowRuns: [workflowRunRowFromSummary(observed, null)],
            workflowServerId: "home", sessionEntries: [], automationRuns: [], automationServerId: "home",
            openApprovals: [], stalledSessions: [], landings: [], snoozed: [], resolveSession: () => null, resolveOriginRunId: () => null });
        const items = buildInboxItems({ workGroups, viewerAccountId: account.id, workflowServerId: "home", accountServerId: "home",
            notices: [], sessionPresentation: { sessionsNeedingAttention: [], readySessions: [], markAllReadTargets: [], pendingRequestHydrationTargets: [] } });
        const rows = items.filter(item => item.source.kind === "workflow_run");
        expect(rows).toHaveLength(1);
        const source = rows[0]?.source;
        const ack = { runId: run.id, revision: run.revision, failedAt: failureAt.toISOString() };
        expect(source).toMatchObject({ workflowFailureSeen: ack });
        const acknowledge = { accountId: account.id, ...ack };
        const currentIds = async () => new Set((await attention()).runs.map(row => row.id));
        await expect(setWorkflowRunReadState({ ...acknowledge, accountId: other.id })).rejects.toMatchObject({ code: "run_not_found" });
        expect(await currentIds()).toEqual(new Set(allFailures));
        await setWorkflowRunReadState(acknowledge);
        expect(await currentIds()).toEqual(new Set(otherFailures));
        expect(new Set(await sqlAttention())).toEqual(new Set(otherFailures));
        const persisted = await db.automationRun.findUniqueOrThrow({ where: { id: run.id }, select: { attentionSeenFailureAt: true } });
        expect(persisted.attentionSeenFailureAt!.getTime()).toBeGreaterThan(failureAt.getTime());
        const later = new Date(persisted.attentionSeenFailureAt!.getTime() + 1);
        await db.workflowRunInvocation.update({ where: { id: step.id }, data: { updatedAt: later } });
        expect(await currentIds()).toEqual(new Set(allFailures));
        await db.workflowRunInvocation.update({ where: { id: step.id }, data: { lifecycle: "superseded" } });
        expect(await currentIds()).toEqual(new Set(otherFailures));
        await db.workflowRunInvocation.create({ data: { id: randomUUID(), runId: run.id, sequence: 2n,
            parentRecordId: step.parentRecordId, memberOrdinal: 0n, attempt: 1n, lifecycle: "failed",
            contentEnvelope: "unopened-retry-progress", updatedAt: later } });
        expect(await currentIds()).toEqual(new Set(allFailures));
        expect(new Set(await sqlAttention())).toEqual(new Set(allFailures));
        await expect(setWorkflowRunReadState(acknowledge)).rejects.toMatchObject({ code: "currentness_conflict" });
        expect(await currentIds()).toEqual(new Set(allFailures));

        for (let index = 0; index < 5; index++) await createRun(cause, "failed");
        const crowded = await captureSqlTelemetry(attention);
        expect(crowded.result.runs).toHaveLength(allFailures.length + 5);
        expect(measured.summary?.sqlCount).toBeGreaterThan(0);
        expect(crowded.summary?.sqlCount).toBe(measured.summary?.sqlCount);
    });

    it("surfaces each failed managed occurrence once through Workflow attention, including without any Session", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const other = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: "{}" } });
        const automation = await db.automation.create({ data: { accountId: account.id,
            name: "Failed manual Workflow", templateCiphertext: "unopened-private-definition" } });
        const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
            definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: "wait", id: "human",
                document: { text: "Review", references: [], attachments: [] } }] },
            context: { source: { kind: "automation", automationId: automation.id }, inputs: {}, machineId: machine.id, executionTarget: { kind: "session" },
                workspaceTarget: { project: { machineId: machine.id, directory: "/repo", checkoutRootPath: "/repo" } },
                authorization: { principal: { kind: "host" } } },
        });
        // A step fails before its Run does; a later failure would stand by itself.
        const stepFailedAt = Date.now();
        const managedIds: string[] = [];
        for (let occurrence = 0; occurrence < 2; occurrence += 1) {
            const runId = randomUUID();
            const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                mode: "plain", binding: { v: 1, purpose: "accepted_snapshot", accountId: account.id, runId }, acceptedSnapshot,
            }));
            await db.automationRun.create({ data: { id: runId, accountId: account.id, originKind: "automation",
                automationId: automation.id, causeKind: "manual", causeOccurredAt: new Date(),
                workflowAcceptedSnapshotEnvelope: acceptedEnvelope, workflowCustodyState: "settled",
                state: "failed", scheduledAt: new Date(), dueAt: new Date(), finishedAt: new Date(),
                assignments: { create: { machineId: machine.id, priority: 0 } } } });
            managedIds.push(runId);
        }
        const ordinary = await db.automationRun.create({ data: { accountId: account.id, originKind: "automation",
            automationId: automation.id, causeKind: "manual", causeOccurredAt: new Date(), state: "failed",
            scheduledAt: new Date(), dueAt: new Date() } });
        // Managed Session correspondence is Session.originRunId; producedSessionId
        // remains null even after a real Workflow child Session exists.
        const child = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: "{}",
            encryptionMode: "plain", originKind: "run_step", originRunId: managedIds[1] } });
        expect(await db.automationRun.findMany({ where: { id: { in: managedIds } }, select: { producedSessionId: true } }))
            .toEqual([{ producedSessionId: null }, { producedSessionId: null }]);
        const request = { accountId: account.id, attention: "required" as const,
            pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES };
        const attention = await listWorkflowRuns(request);
        expect(new Set(attention.runs.map(run => run.id))).toEqual(new Set(managedIds));
        const ordinaryAttention = await listAutomationRuns({ accountId: account.id, attention: "required" });
        expect(ordinaryAttention.runs.map(run => run.id)).toEqual([ordinary.id]);
        expect((await listWorkflowRuns({ ...request, accountId: other.id })).runs).toEqual([]);
        const session: Session = { id: child.id, serverId: "home", origin: { kind: "run_step", runId: child.originRunId! },
            seq: child.seq, encryptionMode: "plain", createdAt: child.createdAt.getTime(), updatedAt: child.updatedAt.getTime(),
            active: child.active, activeAt: child.lastActiveAt.getTime(), metadata: null, metadataVersion: child.metadataVersion,
            latestTurnStatus: "failed", latestTurnStatusObservedAt: stepFailedAt,
            agentState: null, agentStateVersion: child.agentStateVersion, thinking: child.thinking, thinkingAt: 0 };
        const entry: InboxSessionAttentionEntry = { candidate: {
            session, sessionId: session.id, serverId: "home", title: "Failed step", subtitle: "", attentionState: "failed",
            hasAttention: true, priority: 0, lastTurnCompletedAt: null,
            personalAttention: { needsAttention: true, reasons: ["failed"], primary: "failed", presentation: "full" },
            awareness: projectSessionAwarenessV1({ sessionId: session.id, nowMs: 1, origin: session.origin,
                lifecycle: {}, runtime: { presence: "offline" }, pending: {}, content: { mode: "plain" },
                currentness: { lifecycle: "observed", runtime: "observed", pending: "observed" } }),
            reasons: { hasUnread: false, hasPendingPermissionRequests: false, hasPendingUserActionRequests: false,
                hasBlockedPendingDelivery: false, hasQueuedUserInput: false, isThinking: false },
        }, pendingPermissions: [], pendingUserActions: [] };
        const inbox = buildInboxWorkGroups({ workflowRuns: attention.runs.map(run =>
            workflowRunRowFromSummary(WorkflowRunSummaryV1Schema.parse(run), null)), sessionEntries: [entry],
            workflowServerId: "home",
            automationRuns: [], automationServerId: "home", openApprovals: [], stalledSessions: [], landings: [], snoozed: [],
            resolveSession: id => id === session.id ? session : null,
            resolveOriginRunId: value => value.candidate.awareness.origin?.kind === "run_step"
                ? value.candidate.awareness.origin.runId ?? null : null });
        expect(inbox).toHaveLength(2);
        expect(inbox.flatMap(group => group.items).filter(item => item.kind === "workflow_run").map(item => item.runId).sort())
            .toEqual([...managedIds].sort());
        expect(inbox.find(group => group.root.kind === "run" && group.root.runId === managedIds[1])?.items)
            .toContainEqual(expect.objectContaining({ kind: "session", foldedUnderRunId: managedIds[1] }));
        expect(inbox.some(group => group.root.kind === "other")).toBe(false);
        const items = buildInboxItems({ workGroups: inbox, workflowServerId: "home", accountServerId: "home", notices: [],
            sessionPresentation: { sessionsNeedingAttention: [entry], readySessions: [],
                markAllReadTargets: [], pendingRequestHydrationTargets: [] } });
        for (const runId of managedIds) {
            const rows = items.filter(item => item.source.id === runId);
            expect(rows).toHaveLength(1);
            expect(rows[0]?.source.kind).toBe("workflow_run");
            expect(new URL(rows[0]!.pageRoute, "https://home.invalid").searchParams.get("serverId")).toBe("home");
        }
        // A fresh read (the reload path) retains the same canonical membership.
        expect(new Set((await listWorkflowRuns(request)).runs.map(run => run.id))).toEqual(new Set(managedIds));
        await deleteWorkflowRun({ accountId: account.id, runId: managedIds[0]!, expectedRevision: 0 });
        expect((await listWorkflowRuns(request)).runs.map(run => run.id)).toEqual([managedIds[1]]);
    });
});
