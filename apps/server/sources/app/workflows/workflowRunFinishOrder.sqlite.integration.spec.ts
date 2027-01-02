import type { Prisma } from "@prisma/client";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from "@happier-dev/protocol";
import * as privacyKit from "privacy-kit";
import { afterAll, beforeAll, expect, it } from "vitest";

import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerWorkflowRunStorageRoutes } from "@/app/api/routes/automations/registerWorkflowRunStorageRoutes";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests, selectsField } from "@/testkit/observeSqliteRequests";
import { listWorkflowRuns } from "./workflowRunService";

let harness: LightSqliteHarness;
beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: "workflow-finish-order-" }); }, 180_000);
afterAll(async () => { await harness?.close(); });

const finishOrder = { order: "finished_at" } as const;

async function seedRuns() {
    const owner = await db.account.create({ data: { encryptionMode: "plain" } });
    const member = await db.account.create({ data: { encryptionMode: "plain" } });
    const outsider = await db.account.create({ data: { encryptionMode: "plain" } });
    const team = await db.team.create({ data: { name: "Run audience" } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: "member" } });
    const artifact = await db.artifact.create({ data: {
        id: crypto.randomUUID(), accountId: owner.id,
        header: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: "workflow-definition.v1" }))),
        body: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({}))),
        dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)),
    } });
    await db.artifactGrant.create({ data: { principalKind: "team", artifactId: artifact.id, teamId: team.id,
        accessLevel: "view", createdByAccountId: owner.id } });
    const olderId = crypto.randomUUID();
    const [tieLow, tieHigh] = [crypto.randomUUID(), crypto.randomUUID()].sort() as [string, string];
    const [nullLow, nullHigh] = [crypto.randomUUID(), crypto.randomUUID()].sort() as [string, string];
    const goingId = crypto.randomUUID();
    const at = (second: number) => new Date(Date.UTC(2026, 11, 1, 0, 0, second));
    const make = (id: string, created: number, finishedAt: Date | null, shared: boolean, running = false): Prisma.AutomationRunCreateManyInput => ({
        id, originKind: "direct", causeKind: null, state: running ? "running" : "failed", accountId: owner.id, linkedAccountId: owner.id,
        sourceArtifactId: artifact.id, visibleTeamId: shared ? team.id : null,
        createdAt: at(created), scheduledAt: at(created), dueAt: at(created), finishedAt,
        workflowCustodyState: running ? "pending" : "settled",
        workflowAcceptedSnapshotEnvelope: "unopened fixture",
    });
    await db.automationRun.createMany({ data: [
        make(olderId, 1, at(7), true),
        make(tieLow, 2, at(6), true),
        make(tieHigh, 3, at(6), true),
        make(nullLow, 4, null, false),
        make(nullHigh, 5, null, true),
        make(goingId, 0, null, true, true),
    ] });
    return { owner, member, outsider, olderId, tieLow, tieHigh, nullLow, nullHigh, goingId, at,
        selection: { projection: "membership", sourceArtifactIds: [artifact.id], states: ["failed"] } as const };
}

it("pages equal finish milliseconds and legacy null finish times exactly once in the same Run audience", async () => {
    const { owner, member, outsider, olderId, tieLow, tieHigh, nullLow, nullHigh, selection } = await seedRuns();
    const app = createAuthenticatedTestApp();
    registerWorkflowRunStorageRoutes(app);
    await app.ready();
    const read = (accountId: string, request: object) => app.inject({ method: "POST",
        url: "/v3/automations/runs/workflow-storage", headers: { "x-test-user-id": accountId },
        payload: { operation: "list", request, pageByteLimit: 1_000_000 } });
    const scan = async (accountId: string, request: object) => {
        let cursor: string | undefined;
        const seen: string[] = [];
        const cursors = new Set<string>();
        do {
            const response = await read(accountId, { ...request, ...(cursor === undefined ? {} : { cursor }) });
            expect(response.statusCode, response.body).toBe(200);
            const page: Awaited<ReturnType<typeof listWorkflowRuns>> = response.json();
            for (const run of page.runs) seen.push(run.id);
            cursor = page.nextCursor;
            if (cursor !== undefined) {
                expect(cursors.has(cursor)).toBe(false);
                cursors.add(cursor);
            }
        } while (cursor !== undefined);
        return seen;
    };
    const fields = new Set<string>();
    const stop = observeSqliteRequests({ before: request => {
        for (const name of ["workflowAcceptedSnapshotEnvelope", "workflowCheckpointEnvelope", "executionInputEnvelope"]) {
            if (selectsField(request, name)) fields.add(name);
        }
    } });
    try {
        for (const [account, expected] of [
            [owner, [olderId, tieHigh, tieLow, nullHigh, nullLow]],
            [member, [olderId, tieHigh, tieLow, nullHigh]],
            [outsider, []],
        ] as const) {
            const created = await scan(account.id, { ...selection, limit: 1 });
            const finished = await scan(account.id, { ...selection, ...finishOrder, limit: 1 });
            expect(finished).toEqual(expected);
            expect([...created].sort()).toEqual([...finished].sort());
        }
        expect([...fields]).toEqual([]);
        const firstCreated = await read(owner.id, { ...selection, limit: 1 });
        const firstFinished = await read(owner.id, { ...selection, ...finishOrder, limit: 1 });
        const wrongFinishCursor = await read(owner.id, { ...selection, ...finishOrder, cursor: firstCreated.json().nextCursor });
        const wrongCreationCursor = await read(owner.id, { ...selection, cursor: firstFinished.json().nextCursor });
        expect(wrongFinishCursor.json()).toMatchObject({ error: "invalid_input" });
        expect(wrongCreationCursor.json()).toMatchObject({ error: "invalid_input" });
        for (const states of [undefined, ["running"], ["failed", "running"]]) {
            const refused = await read(owner.id, { ...selection, ...finishOrder, states });
            expect(refused.statusCode).toBe(400);
            expect(refused.json()).toMatchObject({ error: "invalid-params" });
        }
    } finally {
        stop();
        await app.close();
    }
});

it("keeps the cursor behind a Run that finishes during pagination and includes it on refresh", async () => {
    const { owner, olderId, tieHigh, tieLow, goingId, at, selection } = await seedRuns();
    const request = { ...selection, ...finishOrder, accountId: owner.id, limit: 1, pageByteLimit: 1_000_000 };
    const first = await listWorkflowRuns(request);
    expect(first.runs.map(run => run.id)).toEqual([olderId]);
    expect(first.nextCursor).toBeTypeOf("string");

    await db.automationRun.update({ where: { id: goingId }, data: {
        state: "failed", workflowCustodyState: "settled", finishedAt: at(8),
    } });
    const second = await listWorkflowRuns({ ...request, cursor: first.nextCursor });
    expect(second.runs.map(run => run.id)).toEqual([tieHigh]);
    const third = await listWorkflowRuns({ ...request, cursor: second.nextCursor });
    expect(third.runs.map(run => run.id)).toEqual([tieLow]);
    const refreshed = await listWorkflowRuns(request);
    expect(refreshed.runs.map(run => run.id)).toEqual([goingId]);
});
