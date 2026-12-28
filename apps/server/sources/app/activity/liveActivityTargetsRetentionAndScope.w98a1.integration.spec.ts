import Fastify from "fastify";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { applyPostgresMigrations } from "../../../scripts/prismaMigrations";
import { auth } from "@/app/auth/auth";
import { recordLiveActivityTargetFailure } from "@/app/activity/liveActivities/recordLiveActivityTargetDelivery";
import { liveActivityTargetsRoutes } from "@/app/api/routes/activity/liveActivityTargetsRoutes";
import { createAppCloseTracker } from "@/app/api/testkit/appLifecycle";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { readRetentionPolicyFromEnv } from "@/app/retention/config/readRetentionPolicyFromEnv";
import { runRetentionDryRun } from "@/app/retention/runtime/runRetentionDryRun";
import { runRetentionSweep } from "@/app/retention/runtime/runRetentionSweep";
import { deleteOwnedSession } from "@/app/session/delete/deleteOwnedSession";
import { removeSessionCloudCopyInTx } from "@/app/session/delete/removeSessionCloudCopyInTx";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

const { trackApp, closeTrackedApps } = createAppCloseTracker();

function createP8PrivateKey(): string {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    return privateKey.export({ format: "pem", type: "pkcs8" }).toString();
}

async function createLiveActivityApp() {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>();
    enableAuthentication(typed);
    liveActivityTargetsRoutes(typed);
    return trackApp(typed);
}

type PlanNode = {
    "Node Type": string;
    "Index Name"?: string;
    "Relation Name"?: string;
    Plans?: PlanNode[];
};

function collectPlanNodes(root: PlanNode): PlanNode[] {
    const out: PlanNode[] = [];
    const visit = (node: PlanNode) => {
        out.push(node);
        node.Plans?.forEach(visit);
    };
    visit(root);
    return out;
}

