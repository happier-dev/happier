import { randomUUID } from "node:crypto";
import fastifyRateLimit from "@fastify/rate-limit";
import { AccountPlanResponseV1Schema, AccountSupporterResponseV1Schema } from "@happier-dev/protocol";
import { ALWAYS_ON_SERVER_ENROLLMENT_SET_ACTION_ID_V1, HOME_MONITOR_PLACEMENT_SET_ACTION_ID_V1 } from "@happier-dev/protocol/actions/actionIds";
import { HAPPIER_CLOUD_TERMS_VERSION } from "@happier-dev/protocol/auth/hostedTermsAcceptance";
import { ChangesResponseSchema, type ChangesResponse } from "@happier-dev/protocol/changes";
import { ACCOUNT_PLAN_CHANGE_ENTITY_ID } from "@happier-dev/protocol/plans/accountPlanV1";
import { SUPPORTER_RING_PATH_V1 } from "@happier-dev/protocol/plans/supporterV1";
import { voiceHeartbeatGraceMs } from "@happier-dev/protocol/voice/hostedVoice";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { homeDomainActionPathForMethod } from "@/app/api/routes/actions/homeDomainActionRoute";
import { registerHomeMonitorRoutes } from "@/app/api/routes/automations/registerHomeMonitorRoutes";
import { changesRoutes } from "@/app/api/routes/changes/changesRoutes";
import { registerAlwaysOnServerEnrollmentRoutes } from "@/app/api/routes/machines/registerAlwaysOnServerEnrollmentRoutes";
import { registerVoiceBridgeLeaseRoutes } from "@/app/api/routes/voice/registerVoiceBridgeLeaseRoutes";
import { voiceRoutes } from "@/app/api/routes/voice/voiceRoutes";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerSupporterRoutes } from "@/app/billing/registerSupporterRoutes";
import { registerTeamMemberRoutes } from "@/app/teams/memberships/registerTeamMemberRoutes";
import { registerTeamRoutes } from "@/app/teams/registerTeamRoutes";
import { voiceReconnectWindowMs } from "@/app/voice/hostedVoiceLeaseLifecycle";
import { sweepHostedVoiceLeases } from "@/app/voice/hostedVoiceLeaseSweeper";
import { reconcileVoicePackOrdersInTx } from "@/app/voice/voicePackLedger";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { registerAccountPlanRoute } from "./registerAccountPlanRoute";

