import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";

import { db } from "@/storage/db";
import { auth } from "@/app/auth/auth";
import { enableAuthentication } from "../../utils/enableAuthentication";
import { createAppCloseTracker } from "../../testkit/appLifecycle";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { pushRoutes } from "./pushRoutes";
import { eventRouter } from '@/app/events/eventRouter';
import { registerAccountSignInRoutes } from "../auth/registerAccountSignInRoutes";
import { createReleasedTokenGenerator } from "../../../../../../../packages/privacy-kit/src/modules/tokens/releasedToken.testkit";
import { ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1, ACCOUNT_SIGN_INS_REVOKE_LEGACY_HTTP_PATH_V1 } from "@happier-dev/protocol/auth/accountSignIns";

const diagnosticSend = vi.hoisted(() => vi.fn(async (messages: unknown[]) => messages.map((): { status: string; id?: string; details?: { error: string } } => ({ status: 'ok', id: 'ticket' }))));
// Only Expo's network boundary is replaced; authentication, SQLite, route selection,
// payload construction and the canonical Account push transport remain real.
vi.mock('expo-server-sdk', () => ({ Expo: class {
    static isExpoPushToken(token: unknown) { return typeof token === 'string' && token.startsWith('ExponentPushToken['); }
    chunkPushNotifications(messages: unknown[]) { return [messages]; }
    sendPushNotificationsAsync = diagnosticSend;
} }));
const { trackApp, closeTrackedApps } = createAppCloseTracker();

function createTestApp() {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as any;
    enableAuthentication(typed);
    pushRoutes(typed);
    registerAccountSignInRoutes(typed);
    return trackApp(typed);
}

