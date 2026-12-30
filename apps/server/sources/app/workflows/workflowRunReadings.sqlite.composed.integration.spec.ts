import { afterAll, beforeAll, expect, it } from "vitest";
import tweetnacl from "tweetnacl";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, deriveAutomationOccurrenceKeyV1, encodePlainArtifactStoredContent, sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol";
import { decodeBase64 } from "privacy-kit";
import { computeContentPublicKeyFingerprint } from "@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint";
import { WorkflowRunReadingsResultV1Schema } from "@happier-dev/protocol/workflows/workflowRunReadingsV1";
import { openWorkflowProgressStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1,
    sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from "@happier-dev/protocol/workflows/workflowStoredContentV1";
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from "@happier-dev/protocol/workflows/workflowRunStorageV1";
import { AUTOMATION_CHECK_NOW_SUBJECT_KIND } from "@happier-dev/protocol/automations/automationSubjectV1";

import { registerWorkflowRunStorageRoutes } from "@/app/api/routes/automations/registerWorkflowRunStorageRoutes";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { auth } from "@/app/auth/auth";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";

let harness: LightSqliteHarness;

const createCheckAutomation = (accountId: string) => db.automation.create({ data: {
    accountId, name: "Scheduled check", targetType: null, templateVersion: 1, templateCiphertext: "{}",
} });

const scheduledCause = (runId: string, triggerId: string, at: Date) => ({
    triggerId, causeKind: "trigger", causeTriggerKind: "schedule", causeTriggerRevision: 1,
    causeOccurredAt: at, causeScheduledFor: at, occurrenceKey: runId,
} as const);

beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: "workflow-readings-", initAuth: true, initEncrypt: true });
}, 180_000);

afterAll(async () => { await harness?.close(); });