describe("Account plan change feed (SQLite integration)", () => {
    let harness: LightSqliteHarness;
    let app: ReturnType<typeof createAuthenticatedTestApp>;
    let bridge: ReturnType<typeof createAuthenticatedTestApp>;
    const bridgeSecret = randomUUID();

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "account-plan-change-feed-",
            initAuth: true,
            env: {
                HAPPIER_PLANS__CONFIG: "cloud",
                HAPPIER_FEATURE_VOICE__ENABLED: "true",
                VOICE_FREE_MINUTES_PER_MONTH: "1",
                VOICE_MAX_SESSION_SECONDS: "120",
                VOICE_BRIDGE_WS_URL: "ws://localhost/v1/realtime",
                VOICE_BRIDGE_SIGNING_SECRET: randomUUID(),
                VOICE_BRIDGE_INTERNAL_SECRET: bridgeSecret,
            },
        });
        app = createAuthenticatedTestApp({ authentication: "real" });
        app.register(fastifyRateLimit, { global: false });
        changesRoutes(app);
        registerAccountPlanRoute(app);
        registerAlwaysOnServerEnrollmentRoutes(app);
        registerHomeMonitorRoutes(app);
        registerTeamRoutes(app);
        registerTeamMemberRoutes(app);
        registerSupporterRoutes(app, { billingConfigured: false });
        voiceRoutes(app, () => true);
        bridge = createAuthenticatedTestApp({ authentication: "real" });
        registerVoiceBridgeLeaseRoutes(bridge);
        await app.ready();
        await bridge.ready();
    }, 120_000);

    afterAll(async () => {
        await bridge?.close();
        await app?.close();
        await harness?.close();
    });

    async function createAccount(data: { plan?: string; planSource?: string; planEndsAt?: Date; planRenews?: boolean } = {}) {
        return db.account.create({ data: { encryptionMode: "plain", ...data } });
    }

    async function device(accountId: string) {
        const bearer = await createAccountTokenForTests(accountId, { kind: "account", authority: "present_user" });
        const headers = { authorization: `Bearer ${bearer}` };
        async function cursor() {
            const response = await app.inject({ url: "/v2/cursor", headers });
            expect(response.statusCode).toBe(200);
            return (response.json() as { cursor: number }).cursor;
        }
        async function readChanges(after: number) {
            const response = await app.inject({ url: `/v2/changes?after=${after}`, headers });
            expect(response.statusCode).toBe(200);
            return ChangesResponseSchema.parse(response.json());
        }
        async function readPlan() {
            const response = await app.inject({ url: "/v1/account/plan", headers });
            expect(response.statusCode).toBe(200);
            return AccountPlanResponseV1Schema.parse(response.json());
        }
        return { headers, cursor, readChanges, readPlan };
    }

    function planChanges(page: ChangesResponse) {
        return page.changes.filter(change => change.kind === "account" && change.entityId === ACCOUNT_PLAN_CHANGE_ENTITY_ID);
    }

    it("publishes Always On enrollment and check usage to another open device", async () => {
        const plan = "bundle";
        vi.stubEnv("HAPPIER_PLANS__CONFIG", JSON.stringify({
            v: 1, graceDays: 0, supporter: null, teams: null,
            plans: [{ id: plan, name: "Bundle", prices: [{ interval: "month", amountMinor: 1900, currency: "usd" }],
                limits: { sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null,
                    pinnedSessions: null, artifactStorageBytes: null, includedManagedServers: 1, includedServerMonitors: 1 } }],
            alwaysOn: { planId: plan, managedServers: { polarProductId: randomUUID(), amountMinor: 400 },
                serverMonitors: { polarProductId: randomUUID(), amountMinor: 500 } },
        }));
        try {
            const [account, unrelated] = await Promise.all([createAccount({ plan }), createAccount()]);
            const [actor, observer, stranger] = await Promise.all([device(account.id), device(account.id), device(unrelated.id)]);
            const machine = await db.machine.create({ data: {
                id: randomUUID(), accountId: account.id, installationId: randomUUID(), metadata: "{}", active: true,
            } });
            let cursor = await observer.cursor();
            const unrelatedCursor = await stranger.cursor();
            const offers = async (active: number, enrolled: boolean, publishes = true) => {
                const page = await observer.readChanges(cursor);
                expect(planChanges(page)).toEqual(publishes ? [expect.objectContaining({ hint: { plan: true } })] : []);
                cursor = page.nextCursor;
                expect((await observer.readPlan()).offers?.alwaysOn).toMatchObject({
                    managedServers: { enrolledMachines: enrolled ? [expect.objectContaining({ machineId: machine.id })] : [] },
                    serverMonitors: { active, included: 1, packPriceCents: 500 },
                });
            };
            const enroll = (enabled: boolean, headers = actor.headers) => app.inject({
                method: "POST", url: homeDomainActionPathForMethod(ALWAYS_ON_SERVER_ENROLLMENT_SET_ACTION_ID_V1, "POST"), headers,
                payload: { machineId: machine.id, enabled, termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } },
            });
            const automationId = randomUUID();
            const triggerId = randomUUID();
            const place = (payload: object) => app.inject({
                method: "POST", url: homeDomainActionPathForMethod(HOME_MONITOR_PLACEMENT_SET_ACTION_ID_V1, "POST"), headers: actor.headers,
                payload: { automationId, triggerId, ...payload },
            });
            await offers(0, false, false);
            expect((await place({ placement: "server", startsNothing: true, expectedRevision: null,
                definition: { kind: "daemon_offline", target: { machineId: machine.id },
                    intervalSeconds: 60, timeoutMs: 1_000, consecutiveFailuresBeforeAlerting: 2 },
            })).json()).toMatchObject({ ok: true, revision: 0 });
            await offers(1, false);
            expect((await enroll(true, stranger.headers)).statusCode).toBe(404);
            expect((await enroll(true)).json()).toMatchObject({ ok: true });
            await offers(0, true);
            expect((await enroll(true)).json()).toMatchObject({ ok: true });
            await offers(0, true, false);
            expect((await enroll(false)).json()).toMatchObject({ ok: true });
            await offers(1, false);
            expect((await place({ placement: "disabled", expectedRevision: 0 })).json()).toMatchObject({ ok: true });
            await offers(0, false);
            expect(await stranger.cursor()).toBe(unrelatedCursor);
        } finally {
            vi.unstubAllEnvs();
        }
    });

    async function rejectPlanPublication<T>(mutate: () => Promise<T>): Promise<T> {
        await db.$executeRawUnsafe(`
            CREATE TRIGGER reject_plan_publication BEFORE INSERT ON "AccountChange"
            WHEN NEW."entityId" = '${ACCOUNT_PLAN_CHANGE_ENTITY_ID}'
            BEGIN SELECT RAISE(ABORT, 'fixture rejected plan publication'); END
        `);
        try {
            return await mutate();
        } finally {
            await db.$executeRawUnsafe("DROP TRIGGER reject_plan_publication");
        }
    }

    it.each([
        { url: "/v1/teams/members/remove" },
        { url: "/v1/teams/members/role/set", role: "guest" },
        { url: "/v1/teams/members/suspend" },
        { url: "/v1/teams/archive" },
    ])("publishes the fallback to paid personal Plus on $url", async ({ url, ...mutation }) => {
        const personal = { plan: "plus", planSource: "polar", planRenews: true, planEndsAt: new Date(Date.now() + 86_400_000) };
        const [owner, member, guest] = await Promise.all([createAccount(), createAccount(personal), createAccount(personal)]);
        const team = await db.team.create({ data: { name: "Paid Team", paidSeats: 2 } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: guest.id, role: "guest" } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: "member" } });
        const [actor, observer, guestDevice] = await Promise.all([device(owner.id), device(member.id), device(guest.id)]);
        const [before, beforeGuest] = await Promise.all([observer.cursor(), guestDevice.cursor()]);
        expect((await observer.readPlan()).plan).toMatchObject({ via: "team" });
        expect((await guestDevice.readPlan()).plan).toMatchObject({ via: "account", id: "plus" });

        const payload = { v: 1, teamId: team.id, ...(url === "/v1/teams/archive" ? {} : { membershipId: membership.id }), ...mutation };
        const withdraw = () => app.inject({ method: "POST", url, headers: actor.headers, payload });
        if (url === "/v1/teams/members/remove") {
            expect((await rejectPlanPublication(withdraw)).statusCode).toBeGreaterThanOrEqual(500);
            expect((await observer.readPlan()).plan).toMatchObject({ via: "team" });
            expect(await observer.cursor()).toBe(before);
        }
        expect((await withdraw()).statusCode).toBe(200);
        expect((await observer.readPlan()).plan).toMatchObject({ via: "account", id: "plus", renews: true });
        expect(await db.account.findUniqueOrThrow({ where: { id: member.id } })).toMatchObject(personal);
        const page = await observer.readChanges(before);
        expect(planChanges(page)).toEqual([expect.objectContaining({ hint: { plan: true } })]);
        expect(page.nextCursor).toBe(before + page.changes.length);
        expect(planChanges(await guestDevice.readChanges(beforeGuest))).toEqual([]);
        expect((await withdraw()).statusCode).toBe(200);
        expect(planChanges(await observer.readChanges(page.nextCursor))).toEqual([]);
    });

    it.each([false, true])("publishes a revoked Supporter pass once (independent Contributor: %s)", async contributor => {
        const [account, unrelated] = await Promise.all([createAccount(), createAccount()]);
        const [actor, observer, unrelatedDevice] = await Promise.all([device(account.id), device(account.id), device(unrelated.id)]);
        const code = randomUUID().replaceAll("-", "");
        const grantedAt = Date.now();
        const facts = { number: contributor ? 241 : 240, kind: "supporter_once", grantedAt, recurringActive: false, revokedAt: null };
        const put = (revokedAt: number | null) => app.inject({
            method: "PUT", url: "/v1/account/supporter", headers: actor.headers, payload: { code, facts: { ...facts, revokedAt } },
        });
        expect((await put(null)).statusCode).toBe(200);
        if (contributor) await db.contributorRecord.create({ data: { accountId: account.id, number: 125 } });
        expect((await app.inject({ method: "PUT", url: SUPPORTER_RING_PATH_V1, headers: actor.headers, payload: { visible: true } })).statusCode).toBe(200);
        expect(await observer.readPlan()).toMatchObject({ supporter: { active: true, number: facts.number }, supporterRing: true });
        const [before, beforeUnrelated] = await Promise.all([observer.cursor(), unrelatedDevice.cursor()]);

        if (!contributor) {
            expect((await rejectPlanPublication(() => put(grantedAt + 1))).statusCode).toBeGreaterThanOrEqual(500);
            expect(await observer.readPlan()).toMatchObject({ supporter: { active: true, number: facts.number }, supporterRing: true });
            expect(await observer.cursor()).toBe(before);
        }
        const response = await put(grantedAt + 1);
        expect(response.statusCode).toBe(200);
        const parsed = AccountSupporterResponseV1Schema.safeParse(response.json());
        expect(parsed.success).toBe(true);
        if (parsed.success) expect(parsed.data.record?.revokedAt).toBe(grantedAt + 1);
        expect(await observer.readPlan()).toMatchObject({ supporter: { active: false, number: null }, supporterRing: contributor });
        const page = await observer.readChanges(before);
        expect(planChanges(page)).toEqual([expect.objectContaining({ hint: { plan: true, supporterRing: true } })]);
        expect(page.nextCursor).toBe(before + 1);
        expect((await put(grantedAt + 1)).statusCode).toBe(200);
        expect(await observer.cursor()).toBe(page.nextCursor);
        expect(await unrelatedDevice.cursor()).toBe(beforeUnrelated);
    });

    it.each([
        { settlement: "complete", durationSeconds: 30, monthlySeconds: 30, packSeconds: 0 },
        { settlement: "release", durationSeconds: 75, monthlySeconds: 60, packSeconds: 15 },
        { settlement: "sweep", durationSeconds: 75, monthlySeconds: 60, packSeconds: 15 },
    ])("publishes Voice settlement once through $settlement", async ({ settlement, durationSeconds, monthlySeconds, packSeconds }) => {
        vi.stubEnv("HAPPIER_PLANS__CONFIG", undefined);
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-12-12T12:00:00Z"));
        try {
            const [account, unrelated] = await Promise.all([createAccount(), createAccount()]);
            const [actor, observer, unrelatedDevice] = await Promise.all([device(account.id), device(account.id), device(unrelated.id)]);
            if (packSeconds > 0) await inTx(tx => reconcileVoicePackOrdersInTx(tx, account.id, [{ id: randomUUID(), grantSeconds: 60, refund: null }]));
            const minted = await app.inject({ method: "POST", url: "/v1/voice/token", headers: actor.headers, payload: {} });
            expect(minted.statusCode, minted.statusCode === 200 ? undefined : minted.json().reason).toBe(200);
            const { leaseId, expiresAtMs } = minted.json() as { leaseId: string; expiresAtMs: number };
            const startedAtMs = Date.now();
            const sessionId = randomUUID();
            const callback = (action: string, payload: object) => bridge.inject({
                method: "POST", url: `/internal/voice/leases/${leaseId}/${action}`,
                headers: { authorization: `Bearer ${bridgeSecret}` }, payload: { sessionId, ...payload },
            });
            expect((await callback("claim", {})).statusCode).toBe(200);
            if (settlement === "sweep") {
                vi.setSystemTime(startedAtMs + 30_000);
                expect((await callback("heartbeat", { durationSeconds: 30 })).statusCode).toBe(200);
            }
            vi.setSystemTime(startedAtMs + durationSeconds * 1_000);
            const balance = () => app.inject({ url: "/v1/voice/balance", headers: observer.headers });
            expect((await balance()).json()).toMatchObject({ remainingSeconds: 0, packRemainingSeconds: 0 });
            const [before, beforeUnrelated] = await Promise.all([observer.cursor(), unrelatedDevice.cursor()]);
            let settle: () => Promise<unknown>;
            if (settlement === "sweep") {
                expect((await callback("heartbeat", { durationSeconds })).statusCode).toBe(200);
                vi.setSystemTime(Math.max(expiresAtMs, Date.now() + voiceHeartbeatGraceMs + voiceReconnectWindowMs));
                settle = () => sweepHostedVoiceLeases();
            } else {
                expect((await callback("close", { durationSeconds, startedAtMs, endedAtMs: Date.now() })).statusCode).toBe(200);
                const requestSettlement = () => app.inject({
                    method: "POST", url: `/v1/voice/session/${settlement}`, headers: actor.headers,
                    payload: settlement === "complete" ? { leaseId, providerConversationId: sessionId } : { leaseId },
                });
                if (settlement === "release") {
                    const failed = await rejectPlanPublication(requestSettlement);
                    expect(failed.statusCode).toBe(503);
                    expect(failed.json()).toMatchObject({ ok: false, reason: "upstream_error" });
                    expect(await db.voiceConversation.findUnique({ where: { leaseId } })).toBeNull();
                    expect(await db.voicePackCreditEntry.findUnique({ where: { key: `voice:lease:${leaseId}` } })).toBeNull();
                    expect((await balance()).json()).toMatchObject({ remainingSeconds: 0, packRemainingSeconds: 0 });
                    expect(await observer.cursor()).toBe(before);
                }
                settle = async () => {
                    const response = await requestSettlement();
                    expect(response.statusCode).toBe(200);
                    expect(response.json()).toMatchObject({ ok: true });
                };
            }
            await settle();
            expect(await db.voiceConversation.findUniqueOrThrow({ where: { leaseId } })).toMatchObject({ durationSeconds, billedUnits: monthlySeconds });
            const debit = await db.voicePackCreditEntry.findUnique({ where: { key: `voice:lease:${leaseId}` } });
            expect(debit?.seconds ?? 0).toBe(packSeconds ? -packSeconds : 0);
            const remainingPack = packSeconds ? 60 - packSeconds : 0;
            expect((await balance()).json()).toMatchObject({ remainingSeconds: 60 - monthlySeconds + remainingPack, packRemainingSeconds: remainingPack });
            const page = await observer.readChanges(before);
            expect(planChanges(page)).toEqual([expect.objectContaining({ hint: { plan: true } })]);
            expect(page.nextCursor).toBe(before + 1);
            await settle();
            expect(await observer.cursor()).toBe(page.nextCursor);
            expect(await unrelatedDevice.cursor()).toBe(beforeUnrelated);
        } finally {
            vi.useRealTimers();
            vi.unstubAllEnvs();
        }
    });
});