describe("pushRoutes (clientServerUrl) (integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-push-clientServerUrl-",
            initAuth: true,
            initEncrypt: true,
        });
    }, 120_000);

    afterEach(async () => {
        eventRouter.clearIo();
        await closeTrackedApps();
        harness.resetEnv();
        vi.unstubAllGlobals();
        await db.accountPushToken.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        await harness.close();
    });

    it('projects only the authenticated Account’s activity delivery demand and publishes token changes', async () => {
        const app = createTestApp();
        const account = await db.account.create({ data: { publicKey: 'pk_delivery_presence_owner' } });
        const other = await db.account.create({ data: { publicKey: 'pk_delivery_presence_other' } });
        const credential = await auth.createToken(account.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${credential}` };
        const empty = { workflowReceivers: false, personalSources: false, pushTokens: false,
            emptyNotificationChannelCatalogRevision: null, muteScopes: [] };
        await db.accountPushToken.create({ data: { accountId: other.id, token: 'ExponentPushToken[other]' } });
        const read = () => app.inject({ method: 'GET', url: '/v2/account/activity-delivery-presence', headers });
        const initial = await read();
        expect(initial.statusCode).toBe(200);
        expect(initial.json()).toEqual(empty);

        const token = 'ExponentPushToken[new]';
        expect((await app.inject({ method: 'POST', url: '/v1/push-tokens', headers, payload: { token } })).statusCode).toBe(200);
        expect((await read()).json()).toEqual({ ...empty, pushTokens: true });
        const change = await db.accountChange.findFirstOrThrow({ where: { accountId: account.id, entityId: 'push-registrations' } });

        const clientServerUrl = 'https://updated-registration.test';
        const update = () => app.inject({ method: 'POST', url: '/v1/push-tokens', headers, payload: { token, clientServerUrl } });
        expect((await update()).statusCode).toBe(200);
        const changedLink = await db.accountChange.findFirstOrThrow({ where: { accountId: account.id, entityId: 'push-registrations' } });
        expect(changedLink.cursor).toBeGreaterThan(change.cursor);
        expect((await update()).statusCode).toBe(200);
        expect((await db.accountChange.findFirstOrThrow({ where: { accountId: account.id, entityId: 'push-registrations' } })).cursor)
            .toBe(changedLink.cursor);

        expect((await app.inject({ method: 'DELETE', url: `/v1/push-tokens/${encodeURIComponent(token)}`, headers })).statusCode).toBe(200);
        expect((await read()).json()).toEqual(empty);
        const deletion = await db.accountChange.findFirstOrThrow({ where: { accountId: account.id, entityId: 'push-registrations' } });
        expect(deletion.cursor).toBeGreaterThan(changedLink.cursor);
    });

    it('binds each registration to its sign-in and deletes it with that sign-in (one revocation rule)', async () => {
        const app = createTestApp();
        const account = await db.account.create({ data: { publicKey: 'pk_sign_in_bound_push' } });
        const signedIn = async () => {
            const before = new Set((await db.accountSignIn.findMany({ where: { accountId: account.id }, select: { id: true } })).map(row => row.id));
            const credential = await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
            const created = (await db.accountSignIn.findMany({ where: { accountId: account.id }, select: { id: true } }))
                .find(row => !before.has(row.id));
            return { headers: { authorization: `Bearer ${credential}` }, signInId: created!.id };
        };
        const phoneA = await signedIn();
        const phoneB = await signedIn();
        const idle = await signedIn();
        const generator = await createReleasedTokenGenerator({ service: 'handy', seed: process.env.HANDY_MASTER_SECRET! });
        const legacy = { authorization: `Bearer ${await generator.new({ user: account.id })}` };
        const register = async (headers: Record<string, string>, token: string) =>
            expect((await app.inject({ method: 'POST', url: '/v1/push-tokens', headers, payload: { token } })).statusCode).toBe(200);
        const tokens = async () => Object.fromEntries((await db.accountPushToken.findMany({
            where: { accountId: account.id }, select: { token: true, signInId: true },
        })).map(row => [row.token, row.signInId]));
        const cursor = async () => (await db.accountChange.findFirst({
            where: { accountId: account.id, entityId: 'push-registrations' }, select: { cursor: true },
        }))?.cursor ?? 0;

        await register(phoneA.headers, 'ExponentPushToken[a]');
        await register(phoneB.headers, 'ExponentPushToken[b]');
        await register(legacy, 'ExponentPushToken[legacy]');
        // A row written before the binding existed is bound by its device's next registration.
        await db.accountPushToken.create({ data: { accountId: account.id, token: 'ExponentPushToken[pre-binding]' } });
        await register(phoneB.headers, 'ExponentPushToken[pre-binding]');
        expect(await tokens()).toEqual({
            'ExponentPushToken[a]': phoneA.signInId,
            'ExponentPushToken[b]': phoneB.signInId,
            'ExponentPushToken[legacy]': null,
            'ExponentPushToken[pre-binding]': phoneB.signInId,
        });

        const revoke = (signInId: string) => app.inject({
            method: 'POST', url: ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1, headers: phoneB.headers, payload: { signInId },
        });
        const beforeIdleRevoke = await cursor();
        expect((await revoke(idle.signInId)).statusCode).toBe(200);
        expect(await cursor()).toBe(beforeIdleRevoke);

        expect((await revoke(phoneA.signInId)).statusCode).toBe(200);
        expect(await tokens()).toEqual({
            'ExponentPushToken[b]': phoneB.signInId,
            'ExponentPushToken[legacy]': null,
            'ExponentPushToken[pre-binding]': phoneB.signInId,
        });
        const afterSignInRevoke = await cursor();
        expect(afterSignInRevoke).toBeGreaterThan(beforeIdleRevoke);

        expect((await app.inject({
            method: 'POST', url: ACCOUNT_SIGN_INS_REVOKE_LEGACY_HTTP_PATH_V1, headers: phoneB.headers, payload: {},
        })).statusCode).toBe(200);
        expect(await tokens()).toEqual({
            'ExponentPushToken[b]': phoneB.signInId,
            'ExponentPushToken[pre-binding]': phoneB.signInId,
        });
        const afterLegacyRevoke = await cursor();
        expect(afterLegacyRevoke).toBeGreaterThan(afterSignInRevoke);

        await auth.signOutEverywhere(account.id);
        expect(await tokens()).toEqual({});
        expect(await cursor()).toBeGreaterThan(afterLegacyRevoke);
    });

    it('sends a deliberate diagnostic only to the addressed authenticated registration', async () => {
        diagnosticSend.mockClear();
        const app = createTestApp();
        const account = await db.account.create({ data: { publicKey: 'pk_diagnostic_owner' } });
        const other = await db.account.create({ data: { publicKey: 'pk_diagnostic_other' } });
        const credential = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${credential}` };
        const registration = await db.accountPushToken.create({ data: { accountId: account.id, token: 'ExponentPushToken[diagnostic]', clientServerUrl: 'https://diagnostic-home.test' } });
        const foreign = await db.accountPushToken.create({ data: { accountId: other.id, token: 'ExponentPushToken[foreign]' } });
        const send = (id: string, payload = {}) => app.inject({ method: 'POST', url: `/v1/push-tokens/${id}/test`, headers, payload });
        const accepted = await send(registration.id);
        expect(accepted.statusCode).toBe(200);
        expect(accepted.json()).toEqual({ status: 'accepted' });
        expect(diagnosticSend.mock.calls[0]?.[0]).toEqual([expect.objectContaining({ to: registration.token, title: 'Happier notification test' })]);
        expect((await send(foreign.id)).json()).toEqual({ status: 'not_registered' });
        expect((await send('missing')).json()).toEqual({ status: 'not_registered' });
        expect((await send(registration.id, { to: foreign.token, body: 'Caller text' })).statusCode).toBe(400);
        expect(diagnosticSend).toHaveBeenCalledTimes(1);
    });

    it.each(['MessageTooBig', 'InvalidCredentials'])('reports a known service failure without claiming delivery: %s', async error => {
        diagnosticSend.mockResolvedValueOnce([{ status: 'error', details: { error } }]);
        const app = createTestApp();
        const account = await db.account.create({ data: { publicKey: `pk_diagnostic_${error}` } });
        const credential = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const registration = await db.accountPushToken.create({ data: { accountId: account.id, token: 'ExponentPushToken[diagnostic]' } });
        const result = await app.inject({ method: 'POST', url: `/v1/push-tokens/${registration.id}/test`, headers: { authorization: `Bearer ${credential}` }, payload: {} });
        expect(result.statusCode).toBe(200);
        expect(result.json()).toEqual({ status: error === 'InvalidCredentials' ? 'invalid_credentials' : 'rejected' });
    });

    it('filters only opted-in focused-account alert requests and fails open on unavailable focus', async () => {
        const app = createTestApp();
        const account = await db.account.create({ data: { publicKey: 'pk_focus_push' } });
        const credential = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${credential}` };
        const token = 'ExponentPushToken[focus]';
        await app.inject({ method: 'POST', url: '/v1/push-tokens', headers, payload: { token } });
        let focused = true;
        let unavailable = false;
        eventRouter.setIo({ to: () => ({ emit() {}, disconnectSockets() {} }), in: (room) => ({ fetchSockets: async () => {
            if (unavailable) throw new Error('adapter unavailable');
            return room === `user-scoped:${account.id}`
                ? [{ id: 'focus', data: { userId: account.id, clientType: 'user-scoped', clientPurpose: 'sync', uiFocus: { computer: true, focused } } }]
                : [];
        } }) });
        const read = (optIn = true) => app.inject({ method: 'GET', headers,
            url: `/v1/push-tokens${optIn ? '?suppressIfComputerFocused=1' : ''}` });
        expect((await read(false)).json().tokens).toHaveLength(1);
        expect((await read()).json()).toEqual({ tokens: [], suppressedByFocusedComputer: true });
        focused = false;
        expect((await read()).json().tokens).toHaveLength(1);
        focused = true; unavailable = true;
        expect((await read()).json().tokens).toHaveLength(1);
    });

    it("stores and returns clientServerUrl for each push token", async () => {
        const app = createTestApp();
        const account = await db.account.create({ data: { publicKey: "pk_push_1" } });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });

        const post = await app.inject({
            method: "POST",
            url: "/v1/push-tokens",
            headers: { authorization: `Bearer ${token}` },
            payload: { token: "ExponentPushToken[test-1]", clientServerUrl: "http://lan.example.test:3005/" },
        });
        expect(post.statusCode).toBe(200);

        const current = await db.accountPushToken.findFirstOrThrow({ where: { accountId: account.id } });
        const oldTimestamp = new Date(1);
        await db.accountPushToken.update({ where: { id: current.id }, data: { updatedAt: oldTimestamp } });
        const repeated = await app.inject({
            method: "POST", url: "/v1/push-tokens",
            headers: { authorization: `Bearer ${token}` },
            payload: { token: current.token, clientServerUrl: "http://lan.example.test:3005" },
        });
        expect(repeated.json()).toEqual({ success: true });
        expect(await db.accountPushToken.findUniqueOrThrow({ where: { id: current.id } }))
            .toMatchObject({ updatedAt: oldTimestamp, clientServerUrl: current.clientServerUrl });

        const get = await app.inject({
            method: "GET",
            url: "/v1/push-tokens",
            headers: { authorization: `Bearer ${token}` },
        });
        expect(get.statusCode).toBe(200);

        const body = get.json() as any;
        expect(body.tokens).toHaveLength(1);
        expect(body.tokens[0]).toMatchObject({
            token: "ExponentPushToken[test-1]",
            clientServerUrl: "http://lan.example.test:3005",
        });
    });

    it("negotiates remote enrollment and rejects a stale registration after token deletion and recreation", async () => {
        process.env.HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED = "true";
        const app = createTestApp();
        const account = await db.account.create({ data: { publicKey: "pk_push_remote" } });
        const credential = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
        const headers = { authorization: `Bearer ${credential}` };
        const token = "ExponentPushToken[remote]";
        const ordinary = () => app.inject({ method: "POST", url: "/v1/push-tokens", headers, payload: { token } });
        const projection = () => app.inject({ method: "GET", url: "/v1/push-tokens?projectionVersion=2", headers });
        await ordinary();
        const initial = (await projection()).json();
        expect(initial).toMatchObject({ v: 2, accountRemoteAlerts: { settingsVersion: 0, status: "disabled" }, tokens: [{ remoteAlerts: null }] });
        const policy = { v: 1, enabled: true, nativeConsumer: "ios_service_extension_v1", quietHoursOverride: { mode: "account" },
            foregroundBehavior: "account", previewCeiling: "status_only", soundVolume: 1 };
        const enroll = () => app.inject({ method: "POST", url: "/v1/push-tokens", headers,
            payload: { token, remoteAlerts: { registrationId: initial.tokens[0].id, policy } } });
        expect((await enroll()).statusCode).toBe(200);
        await ordinary();
        expect((await projection()).json().tokens[0].remoteAlerts).toEqual(policy);
        expect((await app.inject({ method: "GET", url: "/v1/push-tokens", headers })).json().tokens[0]).not.toHaveProperty("remoteAlerts");
        await app.inject({ method: "DELETE", url: `/v1/push-tokens/${encodeURIComponent(token)}`, headers });
        await ordinary();
        expect((await enroll()).statusCode).toBe(404);
        expect((await projection()).json().tokens[0].remoteAlerts).toBeNull();
    });

    it("keeps ordinary push registration active but refuses remote enrollment when Session Follow is disabled", async () => {
        process.env.HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED = "false";
        const app = createTestApp();
        const account = await db.account.create({ data: { publicKey: "pk_push_remote_off" } });
        const credential = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
        const headers = { authorization: `Bearer ${credential}` };
        const token = "ExponentPushToken[remote-off]";
        expect((await app.inject({ method: "POST", url: "/v1/push-tokens", headers, payload: { token } })).statusCode).toBe(200);
        const row = await db.accountPushToken.findUniqueOrThrow({ where: { accountId_token: { accountId: account.id, token } } });

        const enrollment = await app.inject({
            method: "POST",
            url: "/v1/push-tokens",
            headers,
            payload: { token, remoteAlerts: { registrationId: row.id, policy: {
                v: 1, enabled: true, nativeConsumer: "ios_service_extension_v1",
                quietHoursOverride: { mode: "account" }, foregroundBehavior: "account",
                previewCeiling: "status_only", soundVolume: 1,
            } } },
        });
        expect(enrollment.statusCode).toBe(404);
        expect((await app.inject({ method: "GET", url: "/v1/push-tokens?projectionVersion=2", headers })).json())
            .not.toHaveProperty("accountRemoteAlerts");
        expect((await db.accountPushToken.findUniqueOrThrow({ where: { id: row.id } })).remoteAlerts).toBeNull();
    });

    it("returns clientServerUrl=null when the client hint is invalid", async () => {
        const app = createTestApp();
        const account = await db.account.create({ data: { publicKey: "pk_push_2" } });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });

        const post = await app.inject({
            method: "POST",
            url: "/v1/push-tokens",
            headers: { authorization: `Bearer ${token}` },
            payload: { token: "ExponentPushToken[test-2]", clientServerUrl: "not a url" },
        });
        expect(post.statusCode).toBe(200);

        const get = await app.inject({
            method: "GET",
            url: "/v1/push-tokens",
            headers: { authorization: `Bearer ${token}` },
        });
        expect(get.statusCode).toBe(200);

        const body = get.json() as any;
        expect(body.tokens).toHaveLength(1);
        expect(body.tokens[0]).toMatchObject({
            token: "ExponentPushToken[test-2]",
            clientServerUrl: null,
        });
    });
});