it("returns the newest 30 retained looks per visible trigger with the same query count for 2 and 20 triggers", async () => {
    const owner = await db.account.create({ data: { encryptionMode: "plain" } });
    const stranger = await db.account.create({ data: { encryptionMode: "plain" } });
    const ownerCheck = await createCheckAutomation(owner.id);
    const foreignCheck = await createCheckAutomation(stranger.id);
    const token = await auth.createToken(owner.id, undefined, { kind: "account", authority: "present_user", signIn: "new" });
    const authorization = `Bearer ${token}`;
    const triggerIds = Array.from({ length: 20 }, (_, index) => `trigger-${index}`);
    const startsAt = 1_800_000_000_000;
    const run = (triggerId: string, look: number, accountId = owner.id) => {
        const createdAt = new Date(startsAt + 60_000 * look);
        const id = `${triggerId}-look-${look}`;
        return { id, accountId, linkedAccountId: accountId, createdAt,
            automationId: accountId === owner.id ? ownerCheck.id : foreignCheck.id, ...scheduledCause(id, triggerId, createdAt),
            scheduledAt: createdAt, dueAt: createdAt, startedAt: look === 1 ? new Date(startsAt + 2 * 60_000) : createdAt,
            state: look === 17 ? "failed" as const : "succeeded" as const,
            workflowAcceptedSnapshotEnvelope: "unrelated-private-snapshot", cloudJobKind: "data_view_run" };
    };
    const recent = triggerIds.flatMap(triggerId => Array.from({ length: 32 }, (_, look) => run(triggerId, look)));
    const legacy = run(triggerIds[0]!, 32);
    const foreign = run(triggerIds[0]!, 33, stranger.id);
    const foreignOnly = run("trigger-foreign", 33, stranger.id);
    const reading = (look: number) => look === 17
        ? { at: startsAt + 60_000 * look, outcome: "failed" as const, reason: "read_failed" }
        : { at: startsAt + 60_000 * look, outcome: "good" as const };
    const observe = (runId: string, payload: { sealed: string; reading?: ReturnType<typeof reading> }) =>
        ({ runId, type: "hosted_data_view_alert_observation", payload });
    const result = (runId: string, value: ReturnType<typeof reading>) =>
        ({ runId, type: "hosted_data_view_alert_reading", payload: { reading: value } });
    await db.automationRun.createMany({ data: [...recent, legacy, foreign, foreignOnly] });
    await db.automationRunEvent.createMany({ data: [
        ...recent.map((row, index) => {
            const value = reading(index % 32);
            return value.outcome === "failed" ? result(row.id, value)
                : observe(row.id, { sealed: "private-observation-state", reading: value });
        }),
        observe(legacy.id, { sealed: "old-observation-without-reading" }),
        observe(foreign.id, { sealed: "private-observation-state", reading: reading(33) }),
        observe(foreignOnly.id, { sealed: "private-observation-state", reading: reading(33) }),
    ] });

    let requests = 0;
    await withAuthenticatedTestApp(app => {
        app.addHook("onRequest", async () => { requests += 1; });
        registerWorkflowRunStorageRoutes(app);
    }, async app => {
        const post = (payload: object) => app.inject({ method: "POST", url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
            headers: { authorization }, payload });
        const control = await post({ operation: "summaries", request: { sourceArtifactIds: [], recent: 1 }, pageByteLimit: 65536 });
        expect(control.statusCode, control.body).toBe(200);

        const measure = async (count: number) => {
            requests = 0;
            const queriesBySnapshot = new Map<string, number>();
            const runSnapshots = new Set<string>();
            const stop = observeSqliteRequests({ before: op => {
                if (!op.transactionId) return;
                queriesBySnapshot.set(op.transactionId, (queriesBySnapshot.get(op.transactionId) ?? 0) + 1);
                if (op.model === "AutomationRun" || op.model === "AutomationRunEvent" || op.rawSql?.includes('"AutomationRun"')) {
                    runSnapshots.add(op.transactionId);
                }
            } });
            try {
                const demand = triggerIds.slice(0, count);
                const reply = await post({ operation: "readings", triggerIds: demand });
                expect(reply.statusCode, reply.body).toBe(200);
                expect(WorkflowRunReadingsResultV1Schema.parse(reply.json())).toEqual({ readingsByTriggerId: Object.fromEntries(demand.map(triggerId => [triggerId,
                    Array.from({ length: 30 }, (_, index) => ({
                        runId: `${triggerId}-look-${31 - index}`, reading: reading(31 - index),
                    })),
                ])) });
                expect(requests).toBe(1);
                expect(runSnapshots.size).toBe(1);
                const queries = [...runSnapshots].reduce((sum, id) => sum + queriesBySnapshot.get(id)!, 0);
                return { requests, queries };
            } finally { stop(); }
        };

        const two = await measure(2);
        const twenty = await measure(20);
        expect(two.queries).toBe(2);
        expect(twenty).toEqual(two);
        console.info("WORKFLOW_READING_COUNTS", { two, twenty });

        const triggerId = triggerIds[0]!;
        const postPage = (cursor?: string) => post({ operation: "readings", triggerIds: [triggerId], page: { cursor } });
        const firstReply = await postPage();
        expect(firstReply.statusCode, firstReply.body).toBe(200);
        const first = WorkflowRunReadingsResultV1Schema.parse(firstReply.json());
        const cursor = first.page?.nextCursor;
        expect(cursor).toEqual(expect.any(String));
        expect(first.readingsByTriggerId[triggerId]?.map(row => row.runId))
            .toEqual(Array.from({ length: 30 }, (_, index) => `${triggerId}-look-${31 - index}`));

        // A newly retained result must not move the page boundary. Looks 1 and 2 started at the same instant.
        await db.automationRunEvent.create({ data: result(legacy.id, reading(32)) });
        const secondReply = await postPage(cursor);
        expect(secondReply.statusCode, secondReply.body).toBe(200);
        const second = WorkflowRunReadingsResultV1Schema.parse(secondReply.json());
        expect(second).toEqual({ readingsByTriggerId: { [triggerId]: [
            { runId: `${triggerId}-look-1`, reading: reading(1) },
            { runId: `${triggerId}-look-0`, reading: reading(0) },
        ] }, page: {} });
        const wrongTrigger = await post({ operation: "readings", triggerIds: [triggerIds[1]], page: { cursor } });
        expect(wrongTrigger.statusCode).toBe(422);
        expect(wrongTrigger.json()).toEqual({ error: "invalid_input" });

        const absent = await post({ operation: "readings", triggerIds: ["trigger-missing", "trigger-foreign"] });
        expect(absent.statusCode, absent.body).toBe(200);
        expect(absent.json()).toEqual({ readingsByTriggerId: {} });
    }, { authentication: "real" });
});

