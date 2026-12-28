import { beforeEach, describe, expect, it } from "vitest";
import {
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    createPlainSessionOwnerMetadataEnvelopeV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    projectSessionSharedMetadataV1,
    type HomeRoleV1,
} from "@happier-dev/protocol";

import { registerSessionAccessGrantRoutes } from "@/app/api/routes/session/registerSessionAccessGrantRoutes";
import { registerSessionListingRoutes } from "@/app/api/routes/session/registerSessionListingRoutes";
import { publicShareRoutes } from "@/app/api/routes/share/publicShareRoutes";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { auth } from "@/app/auth/auth";
import { readHomeConfigEnv, setHomeSettings } from "@/app/home/settings/homeSettings";
import { readRetentionPolicyFromEnv } from "@/app/retention/config/readRetentionPolicyFromEnv";
import { recordDeliveredSessionRetentionNotice } from "@/app/retention/sessionRetentionNoticeDelivery";
import { db } from "@/storage/db";
import { createLightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { acquireRetentionSweepLock } from "./retentionSweepLock";
import { runRetentionSweep } from "./runRetentionSweep";
import { startRetentionWorker } from "./startRetentionWorker";

/**
 * U7 deciding checks (plan §3.6): Home-stored retention rules reach the sweep at every run, and a
 * dry run from the console reports per-domain counts under the sweep lock without deleting.
 */
const ENABLED = "HAPPIER_SERVER_RETENTION__ENABLED";
const EVENTS_MODE = "HAPPIER_SERVER_RETENTION__HOME_ADMINISTRATION_EVENTS__MODE";
const EVENTS_DAYS = "HAPPIER_SERVER_RETENTION__HOME_ADMINISTRATION_EVENTS__DAYS";
const DAY_MS = 24 * 60 * 60 * 1000;

let sequence = 0;

async function createAccount(homeRole: HomeRoleV1): Promise<string> {
    sequence += 1;
    const created = await db.account.create({
        data: { publicKey: `home-retention-${sequence}`, homeRole, status: "active" },
        select: { id: true },
    });
    return created.id;
}

async function seedEvents(ageDays: number, count: number): Promise<void> {
    const at = new Date(Date.now() - ageDays * DAY_MS);
    for (let index = 0; index < count; index += 1) {
        await db.homeAdministrationEvent.create({
            data: { at, actorKind: "deployment_command", action: "home.claim", summary: {} },
        });
    }
}

async function storeRules(owner: string, values: Record<string, unknown>): Promise<void> {
    const current = await db.homeSettings.findUnique({ where: { id: "home" }, select: { revision: true } });
    const result = await setHomeSettings({
        actorAccountId: owner,
        write: { expectedRevision: current?.revision ?? 0, values },
    });
    expect(result.status).toBe("applied");
}

/** Imported per test so the existing-owner cases run on their own before the dry-run owner exists. */
async function runRetentionDryRun(...args: Parameters<typeof import("./runRetentionDryRun").runRetentionDryRun>) {
    const module = await import("./runRetentionDryRun");
    return await module.runRetentionDryRun(...args);
}

function elapsedSessionRetention(now: Date) {
    const startsAt = now.getTime() - 3 * DAY_MS;
    const notice = { mode: "remove_cloud_copy" as const, startsAt, noticeDays: 1, retentionDays: 30 };
    const env: NodeJS.ProcessEnv = {
        HAPPIER_SERVER_RETENTION__ENABLED: "true",
        HAPPIER_SERVER_RETENTION__DRY_RUN: "false",
        HAPPIER_SERVER_RETENTION__STARTS_AT: new Date(startsAt).toISOString(),
        HAPPIER_SERVER_RETENTION__NOTICE_DAYS: String(notice.noticeDays),
        HAPPIER_SERVER_RETENTION__SESSIONS__MODE: notice.mode,
        HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS: String(notice.retentionDays),
    };
    return {
        env,
        deliver: (accountId: string) => recordDeliveredSessionRetentionNotice(notice, accountId, new Date(now.getTime() - 2 * DAY_MS)),
        sweep: () => runRetentionSweep({ env, policy: readRetentionPolicyFromEnv(env), now }),
    };
}

async function waitFor(check: () => Promise<boolean>, timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (await check()) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("condition not met in time");
}

beforeEach(async ({ onTestFinished }) => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: "happier-home-retention-",
        initAuth: true,
        initEncrypt: true,
        initFiles: false,
    });
    onTestFinished(() => harness.close());
});

