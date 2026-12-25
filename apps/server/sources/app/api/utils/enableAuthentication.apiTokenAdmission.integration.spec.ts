import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { AUTHORITY_CEILING_HEADER_V1 } from "@happier-dev/protocol";
import type { Server } from "socket.io";

import { auth } from "@/app/auth/auth";
import { getAccountSessionSocketRoom } from "@/app/api/socketRooms";
import { resolveCurrentSessionMachineFromServer } from "@/app/api/socket/externalActionDispatcher";
import { createSessionPublisherPresence } from "@/app/presence/sessionPublisherPresence";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { createSessionMachineAccessKeyInTx } from "@/app/accessKeys/sessionMachineAccessKeyMutations";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import { enableAuthentication } from "./enableAuthentication";
import type { Fastify as AppFastify } from "../types";
import { preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { executeAdmittedHomeDomainAction } from "@/app/api/routes/actions/executeAdmittedHomeDomainAction";
import { homeDomainActionPathForMethod } from "@/app/api/routes/actions/homeDomainActionRoute";
import { registerHomeRetentionRoutes } from "@/app/api/routes/home/homeRetentionRoutes";
import { sessionPendingRoutes } from "@/app/api/routes/session/pendingRoutes";
import { registerSessionOrganizationRoutes } from "@/app/api/routes/session/registerSessionOrganizationRoutes";
import { SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1 } from "@happier-dev/protocol/sessions/organization/batch";

function createApp() {
    const app = Fastify({ logger: false }) as unknown as AppFastify;
    enableAuthentication(app);

    app.get("/legacy", { preHandler: app.authenticate }, async (request) => ({
        tokenKind: request.authTokenKind,
        authority: request.authAuthority,
    }));
    app.get("/api-token-enabled", {
        config: { allowApiToken: true },
        preHandler: app.authenticate,
    }, async (request) => ({
        tokenKind: request.authTokenKind,
        authority: request.authAuthority,
    }));

    return app;
}

describe("enableAuthentication API-token admission (integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-auth-api-token-admission-",
            initAuth: true,
            env: {
                AUTH_REQUIRED_LOGIN_PROVIDERS: "",
                AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: "0",
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            },
        });
    }, 120_000);

    afterEach(async () => {
        harness.resetEnv();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        await harness.close();
    });

    it("resolves live placement only for PAT operands that rely on a Machine grant", async () => {
        const account = await db.account.create({ data: { publicKey: crypto.randomUUID() } });
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: account.id, metadata: '{}' } });
        const presence = createSessionPublisherPresence();
        const sockets = new Map<string, { data: Record<string, unknown> }>();
        const makeSession = async () => {
            const session = await db.session.create({ data: { accountId: account.id, tag: crypto.randomUUID(), metadata: '{}' } });
            await db.accessKey.create({ data: { accountId: account.id, sessionId: session.id, machineId: machine.id, data: 'opaque' } });
            const socket = { data: {} };
            const registration = await presence.registerPublisher({ socket,
                binding: { accountId: account.id, sessionId: session.id, machineId: machine.id },
                completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
            expect(registration.status).toBe('registered');
            sockets.set(getAccountSessionSocketRoom(account.id, session.id), socket);
            return session.id;
        };
        const ids = await Promise.all([makeSession(), makeSession(), makeSession()]);
        const io = { in: (room: string) => ({ fetchSockets: async () => {
            const socket = sockets.get(room);
            return socket ? [socket] : [];
        } }) } as unknown as Server;
        const app = createApp();
        const resolveMachine: NonNullable<AppFastify['resolveCurrentSessionMachine']> =
            input => resolveCurrentSessionMachineFromServer({ ...input, io, presence });
        app.decorate('resolveCurrentSessionMachine', resolveMachine);
        app.post<{ Params: { sessionId: string } }>('/session/:sessionId', {
            config: { apiTokenSessionAction: 'session.manager.set', restrictedCredentialBinding: {
                scope: 'session', session: 'params.sessionId',
                additionalSessions: [{ field: 'body.managerSessionId', nullable: true },
                    { field: 'body.expectedManagerSessionId', nullable: true }],
            } },
            preHandler: app.authenticate,
        }, async () => ({ ok: true }));
        const label = await preparePlainAccountApiTokenLabel(account.id, "PAT admission");
        const mint = (sessions: string[], machines: string[]) => auth.createApiToken({
            accountId: account.id, tokenId: crypto.randomUUID(), label,
            grant: { v: 1, actions: { families: [], ids: ['session.manager.set'] }, targets: { sessions, machines },
                approve: false, origins: [], models: null, permissionModes: null, create: null },
        });
        try {
            const signed = await mint(ids, []);
            const byMachine = await mint([], [machine.id]);
            const inject = (token: string, managerSessionId: string | null, expectedManagerSessionId: string | null) =>
                app.inject({ method: 'POST', url: `/session/${ids[0]}`, headers: { authorization: `Bearer ${token}` },
                    payload: { managerSessionId, expectedManagerSessionId } });
            expect((await inject(signed.token, null, null)).statusCode).toBe(200);
            const single = await captureSqlTelemetry(() => inject(signed.token, null, null));
            const multi = await captureSqlTelemetry(() => inject(signed.token, ids[1], ids[2]));
            const accepted = await inject(byMachine.token, ids[1], ids[2]);
            const refused = await inject(byMachine.token, ids[1], 'unavailable');
            expect([single.result.statusCode, multi.result.statusCode, accepted.statusCode]).toEqual([200, 200, 200]);
            expect(refused.statusCode).toBe(403);
            expect(refused.json()).toEqual({ error: 'credential_scope_denied' });
            console.info('PAT direct Session scope SQL', [single.summary, multi.summary]);
            expect(single.summary?.sqlCount).toBeGreaterThan(0);
            expect(multi.summary?.sqlCount).toBe(single.summary?.sqlCount);
        } finally {
            await app.close();
            await db.accessKey.deleteMany({ where: { accountId: account.id } });
            await db.session.deleteMany({ where: { accountId: account.id } });
            await db.machine.delete({ where: { id: machine.id } });
        }
    });

    it("denies PATs from legacy routes while retaining terminal access and allowing explicit API-token entrypoints", async () => {
        const account = await db.account.create({
            // Current Account policy, rather than the token's minted floor,
            // decides terminal invocation authority.
            data: { publicKey: "api-token-admission" },
            select: { id: true },
        });
        const [signedToken, terminalToken, pat] = await Promise.all([
            auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" }),
            auth.createToken(account.id, { session: "terminal-auth-request" }, { signIn: { none: "readiness" }, kind: "terminal", authority: "account_automation" }),
            auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, "PAT admission") }),
        ]);
        const app = createApp();
        await app.ready();

        try {
            const [signedResponse, terminalResponse, legacyPatResponse, enabledPatResponse] = await Promise.all([
                app.inject({
                    method: "GET",
                    url: "/legacy",
                    headers: { authorization: `Bearer ${signedToken}` },
                }),
                app.inject({
                    method: "GET",
                    url: "/legacy",
                    headers: { authorization: `Bearer ${terminalToken}` },
                }),
                app.inject({
                    method: "GET",
                    url: "/legacy",
                    headers: { authorization: `Bearer ${pat.token}` },
                }),
                app.inject({
                    method: "GET",
                    url: "/api-token-enabled",
                    headers: { authorization: `Bearer ${pat.token}` },
                }),
            ]);

            expect(signedResponse.statusCode).toBe(200);
            expect(signedResponse.json()).toEqual({
                tokenKind: "account",
                authority: "present_user",
            });
            expect(terminalResponse.statusCode).toBe(200);
            expect(terminalResponse.json()).toEqual({
                tokenKind: "terminal",
                authority: "present_user",
            });
            expect(legacyPatResponse.statusCode).toBe(403);
            expect(legacyPatResponse.json()).toEqual({ error: "present_user_required" });
            expect(enabledPatResponse.statusCode).toBe(200);
            expect(enabledPatResponse.json()).toEqual({
                tokenKind: "api_token",
                authority: "account_automation",
            });

            // A terminal is person-class, never a PAT; a caller ceiling can only lower it.
            const loweredTerminalResponse = await app.inject({
                method: "GET",
                url: "/legacy",
                headers: { authorization: `Bearer ${terminalToken}`, [AUTHORITY_CEILING_HEADER_V1]: "account_automation" },
            });
            expect(loweredTerminalResponse.statusCode).toBe(200);
            expect(loweredTerminalResponse.json()).toEqual({ tokenKind: "terminal", authority: "account_automation" });
        } finally {
            await app.close();
        }
    });
    it("keeps its typed refusal on a route whose 403 schema describes only its own errors", async () => {
        const account = await db.account.create({ data: { publicKey: crypto.randomUUID() } });
        const [signedToken, pat] = await Promise.all([
            auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" }),
            auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, "PAT refusal") }),
        ]);
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        registerHomeRetentionRoutes(app);
        app.post("/action", { config: { allowApiToken: true }, preHandler: app.authenticate }, async request =>
            executeAdmittedHomeDomainAction(app, request, "home.retention.dryRun", {}));
        await app.ready();
        const post = (url: string, token: string) => app.inject({ method: "POST", url, payload: {}, headers: { authorization: `Bearer ${token}` } });
        const dryRun = homeDomainActionPathForMethod("home.retention.dryRun", "POST");
        try {
            const direct = await post(dryRun, pat.token);
            expect([direct.statusCode, direct.json()]).toEqual([403, { error: "present_user_required" }]);
            // No grant names the Action in this call, so the route's own rule for tokens stands.
            expect((await post("/action", pat.token)).json()).toMatchObject({ ok: false, errorCode: "present_user_required" });
            // The route's own refusal still goes through its declared schema.
            const ordinary = await post(dryRun, signedToken);
            expect([ordinary.statusCode, ordinary.json()]).toEqual([403, { error: "home_governance_forbidden" }]);
        } finally {
            await app.close();
        }
    });

    it("takes a message for a stopped Session from a token that names only the Session's computer", async () => {
        const account = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const [own, other] = await Promise.all([0, 1].map(() => db.machine.create({ data: {
            id: crypto.randomUUID(), accountId: account.id, installationId: crypto.randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'studio', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } }, operationProtocolCapabilitiesRevision: 1 } })));
        const session = await db.session.create({ data: { accountId: account.id, tag: crypto.randomUUID(), metadata: '{}',
            encryptionMode: 'plain', active: false } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: account.id, sessionId: session.id,
            machineId: own!.id, data: 'opaque' }))).toMatchObject({ ok: true });
        await db.session.update({ where: { id: session.id }, data: { publisherGeneration: 1n, runtimeMachineTarget: {
            homeId: await getOrCreateServerIdentityId(process.env), accountId: account.id, sessionId: session.id,
            machineId: own!.id, installationId: own!.installationId! } } });
        const label = await preparePlainAccountApiTokenLabel(account.id, "Stopped Session");
        const mint = (machineId: string, id = 'session.message.send') => auth.createApiToken({
            accountId: account.id, tokenId: crypto.randomUUID(), label,
            grant: { v: 1, actions: { families: [], ids: [id] as never }, targets: { sessions: [], machines: [machineId] },
                approve: false, origins: [], models: null, permissionModes: null, create: null },
        });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        // Nobody is present for a stopped Session.
        app.resolveCurrentSessionMachine = async () => null;
        sessionPendingRoutes(app);
        await app.ready();
        const send = (token: string) => app.inject({ method: 'POST', url: `/v2/sessions/${session.id}/pending`,
            headers: { authorization: `Bearer ${token}` },
            payload: { localId: crypto.randomUUID(), messageRole: 'user', content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Go on' } } } } });
        try {
            const taken = await send((await mint(own!.id)).token);
            expect(taken.statusCode, taken.body).toBe(200);
            for (const token of [await mint(other!.id), await mint(own!.id, 'session.transcript.get')]) {
                const refused = await send(token.token);
                expect([refused.statusCode, refused.json()]).toEqual([403, { error: 'credential_scope_denied' }]);
            }
            expect(await db.sessionPendingMessage.count({ where: { sessionId: session.id } })).toBe(1);
        } finally {
            await app.close();
            await db.accessKey.deleteMany({ where: { accountId: account.id } });
            await db.session.deleteMany({ where: { accountId: account.id } });
            await db.machine.deleteMany({ where: { accountId: account.id } });
        }
    });

    it("admits a batch organization request only when the PAT grants the op's Action on every listed Session", async () => {
        const account = await db.account.create({ data: { publicKey: crypto.randomUUID() } });
        const [a, b] = await Promise.all([0, 1].map(() => db.session.create({
            data: { accountId: account.id, tag: crypto.randomUUID(), metadata: '{}' }, select: { id: true } })));
        const label = await preparePlainAccountApiTokenLabel(account.id, "PAT batch admission");
        const mint = (actionIds: string[], sessions: string[]) => auth.createApiToken({
            accountId: account.id, tokenId: crypto.randomUUID(), label,
            grant: { v: 1, actions: { families: [], ids: actionIds as never }, targets: { sessions, machines: [] },
                approve: false, origins: [], models: null, permissionModes: null, create: null },
        });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        registerSessionOrganizationRoutes(app);
        await app.ready();
        const pin = (token: string, sessionIds: string[]) => app.inject({ method: 'POST', url: SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1,
            headers: { authorization: `Bearer ${token}` }, payload: { sessionIds, op: { kind: 'pin', request: { pinned: true } } } });
        try {
            const onlyA = await mint(['session.organization.pin.set'], [a!.id]);
            const partial = await pin(onlyA.token, [a!.id, b!.id]);
            // All-or-nothing: one ungranted operand refuses the whole request with the existing shape.
            expect(partial.statusCode).toBe(403);
            expect(partial.json()).toEqual({ error: 'credential_scope_denied' });
            expect(await db.sessionPin.count({ where: { accountId: account.id } })).toBe(0);

            const wrongAction = await mint(['session.tags.set'], [a!.id, b!.id]);
            const mismatched = await pin(wrongAction.token, [a!.id, b!.id]);
            expect(mismatched.statusCode).toBe(403);
            expect(await db.sessionPin.count({ where: { accountId: account.id } })).toBe(0);

            const both = await mint(['session.organization.pin.set'], [a!.id, b!.id]);
            const admitted = await pin(both.token, [a!.id, b!.id]);
            expect(admitted.statusCode, admitted.body).toBe(200);
            expect(admitted.json().results.map((result: { sessionId: string; ok: boolean }) => [result.sessionId, result.ok]))
                .toEqual([[a!.id, true], [b!.id, true]]);
            expect(await db.sessionPin.count({ where: { accountId: account.id } })).toBe(2);
        } finally {
            await app.close();
            await db.sessionPin.deleteMany({ where: { accountId: account.id } });
            await db.session.deleteMany({ where: { accountId: account.id } });
        }
    });
});
