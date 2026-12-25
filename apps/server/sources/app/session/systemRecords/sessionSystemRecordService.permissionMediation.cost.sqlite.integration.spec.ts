import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { db } from "@/storage/db";
import * as inTxModule from "@/storage/inTx";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import {
    initializeSessionSystemRecordsProtocolV1Activation,
    resetSessionSystemRecordsProtocolV1ActivationForTests,
} from "./sessionSystemRecordProtocolContract";
import {
    listPermissionMediationRecords,
    prunePermissionMediationRecord,
    readPermissionMediationRecord,
    writePermissionMediationRecord,
} from "./sessionSystemRecordService";

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe("Permission mediation records SQL & transaction cost contract", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-perm-mediation-cost-",
            sqliteConnectionLimit: 1,
            initAuth: false,
            env: {
                HAPPIER_DB_TX_MAX_RETRIES: "0",
                HAPPIER_DB_TX_MAX_WAIT_MS: "1000",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
                AUTH_REQUIRED_LOGIN_PROVIDERS: "",
            },
        });
        await expect(initializeSessionSystemRecordsProtocolV1Activation(db)).resolves.toBe(true);
    }, 120_000);

    afterAll(async () => {
        vi.unstubAllEnvs();
        resetSessionSystemRecordsProtocolV1ActivationForTests();
        await harness?.close();
    });

    it("uses 1 transaction and avoids redundant session/record re-reads across write, update, read, list, and prune", async () => {
        const owner = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "plain" } });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: "perm-cost-session", encryptionMode: "plain", metadata: "{}" },
        });
        const authentication = createPresentUserSessionAccessAuthentication();
        const identity = { sessionId: session.id, turnId: "turn-1", requestId: "req-1" };

        const measure = async <T,>(fn: () => Promise<T>) => {
            const txSpy = vi.spyOn(inTxModule, "inTx");
            try {
                const captured = await captureSqlTelemetry(fn);
                return {
                    result: captured.result,
                    summary: captured.summary!,
                    inTxCalls: txSpy.mock.calls.length,
                };
            } finally {
                txSpy.mockRestore();
            }
        };

        // 1. Create: 1 inTx (was 2: ensurePermissionMediationRecordAccess inTx + write inTx)
        const created = await measure(() => writePermissionMediationRecord({
            actorUserId: owner.id,
            sessionId: session.id,
            authentication,
            identity,
            request: {
                kind: "remote_settlement.v1",
                content: { t: "plain", v: { step: "created" } },
                expectedRevision: null,
            },
        }));
        expect(created.result.ok).toBe(true);
        if (!created.result.ok) throw new Error("expected create ok");
        const createdRevision = created.result.record.revision;
        expect(created.inTxCalls).toBe(1);

        // 2. Update: 1 inTx (was 2) AND 1 SessionSystemRecord SELECT (was 2: pre-update + post-update re-read!)
        const updated = await measure(() => writePermissionMediationRecord({
            actorUserId: owner.id,
            sessionId: session.id,
            authentication,
            identity,
            request: {
                kind: "remote_settlement.v1",
                content: { t: "plain", v: { step: "updated" } },
                expectedRevision: createdRevision,
            },
        }));
        expect(updated.result.ok).toBe(true);
        if (!updated.result.ok) throw new Error("expected update ok");
        const updatedRevision = updated.result.record.revision;
        expect(updated.result.record.content).toEqual({ t: "plain", v: { step: "updated" } });
        expect(updated.result.record.revision).not.toBe(created.result.record.revision);
        expect(updated.inTxCalls).toBe(1);
        expect(countTableVerb(updated.summary, "SELECT", "SessionSystemRecord")).toBe(1);

        // 3. Read: only 1 Session SELECT (no redundant session.findUnique after access check!)
        const readRes = await measure(() => readPermissionMediationRecord({
            actorUserId: owner.id,
            sessionId: session.id,
            authentication,
            identity,
        }));
        expect(readRes.result.ok).toBe(true);
        if (readRes.result.ok) {
            expect(readRes.result.record?.revision).toBe(updated.result.record.revision);
            expect(readRes.result.record?.content).toEqual({ t: "plain", v: { step: "updated" } });
        }
        expect(countTableVerb(readRes.summary, "SELECT", "Session")).toBe(1);

        // 4. List: only 1 Session SELECT (no redundant session.findUnique!)
        const listRes = await measure(() => listPermissionMediationRecords({
            actorUserId: owner.id,
            sessionId: session.id,
            authentication,
            query: { limit: 10 },
        }));
        expect(listRes.result.ok).toBe(true);
        if (listRes.result.ok) expect(listRes.result.page.records).toHaveLength(1);
        expect(countTableVerb(listRes.summary, "SELECT", "Session")).toBe(1);

        // 5. Prune: 1 inTx (was 2) AND 1 Session SELECT (was 2!)
        const pruned = await measure(() => prunePermissionMediationRecord({
            actorUserId: owner.id,
            sessionId: session.id,
            authentication,
            identity,
            request: { expectedRevision: updatedRevision },
        }));
        expect(pruned.result.ok).toBe(true);
        expect(pruned.inTxCalls).toBe(1);
        expect(countTableVerb(pruned.summary, "SELECT", "Session")).toBe(1);
    });
});
