import Fastify from "fastify";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { auth } from "@/app/auth/auth";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { createAppCloseTracker } from "@/app/api/testkit/appLifecycle";
import { liveActivityTargetsRoutes } from "@/app/api/routes/activity/liveActivityTargetsRoutes";
import { pushRoutes } from "@/app/api/routes/push/pushRoutes";
import { setSessionAccessContextInTx } from "@/app/session/access/sessionAccessGrantService";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { removeAccountAvatar } from "@/app/account/profile/accountAvatar";
import { bindManagedCreationScopeRetentionInTx, applyManagedCreationScopeEndInTx } from "@/app/machines/managed/managedCreationBirth";
import { issueKeyChallengeV2 } from "@/app/auth/keyChallengeV2";

function extractReturningClause(sql: string): string {
    const match = sql.match(/\bRETURNING\b([\s\S]*)$/i);
    return match ? match[1]! : "";
}

function createP8PrivateKey(): string {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    return privateKey.export({ format: "pem", type: "pkcs8" }).toString();
}

const { trackApp, closeTrackedApps } = createAppCloseTracker();

describe("W79-STORAGE-PG-SQLITE-MMKV-EFFICIENCY-P2: Server SQLite write & RETURNING efficiency", () => {
    let harness: LightSqliteHarness;
    const observedStatements: string[] = [];

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w79-storage-",
            initAuth: true,
            initEncrypt: true,
            initFiles: true,
            onSqliteStatementAttempt: (sql) => {
                observedStatements.push(sql);
            },
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
                HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: "1",
                HAPPIER_CANONICAL_SERVER_URL: "https://w79-storage.example.test",
            },
        });
    }, 180_000);

    afterEach(async () => {
        observedStatements.length = 0;
        await closeTrackedApps();
        harness.resetEnv();
        vi.restoreAllMocks();
        await harness.resetDbTables([
            () => db.keyChallengeV2.deleteMany(),
            () => db.managedMachine.deleteMany(),
            () => db.uploadedFile.deleteMany(),
            () => db.accountLiveActivityTarget.deleteMany(),
            () => db.accountPushToken.deleteMany(),
            () => db.sessionGrant.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.session.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.accountSignIn.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness.close();
    });

    it("1. skips no-op DB writes on repeated Live Activity registration and repeated DELETE", async () => {
        harness.resetEnv({
            HAPPIER_LIVE_ACTIVITY_REMOTE_UPDATES_ENABLED: "1",
            HAPPIER_LIVE_ACTIVITY_REMOTE_UPDATE_MODE: "direct_apns",
            HAPPIER_LIVE_ACTIVITY_APNS_TEAM_ID: "TEAMID1234",
            HAPPIER_LIVE_ACTIVITY_APNS_KEY_ID: "KEYID1234",
            HAPPIER_LIVE_ACTIVITY_APNS_PRIVATE_KEY: createP8PrivateKey(),
            HAPPIER_LIVE_ACTIVITY_APNS_BUNDLE_IDS: "dev.happier.custom",
            HAPPIER_LIVE_ACTIVITY_APNS_ENVIRONMENT: "sandbox",
        });

        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        liveActivityTargetsRoutes(typed);
        trackApp(typed);

        const account = await db.account.create({ data: { publicKey: "pk_w79_la_1" } });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
        const session = await db.session.create({
            data: { id: "w79-la-session-1", tag: "w79-la-session-1", accountId: account.id, metadata: "{}", metadataVersion: 1 },
        });

        const payload = {
            deviceId: "device-1",
            serverId: "server-1",
            sessionId: session.id,
            activityInstanceKey: `server-1:HappierFocusLiveActivity:${session.id}`,
            activityId: "activity-1",
            activityName: "HappierFocusLiveActivity",
            transportMode: "direct_apns",
            bundleId: "dev.happier.custom",
            environment: "sandbox",
            tokenKind: "activitykit_update_token",
            rawToken: "raw-activitykit-token-v1",
        };

        const first = await typed.inject({
            method: "POST", url: "/v1/live-activity-targets",
            headers: { authorization: `Bearer ${token}` }, payload,
        });
        expect(first.statusCode).toBe(200);
        const targetId = (first.json() as { target: { id: string } }).target.id;

        const oldUpdatedAt = new Date(10_000);
        await db.accountLiveActivityTarget.update({ where: { id: targetId }, data: { updatedAt: oldUpdatedAt } });

        observedStatements.length = 0;
        for (let i = 0; i < 10; i++) {
            const repeat = await typed.inject({
                method: "POST", url: "/v1/live-activity-targets",
                headers: { authorization: `Bearer ${token}` }, payload,
            });
            expect(repeat.statusCode).toBe(200);
        }
        const repeatWrites = observedStatements.filter((sql) => /\b(INSERT|UPDATE)\b[\s\S]*["`]AccountLiveActivityTarget["`]/i.test(sql));
        console.log(`[W79_METRIC] live_activity_repeat_writes=${repeatWrites.length}`);
        expect(repeatWrites).toHaveLength(0);
        const afterRepeat = await db.accountLiveActivityTarget.findUniqueOrThrow({ where: { id: targetId }, select: { updatedAt: true } });
        expect(afterRepeat.updatedAt.getTime()).toBe(oldUpdatedAt.getTime());

        // Real token rotation MUST still persist.
        observedStatements.length = 0;
        const rotated = await typed.inject({
            method: "POST", url: "/v1/live-activity-targets",
            headers: { authorization: `Bearer ${token}` },
            payload: { ...payload, rawToken: "raw-activitykit-token-v2" },
        });
        expect(rotated.statusCode).toBe(200);
        const rotateWrites = observedStatements.filter((sql) => /\b(INSERT|UPDATE)\b[\s\S]*["`]AccountLiveActivityTarget["`]/i.test(sql));
        expect(rotateWrites.length).toBeGreaterThanOrEqual(1);

        // First DELETE sets endedAt; repeated DELETE must guard endedAt IS NULL.
        expect((await typed.inject({ method: "DELETE", url: `/v1/live-activity-targets/${targetId}`, headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(200);
        const endedRow = await db.accountLiveActivityTarget.findUniqueOrThrow({ where: { id: targetId }, select: { endedAt: true } });
        expect(endedRow.endedAt).not.toBeNull();

        const fixedEndedAt = new Date(20_000);
        await db.accountLiveActivityTarget.update({ where: { id: targetId }, data: { endedAt: fixedEndedAt, updatedAt: fixedEndedAt } });

        observedStatements.length = 0;
        const repeatDelete = await typed.inject({ method: "DELETE", url: `/v1/live-activity-targets/${targetId}`, headers: { authorization: `Bearer ${token}` } });
        expect(repeatDelete.statusCode).toBe(200);
        const deleteUpdateSql = observedStatements.find((sql) => /\bUPDATE\b[\s\S]*["`]AccountLiveActivityTarget["`]/i.test(sql)) ?? "";
        const afterRepeatDelete = await db.accountLiveActivityTarget.findUniqueOrThrow({ where: { id: targetId }, select: { endedAt: true } });
        console.log(`[W79_METRIC] live_activity_delete_preserved_endedAt=${afterRepeatDelete.endedAt?.getTime() === fixedEndedAt.getTime()} has_endedAt_null_guard=${/"endedAt"\s+IS\s+NULL/i.test(deleteUpdateSql)}`);
        expect(afterRepeatDelete.endedAt?.getTime()).toBe(fixedEndedAt.getTime());
    });

    it("2. skips no-op AccountPushToken UPDATE on unchanged remoteAlerts POST and missing-token 404", async () => {
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>() as any;
        enableAuthentication(typed);
        pushRoutes(typed);
        trackApp(typed);

        const account = await db.account.create({ data: { publicKey: "pk_w79_push_remote_alerts" } });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
        const headers = { authorization: `Bearer ${token}` };

        const reg = await db.accountPushToken.create({
            data: { accountId: account.id, token: "ExponentPushToken[w79-ra-1]", clientServerUrl: "https://home.example.test" },
            select: { id: true, token: true },
        });

        const policy = { v: 1 as const, enabled: true, nativeConsumer: "ios_service_extension_v1" as const, quietHoursOverride: { mode: "account" as const }, foregroundBehavior: "account" as const, previewCeiling: "title_only" as const, soundVolume: 1 };
        const first = await typed.inject({
            method: "POST", url: "/v1/push-tokens", headers,
            payload: { token: reg.token, clientServerUrl: "https://home.example.test", remoteAlerts: { registrationId: reg.id, policy } },
        });
        expect(first.statusCode).toBe(200);

        const oldUpdatedAt = new Date(30_000);
        await db.accountPushToken.update({ where: { id: reg.id }, data: { updatedAt: oldUpdatedAt } });

        observedStatements.length = 0;
        for (let i = 0; i < 10; i++) {
            const repeat = await typed.inject({
                method: "POST", url: "/v1/push-tokens", headers,
                payload: { token: reg.token, clientServerUrl: "https://home.example.test", remoteAlerts: { registrationId: reg.id, policy } },
            });
            expect(repeat.statusCode).toBe(200);
        }
        const repeatUpdates = observedStatements.filter((sql) => /\bUPDATE\b[\s\S]*["`]AccountPushToken["`]/i.test(sql));
        console.log(`[W79_METRIC] push_remote_alerts_repeat_updates=${repeatUpdates.length}`);
        expect(repeatUpdates).toHaveLength(0);
        const row = await db.accountPushToken.findUniqueOrThrow({ where: { id: reg.id }, select: { updatedAt: true } });
        expect(row.updatedAt.getTime()).toBe(oldUpdatedAt.getTime());

        // Missing token 404 must not issue UPDATE.
        observedStatements.length = 0;
        const missing = await typed.inject({
            method: "POST", url: "/v1/push-tokens", headers,
            payload: { token: reg.token, remoteAlerts: { registrationId: "nonexistent-id", policy } },
        });
        expect(missing.statusCode).toBe(404);
        expect(observedStatements.filter((sql) => /\bUPDATE\b[\s\S]*["`]AccountPushToken["`]/i.test(sql))).toHaveLength(0);
    });

    it("3. narrows Session UPDATE RETURNING in setSessionAccessContextInTx to id only", async () => {
        const owner = await db.account.create({ data: { publicKey: "pk_w79_sess_ctx" } });
        const team = await db.team.create({ data: { name: "W79 Team" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner", status: "active" } });
        const session = await db.session.create({
            data: {
                id: "w79-ctx-session",
                tag: "w79-ctx-session",
                accountId: owner.id,
                metadata: JSON.stringify({ title: "x".repeat(4096) }),
                metadataVersion: 1,
                agentState: JSON.stringify({ state: "y".repeat(4096) }),
                agentStateVersion: 1,
            },
        });

        observedStatements.length = 0;
        const res = await inTx((tx) => setSessionAccessContextInTx(tx, {
            actorAccountId: owner.id,
            sessionId: session.id,
            primaryTeamId: team.id,
            authentication: createPresentUserSessionAccessAuthentication(),
        }));
        expect(res.ok).toBe(true);

        const sessionUpdates = observedStatements.filter((sql) => /\bUPDATE\b[\s\S]*["`]Session["`]\s+SET\b/i.test(sql) && /\bprimaryTeamId\b/i.test(sql));
        expect(sessionUpdates.length).toBeGreaterThanOrEqual(1);
        const returning = extractReturningClause(sessionUpdates[0]!);
        const returningCols = returning ? returning.split(",").length : 0;
        console.log(`[W79_METRIC] session_primaryTeam_returning_cols=${returningCols}`);
        expect(returning).not.toContain("metadataBytes");
        expect(returning).not.toContain("agentStateBytes");
        expect(returningCols).toBeLessThanOrEqual(1);
    });

    it("4. narrows Account UPDATE RETURNING in removeAccountAvatar to id only", async () => {
        const account = await db.account.create({
            data: {
                publicKey: "pk_w79_avatar",
                settings: "S".repeat(4096),
                avatar: { path: "public/users/other/avatar.jpg", width: 64, height: 64, thumbhash: "abc" },
            },
        });

        observedStatements.length = 0;
        const res = await removeAccountAvatar({ accountId: account.id });
        expect(res.ok).toBe(true);

        const accountUpdates = observedStatements.filter((sql) => /\bUPDATE\b[\s\S]*["`]Account["`]\s+SET\b/i.test(sql) && /["`]avatar["`]/i.test(sql));
        expect(accountUpdates.length).toBeGreaterThanOrEqual(1);
        const returning = extractReturningClause(accountUpdates[0]!);
        const returningCols = returning ? returning.split(",").length : 0;
        console.log(`[W79_METRIC] account_avatar_returning_cols=${returningCols}`);
        expect(returning).not.toContain("settings");
        expect(returning).not.toContain("pqSigningPublicKey");
        expect(returningCols).toBeLessThanOrEqual(1);
    });

    it("5. narrows ManagedMachine UPDATE RETURNING in managedCreationBirth to id only", async () => {
        const account = await db.account.create({ data: { publicKey: "pk_w79_managed_birth" } });
        const managed = await db.managedMachine.create({
            data: {
                homeId: "home-w79",
                custodianAccountId: account.id,
                admittedActionRequestId: `req-${randomUUID()}`,
                admittedInput: {
                    enrollmentAccountId: account.id,
                    creationScopeRetention: { kind: "stopOnEnd" },
                },
                launch: { provider: { pluginId: "test" }, big: "L".repeat(2048) },
                retention: { kind: "stopOnEnd" },
                wakeOnAcceptedMessage: false,
            },
        });

        observedStatements.length = 0;
        await inTx((tx) => bindManagedCreationScopeRetentionInTx(tx, managed, { kind: "session", sessionId: "sess-w79" }));
        const bindUpdates = observedStatements.filter((sql) => /\bUPDATE\b[\s\S]*["`]ManagedMachine["`]\s+SET\b/i.test(sql));
        expect(bindUpdates.length).toBeGreaterThanOrEqual(1);
        const bindReturning = extractReturningClause(bindUpdates[0]!);
        const bindCols = bindReturning ? bindReturning.split(",").length : 0;
        console.log(`[W79_METRIC] managed_birth_bind_returning_cols=${bindCols}`);
        expect(bindReturning).not.toContain("launch");
        expect(bindReturning).not.toContain("admittedInput");
        expect(bindCols).toBeLessThanOrEqual(1);

        observedStatements.length = 0;
        await inTx((tx) => applyManagedCreationScopeEndInTx(tx, {
            managedId: managed.id,
            accountId: account.id,
            source: { kind: "session", sessionId: "sess-w79" },
            endedAt: Date.now(),
        }));
        const endUpdates = observedStatements.filter((sql) => /\bUPDATE\b[\s\S]*["`]ManagedMachine["`]\s+SET\b/i.test(sql));
        expect(endUpdates.length).toBeGreaterThanOrEqual(1);
        const endReturning = extractReturningClause(endUpdates[0]!);
        const endCols = endReturning ? endReturning.split(",").length : 0;
        console.log(`[W79_METRIC] managed_birth_end_returning_cols=${endCols}`);
        expect(endReturning).not.toContain("launch");
        expect(endCols).toBeLessThanOrEqual(1);
    });

    it("6. narrows KeyChallengeV2 INSERT RETURNING in issueKeyChallengeV2 to id only", async () => {
        observedStatements.length = 0;
        const issued = await issueKeyChallengeV2({
            purpose: "account",
            env: { ...process.env, HAPPIER_CANONICAL_SERVER_URL: "https://w79-storage.example.test" },
        });
        expect(issued).not.toBeNull();
        expect(issued?.challengeId).toBeTruthy();

        const inserts = observedStatements.filter((sql) => /\bINSERT\s+INTO[\s\S]*?["`]KeyChallengeV2["`]/i.test(sql));
        expect(inserts).toHaveLength(1);
        const returning = extractReturningClause(inserts[0]!);
        const cols = returning ? returning.split(",").length : 0;
        console.log(`[W79_METRIC] key_challenge_insert_returning_cols=${cols}`);
        expect(returning).not.toContain("operationDigest");
        expect(returning).not.toContain("verifiedNativeMethodId");
        expect(cols).toBeLessThanOrEqual(1);
    });
});
