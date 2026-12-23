import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/storage/artifactStoredContent";
import * as privacyKit from "privacy-kit";

import { resolveArtifactAccessInTx } from "@/app/artifacts/artifactAccessService";
import { auth } from "@/app/auth/auth";
import { resolveEffectiveMachineAccessForMachinesInTx } from "@/app/machines/machineAccess";
import { deleteAccountForErasure, finishPendingAccountErasures } from "@/app/plugins/data/accountDataErase";
import { startAccountErasureTestProcess } from "@/app/plugins/data/accountErasureProcess.testkit";
import { resolveStructuralSessionAccess } from "@/app/session/access/sessionAccess";
import { readDatabaseTransactionTimeoutsFromEnv } from "@/config/databaseTransactions";
import { initEncrypt } from "@/modules/encrypt";
import { db, initDbPostgres } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";

const bystanderChanges = 300_000;
const artifactKey = privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER);
let bystanderId: string;
/** Enough Artifacts that deleting them in one transaction needs about twice the real limit. */
let artifactCount: number;

beforeAll(async () => {
    const url = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
    if (!url || process.env.DATABASE_URL !== url) throw new Error("Run with a disposable PostgreSQL DB-contract database");
    vi.stubEnv("HANDY_MASTER_SECRET", "disposable-account-erasure-steps");
    vi.stubEnv("AUTH_REQUIRED_LOGIN_PROVIDERS", "");
    initDbPostgres();
    await db.$connect();
    await initEncrypt();
    await auth.init();

    // Rows that are slow to delete, so that few of them exceed one transaction: without
    // its index, deleting one Artifact reads the retained change history of the whole Home.
    await db.$executeRaw`DROP INDEX "AccountChange_artifactId_idx"`;
    bystanderId = (await db.account.create({ data: { encryptionMode: "plain" } })).id;
    await db.$executeRaw`
        INSERT INTO "AccountChange" ("accountId", "kind", "entityId", "cursor", "changedAt")
        SELECT ${bystanderId}, 'account', 'retained-' || n, n, now() FROM generate_series(1, ${bystanderChanges}::int) AS n
    `;
    const scans = await db.$transaction(async tx => {
        await tx.$executeRaw`SET LOCAL max_parallel_workers_per_gather = 0`;
        const elapsed: number[] = [];
        for (let i = 0; i < 5; i++) {
            const started = performance.now();
            await tx.accountChange.count({ where: { artifactId: "absent" } });
            elapsed.push(performance.now() - started);
        }
        return elapsed;
    });
    artifactCount = Math.ceil(2 * readDatabaseTransactionTimeoutsFromEnv(process.env, "postgres").timeoutMs / Math.min(...scans));
    console.info("ACCOUNT_ERASURE_SCALE", JSON.stringify({ bystanderChanges, scanMs: Math.min(...scans), artifactCount }));
}, 120_000);

afterAll(async () => {
    await db.$disconnect();
    vi.unstubAllEnvs();
});

async function createLargeAccount() {
    const account = await db.account.create({ data: { encryptionMode: "plain" } });
    const reader = await db.account.create({ data: { encryptionMode: "plain" } });
    const artifactIds = Array.from({ length: artifactCount }, () => randomUUID());
    await db.artifact.createMany({ data: artifactIds.map(id => ({
        id, accountId: account.id, header: new Uint8Array([1]), body: new Uint8Array([1]), dataEncryptionKey: artifactKey,
    })) });
    const machineIds = Array.from({ length: 20 }, () => randomUUID());
    await db.machine.createMany({ data: machineIds.map(id => ({ id, accountId: account.id, metadata: "{}" })) });
    const sessionIds = Array.from({ length: 120 }, () => randomUUID());
    await db.session.createMany({ data: sessionIds.map(id => ({
        id, accountId: account.id, tag: id, metadata: "{}", encryptionMode: "plain",
    })) });
    await db.sessionMessage.createMany({ data: sessionIds.flatMap(sessionId => [1, 2].map(seq => ({
        sessionId, seq, content: { t: "plain", v: {} },
    }))) });
    await db.usageEvent.createMany({ data: Array.from({ length: 250 }, () => ({
        accountId: account.id, observedAt: new Date(), agentId: "codex", source: "native", scope: "turn_delta", totalTokens: 1,
    })) });
    const shared = { sessionId: sessionIds.at(-1)!, artifactId: artifactIds.at(-1)!, machineId: machineIds.at(-1)! };
    const grant = { principalKind: "account", accountId: reader.id, accessLevel: "view" as const, createdByAccountId: account.id };
    await db.sessionGrant.create({ data: { ...grant, sessionId: shared.sessionId } });
    await db.artifactGrant.create({ data: { ...grant, artifactId: shared.artifactId } });
    await db.machineGrant.create({ data: { ...grant, machineId: shared.machineId } });
    return { accountId: account.id, readerId: reader.id, sessionIds, shared };
}