it("projects plain readings and returns only bound private progress to the encrypted Run owner", async () => {
    const plainOwner = await db.account.create({ data: { encryptionMode: "plain" } });
    const ownerKeys = tweetnacl.box.keyPair();
    const encryptedOwner = await db.account.create({ data: {
        ...createSignedAccountContentBinding(ownerKeys.publicKey), encryptionMode: "e2ee",
    } });
    const plainCheck = await createCheckAutomation(plainOwner.id);
    const encryptedCheck = await createCheckAutomation(encryptedOwner.id);
    const runDataKey = tweetnacl.randomBytes(32);
    const triggerId = "trigger-machine-shared-query";
    const at = 1_800_000_000_000;
    const reading = { at, outcome: "crossed", value: 1234567.89, limits: [201] } as const;
    const checkReading = { ...reading, limits: [...reading.limits] };
    const persist = async (id: string, accountId: string, mode: "plain" | "e2ee", includeReading: boolean) => {
        const startedAt = new Date(at);
        await db.automationRun.create({ data: { id, accountId, linkedAccountId: accountId,
            automationId: mode === "plain" ? plainCheck.id : encryptedCheck.id,
            ...(mode === "e2ee" ? { causeKind: "manual", causeOccurredAt: startedAt, subjectKind: AUTOMATION_CHECK_NOW_SUBJECT_KIND, subjectKey: triggerId } as const
                : scheduledCause(id, triggerId, startedAt)), state: "succeeded", workflowCustodyState: "settled", startedAt, dueAt: startedAt, scheduledAt: startedAt } });
        const recordId = `${id}-root`;
        const binding = { v: 1, purpose: "invocation_progress", accountId, runId: id,
            recordId, sequence: "0", parentRecordId: null, memberOrdinal: "0", attempt: "0" } as const;
        const sealing = mode === "plain" ? { mode } as const : { mode, runDataKey, randomBytes: tweetnacl.randomBytes } as const;
        const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            ...sealing, binding,
            progress: { kind: "happier.workflow-progress.v1", blockKind: "root", attempt: "0",
                invocationPath: { blockId: "$root", scope: [] }, logicalInvocationRecordId: recordId,
                result: { privateNote: "private sibling payload" }, ...(includeReading ? { checkReading } : {}) },
        }));
        await db.workflowRunInvocation.create({ data: { id: recordId, runId: id, sequence: 0n, memberOrdinal: 0n,
            lifecycle: "completed", contentEnvelope } });
        return { binding, contentEnvelope };
    };
    const plainRun = "reading-plain";
    const encryptedRun = "reading-encrypted";
    await persist(plainRun, plainOwner.id, "plain", true);
    await persist("old-progress-without-reading", plainOwner.id, "plain", false);
    const { binding, contentEnvelope } = await persist(encryptedRun, encryptedOwner.id, "e2ee", true);
    await db.workflowRunDataKeyEnvelope.create({ data: {
        runId: encryptedRun, recipientAccountId: encryptedOwner.id,
        encryptedDataKey: sealEncryptedDataKeyEnvelopeV1({ purpose: "workflow-run", suite: "legacy", dataKey: runDataKey,
            recipientPublicKey: ownerKeys.publicKey, randomBytes: tweetnacl.randomBytes }),
        recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(ownerKeys.publicKey),
    } });

    await withAuthenticatedTestApp(app => registerWorkflowRunStorageRoutes(app), async app => {
        const read = async (accountId: string) => {
            const token = await auth.createToken(accountId, undefined, { kind: "account", authority: "present_user", signIn: "new" });
            const reply = await app.inject({ method: "POST", url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
                headers: { authorization: `Bearer ${token}` }, payload: { operation: "readings", triggerIds: [triggerId] } });
            expect(reply.statusCode, reply.body).toBe(200);
            return { body: reply.body, entries: WorkflowRunReadingsResultV1Schema.parse(reply.json()).readingsByTriggerId[triggerId] };
        };
        expect((await read(plainOwner.id)).entries).toEqual([{ runId: plainRun, reading }]);
        const encrypted = await read(encryptedOwner.id);
        expect(encrypted.body).not.toContain("1234567.89");
        expect(encrypted.body).not.toContain("private sibling payload");
        expect(encrypted.entries).toHaveLength(1);
        const entry = encrypted.entries?.[0];
        if (!entry || "reading" in entry) throw new Error("Missing sealed reading");
        expect(entry.keyCensus).toMatchObject({ runId: encryptedRun, ownerAccountId: encryptedOwner.id, encryptionMode: "e2ee" });
        expect(entry.keyCensus.callerDataEncryptionKey).toBeTruthy();
        expect(entry.rootProgress.contentEnvelope).toBe(contentEnvelope);
        const { index } = entry.rootProgress;
        const opened = openWorkflowProgressStoredEnvelopeV1({ mode: "e2ee", runDataKey,
            binding: { v: 1, purpose: "invocation_progress", accountId: entry.keyCensus.ownerAccountId, runId: entry.runId,
                recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
                memberOrdinal: index.memberOrdinal, attempt: index.attempt },
            envelope: parseWorkflowStoredContentEnvelopeV1(entry.rootProgress.contentEnvelope) });
        expect(opened).toMatchObject({ kind: "available", content: { checkReading } });
        expect(index.id).toBe(binding.recordId);

        const team = await db.team.create({ data: { name: "Check viewers" } });
        const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: plainOwner.id,
            header: new Uint8Array(decodeBase64(encodePlainArtifactStoredContent({ kind: "workflow-definition.v1" }))),
            body: new Uint8Array(decodeBase64(encodePlainArtifactStoredContent({}))),
            dataEncryptionKey: new Uint8Array(decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)) } });
        await db.artifactGrant.create({ data: { principalKind: "team", artifactId: artifact.id,
            teamId: team.id, accessLevel: "view", createdByAccountId: plainOwner.id } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: encryptedOwner.id, role: "member" } });
        await db.automationRun.update({ where: { id: plainRun }, data: { sourceArtifactId: artifact.id, visibleTeamId: team.id } });
        const sealedEntry = { runId: encryptedRun, rootProgress: entry.rootProgress };
        expect((await read(encryptedOwner.id)).entries).toMatchObject([{ runId: plainRun, reading }, sealedEntry]);
        await db.teamMembership.update({ where: { id: membership.id }, data: { status: "suspended" } });
        expect((await read(encryptedOwner.id)).entries).toMatchObject([sealedEntry]);

    }, { authentication: "real" });
});

