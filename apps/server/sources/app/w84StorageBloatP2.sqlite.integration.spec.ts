import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { compareAndSetSimpleCacheInTx, readFromSimpleCache, writeToSimpleCache } from "@/storage/cache/simpleCache";
import { requestReleasedConnectedServiceQuotaRefresh } from "@/app/api/routes/connect/qualifiedConnectedAccounts/legacyQuotaSnapshotCompatibility";
import { armPendingActivationAuthorizationInTx } from "@/app/session/pending/pendingActivationAuthorization";
import { prepareAccountEncryptionTransitionCoordinatorInTx } from "@/app/encryption/accountEncryptionTransitionCoordinator";

function extractReturningCols(sql: string): string[] {
    const match = sql.match(/\bRETURNING\b([\s\S]*)$/i);
    if (!match) return [];
    return match[1]!.split(",").map((s) => s.trim()).filter(Boolean);
}

describe("W84-STORAGE-BLOAT-100K-P2: Server SQLite write-amplification & RETURNING efficiency", () => {
    let harness: LightSqliteHarness;
    const observedStatements: string[] = [];

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w84-storage-",
            initAuth: true,
            initEncrypt: true,
            initFiles: true,
            onSqliteStatementAttempt: (sql) => {
                observedStatements.push(sql);
            },
        });
    }, 180_000);

    afterEach(async () => {
        observedStatements.length = 0;
        harness.resetEnv();
        vi.restoreAllMocks();
        await harness.resetDbTables([
            () => db.accountEncryptionTransition.deleteMany(),
            () => db.serviceAccountQuotaSnapshot.deleteMany(),
            () => db.sessionPendingMessage.deleteMany(),
            () => db.session.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.simpleCache.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness.close();
    });

    it("1. simpleCache skips no-op rewrites and selects minimal columns on read/write/CAS", async () => {
        const key = "w84.cursor.test";
        const payload = JSON.stringify({ v: 1, sessionId: null, sidechainId: null });

        observedStatements.length = 0;
        await writeToSimpleCache(key, payload);
        const firstWriteSqls = observedStatements.filter((s) => /INSERT INTO .*SimpleCache|UPDATE .*SimpleCache/i.test(s));
        const firstWriteReturningCols = firstWriteSqls.length ? extractReturningCols(firstWriteSqls[0]!).length : -1;

        // 10 repeated identical writes should issue 0 INSERT/UPDATE writes
        observedStatements.length = 0;
        for (let i = 0; i < 10; i += 1) {
            await writeToSimpleCache(key, payload);
        }
        const repeatWrites = observedStatements.filter((s) => /^\s*(INSERT|UPDATE)\b/i.test(s) && /SimpleCache/i.test(s)).length;

        // readFromSimpleCache should select only value (not createdAt/updatedAt/key)
        observedStatements.length = 0;
        const readVal = await readFromSimpleCache(key);
        expect(readVal).toBe(payload);
        const readSelect = observedStatements.find((s) => /SELECT .*FROM .*SimpleCache/i.test(s)) ?? "";
        const readSelectsUpdatedAt = /updatedAt/i.test(readSelect);

        // compareAndSetSimpleCacheInTx initial insert should return only key (1 col)
        observedStatements.length = 0;
        const casOk = await inTx((tx) => compareAndSetSimpleCacheInTx(tx, "w84.cas.key", null, "v1"));
        expect(casOk).toBe(true);
        const casInsert = observedStatements.find((s) => /INSERT INTO .*SimpleCache/i.test(s)) ?? "";
        const casReturningCols = extractReturningCols(casInsert).length;

        console.info("W84_SRV_SIMPLE_CACHE", JSON.stringify({
            firstWriteReturningCols,
            repeatWrites,
            readSelectsUpdatedAt,
            casReturningCols,
        }));
        expect(firstWriteReturningCols).toBe(1);
        expect(repeatWrites).toBe(0);
        expect(readSelectsUpdatedAt).toBe(false);
        expect(casReturningCols).toBe(1);
    });

    it("2. requestReleasedConnectedServiceQuotaRefresh returns 1 col instead of full 11-col row with encrypted snapshot Bytes", async () => {
        const account = await db.account.create({ data: { publicKey: "pk_w84_quota_1" } });
        await db.serviceAccountQuotaSnapshot.create({
            data: {
                accountId: account.id,
                vendor: "openai",
                profileId: "default",
                snapshot: Buffer.from("x".repeat(4096)),
                status: "fresh",
                fetchedAt: new Date(),
                staleAfterMs: 60_000,
                metadata: { v: 1 },
            },
        });

        observedStatements.length = 0;
        const res = await requestReleasedConnectedServiceQuotaRefresh({
            accountId: account.id,
            serviceId: "openai",
            profileId: "default",
        });
        expect(res).toBe("updated");

        const updateSql = observedStatements.find((s) => /UPDATE .*ServiceAccountQuotaSnapshot/i.test(s)) ?? "";
        const returningCols = extractReturningCols(updateSql);
        console.info("W84_SRV_QUOTA_UPDATE_RETURNING", JSON.stringify({ count: returningCols.length, returnsSnapshotBlob: returningCols.some((c) => /snapshot/i.test(c)) }));
        expect(returningCols.length).toBe(1);
        expect(returningCols.some((c) => /snapshot/i.test(c))).toBe(false);
    });

    it("3. armPendingActivationAuthorizationInTx returns 1 col on Session UPDATE instead of all 78 Session columns", async () => {
        const account = await db.account.create({ data: { publicKey: "pk_w84_pending_act_1" } });
        const session = await db.session.create({
            data: {
                id: "w84-sess-act-1",
                tag: "w84-sess-act-1",
                accountId: account.id,
                metadata: JSON.stringify({ path: "/tmp/work" }),
                metadataVersion: 1,
                active: false,
            },
        });
        await db.sessionPendingMessage.create({
            data: {
                sessionId: session.id,
                localId: "req-w84-1",
                authorAccountId: account.id,
                messageRole: "user",
                status: "queued",
                position: 1,
                content: { t: "plain", v: { role: "user", content: { type: "text", text: "hi" } } },
                requestedAction: { v: 1, kind: "send_now" },
                inputAdmissionReceipt: { v: 1, issuer: "authenticatedAccount", actorAccountId: account.id, sessionRelationship: "owner" },
            },
        });

        observedStatements.length = 0;
        const armed = await inTx((tx) => armPendingActivationAuthorizationInTx({
            tx,
            sessionId: session.id,
            requestId: "req-w84-1",
            currentAccess: { accountId: account.id, sessionId: session.id, level: "owner" },
            resumeWhenAvailable: true,
        }));
        expect(armed).toBeDefined();

        const sessionUpdate = observedStatements.find((s) => /UPDATE .*Session\b/i.test(s)) ?? "";
        const returningCols = extractReturningCols(sessionUpdate);
        console.info("W84_SRV_SESSION_ACT_RETURNING", JSON.stringify({ count: returningCols.length, returnsMetadataBytes: returningCols.some((c) => /metadataBytes/i.test(c)) }));
        expect(returningCols.length).toBe(1);
        expect(returningCols.some((c) => /metadataBytes/i.test(c))).toBe(false);
    });

    it("4. prepareAccountEncryptionTransitionCoordinatorInTx returns 1 col on AccountEncryptionTransition INSERT instead of all 38 cols", async () => {
        const account = await db.account.create({
            data: {
                publicKey: "pk_w84_enc_1",
                encryptionMode: "plain",
            },
        });

        observedStatements.length = 0;
        const prepared = await inTx((tx) => prepareAccountEncryptionTransitionCoordinatorInTx({
            tx,
            accountId: account.id,
            request: {
                toMode: "e2ee",
                expectedAccountVersion: 0,
                expectedSigningKeyFingerprint: null,
                expectedContentKeyFingerprint: null,
            },
        }));
        expect(prepared.status).toBe("prepared");

        const insertSql = observedStatements.find((s) => /INSERT INTO .*AccountEncryptionTransition/i.test(s)) ?? "";
        const returningCols = extractReturningCols(insertSql);
        console.info("W84_SRV_ENC_TRANSITION_RETURNING", JSON.stringify({ count: returningCols.length }));
        expect(returningCols.length).toBe(1);
    });
});