describe("W98A-1: AccountLiveActivityTarget session-delete cleanup, scoped GET, intrinsic expiry, and SQLite index plans", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w98a1-sqlite-",
            initAuth: true,
            initEncrypt: true,
        });
    }, 180_000);

    afterEach(async () => {
        await closeTrackedApps();
        harness.resetEnv();
        vi.restoreAllMocks();
        await harness.resetDbTables([
            () => db.accountLiveActivityTarget.deleteMany(),
            () => db.session.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness.close();
    });

    it("deletes owner AccountLiveActivityTarget rows on session delete while preserving other sessions, other accounts, and machine_only sessions", async () => {
        const owner = await db.account.create({ data: { publicKey: "pk_w98a1_owner", encryptionMode: "plain" } });
        const other = await db.account.create({ data: { publicKey: "pk_w98a1_other", encryptionMode: "plain" } });

        const sessDelete = await db.session.create({
            data: { id: "w98a1-sess-delete", tag: "w98a1-sess-delete", accountId: owner.id, metadata: "{}", metadataVersion: 1, active: false },
        });
        const sessKeep = await db.session.create({
            data: { id: "w98a1-sess-keep", tag: "w98a1-sess-keep", accountId: owner.id, metadata: "{}", metadataVersion: 1, active: false },
        });
        const sessMachineOnly = await db.session.create({
            data: { id: "w98a1-sess-machine-only", tag: "w98a1-sess-machine-only", accountId: owner.id, metadata: "{}", metadataVersion: 1, active: false },
        });
        const otherSession = await db.session.create({
            data: { id: "w98a1-sess-other", tag: "w98a1-sess-other", accountId: other.id, metadata: "{}", metadataVersion: 1, active: false },
        });

        await db.accountLiveActivityTarget.createMany({
            data: [
                {
                    id: "lat-del-active",
                    accountId: owner.id,
                    deviceId: "dev-1",
                    serverId: "srv-1",
                    sessionId: sessDelete.id,
                    activityInstanceKey: `srv-1:HappierFocusLiveActivity:${sessDelete.id}:active`,
                    activityId: "act-del-active",
                    activityName: "HappierFocusLiveActivity",
                    targetIdentityHash: "hash-del-active",
                    transportMode: "direct_apns",
                    tokenKind: "activitykit_update_token",
                    rawTokenEncrypted: new Uint8Array([1, 2, 3]),
                    endedAt: null,
                },
                {
                    id: "lat-del-ended",
                    accountId: owner.id,
                    deviceId: "dev-1",
                    serverId: "srv-1",
                    sessionId: sessDelete.id,
                    activityInstanceKey: `srv-1:HappierFocusLiveActivity:${sessDelete.id}:ended`,
                    activityId: "act-del-ended",
                    activityName: "HappierFocusLiveActivity",
                    targetIdentityHash: "hash-del-ended",
                    transportMode: "direct_apns",
                    tokenKind: "activitykit_update_token",
                    rawTokenEncrypted: new Uint8Array([4, 5, 6]),
                    endedAt: new Date("2026-12-13T10:00:00.000Z"),
                },
                {
                    id: "lat-keep-active",
                    accountId: owner.id,
                    deviceId: "dev-1",
                    serverId: "srv-1",
                    sessionId: sessKeep.id,
                    activityInstanceKey: `srv-1:HappierFocusLiveActivity:${sessKeep.id}`,
                    activityId: "act-keep",
                    activityName: "HappierFocusLiveActivity",
                    targetIdentityHash: "hash-keep",
                    transportMode: "direct_apns",
                    tokenKind: "activitykit_update_token",
                    rawTokenEncrypted: new Uint8Array([7, 8, 9]),
                    endedAt: null,
                },
                {
                    id: "lat-machine-only-active",
                    accountId: owner.id,
                    deviceId: "dev-1",
                    serverId: "srv-1",
                    sessionId: sessMachineOnly.id,
                    activityInstanceKey: `srv-1:HappierFocusLiveActivity:${sessMachineOnly.id}`,
                    activityId: "act-machine-only",
                    activityName: "HappierFocusLiveActivity",
                    targetIdentityHash: "hash-machine-only",
                    transportMode: "direct_apns",
                    tokenKind: "activitykit_update_token",
                    rawTokenEncrypted: new Uint8Array([10, 11, 12]),
                    endedAt: null,
                },
                {
                    id: "lat-other-account",
                    accountId: other.id,
                    deviceId: "dev-2",
                    serverId: "srv-1",
                    sessionId: otherSession.id,
                    activityInstanceKey: `srv-1:HappierFocusLiveActivity:${otherSession.id}`,
                    activityId: "act-other",
                    activityName: "HappierFocusLiveActivity",
                    targetIdentityHash: "hash-other",
                    transportMode: "direct_apns",
                    tokenKind: "activitykit_update_token",
                    rawTokenEncrypted: new Uint8Array([13, 14, 15]),
                    endedAt: null,
                },
            ],
        });

        const delResult = await deleteOwnedSession({
            sessionId: sessDelete.id,
            ownerAccountId: owner.id,
            reason: "user_request",
        });
        expect(delResult).toEqual({ ok: true });

        const afterDelete = await db.accountLiveActivityTarget.findMany({
            select: { id: true, sessionId: true },
            orderBy: { id: "asc" },
        });
        console.info("W98A1_SESSION_DELETE_TARGETS", JSON.stringify({
            remainingIds: afterDelete.map((r) => r.id),
            deletedSessionOrphans: afterDelete.filter((r) => r.sessionId === sessDelete.id).length,
        }));
        expect(afterDelete.map((r) => r.id)).toEqual([
            "lat-keep-active",
            "lat-machine-only-active",
            "lat-other-account",
        ]);

        // Removing only the cloud copy keeps the Session as machine_only; active Live Activity target must remain intact.
        const cloudRemoved = await inTx((tx) =>
            removeSessionCloudCopyInTx(tx, {
                sessionId: sessMachineOnly.id,
                eligible: { id: sessMachineOnly.id },
                now: new Date("2026-12-13T12:00:00.000Z"),
            }),
        );
        expect(cloudRemoved).toBe(true);
        expect(await db.accountLiveActivityTarget.count({ where: { id: "lat-machine-only-active" } })).toBe(1);
    });

    it("scopes GET /v1/live-activity-targets to active (endedAt IS NULL) rows for the authenticated account only", async () => {
        harness.resetEnv({
            HAPPIER_LIVE_ACTIVITY_REMOTE_UPDATES_ENABLED: "1",
            HAPPIER_LIVE_ACTIVITY_REMOTE_UPDATE_MODE: "direct_apns",
            HAPPIER_LIVE_ACTIVITY_APNS_TEAM_ID: "TEAMID1234",
            HAPPIER_LIVE_ACTIVITY_APNS_KEY_ID: "KEYID1234",
            HAPPIER_LIVE_ACTIVITY_APNS_PRIVATE_KEY: createP8PrivateKey(),
            HAPPIER_LIVE_ACTIVITY_APNS_BUNDLE_IDS: "dev.happier.custom",
            HAPPIER_LIVE_ACTIVITY_APNS_ENVIRONMENT: "sandbox",
        });
        const app = await createLiveActivityApp();

        const owner = await db.account.create({ data: { publicKey: "pk_w98a1_get_owner" } });
        const other = await db.account.create({ data: { publicKey: "pk_w98a1_get_other" } });
        const ownerToken = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
        const otherToken = await auth.createToken(other.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });

        const ownerSession = await db.session.create({
            data: { id: "w98a1-get-sess-1", tag: "w98a1-get-sess-1", accountId: owner.id, metadata: "{}", metadataVersion: 1 },
        });
        const otherSession = await db.session.create({
            data: { id: "w98a1-get-sess-2", tag: "w98a1-get-sess-2", accountId: other.id, metadata: "{}", metadataVersion: 1 },
        });

        const register = async (token: string, sessionId: string, suffix: string) => {
            const res = await app.inject({
                method: "POST",
                url: "/v1/live-activity-targets",
                headers: { authorization: `Bearer ${token}` },
                payload: {
                    deviceId: `dev-${suffix}`,
                    serverId: "srv-1",
                    sessionId,
                    activityInstanceKey: `srv-1:HappierFocusLiveActivity:${sessionId}:${suffix}`,
                    activityId: `act-${suffix}`,
                    activityName: "HappierFocusLiveActivity",
                    transportMode: "direct_apns",
                    bundleId: "dev.happier.custom",
                    environment: "sandbox",
                    tokenKind: "activitykit_update_token",
                    rawToken: `secret-raw-token-${suffix}`,
                },
            });
            expect(res.statusCode).toBe(200);
            return (res.json() as { target: { id: string } }).target.id;
        };

        const activeId = await register(ownerToken, ownerSession.id, "owner-active");
        const endedByDeleteId = await register(ownerToken, ownerSession.id, "owner-deleted");
        const endedByApnsDropId = await register(ownerToken, ownerSession.id, "owner-apns-drop");
        await register(otherToken, otherSession.id, "other-active");

        const delRes = await app.inject({
            method: "DELETE",
            url: `/v1/live-activity-targets/${endedByDeleteId}`,
            headers: { authorization: `Bearer ${ownerToken}` },
        });
        expect(delRes.statusCode).toBe(200);

        await recordLiveActivityTargetFailure({
            target: await db.accountLiveActivityTarget.findUniqueOrThrow({
                where: { id: endedByApnsDropId },
                select: { id: true, rawTokenEncrypted: true },
            }),
            now: new Date("2026-12-13T11:30:00.000Z"),
            code: "BadDeviceToken",
            classification: { action: "permanent_drop_target", reason: "bad_device_token" },
            diagnostics: { reason: "BadDeviceToken" },
        });

        const getRes = await app.inject({
            method: "GET",
            url: "/v1/live-activity-targets",
            headers: { authorization: `Bearer ${ownerToken}` },
        });
        expect(getRes.statusCode).toBe(200);
        const payload = getRes.json() as { targets: Array<{ id: string; endedAt: number | null }> };
        console.info("W98A1_GET_TARGETS", JSON.stringify({
            returnedIds: payload.targets.map((t) => t.id),
            returnedEndedCount: payload.targets.filter((t) => t.endedAt !== null).length,
        }));
        expect(JSON.stringify(payload)).not.toContain("secret-raw-token-");
        expect(payload.targets.map((t) => t.id)).toEqual([activeId]);
        expect(payload.targets[0]?.endedAt).toBeNull();
    });

    it("serializes POST /v1/live-activity-targets against concurrent deleteOwnedSession so neither ordering leaves an active orphan", async () => {
        harness.resetEnv({
            HAPPIER_LIVE_ACTIVITY_REMOTE_UPDATES_ENABLED: "1",
            HAPPIER_LIVE_ACTIVITY_REMOTE_UPDATE_MODE: "direct_apns",
            HAPPIER_LIVE_ACTIVITY_APNS_TEAM_ID: "TEAMID1234",
            HAPPIER_LIVE_ACTIVITY_APNS_KEY_ID: "KEYID1234",
            HAPPIER_LIVE_ACTIVITY_APNS_PRIVATE_KEY: createP8PrivateKey(),
            HAPPIER_LIVE_ACTIVITY_APNS_BUNDLE_IDS: "dev.happier.custom",
            HAPPIER_LIVE_ACTIVITY_APNS_ENVIRONMENT: "sandbox",
        });
        const app = await createLiveActivityApp();

        const owner = await db.account.create({ data: { publicKey: "pk_w98a1_race_owner", encryptionMode: "plain" } });
        const ownerToken = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });

        const makePayload = (sessionId: string, suffix: string) => ({
            deviceId: `dev-race-${suffix}`,
            serverId: "srv-1",
            sessionId,
            activityInstanceKey: `srv-1:HappierFocusLiveActivity:${sessionId}:${suffix}`,
            activityId: `act-race-${suffix}`,
            activityName: "HappierFocusLiveActivity",
            transportMode: "direct_apns",
            bundleId: "dev.happier.custom",
            environment: "sandbox",
            tokenKind: "activitykit_update_token",
            rawToken: `secret-race-token-${suffix}`,
        });

        // Ordering A (delete commits after POST's initial Session ownership read, before write):
        // Deterministic boundary hook at db.accountLiveActivityTarget.findUnique executes real
        // deleteOwnedSession to completion while POST is already admitted and in flight.
        const sessDeleteFirst = await db.session.create({
            data: { id: "w98a1-race-del-first", tag: "w98a1-race-del-first", accountId: owner.id, metadata: "{}", metadataVersion: 1, active: false },
        });
        let deleteFirstOutcome: Awaited<ReturnType<typeof deleteOwnedSession>> | null = null;
        let injectedDelete = false;
        const originalFindUnique = db.accountLiveActivityTarget.findUnique.bind(db.accountLiveActivityTarget);
        const findUniqueSpy = vi.spyOn(db.accountLiveActivityTarget, "findUnique").mockImplementation((async (args: Parameters<typeof originalFindUnique>[0]) => {
            const existing = await originalFindUnique(args);
            if (!injectedDelete) {
                injectedDelete = true;
                deleteFirstOutcome = await deleteOwnedSession({
                    sessionId: sessDeleteFirst.id,
                    ownerAccountId: owner.id,
                    reason: "user_request",
                });
            }
            return existing;
        }) as unknown as typeof db.accountLiveActivityTarget.findUnique);

        const latePostRes = await app.inject({
            method: "POST",
            url: "/v1/live-activity-targets",
            headers: { authorization: `Bearer ${ownerToken}` },
            payload: makePayload(sessDeleteFirst.id, "del-first"),
        });
        findUniqueSpy.mockRestore();

        // Verify whether any leaked active orphan survives retention sweep too.
        const sweepNow = new Date("2026-12-13T12:30:00.000Z");
        await runRetentionSweep({
            policy: readRetentionPolicyFromEnv({}),
            env: {},
            scheduled: true,
            now: sweepNow,
        });
        const orphansAfterDeleteFirst = await db.accountLiveActivityTarget.findMany({
            where: { accountId: owner.id, sessionId: sessDeleteFirst.id },
            select: { id: true, endedAt: true },
        });
        const getAfterDeleteFirst = await app.inject({
            method: "GET",
            url: "/v1/live-activity-targets",
            headers: { authorization: `Bearer ${ownerToken}` },
        });
        const getAfterDeleteFirstTargets = (getAfterDeleteFirst.json() as { targets: Array<{ id: string; sessionId: string }> }).targets;
        console.info("W98A1_RACE_DELETE_BEFORE_WRITE", JSON.stringify({
            deleteOutcome: deleteFirstOutcome,
            postStatusCode: latePostRes.statusCode,
            postBody: latePostRes.json(),
            dbOrphanCount: orphansAfterDeleteFirst.length,
            activeOrphanCount: orphansAfterDeleteFirst.filter((r) => r.endedAt === null).length,
            getReturnedCount: getAfterDeleteFirstTargets.length,
        }));

        expect(injectedDelete).toBe(true);
        expect(deleteFirstOutcome).toEqual({ ok: true });
        expect(latePostRes.statusCode).toBe(404);
        expect(latePostRes.json()).toMatchObject({ code: "live_activity_session_not_found" });
        expect(orphansAfterDeleteFirst).toHaveLength(0);
        expect(getAfterDeleteFirstTargets).toHaveLength(0);

        // Ordering B (registration commits first, then deleteOwnedSession cleans the newly committed target):
        const sessRegisterFirst = await db.session.create({
            data: { id: "w98a1-race-reg-first", tag: "w98a1-race-reg-first", accountId: owner.id, metadata: "{}", metadataVersion: 1, active: false },
        });
        const regFirstRes = await app.inject({
            method: "POST",
            url: "/v1/live-activity-targets",
            headers: { authorization: `Bearer ${ownerToken}` },
            payload: makePayload(sessRegisterFirst.id, "reg-first"),
        });
        expect(regFirstRes.statusCode).toBe(200);
        expect(await db.accountLiveActivityTarget.count({ where: { accountId: owner.id, sessionId: sessRegisterFirst.id } })).toBe(1);

        const delAfterRegOutcome = await deleteOwnedSession({
            sessionId: sessRegisterFirst.id,
            ownerAccountId: owner.id,
            reason: "user_request",
        });
        expect(delAfterRegOutcome).toEqual({ ok: true });
        const orphansAfterRegFirst = await db.accountLiveActivityTarget.count({
            where: { accountId: owner.id, sessionId: sessRegisterFirst.id },
        });
        const getAfterRegFirst = await app.inject({
            method: "GET",
            url: "/v1/live-activity-targets",
            headers: { authorization: `Bearer ${ownerToken}` },
        });
        const getAfterRegFirstTargets = (getAfterRegFirst.json() as { targets: Array<{ id: string }> }).targets;
        console.info("W98A1_RACE_WRITE_BEFORE_DELETE", JSON.stringify({
            postStatusCode: regFirstRes.statusCode,
            deleteOutcome: delAfterRegOutcome,
            dbOrphanCount: orphansAfterRegFirst,
            getReturnedCount: getAfterRegFirstTargets.length,
        }));
        expect(orphansAfterRegFirst).toBe(0);
        expect(getAfterRegFirstTargets).toHaveLength(0);

        // Real concurrent Promise.all([POST, deleteOwnedSession]) across 5 sessions:
        // whichever transaction wins, final DB orphan count and GET targets MUST be 0.
        const concurrentOutcomes: Array<{ sessionId: string; postStatus: number; deleteOk: boolean; remaining: number }> = [];
        for (let i = 0; i < 5; i += 1) {
            const sessConcurrent = await db.session.create({
                data: {
                    id: `w98a1-race-concurrent-${i}`,
                    tag: `w98a1-race-concurrent-${i}`,
                    accountId: owner.id,
                    metadata: "{}",
                    metadataVersion: 1,
                    active: false,
                },
            });
            const [postRes, delRes] = await Promise.all([
                app.inject({
                    method: "POST",
                    url: "/v1/live-activity-targets",
                    headers: { authorization: `Bearer ${ownerToken}` },
                    payload: makePayload(sessConcurrent.id, `concurrent-${i}`),
                }),
                deleteOwnedSession({
                    sessionId: sessConcurrent.id,
                    ownerAccountId: owner.id,
                    reason: "user_request",
                }),
            ]);
            const remaining = await db.accountLiveActivityTarget.count({
                where: { accountId: owner.id, sessionId: sessConcurrent.id },
            });
            concurrentOutcomes.push({
                sessionId: sessConcurrent.id,
                postStatus: postRes.statusCode,
                deleteOk: delRes.ok,
                remaining,
            });
            expect(delRes).toEqual({ ok: true });
            expect([200, 404]).toContain(postRes.statusCode);
            expect(remaining).toBe(0);
        }
        console.info("W98A1_RACE_CONCURRENT_PROMISE_ALL", JSON.stringify(concurrentOutcomes));
        const finalGet = await app.inject({
            method: "GET",
            url: "/v1/live-activity-targets",
            headers: { authorization: `Bearer ${ownerToken}` },
        });
        expect((finalGet.json() as { targets: unknown[] }).targets).toHaveLength(0);
    });

    it("prunes ended AccountLiveActivityTarget rows in bounded intrinsic-expiry batches while respecting dryRun and preserving active rows", async () => {
        const now = new Date("2026-12-13T12:00:00.000Z");
        const account = await db.account.create({ data: { publicKey: "pk_w98a1_retention" } });

        const rows = [
            ...Array.from({ length: 12 }, (_, idx) => ({
                id: `lat-ended-${String(idx).padStart(2, "0")}`,
                accountId: account.id,
                deviceId: "dev-ret",
                serverId: "srv-1",
                sessionId: `sess-ret-${idx}`,
                activityInstanceKey: `srv-1:HappierFocusLiveActivity:ended:${idx}`,
                activityId: `act-ended-${idx}`,
                activityName: "HappierFocusLiveActivity",
                targetIdentityHash: `hash-ended-${idx}`,
                transportMode: "direct_apns",
                tokenKind: "activitykit_update_token",
                rawTokenEncrypted: new Uint8Array([idx + 1, 99]),
                endedAt: new Date(now.getTime() - (12 - idx) * 60_000),
            })),
            {
                id: "lat-active-01",
                accountId: account.id,
                deviceId: "dev-ret",
                serverId: "srv-1",
                sessionId: "sess-active-1",
                activityInstanceKey: "srv-1:HappierFocusLiveActivity:active:1",
                activityId: "act-active-1",
                activityName: "HappierFocusLiveActivity",
                targetIdentityHash: "hash-active-1",
                transportMode: "direct_apns",
                tokenKind: "activitykit_update_token",
                rawTokenEncrypted: new Uint8Array([201, 202]),
                endedAt: null,
            },
            {
                id: "lat-active-02",
                accountId: account.id,
                deviceId: "dev-ret",
                serverId: "srv-1",
                sessionId: "sess-active-2",
                activityInstanceKey: "srv-1:HappierFocusLiveActivity:active:2",
                activityId: "act-active-2",
                activityName: "HappierFocusLiveActivity",
                targetIdentityHash: "hash-active-2",
                transportMode: "direct_apns",
                tokenKind: "activitykit_update_token",
                rawTokenEncrypted: new Uint8Array([203, 204]),
                endedAt: null,
            },
            {
                id: "lat-future-ended",
                accountId: account.id,
                deviceId: "dev-ret",
                serverId: "srv-1",
                sessionId: "sess-future",
                activityInstanceKey: "srv-1:HappierFocusLiveActivity:future",
                activityId: "act-future",
                activityName: "HappierFocusLiveActivity",
                targetIdentityHash: "hash-future",
                transportMode: "direct_apns",
                tokenKind: "activitykit_update_token",
                rawTokenEncrypted: new Uint8Array([205, 206]),
                endedAt: new Date(now.getTime() + 60_000),
            },
        ];
        await db.accountLiveActivityTarget.createMany({ data: rows });

        // 1) Explicit dryRun and Home dry-run preview must NOT delete rows.
        await expect(runRetentionDryRun({ env: {}, now })).resolves.toMatchObject({ status: "ok" });
        expect(await db.accountLiveActivityTarget.count()).toBe(15);

        const explicitDryRunEnv = { HAPPIER_SERVER_RETENTION__DRY_RUN: "true" };
        await runRetentionSweep({
            policy: readRetentionPolicyFromEnv(explicitDryRunEnv),
            env: explicitDryRunEnv,
            scheduled: true,
            now,
        });
        expect(await db.accountLiveActivityTarget.count()).toBe(15);

        // 2) Default scheduled sweep (dryRunByDefault=true) enforces intrinsic expiry in bounded batches.
        const boundedEnv = {
            HAPPIER_SERVER_RETENTION__BATCH_SIZE: "5",
            HAPPIER_SERVER_RETENTION__MAX_DELETES_PER_RULE_PER_RUN: "8",
        };
        const firstSweep = await runRetentionSweep({
            policy: readRetentionPolicyFromEnv(boundedEnv),
            env: boundedEnv,
            scheduled: true,
            now,
        });
        console.info("W98A1_RETENTION_FIRST_SWEEP", JSON.stringify({
            deleted: firstSweep.byRule.accountLiveActivityTargetExpiry ?? 0,
            detail: firstSweep.details.accountLiveActivityTargetExpiry ?? null,
            remainingTotal: await db.accountLiveActivityTarget.count(),
        }));
        expect(firstSweep.byRule.accountLiveActivityTargetExpiry).toBe(8);
        expect(firstSweep.details.accountLiveActivityTargetExpiry).toMatchObject({
            deleted: 8,
            expiredRowsDeleted: 8,
            batches: 2,
            stopReason: "row_budget",
        });
        expect(await db.accountLiveActivityTarget.count()).toBe(7);

        // 3) Second scheduled sweep finishes the remaining 4 ended rows and preserves all active + future rows.
        const secondSweep = await runRetentionSweep({
            policy: readRetentionPolicyFromEnv({ HAPPIER_SERVER_RETENTION__BATCH_SIZE: "5" }),
            env: { HAPPIER_SERVER_RETENTION__BATCH_SIZE: "5" },
            scheduled: true,
            now,
        });
        const remaining = await db.accountLiveActivityTarget.findMany({
            select: { id: true, endedAt: true },
            orderBy: { id: "asc" },
        });
        console.info("W98A1_RETENTION_SECOND_SWEEP", JSON.stringify({
            deleted: secondSweep.byRule.accountLiveActivityTargetExpiry ?? 0,
            detail: secondSweep.details.accountLiveActivityTargetExpiry ?? null,
            remainingIds: remaining.map((r) => r.id),
        }));
        expect(secondSweep.byRule.accountLiveActivityTargetExpiry).toBe(4);
        expect(secondSweep.details.accountLiveActivityTargetExpiry).toMatchObject({
            deleted: 4,
            expiredRowsDeleted: 4,
            stopReason: "exhausted",
        });
        expect(remaining.map((r) => r.id)).toEqual([
            "lat-active-01",
            "lat-active-02",
            "lat-future-ended",
        ]);
    });

    it("uses AccountLiveActivityTarget_endedAt_id_idx and AccountLiveActivityTarget_accountId_sessionId_idx in SQLite EXPLAIN QUERY PLAN", async () => {
        const now = new Date("2026-12-13T12:00:00.000Z");
        const accounts = await Promise.all(
            Array.from({ length: 5 }, (_, idx) =>
                db.account.create({ data: { publicKey: `pk_w98a1_plan_${idx}` } }),
            ),
        );
        const batch: Array<{
            id: string;
            accountId: string;
            deviceId: string;
            serverId: string;
            sessionId: string;
            activityInstanceKey: string;
            activityId: string;
            activityName: string;
            targetIdentityHash: string;
            transportMode: string;
            tokenKind: string;
            endedAt: Date | null;
        }> = [];
        for (let i = 0; i < 250; i += 1) {
            const acct = accounts[i % accounts.length]!;
            batch.push({
                id: `lat-plan-${String(i).padStart(4, "0")}`,
                accountId: acct.id,
                deviceId: `dev-${i % 10}`,
                serverId: `srv-${i % 4}`,
                sessionId: `sess-${i % 50}`,
                activityInstanceKey: `srv-${i % 4}:HappierFocusLiveActivity:sess-${i % 50}:${i}`,
                activityId: `act-${i}`,
                activityName: "HappierFocusLiveActivity",
                targetIdentityHash: `hash-plan-${i}`,
                transportMode: "direct_apns",
                tokenKind: "activitykit_update_token",
                endedAt: i % 2 === 0 ? new Date(now.getTime() - (i + 1) * 1000) : null,
            });
        }
        await db.accountLiveActivityTarget.createMany({ data: batch });
        await db.$executeRawUnsafe(`ANALYZE "AccountLiveActivityTarget"`);

        const expiryPlan = await db.$queryRawUnsafe<Array<{ detail: string }>>(
            `EXPLAIN QUERY PLAN SELECT "id" FROM "AccountLiveActivityTarget" WHERE "endedAt" <= ? ORDER BY "endedAt" ASC LIMIT 50`,
            now.getTime(),
        );
        const expiryDetails = expiryPlan.map((row) => String(row.detail ?? ""));
        console.info("W98A1_SQLITE_EXPLAIN_EXPIRY", JSON.stringify(expiryDetails));

        const deletePlan = await db.$queryRawUnsafe<Array<{ detail: string }>>(
            `EXPLAIN QUERY PLAN DELETE FROM "AccountLiveActivityTarget" WHERE "accountId" = ? AND "sessionId" = ?`,
            accounts[0]!.id,
            "sess-0",
        );
        const deleteDetails = deletePlan.map((row) => String(row.detail ?? ""));
        console.info("W98A1_SQLITE_EXPLAIN_SESSION_DELETE", JSON.stringify(deleteDetails));

        expect(expiryDetails.some((d) => d.includes("AccountLiveActivityTarget_endedAt_id_idx"))).toBe(true);
        expect(expiryDetails.some((d) => /\bSCAN\b/i.test(d))).toBe(false);
        expect(expiryDetails.some((d) => /USE TEMP B-TREE/i.test(d))).toBe(false);
        expect(deleteDetails.some((d) => d.includes("AccountLiveActivityTarget_accountId_sessionId_idx"))).toBe(true);
        expect(deleteDetails.some((d) => /\bSCAN\b/i.test(d))).toBe(false);
    });
});