describe("Home retention", () => {
    it("removes one stopped cloud copy and preserves active, pinned, unknown-tier and keep-forever controls on repeated sweeps", async () => {
        const now = new Date();
        const { env, deliver, sweep } = elapsedSessionRetention(now);
        env.HAPPIER_PLANS__CONFIG = JSON.stringify({
            v: 1, graceDays: 90, supporter: null, teams: null,
            plans: [{
                id: "keep-forever", name: "Keep forever", prices: [],
                limits: { sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null,
                    pinnedSessions: null, artifactStorageBytes: null },
            }],
        });
        const age = new Date(now.getTime() - 40 * DAY_MS);
        const cases = [
            { name: "stopped", active: false, pinned: false, plan: null },
            { name: "active", active: true, pinned: false, plan: null },
            { name: "pinned", active: false, pinned: true, plan: null },
            { name: "unknown", active: false, pinned: false, plan: "unconfigured-tier" },
            { name: "blocked", active: false, pinned: false, plan: "keep-forever" },
        ];
        const records: { id: string; name: string }[] = [];
        for (const { name, active, pinned, plan } of cases) {
            const owner = await db.account.create({ data: { plan, encryptionMode: "plain" } });
            const record = await db.session.create({ data: {
                accountId: owner.id, tag: name, active, updatedAt: age, lastActiveAt: age,
                encryptionMode: "plain", metadata: "{}", currentStorageState: "hosted", seq: 1,
                messages: { create: { seq: 1, content: { t: "plain", v: { role: "user", text: name } } } },
            } });
            if (pinned) await db.sessionPin.create({ data: { accountId: owner.id, sessionId: record.id } });
            await deliver(owner.id);
            records.push({ id: record.id, name });
        }
        const observe = () => Promise.all(records.map(async ({ id }) => db.session.findUniqueOrThrow({
            where: { id }, select: { id: true, currentStorageState: true, cloudCopyLeftAt: true, _count: { select: { messages: true } } },
        })));
        expect((await sweep()).byRule).toMatchObject({ sessions: 1 });
        const first = await observe();
        expect(first).toEqual(records.map(({ id, name }) => name === "stopped"
            ? { id, currentStorageState: "machine_only", cloudCopyLeftAt: now, _count: { messages: 0 } }
            : { id, currentStorageState: "hosted", cloudCopyLeftAt: null, _count: { messages: 1 } }));
        expect((await sweep()).byRule.sessions ?? 0).toBe(0);
        expect(await observe()).toEqual(first);
    });

    it("defers a whole sidechat that only fits a fresh sweep and previews the same deletion counts", async () => {
        const now = new Date();
        const old = new Date(now.getTime() - 40 * DAY_MS);
        const { env: retentionEnv, deliver } = elapsedSessionRetention(now);
        const env: NodeJS.ProcessEnv = {
            ...retentionEnv,
            HAPPIER_PLANS__CONFIG: "cloud",
            HAPPIER_SERVER_RETENTION__BATCH_SIZE: "2",
            HAPPIER_SERVER_RETENTION__MAX_DELETES_PER_RULE_PER_RUN: "4",
            HAPPIER_SERVER_RETENTION__SESSION_SIDECHAIN_MESSAGES__MODE: "delete_older_than",
            HAPPIER_SERVER_RETENTION__SESSION_SIDECHAIN_MESSAGES__DAYS: "7",
            HAPPIER_SERVER_RETENTION__VOICE_SESSION_LEASES__MODE: "delete_older_than",
            HAPPIER_SERVER_RETENTION__VOICE_SESSION_LEASES__DAYS: "7",
        };
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const parent = await db.session.create({ data: {
            accountId: owner.id, tag: "side-chats", encryptionMode: "plain", metadata: "{}", seq: 5,
            messages: { create: ["first", "first", "first", "second", "second"].map((sidechainId, index) => ({
                seq: index + 1, sidechainId, createdAt: old, content: { t: "plain", v: { text: sidechainId } },
            })) },
        } });
        await db.sessionPin.create({ data: { accountId: owner.id, sessionId: parent.id } });

        expect(await runRetentionDryRun({ env, now })).toMatchObject({ status: "ok", result: { byDomain: {
            sessionSidechainMessages: { wouldDelete: 0 },
        } } });
        expect((await runRetentionSweep({ env, policy: readRetentionPolicyFromEnv(env), now })).byRule)
            .toMatchObject({ sessionSidechainMessages: 0 });
        expect(await db.sessionMessage.count()).toBe(5);
        await deliver(owner.id);
        await db.voiceSessionLease.createMany({ data: [0, 1, 2].map(() => ({
            accountId: owner.id, periodKey: "2020-01", grantedBy: "free", reservedSeconds: 60, createdAt: old, expiresAt: old,
        })) });
        const rows = async () => [await db.sessionMessage.count(), await db.voiceSessionLease.count()];

        const preview = await runRetentionDryRun({ env, now });

        expect(preview).toMatchObject({ status: "ok", result: { byDomain: {
            sessionSidechainMessages: { wouldDelete: 3, stopReason: "row_budget" },
            voiceSessionLeases: { wouldDelete: 3, candidatesExamined: 3, stopReason: "exhausted" },
        } } });
        expect(await rows()).toEqual([5, 3]);

        expect((await runRetentionSweep({ env, policy: readRetentionPolicyFromEnv(env), now })).byRule)
            .toMatchObject({ sessionSidechainMessages: 3, voiceSessionLeases: 3 });
        await expect(db.sessionMessage.findMany({ orderBy: { seq: "asc" }, select: { seq: true } }))
            .resolves.toEqual([{ seq: 4 }, { seq: 5 }]);

        expect(await runRetentionDryRun({ env, now })).toMatchObject({ status: "ok", result: { byDomain: {
            sessionSidechainMessages: { wouldDelete: 2, stopReason: "exhausted" },
        } } });
        expect((await runRetentionSweep({ env, policy: readRetentionPolicyFromEnv(env), now })).byRule)
            .toMatchObject({ sessionSidechainMessages: 2, voiceSessionLeases: 0 });
        expect(await rows()).toEqual([0, 0]);
    });

    it("examines no more account changes than the sweep allows, previewing and deleting", async () => {
        const now = new Date();
        const old = new Date(now.getTime() - 40 * DAY_MS);
        const env: NodeJS.ProcessEnv = {
            HAPPIER_SERVER_RETENTION__ENABLED: "true",
            HAPPIER_SERVER_RETENTION__DRY_RUN: "false",
            HAPPIER_SERVER_RETENTION__STARTS_AT: new Date(now.getTime() - 3 * DAY_MS).toISOString(),
            HAPPIER_SERVER_RETENTION__NOTICE_DAYS: "1",
            HAPPIER_SERVER_RETENTION__ACCOUNT_CHANGES__MODE: "delete_older_than",
            HAPPIER_SERVER_RETENTION__ACCOUNT_CHANGES__DAYS: "7",
        };
        const owner = await db.account.create({ data: { encryptionMode: "plain", seq: 3 } });
        await db.accountChange.createMany({ data: [1, 2, 3].map(cursor => ({
            accountId: owner.id, cursor, kind: "session", entityId: `entity-${cursor}`, changedAt: old,
        })) });
        const policy = { ...readRetentionPolicyFromEnv(env), batchSize: 2, maxCandidatesPerRulePerRun: 1 };

        for (const dryRun of [true, false]) {
            expect((await runRetentionSweep({ env, policy: { ...policy, dryRun }, now })).details.accountChanges)
                .toMatchObject({ candidatesExamined: 1, stopReason: "candidate_budget" });
        }
        expect(await db.accountChange.count({ where: { accountId: owner.id } })).toBe(2);
    });

    it("keeps an expired encryption change's staged copies within the sweep's limit", async () => {
        const now = new Date();
        const env: NodeJS.ProcessEnv = {
            HAPPIER_SERVER_RETENTION__MAX_DELETES_PER_RULE_PER_RUN: "2",
        };
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const transition = await db.accountEncryptionTransition.create({ data: {
            accountId: account.id, activeAccountId: account.id, fromEncryptionMode: "plain", toEncryptionMode: "e2ee",
            sourceAccountVersion: 0, sourceSettingsVersion: 0, status: "preparing",
            preparedAt: new Date(now.getTime() - DAY_MS), expiresAt: new Date(now.getTime() - DAY_MS),
        } });
        await db.accountEncryptionTransitionCollectionStage.createMany({ data: [0, 1, 2].map((index) => ({
            transitionId: transition.id, pluginId: "example.staged", collectionId: "tasks", rowId: `staged-${index}`,
            sourceRevision: 1, sourceEnvelope: { t: "plain", v: {} }, schemaVersion: 1, contractDigest: "A".repeat(43), sourceEncodedBytes: 0n,
        })) });
        const sweep = async () => {
            await runRetentionSweep({ env, policy: readRetentionPolicyFromEnv(env), now, scheduled: true });
            const { status } = await db.accountEncryptionTransition.findUniqueOrThrow({ where: { id: transition.id } });
            return { status, staged: await db.accountEncryptionTransitionCollectionStage.count() };
        };

        expect(await sweep()).toEqual({ status: "preparing", staged: 1 });
        expect(await sweep()).toEqual({ status: "expired", staged: 0 });
    });

    it("retires the signed recipient grant and anonymous link when the cloud copy leaves", async () => {
        process.env.HAPPIER_PUBLIC_SERVER_URL = "https://home.example.test";
        process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN = "preview.example.org";
        process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER = "1";
        process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY = "optional";
        const now = new Date();
        const { deliver, sweep } = elapsedSessionRetention(now);
        const activity = new Date(now.getTime() - 40 * DAY_MS);
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const recipient = await db.account.create({ data: { encryptionMode: "plain" } });
        await db.userRelationship.create({ data: { fromUserId: owner.id, toUserId: recipient.id, status: "friend" } });
        const { id } = await db.session.create({ data: {
            accountId: owner.id, tag: crypto.randomUUID(), active: false, updatedAt: activity, lastActiveAt: activity, seq: 1,
            encryptionMode: "plain", currentStorageState: "hosted", metadataLayoutVersion: 1,
            metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata: {} })),
            ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1({ v: 1 })),
            messages: { create: { seq: 1, content: { t: "plain", v: { role: "user", content: { type: "text", text: "Shared copy" } } } } },
        } });
        const headers = async (accountId: string) => ({
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
            authorization: `Bearer ${await auth.createToken(accountId, undefined,
                { signIn: { none: "readiness" }, kind: "account", authority: "present_user" })}`,
        });
        const [ownerHeaders, recipientHeaders] = await Promise.all([headers(owner.id), headers(recipient.id)]);
        await withAuthenticatedTestApp(app => {
            registerSessionListingRoutes(app);
            registerSessionAccessGrantRoutes(app);
            publicShareRoutes(app);
        }, async app => {
            const detail = (headers: Record<string, string>) => app.inject({ url: `/v2/sessions/${id}?accessProjectionVersion=1`, headers });
            expect((await detail(recipientHeaders)).statusCode).toBe(404);
            const shared = await app.inject({
                method: "POST", url: "/v2/sessions/access-grants/set", headers: ownerHeaders,
                payload: { sessionId: id, subject: { kind: "account", accountId: recipient.id }, accessLevel: "view", canApprovePermissions: false },
            });
            expect(shared.statusCode, shared.body).toBe(200);
            expect(shared.json()).toMatchObject({ changed: true });
            const recipientBefore = await detail(recipientHeaders);
            expect(recipientBefore.statusCode, recipientBefore.body).toBe(200);
            expect(recipientBefore.json()).toMatchObject({ session: { id } });

            const lookupId = crypto.randomUUID();
            const created = await app.inject({
                method: "POST", url: `/v1/sessions/${id}/public-share`, headers: ownerHeaders,
                payload: { lookupId, keyDerivation: "fragment_v1" },
            });
            expect(created.statusCode, created.body).toBe(200);
            const host = new URL(created.json().viewerOrigin).host;
            const publicCopy = () => app.inject({ url: `/v1/public-shares/${lookupId}/content`, headers: { host } });
            const publicBefore = await publicCopy();
            expect(publicBefore.statusCode, publicBefore.body).toBe(200);
            expect(publicBefore.json().content.messages).toHaveLength(1);

            await deliver(owner.id);
            expect((await sweep()).byRule).toMatchObject({ sessions: 1 });
            const retained = await detail(ownerHeaders);
            expect(retained.statusCode, retained.body).toBe(200);
            expect(retained.json()).toMatchObject({ session: { id, currentStorageState: "machine_only" } });
            expect((await detail(recipientHeaders)).statusCode).toBe(404);
            expect((await publicCopy()).statusCode).toBe(404);
            const grants = await app.inject({
                method: "POST", url: "/v2/sessions/access-grants/list", headers: ownerHeaders, payload: { sessionId: id },
            });
            expect(grants.statusCode, grants.body).toBe(200);
            expect(grants.json()).toMatchObject({ visibility: "complete", grants: [] });
        }, { authentication: "real" });
    });

    it("purges Cloud administration events older than 12 months while keeping newer events", async () => {
        process.env.HAPPIER_CANONICAL_SERVER_URL = "https://api.happier.dev";
        await seedEvents(366, 1);
        await seedEvents(364, 1);

        const effectiveEnv = await readHomeConfigEnv(process.env);
        expect(effectiveEnv[EVENTS_MODE]).toBe("delete_older_than");
        expect(effectiveEnv[EVENTS_DAYS]).toBe("365");

        const worker = startRetentionWorker({ readEnv: () => readHomeConfigEnv(process.env) });
        try {
            await waitFor(async () => (await db.homeAdministrationEvent.count({
                where: { at: { lt: new Date(Date.now() - 365 * DAY_MS) } },
            })) === 0);
            expect(await db.homeAdministrationEvent.count()).toBe(1);
        } finally {
            worker.stop();
        }
    });

    it("keeps administration events by default on a self-hosted Home", async () => {
        process.env.HAPPIER_CANONICAL_SERVER_URL = "https://self-hosted.example.test";
        await seedEvents(366, 1);
        const effectiveEnv = await readHomeConfigEnv(process.env);
        expect(effectiveEnv[EVENTS_MODE]).toBeUndefined();
        const worker = startRetentionWorker({ readEnv: () => readHomeConfigEnv(process.env) });
        try {
            await new Promise((resolve) => setTimeout(resolve, 150));
            expect(await db.homeAdministrationEvent.count()).toBe(1);
        } finally {
            worker.stop();
        }
    });

    it("dry-runs the Home's rules: per-domain would-delete counts, and nothing is deleted", async () => {
        const owner = await createAccount("owner");
        await storeRules(owner, { [ENABLED]: true, [EVENTS_MODE]: "delete_older_than", [EVENTS_DAYS]: 30 });
        await seedEvents(60, 3);
        const before = await db.homeAdministrationEvent.count();

        const outcome = await runRetentionDryRun({ env: await readHomeConfigEnv(process.env) });

        expect(outcome.status).toBe("ok");
        if (outcome.status !== "ok") return;
        expect(outcome.result.byDomain.homeAdministrationEvents).toEqual({
            wouldDelete: 3,
            candidatesExamined: 3,
            stopReason: "exhausted",
        });
        expect(outcome.result.byDomain.sessions).toMatchObject({ wouldDelete: 0 });
        expect(Date.parse(outcome.result.ranAt)).not.toBeNaN();
        expect(await db.homeAdministrationEvent.count()).toBe(before);
        // The dry run released the sweep lock.
        const lock = await acquireRetentionSweepLock({ ttlMs: 60_000 });
        expect(lock).not.toBeNull();
        await lock?.release();
    });

    it("refuses while a sweep holds the lock", async () => {
        const lock = await acquireRetentionSweepLock({ ttlMs: 60_000 });
        expect(lock).not.toBeNull();
        try {
            await expect(runRetentionDryRun({ env: process.env })).resolves.toEqual({ status: "in_progress" });
        } finally {
            await lock?.release();
        }
    });

    it("stops at the Home's sweep time budget, applied live", async () => {
        const owner = await createAccount("owner");
        await storeRules(owner, {
            [ENABLED]: true,
            [EVENTS_MODE]: "delete_older_than",
            [EVENTS_DAYS]: 30,
            HAPPIER_SERVER_RETENTION__SWEEP_TIME_BUDGET_MS: 5,
        });
        await seedEvents(60, 2);
        let clock = 0;
        const env = await readHomeConfigEnv(process.env);
        expect(env.HAPPIER_SERVER_RETENTION__SWEEP_TIME_BUDGET_MS).toBe("5");
        const outcome = await runRetentionDryRun({
            env,
            // Every read advances 10 ms: a 5 ms budget is spent before the first rule runs.
            readClockMs: () => (clock += 10),
        });
        expect(outcome.status).toBe("ok");
        if (outcome.status !== "ok") return;
        expect(outcome.result.byDomain.homeAdministrationEvents).toMatchObject({ wouldDelete: 0, stopReason: "time_budget" });
    });

    it("refuses a deleting mode stored without its days", async () => {
        const owner = await createAccount("owner");
        await expect(setHomeSettings({
            actorAccountId: owner,
            write: { expectedRevision: 0, values: { [EVENTS_MODE]: "delete_older_than" } },
        })).resolves.toEqual({ status: "invalid", key: EVENTS_DAYS, reason: "required" });
    });

    it("sweeps with the rules stored after the worker started", async () => {
        process.env.HAPPIER_SERVER_RETENTION__INTERVAL_MS = "40";
        const owner = await createAccount("owner");
        await seedEvents(60, 2);
        const worker = startRetentionWorker({ readEnv: () => readHomeConfigEnv(process.env) });
        try {
            // Nothing is stored yet: the startup sweep keeps every event.
            await new Promise((resolve) => setTimeout(resolve, 150));
            expect(await db.homeAdministrationEvent.count()).toBe(2);

            await storeRules(owner, { [ENABLED]: true, HAPPIER_SERVER_RETENTION__DRY_RUN: false, [EVENTS_MODE]: "delete_older_than", [EVENTS_DAYS]: 30 });
            await waitFor(async () => (await db.homeAdministrationEvent.count({ where: { action: "home.claim" } })) === 0);
            // The audit rows of the write itself are recent and stay.
            expect(await db.homeAdministrationEvent.count()).toBeGreaterThan(0);
        } finally {
            worker.stop();
        }
    });
});