/** What the other person can still open, through the access owners the routes use. */
async function readableByOthers({ readerId, shared }: Awaited<ReturnType<typeof createLargeAccount>>) {
    return await inReadSnapshot(async tx => ({
        session: await resolveStructuralSessionAccess(tx, { accountId: readerId, sessionId: shared.sessionId }) !== null,
        artifact: await resolveArtifactAccessInTx(tx, { actorAccountId: readerId, artifactId: shared.artifactId }) !== null,
        machine: ((await resolveEffectiveMachineAccessForMachinesInTx(tx, {
            machineIds: [shared.machineId], accountIds: [readerId],
        })).get(shared.machineId)?.get(readerId) ?? null) !== null,
    }));
}

async function expectErased({ accountId, readerId, sessionIds, shared }: Awaited<ReturnType<typeof createLargeAccount>>) {
    expect(await db.account.findUnique({ where: { id: accountId }, select: { id: true } })).toBeNull();
    expect({
        artifacts: await db.artifact.count({ where: { accountId } }),
        machines: await db.machine.count({ where: { accountId } }),
        sessions: await db.session.count({ where: { accountId } }),
        messages: await db.sessionMessage.count({ where: { sessionId: { in: sessionIds } } }),
        usage: await db.usageEvent.count({ where: { accountId } }),
        requests: await db.simpleCache.count({ where: { key: { endsWith: accountId } } }),
    }).toEqual({ artifacts: 0, machines: 0, sessions: 0, messages: 0, usage: 0, requests: 0 });
    // The other person keeps their Account and hears that the shared Session is gone.
    expect(await db.accountChange.findFirst({ where: { accountId: readerId, kind: "session", entityId: shared.sessionId },
        select: { hint: true } })).toEqual({ hint: { v: 1, lifecycle: "deleted" } });
    expect(await db.accountChange.count({ where: { accountId: bystanderId } })).toBe(bystanderChanges);
}

it("finishes erasing an Account that one transaction can't delete", async () => {
    const account = await createLargeAccount();
    expect(await readableByOthers(account)).toEqual({ session: true, artifact: true, machine: true });

    // The request answers in bounded time; the retention sweep finishes the rest.
    const answered = await deleteAccountForErasure({ accountId: account.accountId });
    expect(answered).toEqual({ status: "disabled_pending_completion" });
    await finishPendingAccountErasures();

    await expectErased(account);
}, 600_000);

it("keeps the deleted part and the ended access when the Server dies halfway, then continues there", async () => {
    const account = await createLargeAccount();
    const { accountId } = account;
    const token = await auth.createToken(accountId, undefined, { signIn: "new", kind: "account", authority: "present_user" });
    // The new sign-in can still add its own notice Artifact, so only a smaller count is progress.
    const before = await db.artifact.count({ where: { accountId } });
    const child = startAccountErasureTestProcess(`
        await deleteAccountForErasure({ accountId: process.argv[1] });
        process.send('answered');
    `, [accountId]);
    let answered = false;
    const answer = child.message.then(() => { answered = true; }, () => { answered = true; });
    let remaining = before;
    try {
        while (!answered && remaining >= before) {
            await delay(100);
            remaining = await db.artifact.count({ where: { accountId } });
        }
    } finally {
        await child.terminate();
        await answer;
    }

    remaining = await db.artifact.count({ where: { accountId } });
    expect(remaining).toBeGreaterThan(0);
    expect(remaining).toBeLessThan(before);
    expect(await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { status: true } })).toEqual({ status: "disabled" });
    expect(await auth.verifyToken(token)).toBeNull();
    // The shared Artifact can still be among the remaining rows. Nobody else can open it.
    expect(await readableByOthers(account)).toEqual({ session: false, artifact: false, machine: false });

    await finishPendingAccountErasures();
    await expectErased(account);
}, 600_000);