describe("W98A-1: PostgreSQL (PGlite) EXPLAIN index plans for AccountLiveActivityTarget", () => {
    let root: string | undefined;
    let database: PGlite | undefined;

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), "happier-w98a1-pglite-"));
        database = new PGlite(join(root, "pglite"));
        await database.waitReady;
        await applyPostgresMigrations({
            db: database,
            migrationsDir: join(process.cwd(), "prisma/migrations"),
        });

        for (let a = 0; a < 5; a += 1) {
            await database.query(
                `INSERT INTO "Account" ("id", "updatedAt") VALUES ($1, NOW())`,
                [`acct-pg-${a}`],
            );
        }
        await database.query(`
            INSERT INTO "AccountLiveActivityTarget" (
                "id", "accountId", "deviceId", "serverId", "sessionId",
                "activityInstanceKey", "activityId", "activityName",
                "targetIdentityHash", "transportMode", "tokenKind",
                "updatedAt", "endedAt"
            )
            SELECT
                'lat-pg-' || lpad(g::text, 4, '0'),
                'acct-pg-' || (g % 5)::text,
                'dev-' || (g % 10)::text,
                'srv-' || (g % 4)::text,
                'sess-' || (g % 100)::text,
                'srv-' || (g % 4)::text || ':HappierFocusLiveActivity:sess-' || (g % 100)::text || ':' || g::text,
                'act-' || g::text,
                'HappierFocusLiveActivity',
                'hash-pg-' || g::text,
                'direct_apns',
                'activitykit_update_token',
                TIMESTAMP '2026-12-13 12:00:00.000',
                CASE WHEN g <= 25 THEN TIMESTAMP '2026-12-13 12:00:00.000' - (g || ' seconds')::interval ELSE NULL END
            FROM generate_series(1, 1000) AS g
        `);
        await database.query(`VACUUM ANALYZE "AccountLiveActivityTarget"`);
    }, 180_000);

    afterAll(async () => {
        await database?.close();
        if (root) await rm(root, { recursive: true, force: true });
    });

    it("uses AccountLiveActivityTarget_endedAt_id_idx and AccountLiveActivityTarget_accountId_sessionId_idx with zero Seq Scan", async () => {
        const expiryRes = await database!.query<{ "QUERY PLAN": Array<{ Plan: PlanNode }> }>(
            `EXPLAIN (FORMAT JSON) SELECT "id" FROM "AccountLiveActivityTarget" WHERE "endedAt" <= $1::timestamp ORDER BY "endedAt" ASC LIMIT 50`,
            ["2026-12-13 12:00:00.000"],
        );
        const expiryNodes = collectPlanNodes(expiryRes.rows[0]!["QUERY PLAN"][0]!.Plan);
        console.info("W98A1_PGLITE_EXPLAIN_EXPIRY", JSON.stringify(expiryNodes.map((n) => ({
            nodeType: n["Node Type"],
            indexName: n["Index Name"] ?? null,
            relation: n["Relation Name"] ?? null,
        }))));

        const deleteRes = await database!.query<{ "QUERY PLAN": Array<{ Plan: PlanNode }> }>(
            `EXPLAIN (FORMAT JSON) DELETE FROM "AccountLiveActivityTarget" WHERE "accountId" = $1 AND "sessionId" = $2`,
            ["acct-pg-0", "sess-0"],
        );
        const deleteNodes = collectPlanNodes(deleteRes.rows[0]!["QUERY PLAN"][0]!.Plan);
        console.info("W98A1_PGLITE_EXPLAIN_SESSION_DELETE", JSON.stringify(deleteNodes.map((n) => ({
            nodeType: n["Node Type"],
            indexName: n["Index Name"] ?? null,
            relation: n["Relation Name"] ?? null,
        }))));

        expect(expiryNodes.some((n) => n["Index Name"] === "AccountLiveActivityTarget_endedAt_id_idx")).toBe(true);
        expect(expiryNodes.some((n) => n["Node Type"] === "Seq Scan")).toBe(false);
        expect(expiryNodes.some((n) => n["Node Type"] === "Sort")).toBe(false);
        expect(deleteNodes.some((n) => n["Index Name"] === "AccountLiveActivityTarget_accountId_sessionId_idx")).toBe(true);
        expect(deleteNodes.some((n) => n["Node Type"] === "Seq Scan")).toBe(false);
    });

    it("verifies PostgreSQL Account+Session KEY SHARE lock CTE returns owned Session, refuses missing/foreign Session, and uses PK index scans", async () => {
        const lockSql =
            'WITH locked_account AS MATERIALIZED (SELECT "id" FROM "Account" WHERE "id" = $1 FOR KEY SHARE) '
            + 'SELECT "id" FROM "Session" WHERE "id" = $2 AND "accountId" = $1 '
            + 'AND (SELECT COUNT(*) FROM locked_account) = 1 FOR KEY SHARE';

        await database!.query(`
            INSERT INTO "Session" ("id", "tag", "accountId", "metadata", "metadataVersion", "updatedAt")
            SELECT
                'sess-pg-lock-' || lpad(g::text, 4, '0'),
                'sess-pg-lock-' || lpad(g::text, 4, '0'),
                'acct-pg-' || (g % 5)::text,
                '{}',
                1,
                TIMESTAMP '2026-12-13 12:00:00.000'
            FROM generate_series(1, 500) AS g
        `);
        await database!.query(`VACUUM ANALYZE "Session"`);

        const owned = await database!.query<{ id: string }>(lockSql, ["acct-pg-0", "sess-pg-lock-0005"]);
        expect(owned.rows).toEqual([{ id: "sess-pg-lock-0005" }]);

        const foreign = await database!.query<{ id: string }>(lockSql, ["acct-pg-1", "sess-pg-lock-0005"]);
        expect(foreign.rows).toEqual([]);

        const planRes = await database!.query<{ "QUERY PLAN": Array<{ Plan: PlanNode }> }>(
            `EXPLAIN (FORMAT JSON) ${lockSql}`,
            ["acct-pg-0", "sess-pg-lock-0005"],
        );
        const planNodes = collectPlanNodes(planRes.rows[0]!["QUERY PLAN"][0]!.Plan);
        console.info("W98A1_PGLITE_EXPLAIN_SESSION_LOCK_CTE", JSON.stringify(planNodes.map((n) => ({
            nodeType: n["Node Type"],
            indexName: n["Index Name"] ?? null,
            relation: n["Relation Name"] ?? null,
        }))));
        expect(planNodes.some((n) => n["Node Type"] === "LockRows")).toBe(true);
        expect(planNodes.some((n) => n["Index Name"] === "Session_pkey")).toBe(true);
        expect(planNodes.some((n) => n["Node Type"] === "Seq Scan" && n["Relation Name"] === "Session")).toBe(false);

        await database!.query(`DELETE FROM "Session" WHERE "id" = $1`, ["sess-pg-lock-0005"]);
        const afterDelete = await database!.query<{ id: string }>(lockSql, ["acct-pg-0", "sess-pg-lock-0005"]);
        expect(afterDelete.rows).toEqual([]);
    });
});