it("returns a sealed scheduled reading only to the Home Run owner", async () => {
    const owner = await db.account.create({ data: { encryptionMode: "e2ee", ...createSignedAccountContentBinding() } });
    const teammate = await db.account.create({ data: { encryptionMode: "plain" } });
    const check = await createCheckAutomation(owner.id);
    const team = await db.team.create({ data: { name: "Check viewers" } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: teammate.id, role: "member" } });
    const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
        header: new Uint8Array([1]), body: new Uint8Array([1]), dataEncryptionKey: new Uint8Array([1]) } });
    await db.artifactGrant.create({ data: { principalKind: "team", artifactId: artifact.id,
        teamId: team.id, accessLevel: "view", createdByAccountId: owner.id } });
    const triggerId = crypto.randomUUID();
    const plannedAt = 1_800_000_000_000;
    const permissionId = crypto.randomUUID();
    const scheduled = { kind: "scheduled", permissionId, plannedAt, sealedAnswer: "c2NoZWR1bGVkLWFuc3dlcg" };
    const persist = async (sealedReading: typeof scheduled, at: number) => {
        const runId = crypto.randomUUID();
        const startedAt = new Date(at);
        const reading = { at, outcome: "good" };
        await db.automationRun.create({ data: {
            id: runId, accountId: owner.id, linkedAccountId: owner.id, automationId: check.id,
            sourceArtifactId: artifact.id, visibleTeamId: team.id, startedAt, finishedAt: startedAt,
            ...scheduledCause(deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: "schedule", scheduledFor: at } }), triggerId, startedAt),
            state: "succeeded", dueAt: startedAt, scheduledAt: startedAt, cloudJobKind: "data_view_run",
        } });
        await db.automationRunEvent.create({ data: { runId, type: "hosted_data_view_alert_reading",
            payload: { reading: { ...reading, value: 12345, limits: [99] }, sealedReading } } });
        return { runId, automationId: check.id, reading, sealedReading };
    };
    const scheduledEntry = await persist(scheduled, plannedAt);

    await withAuthenticatedTestApp(app => registerWorkflowRunStorageRoutes(app), async app => {
        const authenticate = (accountId: string) => auth.createToken(accountId, undefined, { kind: "account", authority: "present_user", signIn: "new" });
        const post = (token: string, payload: object) => app.inject({ method: "POST", url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
            headers: { authorization: `Bearer ${token}` }, payload });
        const token = await authenticate(owner.id);
        const request = { operation: "readings", triggerIds: [triggerId] };
        const expected = { readingsByTriggerId: { [triggerId]: [scheduledEntry] } };
        const listed = await post(token, { operation: "list", request: { triggerId, projection: "activity" }, pageByteLimit: 65536 });
        expect(listed.statusCode, listed.body).toBe(200);
        expect(listed.json()).toMatchObject({ runs: [{ id: scheduledEntry.runId, origin: { kind: "automation",
            automationId: check.id, cause: { kind: "trigger", triggerKind: "schedule", triggerId } } }] });
        expect(listed.body).not.toContain(scheduled.sealedAnswer);
        const batch = await post(token, request);
        expect(batch.statusCode, batch.body).toBe(200);
        expect(WorkflowRunReadingsResultV1Schema.parse(batch.json())).toEqual(expected);
        const page = await post(token, { ...request, page: {} });
        expect(page.statusCode, page.body).toBe(200);
        expect(WorkflowRunReadingsResultV1Schema.parse(page.json())).toEqual({ ...expected, page: {} });
        const teammateReply = await post(await authenticate(teammate.id), request);
        expect(teammateReply.statusCode, teammateReply.body).toBe(200);
        expect(teammateReply.json()).toEqual({ readingsByTriggerId: {} });
    }, { authentication: "real" });
});
