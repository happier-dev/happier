import { captureSqliteTransactionModes, observeSqliteRequests, selectsField } from "@/testkit/observeSqliteRequests";
import Fastify, { type InjectOptions } from "fastify";
import { createApiServer } from "../../apiServer";
import type { Fastify as HomeApi } from "../../types";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { enableSchemaValidation } from "../../utils/enableSchemaValidation";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Server as SocketServer } from 'socket.io';
import { io as connectSocket } from 'socket.io-client';

import { auth } from "@/app/auth/auth";
import { createFileHomeConnectionDescriptorContinuityStore, createSimpleCacheHomeConnectionDescriptorContinuityStore, HOME_CONNECTION_DESCRIPTOR_CONTINUITY_CACHE_KEY, HOME_CONNECTION_DESCRIPTOR_PUBLISHED_CACHE_KEY, type HomeConnectionDescriptorContinuityStore } from "@/app/features/homeConnectionDescriptorContinuity";
import { readHomeConnectionDescriptor, resetHomeConnectionDescriptorRevisionOwnerForTests } from "@/app/features/homeConnectionDescriptorPublication";
import { featuresRoutes } from "../features/featuresRoutes";
import { FEATURE_ENV_KEYS } from "@/app/features/catalog/featureEnvSchema";
import type { AuthEmailMessage } from "@/app/auth/email/authEmailDelivery";
import { registerSignInPolicyEviction } from "@/app/auth/signInPolicyEviction";
import { encryptString } from "@/modules/encrypt";
import { createPerSendAuthEmailDelivery } from "@/app/auth/email/resolveAuthEmailDelivery";
import { createIdentityProviderInstanceInTx } from "@/app/auth/providers/managed/identityProviderInstanceLifecycle";
import { SERVER_CONFIG_REGISTRY } from "@/config/serverConfigRegistry";
import { registerMtlsAuthRoutes } from "@/app/auth/providers/mtls/registerMtlsAuthRoutes";
import { readMtlsRequestEvidence } from "@/app/auth/providers/mtls/mtlsIdentity";
import { admitCertificateGatewayRequest } from "@/app/net/requestIngress";
import { refreshAuthDiagnosticsLogsFlag, resetDiagnosticsFlagsForTests } from "@/app/home/settings/authDiagnosticsFlag";
import { eventRouter } from '@/app/events/eventRouter';
import { readHomeConfigEnv, readStoredHomeSettingsForStartup, setHomeSettings } from "@/app/home/settings/homeSettings";
import { HOME_IROH_RELAY_POLICY_ENV_KEY, HOME_IROH_RELAY_URLS_ENV_KEY } from "@/app/iroh/homeIrohEndpointConfig";
import { logger } from '@/utils/logging/log';
import { enableServeUi } from '../../utils/enableServeUi';
import { bugReportDiagnosticsRoutes } from '../diagnostics/bugReportDiagnosticsRoutes';
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

import { createAppCloseTracker } from "../../testkit/appLifecycle";
import { resolveApiTrustProxy } from "../../utils/apiProxyTrust";
import { enableAuthentication } from "../../utils/enableAuthentication";
import { homeGovernanceRoutes } from "./homeGovernanceRoutes";
import { registerHomeSettingsRoutes } from "./homeSettingsRoutes";
import { registerHomeReachabilityRoutes } from './homeReachabilityRoutes';
import { registerHomeRetentionRoutes } from './homeRetentionRoutes';
import { homeDomainActionPathForMethod } from '../actions/homeDomainActionRoute';
import { registerExternalActionRoutes } from '../actions/registerExternalActionRoutes';
import { resolveRateLimitEnvKeysForId } from '../../utils/apiRateLimitDefaults';
import { applyStartupHomeEnvToProcess, buildStartupHomeEnv, clearRuntimeHomeBaseEnv, freezeRuntimeHomeBaseEnv, loadStartupHomeEnv } from '@/app/home/settings/startupHomeEnv';
import { registerHolderHomeDescriptorRefresh, startSocket } from '../../socket';
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { readPlansConfig } from '@/app/plans/plansConfig';
import { registerHomePlanEditorRoutes } from '@/app/plans/registerHomePlanEditorRoutes';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { HOME_ACCOUNT_PAGE_LIMIT_DEFAULT_V1, HomeAuditListResultV1Schema, HomePlansEditorPreviewV1Schema, HomePlansEditorReadV1Schema, HomeMtlsMappingReviewV1Schema, HomeSettingsInvalidErrorV1Schema, HomeSettingsProjectionV1Schema } from '@happier-dev/protocol/home/governance';
import { FeaturesResponseSchema } from "@happier-dev/protocol/features/payload/featuresResponseSchema";
import { SESSION_ORGANIZATION_MAX_PINNED_SESSIONS } from '@happier-dev/protocol/sessions/organization/constants';
import { PASSWORD_ENVELOPE_WRITER_PROFILE_V1 } from '@happier-dev/protocol';

// GitHub is faked through the global fetch stub.
vi.mock("@/app/net/outboundIdentityFetch", () => import("@/testkit/outboundFetchViaGlobalFetch"));

const { trackApp, closeTrackedApps } = createAppCloseTracker();
const sqliteStatements: string[] = [];

const PASSWORD = "route-smtp-password";
const sent: Array<Readonly<{ kind: AuthEmailMessage["kind"]; to: string; password: string | null; host: string }>> = [];

/**
 * The composed per-send delivery over the Home overlay, with only the SMTP socket replaced: the
 * transport records the configuration it was built from for the message it sends.
 */
function createTestApp(
    ingress: "ordinary" | "certificate_gateway" = "ordinary",
    homeConnectionDescriptorContinuityStore?: HomeConnectionDescriptorContinuityStore,
) {
    const app = ingress === "certificate_gateway" ? createApiServer() : Fastify({ logger: false });
    // Both apps satisfy the route's base logger contract. Fastify's concrete logger generic is invariant.
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as HomeApi;
    enableSchemaValidation(typed);
    enableAuthentication(typed);
    homeGovernanceRoutes(typed);
    if (homeConnectionDescriptorContinuityStore) featuresRoutes(typed, { homeConnectionDescriptorContinuityStore });
    registerHomeSettingsRoutes(typed, {
        homeConnectionDescriptorContinuityStore,
        authEmailDelivery: createPerSendAuthEmailDelivery({
            readEnv: readHomeConfigEnv,
            createSmtpTransport: (config) => ({
                async send(envelope) {
                    sent.push({ kind: "mail_delivery_test", to: envelope.to, password: config.password, host: config.host });
                },
            }),
        }),
    });
    registerHomePlanEditorRoutes(typed);
    return trackApp(typed);
}

let harness: LightSqliteHarness;
let sequence = 0;

async function createAccount(homeRole: "owner" | "admin" | "member"): Promise<Readonly<{ accountId: string; token: string }>> {
    sequence += 1;
    const account = await db.account.create({
        data: { publicKey: `pk_home_settings_${sequence}`, encryptionMode: "plain", homeRole },
        select: { id: true },
    });
    const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" },
        kind: "account",
        authority: "present_user",
        authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
    });
    return { accountId: account.id, token };
}

async function post(app: ReturnType<typeof createTestApp>, url: string, token: string, payload: InjectOptions["payload"]) {
    return await app.inject({ method: "POST", url, headers: { authorization: `Bearer ${token}` }, payload });
}

function readForwardedIdentity(email: string, upn = "operator@directory.example.test") {
    const gatewayAddress = "192.0.2.10";
    const env = {
        HAPPIER_SERVER_TRUST_PROXY: gatewayAddress,
        HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
        HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
    };
    const socket = new Socket();
    Object.defineProperty(socket, "remoteAddress", { value: gatewayAddress });
    const request = { socket };
    const trustGateway = resolveApiTrustProxy(env);
    if (typeof trustGateway !== "function") throw new Error("Expected a trusted certificate gateway");
    admitCertificateGatewayRequest(request, trustGateway);
    const evidence = readMtlsRequestEvidence({ request, env, headers: {
        "x-happier-client-cert-email": email,
        "x-happier-client-cert-upn": upn,
    } });
    if (evidence.status !== "recognized") throw new Error(`Expected certificate evidence, got ${evidence.status}`);
    return evidence.identity;
}

beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: "happier-home-settings-routes-",
        initAuth: true,
        initEncrypt: true,
        initFiles: true,
        onSqliteStatementAttempt: (statement) => sqliteStatements.push(statement),
    });
}, 120_000);
afterAll(async () => await harness.close());
afterEach(async () => {
    vi.unstubAllEnvs();
    await closeTrackedApps();
    sent.length = 0;
    await db.homeAdministrationEvent.deleteMany({});
    await db.homeSettings.deleteMany({});
    resetDiagnosticsFlagsForTests();
    await db.managedMachine.deleteMany({});
    await db.artifact.deleteMany({});
    await db.account.deleteMany({});
});

describe("Home settings routes", () => {
    it.each(["deployment", "home"] as const)("refuses Off with %s relay addresses and keeps the revision", async (source) => {
        const policyKey = HOME_IROH_RELAY_POLICY_ENV_KEY;
        const urlsKey = HOME_IROH_RELAY_URLS_ENV_KEY;
        const url = "https://relay.example.test";
        vi.stubEnv(policyKey, undefined);
        vi.stubEnv(urlsKey, source === "deployment" ? url : undefined);
        const app = createTestApp();
        const owner = await createAccount("owner");
        const read = async () => {
            const response = await post(app, homeDomainActionPathForMethod("home.settings.get", "POST"), owner.token, {});
            expect(response.statusCode).toBe(200);
            return HomeSettingsProjectionV1Schema.parse(response.json());
        };
        const save = (expectedRevision: number, values: Record<string, unknown>) => post(
            app, homeDomainActionPathForMethod("home.settings.set", "POST"), owner.token, { expectedRevision, values },
        );

        if (source === "home") {
            const initial = await read();
            const saved = await save(initial.revision, { [urlsKey]: [url] });
            expect(saved.statusCode).toBe(200);
        }
        const before = await read();
        const urls = before.entries.find(entry => entry.key === urlsKey);
        expect(urls).toMatchObject({ fixed: source === "deployment", value: [url] });

        const refused = await save(before.revision, { [policyKey]: "disabled" });
        expect(refused.statusCode).toBe(400);
        expect(HomeSettingsInvalidErrorV1Schema.parse(refused.json())).toMatchObject({
            error: "home_settings_invalid", key: policyKey, reason: "out_of_bounds",
        });
        expect(await read()).toMatchObject({ revision: before.revision, entries: before.entries });

        if (source === "home") {
            const cleared = await save(before.revision, { [policyKey]: "disabled", [urlsKey]: null });
            expect(cleared.statusCode).toBe(200);
            const after = await read();
            expect(after.revision).toBe(before.revision + 1);
            expect(after.entries).toEqual(expect.arrayContaining([
                expect.objectContaining({ key: policyKey, value: "disabled" }),
                expect.objectContaining({ key: urlsKey, value: null }),
            ]));
        }
    });

    it("keeps the first eligible Reach address across competing saves, edits and Reset", async () => {
        vi.stubEnv("HAPPIER_CANONICAL_SERVER_URL", "");
        vi.stubEnv("HAPPIER_PUBLIC_SERVER_URL", "");
        const owner = await createAccount("owner");
        const app = createTestApp();
        const save = (expectedRevision: number, values: Record<string, string | null>) => post(
            app, homeDomainActionPathForMethod("home.settings.set", "POST"), owner.token,
            { expectedRevision, values },
        );
        let revision = 0;
        for (const address of ["https://localhost", "https://127.0.0.1", "https://[::1]",
            "https://192.168.10.1", "https://home.local", "https://100.64.0.1"]) {
            const response = await save(revision, { HAPPIER_PUBLIC_SERVER_URL: address });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json().entries).toContainEqual(expect.objectContaining({
                key: "HAPPIER_CANONICAL_SERVER_URL", value: null,
            }));
            revision = response.json().revision;
        }
        const addresses = ["https://first.tailnet.ts.net/home", "https://second.tailnet.ts.net/home"];
        const results = await Promise.all(addresses.map(address => save(revision, { HAPPIER_PUBLIC_SERVER_URL: address })));
        expect(results.map(response => response.statusCode).sort()).toEqual([200, 409]);
        const winner = results.findIndex(response => response.statusCode === 200);
        const fixed = addresses[winner]!;
        const switched = addresses[1 - winner]!;
        const signInRow = expect.objectContaining({
            key: "HAPPIER_CANONICAL_SERVER_URL", value: fixed, source: "home", fixed: true, editable: "bootstrap",
        });
        expect(results[winner]!.json().entries).toContainEqual(signInRow);
        const changed = await save(revision + 1, { HAPPIER_PUBLIC_SERVER_URL: switched });
        expect(changed.statusCode, changed.body).toBe(200);
        expect(changed.json().entries).toEqual(expect.arrayContaining([signInRow, expect.objectContaining({
            key: "HAPPIER_PUBLIC_SERVER_URL", value: switched,
        })]));
        const forced = await save(revision + 2, { HAPPIER_CANONICAL_SERVER_URL: switched });
        expect(forced.statusCode, forced.body).toBe(400);
        const reset = await save(revision + 2, { HAPPIER_PUBLIC_SERVER_URL: null });
        expect(reset.statusCode, reset.body).toBe(200);
        expect(reset.json().entries).toContainEqual(signInRow);

        vi.stubEnv("HAPPIER_PUBLIC_SERVER_URL", "https://deployment.example.test");
        const read = () => post(app, homeDomainActionPathForMethod("home.settings.get", "POST"), owner.token, {});
        expect((await read()).json().entries).toContainEqual(expect.objectContaining({
            key: "HAPPIER_CANONICAL_SERVER_URL", value: "https://deployment.example.test", source: "deployment",
        }));
        vi.stubEnv("HAPPIER_CANONICAL_SERVER_URL", "https://canonical.example.test");
        expect((await read()).json().entries).toContainEqual(expect.objectContaining({
            key: "HAPPIER_CANONICAL_SERVER_URL", value: "https://canonical.example.test", source: "deployment",
        }));
    });

    it.each(["commits", "fails"] as const)("projects the saved public address when descriptor publication %s", async (publication) => {
        vi.stubEnv("HAPPIER_SERVER_IDENTITY_ID", "srv_testHomePublicAddress");
        vi.stubEnv("HAPPIER_CANONICAL_SERVER_URL", "https://identity.example.test");
        vi.stubEnv("HAPPIER_PUBLIC_SERVER_URL", "");
        resetHomeConnectionDescriptorRevisionOwnerForTests();
        try {
            const addressA = "https://old.example.test";
            const addressB = "https://new.example.test";
            const owner = await createAccount("owner");
            await db.homeSettings.create({ data: { id: "home", revision: 1, values: { HAPPIER_PUBLIC_SERVER_URL: addressA } } });
            const durable = createFileHomeConnectionDescriptorContinuityStore(join(harness.baseDir, `descriptor-${publication}.json`));
            const store = { read: durable.read, write: vi.fn(durable.write) };
            const app = createTestApp("ordinary", store);
            const primed = await app.inject({
                method: "GET", url: "/v1/features/authenticated", headers: { authorization: `Bearer ${owner.token}` },
            });
            expect(primed.statusCode).toBe(200);
            const first = primed.json().homeConnectionDescriptor;
            expect(first.endpoints).toEqual([{ kind: "https", url: addressA }]);
            expect(await durable.read()).toMatchObject({ revision: first.revision });
            expect(store.write).toHaveBeenCalledTimes(1);

            const save = (expectedRevision: number, publicUrl: string) => post(
                app, homeDomainActionPathForMethod("home.settings.set", "POST"), owner.token,
                { expectedRevision, values: { HAPPIER_PUBLIC_SERVER_URL: publicUrl } },
            );
            const equivalentSave = await save(1, addressA + "/");
            expect(equivalentSave.statusCode).toBe(200);
            expect(store.write).toHaveBeenCalledTimes(1);
            if (publication === "fails") store.write.mockRejectedValueOnce(new Error("descriptor store unavailable"));
            const applied = await save(equivalentSave.json().revision, addressB);
            expect(applied.statusCode).toBe(200);
            const publicFeatures = await app.inject({ method: "GET", url: "/v1/features" });
            expect(publicFeatures.statusCode).toBe(200);
            if (publication === "fails") {
                expect(publicFeatures.json()).not.toHaveProperty("homeConnectionDescriptor");
                expect(await durable.read()).toMatchObject({ revision: first.revision });
                expect(store.write).toHaveBeenCalledTimes(2);
                return;
            }

            const current = publicFeatures.json().homeConnectionDescriptor;
            expect(current).toMatchObject({
                canonicalServerUrl: "https://identity.example.test",
                endpoints: [{ kind: "https", url: addressB }],
            });
            expect(current.revision).toBeGreaterThan(first.revision);
            expect(await durable.read()).toMatchObject({ revision: current.revision });
            const equal = await save(applied.json().revision, addressB);
            expect(equal.statusCode).toBe(200);
            expect(equal.json().revision).toBe(applied.json().revision);

            await closeTrackedApps();
            resetHomeConnectionDescriptorRevisionOwnerForTests();
            const restarted = createTestApp("ordinary", store);
            const afterRestart = await restarted.inject({ method: "GET", url: "/v1/features" });
            expect(afterRestart.statusCode).toBe(200);
            expect(afterRestart.json().homeConnectionDescriptor).toEqual(current);
            expect(store.write).toHaveBeenCalledTimes(2);
        } finally {
            resetHomeConnectionDescriptorRevisionOwnerForTests();
        }
    });

    it("publishes an address saved on a Redis Streams follower with the holder's Iroh endpoint", async () => {
        const addressA = "https://old.example.test";
        const addressB = "https://next.example.test";
        const identity = "srv_testFollowerPublicAddress";
        const canonical = "https://identity.example.test";
        const endpoint = { endpointId: "a".repeat(64), relayUrls: ["https://relay.example.test"] };
        vi.stubEnv("HAPPIER_SERVER_IDENTITY_ID", identity);
        vi.stubEnv("HAPPIER_CANONICAL_SERVER_URL", canonical);
        vi.stubEnv("HAPPIER_PUBLIC_SERVER_URL", "");
        vi.stubEnv("HAPPIER_SOCKET_ADAPTER", "redis-streams");
        vi.stubEnv("HAPPIER_HOME_IROH_HOLDER", "");
        const store = createSimpleCacheHomeConnectionDescriptorContinuityStore();
        const owner = await createAccount("owner");
        await db.homeSettings.create({ data: { id: "home", revision: 1, values: { HAPPIER_PUBLIC_SERVER_URL: addressA } } });
        resetHomeConnectionDescriptorRevisionOwnerForTests();
        const holderEnv = {
            HAPPIER_SERVER_IDENTITY_ID: identity, HAPPIER_CANONICAL_SERVER_URL: canonical,
            HAPPIER_PUBLIC_SERVER_URL: addressA, HAPPIER_SOCKET_ADAPTER: "redis-streams", HAPPIER_HOME_IROH_HOLDER: "1",
        };
        const resolveIrohEndpointState = () => ({ status: "active", failureReason: null, snapshot: { endpoint } }) as const;
        const holderSocket = new SocketServer();
        const followerSocket = new SocketServer();
        const holderRefresh = registerHolderHomeDescriptorRefresh({
            io: holderSocket,
            env: holderEnv,
            continuityStore: store,
            resolveEnv: async () => ({ ...await readHomeConfigEnv(), HAPPIER_HOME_IROH_HOLDER: "1" }),
            resolveIrohEndpointState,
        });
        const deliveries: Promise<unknown>[] = [];
        // Replace the cross-node Redis transport only. Each receiver and publication stays real.
        eventRouter.setIo(followerSocket, { broadcastServerSideEvent(event, payload) {
            for (const receive of holderSocket.listeners(event)) deliveries.push(Promise.resolve(receive(payload)));
        } });
        try {
            expect(holderRefresh).not.toBeNull();
            const first = await readHomeConnectionDescriptor({
                env: holderEnv, continuityStore: store, visibility: "authenticated", resolveIrohEndpointState,
            });
            expect(first).toMatchObject({ endpoints: [{ kind: "https", url: addressA }, { kind: "iroh", ...endpoint }] });
            resetHomeConnectionDescriptorRevisionOwnerForTests();
            const follower = createTestApp("ordinary", store);
            const probe = async () => {
                const response = await follower.inject({ method: "GET", url: "/v1/features" });
                expect(response.statusCode).toBe(200);
                return response.json().homeConnectionDescriptor;
            };
            expect(await probe()).toEqual(first);

            const saved = await post(follower, homeDomainActionPathForMethod("home.settings.set", "POST"), owner.token,
                { expectedRevision: 1, values: { HAPPIER_PUBLIC_SERVER_URL: addressB } });
            expect(saved.statusCode).toBe(200);
            await Promise.all(deliveries);
            const updated = await probe();
            expect(updated).toMatchObject({
                canonicalServerUrl: canonical,
                endpoints: [{ kind: "https", url: addressB }, { kind: "iroh", ...endpoint }],
            });
            expect(updated.revision).toBeGreaterThan(first!.revision);
        } finally {
            eventRouter.clearIo();
            holderRefresh?.close();
            resetHomeConnectionDescriptorRevisionOwnerForTests();
            await db.simpleCache.deleteMany({ where: { key: { in: [
                HOME_CONNECTION_DESCRIPTOR_CONTINUITY_CACHE_KEY, HOME_CONNECTION_DESCRIPTOR_PUBLISHED_CACHE_KEY,
            ] } } });
        }
    });

    it('applies socket producer tracing to a connected client and reloads the saved setting at startup', async () => {
        const key = 'HAPPIER_WEB_LATENCY_TRACE';
        const owner = await createAccount('owner');
        const debug = vi.spyOn(logger, 'debug').mockImplementation(() => {});
        const levelEnabled = vi.spyOn(logger, 'isLevelEnabled').mockReturnValue(true);

        async function withSocket(deploymentValue: string | undefined, run: (
            app: ReturnType<typeof createTestApp>, pingAndReadTraces: () => Promise<unknown[]>,
        ) => Promise<void>) {
            vi.stubEnv(key, deploymentValue);
            freezeRuntimeHomeBaseEnv(process.env);
            await refreshAuthDiagnosticsLogsFlag();
            const app = createTestApp();
            const closeSocket = startSocket(app);
            const url = await app.listen({ port: 0, host: '127.0.0.1' });
            const client = connectSocket(url, {
                path: '/v1/updates', transports: ['websocket'], forceNew: true, reconnection: false, autoConnect: false,
                auth: { token: owner.token, clientType: 'user-scoped', clientPurpose: 'sync' },
            });
            try {
                await new Promise<void>((resolve, reject) => {
                    client.once('connect', resolve);
                    client.once('connect_error', reject);
                    client.connect();
                });
                await run(app, async () => {
                    debug.mockClear();
                    sqliteStatements.length = 0;
                    expect(await client.emitWithAck('ping')).toEqual({});
                    expect(sqliteStatements.filter(statement => /\bHomeSettings\b/u.test(statement))).toEqual([]);
                    return debug.mock.calls.flatMap(([entry]) => (
                        entry && typeof entry === 'object' && 'phase' in entry && entry.phase === 'producer.socket.ping'
                            ? [entry] : []
                    ));
                });
            } finally {
                client.disconnect();
                await closeSocket();
                eventRouter.clearIo();
                await app.close();
                clearRuntimeHomeBaseEnv();
                resetDiagnosticsFlagsForTests();
            }
        }

        try {
            await withSocket(undefined, async (app, pingAndReadTraces) => {
                const save = async (expectedRevision: number, enabled: boolean) => {
                    const response = await post(app, '/v1/home/settings/set', owner.token, {
                        expectedRevision, values: { [key]: enabled },
                    });
                    expect(response.statusCode, response.body).toBe(200);
                };

                expect(await pingAndReadTraces()).toHaveLength(0);
                await save(0, true);
                expect(await pingAndReadTraces()).toEqual([expect.objectContaining({ requestId: expect.any(String) })]);
                await save(1, false);
                expect(await pingAndReadTraces()).toHaveLength(0);
                await save(2, true);
            });
            await withSocket(undefined, async (_app, pingAndReadTraces) => {
                expect(await pingAndReadTraces()).toHaveLength(1);
            });
            await withSocket('0', async (app, pingAndReadTraces) => {
                const response = await post(app, '/v1/home/settings/get', owner.token, {});
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json().entries).toContainEqual(expect.objectContaining({
                    key, value: false, source: 'deployment', fixed: true,
                }));
                expect(await pingAndReadTraces()).toHaveLength(0);
            });
        } finally {
            debug.mockRestore();
            levelEnabled.mockRestore();
        }
    });

    it("shows a recorded certificate format separately from its deployment lock", async () => {
        const key = "HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FORMAT";
        vi.stubEnv(key, "nginx_escaped_pem");
        try {
            const owner = await createAccount("owner");
            const app = createTestApp();
            const save = await post(app, "/v1/home/settings/set", owner.token, {
                expectedRevision: 0, values: { [key]: "nginx_escaped_pem" },
            });
            expect(save.statusCode, save.body).toBe(200);
            expect(await db.homeSettings.findUniqueOrThrow({ where: { id: "home" } })).toMatchObject({
                revision: 1, values: { [key]: "nginx_escaped_pem" },
            });
            const read = () => post(app, "/v1/home/settings/get", owner.token, {});
            const entry = async () => (await read()).json().entries.find((row: { key: string }) => row.key === key);
            expect(await entry()).toMatchObject({
                value: "nginx_escaped_pem", source: "deployment", fixed: true, recordedMappingValue: "nginx_escaped_pem",
            });
            vi.stubEnv(key, "rfc9440_client_cert");
            expect(await entry()).toMatchObject({
                value: "rfc9440_client_cert", source: "deployment", fixed: true, recordedMappingValue: "nginx_escaped_pem",
            });
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it("reviews adoption of a changed deployment format against the recorded baseline", async () => {
        const owner = await createAccount("owner");
        const app = createTestApp();
        const key = "HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FORMAT";
        vi.stubEnv(key, "rfc9440_client_cert");
        try {
            await db.homeSettings.create({ data: {
                id: "home", revision: 1, values: { [key]: "nginx_escaped_pem" },
            } });
            await db.accountIdentity.create({ data: {
                accountId: owner.accountId, provider: "mtls", providerUserId: "owner@example.com",
                profile: { email: "owner@example.com", upn: null, issuer: null, subject: null, fingerprint: null, evidence: "verified_leaf_v1" },
            } });
            const preview = await post(app, "/v1/home/settings/set", owner.token, {
                expectedRevision: 1, values: { [key]: "rfc9440_client_cert" },
            });
            expect(preview.statusCode, preview.body).toBe(409);
            expect(preview.json()).toMatchObject({ error: "home_mtls_mapping_review" });
            expect(await db.homeSettings.findUniqueOrThrow({ where: { id: "home" } })).toMatchObject({
                revision: 1, values: { [key]: "nginx_escaped_pem" },
            });
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it.each(["san_email", "san_upn"] as const)("keeps newcomer admission after resetting recorded %s and reopening", async (initialSource) => {
        for (const [key, value] of Object.entries({
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_SERVER_TRUST_PROXY: "192.0.2.10",
            AUTH_SIGNUP_PROVIDERS: "mtls",
        })) vi.stubEnv(key, value);
        const source = FEATURE_ENV_KEYS.authMtlsIdentitySource;
        vi.stubEnv(source, undefined);
        const deployment = { ...process.env };
        const owner = await createAccount("owner");
        const app = createTestApp("certificate_gateway");
        const write = (payload: Record<string, unknown>) => post(app, "/v1/home/settings/set", owner.token, payload);
        expect((await write({ expectedRevision: 0, values: { [source]: initialSource } })).statusCode).toBe(200);
        const member = await createAccount("member");
        const email = "returning@example.test";
        const upn = "returning@directory.example.test";
        const evidence = readForwardedIdentity(email, upn);
        await db.accountIdentity.create({ data: {
            accountId: member.accountId, provider: "mtls", profile: evidence.profile,
            providerUserId: initialSource === "san_upn" ? upn : email,
        } });

        const reset = { expectedRevision: 1, values: { [source]: null } };
        if (initialSource === "san_upn") {
            const response = await write(reset);
            expect(response.statusCode, response.body).toBe(409);
            const review = HomeMtlsMappingReviewV1Schema.parse(response.json());
            expect(review.impact.items).toMatchObject([{ accountId: member.accountId, status: "automatic" }]);
            expect(review.confirmation).not.toBeNull();
            expect((await write({ ...reset, mtlsMappingConfirmation: review.confirmation })).statusCode).toBe(200);
        } else {
            vi.stubEnv(source, "san_email");
            const lockedReset = await write(reset);
            expect(lockedReset.statusCode, lockedReset.body).toBe(400);
            expect(lockedReset.json()).toMatchObject({ key: source, reason: "not_home_editable" });
            vi.stubEnv(source, undefined);
            const unchanged = await write(reset);
            expect(unchanged.statusCode, unchanged.body).toBe(200);
        }

        await app.close();
        const startup = buildStartupHomeEnv({
            env: deployment, stored: await readStoredHomeSettingsForStartup(), registry: SERVER_CONFIG_REGISTRY, now: new Date(),
        });
        freezeRuntimeHomeBaseEnv(startup.env);
        const restarted = createTestApp("certificate_gateway");
        registerMtlsAuthRoutes(restarted);
        const enter = (subjectEmail: string, subjectUpn: string, provisionPlain?: true) => restarted.inject({
            method: "POST", url: "/v1/auth/mtls", remoteAddress: "192.0.2.10",
            headers: { "x-happier-client-cert-email": subjectEmail, "x-happier-client-cert-upn": subjectUpn },
            payload: { provisionPlain },
        });
        try {
            expect((await enter(email, upn)).statusCode).toBe(200);
            const newcomer = await enter("newcomer@example.test", "newcomer@directory.example.test");
            expect(newcomer.json()).toEqual({ error: "keyed-authentication-required" });
            const provisioned = await enter("newcomer@example.test", "newcomer@directory.example.test", true);
            expect(provisioned.statusCode, provisioned.body).toBe(200);
            expect(await db.accountIdentity.findUnique({
                where: { provider_providerUserId: { provider: "mtls", providerUserId: email } },
                select: { accountId: true },
            })).toEqual({ accountId: member.accountId });
        } finally {
            clearRuntimeHomeBaseEnv();
        }
    });

    it.each([2, 20, HOME_ACCOUNT_PAGE_LIMIT_DEFAULT_V1 + 1, 1001])("reviews %i linked people in one request and reapplies the review on Save", async (people) => {
        vi.stubEnv("HAPPIER_PUBLIC_SERVER_URL", "https://home.example.test");
        const owner = await createAccount("owner");
        const app = createTestApp();
        const key = "HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE";
        const write = (payload: Record<string, unknown>) => post(app, "/v1/home/settings/set", owner.token, payload);
        expect((await write({ expectedRevision: 0, values: { [key]: "san_email" } })).statusCode).toBe(200);
        const accounts = Array.from({ length: people }, (_, index) => ({
            id: `review-person-${index}`, encryptionMode: "plain", publicKey: `review-key-${index}`, name: `Person ${index}`,
        }));
        for (const data of portableQueryChunks({ values: accounts, bindingsPerValue: 4 })) {
            await db.account.createMany({ data: [...data] });
        }
        const links = accounts.map(({ id }, index) => ({
            accountId: id, provider: "mtls",
            ...readForwardedIdentity(`person-${index}@example.test`, `person-${index}@directory.example.test`),
        }));
        for (const data of portableQueryChunks({ values: links, bindingsPerValue: 12 })) {
            await db.accountIdentity.createMany({ data: [...data] });
        }

        const measure = async (payload: Record<string, unknown>) => {
            sqliteStatements.length = 0;
            let identityRows = 0;
            let accountRows = 0;
            let labelRows = 0;
            const stop = observeSqliteRequests({ after: (request, result) => {
                if (request.action !== "findMany" || !Array.isArray(result)) return;
                if (request.model === "AccountIdentity") identityRows += result.length;
                if (request.model === "Account") {
                    accountRows += result.length;
                    if (selectsField(request, "name")) labelRows += result.length;
                }
            } });
            try {
                const response = await write(payload);
                return { response, cost: { statements: sqliteStatements.length, identityRows, accountRows, labelRows } };
            } finally { stop(); }
        };

        const draft = { expectedRevision: 1, values: { [key]: "san_upn" } };
        const first = await measure(draft);
        expect(first.response.statusCode).toBe(409);
        const review = HomeMtlsMappingReviewV1Schema.parse(first.response.json());
        const firstPageCount = HOME_ACCOUNT_PAGE_LIMIT_DEFAULT_V1;
        const second = people > firstPageCount
            ? await measure({ ...draft, mtlsMappingCursor: review.impact.items[firstPageCount - 1]!.accountId })
            : null;
        const sameValue = await measure({ expectedRevision: 1, values: { [key]: "san_email" } });
        const save = await measure({ ...draft, mtlsMappingConfirmation: review.confirmation });
        process.stderr.write(`Certificate review cost ${JSON.stringify({
            people, first: first.cost, second: second?.cost, sameValue: sameValue.cost, save: save.cost,
        })}\n`);

        expect(first.cost.labelRows).toBe(review.impact.items.length);
        if (second) {
            expect(second.response.statusCode).toBe(409);
            const nextReview = HomeMtlsMappingReviewV1Schema.parse(second.response.json());
            expect(nextReview.impact.items).toEqual(review.impact.items.slice(firstPageCount, firstPageCount * 2));
            expect(nextReview.confirmation).toBe(review.confirmation);
            expect(second.cost.labelRows).toBe(nextReview.impact.items.length);
        }
        expect(sameValue.response.statusCode).toBe(200);
        expect(sameValue.cost.identityRows).toBe(0);
        expect(sameValue.cost.labelRows).toBe(0);
        expect(review.impact.items).toHaveLength(people);
        expect(review.impact.items.find(({ accountId }) => accountId === "review-person-0")).toEqual({
            accountId: "review-person-0", displayName: "Person 0", status: "automatic", reason: null,
        });
        expect(review.impact.nextCursor).toBeNull();
        expect(review.impact.counts).toEqual({ automatic: people, needsAttention: 0, blocked: 0 });
        expect(save.response.statusCode).toBe(200);
        expect(await db.accountIdentity.count({ where: { provider: "mtls", providerUserId: { endsWith: "@directory.example.test" } } })).toBe(people);
    }, 60_000);

    it("reviews and rebinds a certificate identity rule change with existing certificate links", async () => {
        vi.stubEnv("HAPPIER_PUBLIC_SERVER_URL", "https://home.example.test");
        const owner = await createAccount("owner");
        const app = createTestApp();
        const key = "HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE";
        const write = (expectedRevision: number, value: string) => post(app, "/v1/home/settings/set", owner.token, {
            expectedRevision,
            values: { [key]: value },
        });
        expect((await write(0, "san_email")).statusCode).toBe(200);
        const eligibilityCheckedAt = new Date("2026-01-01T00:00:00Z");
        const identity = await db.accountIdentity.create({ data: {
            accountId: owner.accountId,
            provider: "mtls",
            ...readForwardedIdentity("operator@example.test"),
            eligibilityCheckedAt,
        } });
        const before = await db.homeSettings.findUniqueOrThrow({ where: { id: "home" } });
        const auditBefore = await db.homeAdministrationEvent.count();
        expect((await write(before.revision, "san_email")).statusCode).toBe(200);

        const providerInventoryReads = () => sqliteStatements.filter(statement =>
            /^\s*SELECT\b/i.test(statement) && statement.includes("IdentityProviderInstance")).length;
        const identityReads = () => sqliteStatements.filter(statement =>
            /^\s*SELECT\b/i.test(statement) && statement.includes("AccountIdentity"));
        const accountFences = () => sqliteStatements.filter(statement =>
            /UPDATE "Account" SET "settingsVersion" = "settingsVersion"/i.test(statement)).length;

        sqliteStatements.length = 0;
        const refused = await write(before.revision, "san_upn");
        const reviewProviderReads = providerInventoryReads();
        const reviewFences = accountFences();

        expect(refused.statusCode, refused.body).toBe(409);
        expect(refused.json()).toMatchObject({
            error: "home_mtls_mapping_review",
            confirmation: expect.stringMatching(/^[a-f0-9]{64}$/),
        });
        expect(await db.homeSettings.findUniqueOrThrow({ where: { id: "home" } })).toEqual(before);
        expect(await db.accountIdentity.findUniqueOrThrow({ where: { id: identity.id } })).toEqual(identity);
        expect(await db.homeAdministrationEvent.count()).toBe(auditBefore);
        const review = refused.json();
        const contender = await createAccount("member");
        const competingBinding = await db.accountIdentity.create({ data: {
            accountId: contender.accountId,
            provider: "mtls",
            ...readForwardedIdentity("contender@example.test"),
        } });
        const collision = await write(before.revision, "san_upn");
        expect(collision.statusCode).toBe(409);
        expect(collision.json()).toMatchObject({
            error: "home_mtls_mapping_review", confirmation: null,
            impact: { counts: { automatic: 0, needsAttention: 0, blocked: 2 } },
        });
        const stale = await post(app, "/v1/home/settings/set", owner.token, {
            expectedRevision: before.revision, values: { [key]: "san_upn" },
            mtlsMappingConfirmation: review.confirmation,
        });
        expect(stale.statusCode).toBe(409);
        expect(await db.accountIdentity.findUniqueOrThrow({ where: { id: competingBinding.id } })).toEqual(competingBinding);
        await db.account.delete({ where: { id: contender.accountId } });
        const tampered = await post(app, "/v1/home/settings/set", owner.token, {
            expectedRevision: 1, values: { [key]: "subject_cn" },
            mtlsMappingConfirmation: review.confirmation,
        });
        expect(tampered.statusCode).toBe(409);
        expect(await db.homeSettings.findUniqueOrThrow({ where: { id: "home" } })).toEqual(before);
        expect(await db.accountIdentity.findUniqueOrThrow({ where: { id: identity.id } })).toEqual(identity);
        expect(await db.homeAdministrationEvent.count()).toBe(auditBefore);
        sqliteStatements.length = 0;
        const applied = await post(app, "/v1/home/settings/set", owner.token, {
            expectedRevision: 1, values: { [key]: "san_upn" },
            mtlsMappingConfirmation: review.confirmation,
        });
        const counts = {
            reviewProviderReads,
            reviewFences,
            applyProviderReads: providerInventoryReads(),
            applyProfileReads: identityReads().filter(statement => statement.includes("profile")).length,
            applyDestinationReads: identityReads().filter(statement => /providerUserId["`]?\s+IN\s*\(/i.test(statement)).length,
            applyFences: accountFences(),
        };
        expect(applied.statusCode).toBe(200);
        expect(applied.json()).toMatchObject({ revision: 2 });
        expect(await db.accountIdentity.findMany({ where: { provider: "mtls" } })).toMatchObject([
            { accountId: owner.accountId, providerUserId: "operator@directory.example.test", providerLogin: null, eligibilityCheckedAt },
        ]);
        expect(await db.accountIdentity.findUnique({ where: { id: identity.id } })).toBeNull();
        expect(await db.homeAdministrationEvent.count()).toBe(auditBefore + 1);
        expect(counts).toEqual({
            reviewProviderReads: 1,
            reviewFences: 1,
            applyProviderReads: 1,
            applyProfileReads: 1,
            applyDestinationReads: 0,
            applyFences: 2, // Entry admission and governance cursor publication.
        });
    });

    it("goes back to the identity field that made a link, and lists only links the proposed field does not fit", async () => {
        for (const [key, value] of Object.entries({
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_SERVER_TRUST_PROXY: "192.0.2.10",
        })) vi.stubEnv(key, value);
        const owner = await createAccount("owner");
        const app = createTestApp();
        const source = "HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE";
        expect((await post(app, "/v1/home/settings/set", owner.token, {
            expectedRevision: 0, values: { [source]: "san_email" },
        })).statusCode).toBe(200);
        const link = async (name: string, providerUserId: string) => {
            const account = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
            await db.accountIdentity.create({ data: { accountId: account.id, provider: "mtls", providerUserId, profile: {
                email: `${name}@example.test`, upn: `${name}@directory.example.test`, subject: null, fingerprint: null, issuer: null,
            } } });
            return account.id;
        };
        // Both sign in by certificate only: Bob's link was made by the saved field, Alice's by the earlier one.
        const bob = await link("bob", "bob@example.test");
        const alice = await link("alice", "alice@directory.example.test");
        const stranger = await link("dora", "dora@old.example.test");
        const goBack = (confirmation?: string) => post(app, "/v1/home/settings/set", owner.token, {
            expectedRevision: 1, values: { [source]: "san_upn" },
            ...(confirmation === undefined ? {} : { mtlsMappingConfirmation: confirmation }),
        });

        const listed = await goBack();
        expect(listed.statusCode, listed.body).toBe(409);
        const { confirmation, impact } = listed.json();
        expect(confirmation).toBeNull();
        const items = new Map(impact.items.map((item: { accountId: string; status: string }) => [item.accountId, item.status]));
        expect(items.get(bob)).toBe("automatic");
        expect(items.get(stranger)).not.toBe("automatic");
        expect(items.get(alice)).toBe("automatic");

        await db.account.delete({ where: { id: stranger } });
        const review = await goBack();
        expect(review.json()).toMatchObject({
            confirmation: expect.any(String), impact: { counts: { automatic: 2, needsAttention: 0, blocked: 0 } },
        });
        const applied = await goBack(review.json().confirmation);
        expect(applied.statusCode, applied.body).toBe(200);
        expect(await db.accountIdentity.findMany({
            where: { provider: "mtls" }, select: { accountId: true, providerUserId: true }, orderBy: { providerUserId: "asc" },
        })).toEqual([
            { accountId: alice, providerUserId: "alice@directory.example.test" },
            { accountId: bob, providerUserId: "bob@directory.example.test" },
        ]);
    });

    it("accounts for a managed sign-in method lost when a mapping save also removes the public address", async () => {
        vi.stubEnv("HAPPIER_PUBLIC_SERVER_URL", "");
        vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
        vi.stubEnv("HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED", "1");
        vi.stubEnv("HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_ENABLED", "1");
        const owner = await createAccount("owner");
        const app = createTestApp();
        const save = (expectedRevision: number, values: Record<string, string | null>) =>
            post(app, "/v1/home/settings/set", owner.token, { expectedRevision, values });
        const source = "HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE";
        expect((await save(0, { [source]: "san_email", HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test" })).statusCode).toBe(200);

        const provider = await inTx(tx => createIdentityProviderInstanceInTx(tx, {
            owner: { kind: "home" }, kind: "oidc", displayName: "Company login", createdByAccountId: owner.accountId,
            config: {
                v: 1, kind: "oidc", issuer: "https://id.example.test", clientId: "home-test",
                clientAuthenticationMethod: "client_secret_post", scopes: "openid profile email", httpTimeoutSeconds: 30,
                claims: { login: "preferred_username", email: "email", groups: "groups" },
                allow: { usersAllowlist: [], emailDomains: [], groupsAny: [], groupsAll: [] },
                fetchUserInfo: true, storeRefreshToken: false, ui: { buttonColor: null, iconHint: null },
            },
            secrets: { v: 1, kind: "oidc", clientSecret: "disposable-test-secret" },
        }));
        if (provider.status !== "created") throw new Error(`Expected a managed provider, got ${provider.status}`);
        try {
            await db.identityProviderInstance.update({ where: { id: provider.instance.id }, data: { enabled: true } });
            vi.stubEnv("HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_PROVIDERS", provider.instance.id);
            const member = await db.account.create({ data: { encryptionMode: "plain" } });
            await db.accountIdentity.createMany({ data: [
                { accountId: member.id, provider: provider.instance.id, providerUserId: "company-subject" },
                { accountId: member.id, provider: "mtls", ...readForwardedIdentity("operator@example.test") },
            ] });

            const mappingOnly = await save(1, { [source]: "san_upn" });
            expect(mappingOnly.statusCode).toBe(409);
            expect(mappingOnly.json()).toMatchObject({ confirmation: expect.any(String) });
            sqliteStatements.length = 0;
            const combined = await save(1, { [source]: "san_upn", HAPPIER_PUBLIC_SERVER_URL: null });
            expect(combined.statusCode).toBe(409);
            expect(combined.json()).toMatchObject({
                confirmation: null,
                impact: { items: [{ accountId: member.id, status: "blocked", reason: "last_login" }] },
            });
            expect(sqliteStatements.filter(statement =>
                /^\s*SELECT\b/i.test(statement) && statement.includes("IdentityProviderInstance"))).toHaveLength(1);
            expect(await db.homeSettings.findUniqueOrThrow({ where: { id: "home" } })).toMatchObject({ revision: 1 });
        } finally {
            await db.identityProviderInstance.delete({ where: { id: provider.instance.id } });
        }
    });

    it.each(["discard", "adding a peer"] as const)("reports a cleared certificate gateway as pending and allows %s without mapping review", async (correction) => {
        vi.stubEnv("HAPPIER_SERVER_TRUST_PROXY", undefined);
        vi.stubEnv("HAPPIER_FEATURE_AUTH_MTLS__ENABLED", "1");
        vi.stubEnv("HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED", "1");
        vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
        vi.stubEnv("HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED", "1");
        const owner = await createAccount("owner");
        const deployment = { ...process.env };
        const applyStartup = async () => {
            vi.stubEnv("HAPPIER_SERVER_TRUST_PROXY", undefined);
            applyStartupHomeEnvToProcess(await loadStartupHomeEnv({
                env: deployment, readStored: readStoredHomeSettingsForStartup, log: () => {},
            }), process.env);
        };
        const app = () => createTestApp("certificate_gateway");
        const key = "HAPPIER_SERVER_TRUST_PROXY";
        const readProxy = async (server: ReturnType<typeof app>) => {
            const response = await post(server, "/v1/home/settings/get", owner.token, {});
            expect(response.statusCode, response.body).toBe(200);
            return response.json().entries.find((entry: { key: string }) => entry.key === key);
        };
        const testCertificate = (server: ReturnType<typeof app>) => post(server, "/v1/home/mtls/test", owner.token, {});
        try {
            expect(await setHomeSettings({
                actorAccountId: owner.accountId,
                write: { expectedRevision: 0, values: { [key]: "127.0.0.1", HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: true } },
            })).toMatchObject({ status: "applied" });
            await applyStartup();
            await db.account.create({ data: {
                homeRole: "member", encryptionMode: "plain",
                AccountIdentity: { create: [
                    { provider: "email", providerUserId: "member@example.test", eligibilityStatus: "eligible" },
                    { provider: "mtls", ...readForwardedIdentity("member@example.test"), eligibilityStatus: "eligible" },
                ] },
                AccountPasswordCredential: { create: { credential: {
                    v: 1, kind: "password_verifier",
                    kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" },
                    authVerifier: { v: 1, hash: "test-only" },
                } } },
            } });
            const running = app();
            expect(await readProxy(running)).toMatchObject({ value: "127.0.0.1", applied: { pending: false } });
            const clear = (expectedRevision: number) => post(running, "/v1/home/settings/set", owner.token, {
                expectedRevision, values: { [key]: null },
            });
            expect((await clear(1)).statusCode).toBe(200);
            expect(await readProxy(running)).toMatchObject({
                value: null, source: "default", applied: { value: "127.0.0.1", pending: true },
            });
            expect((await testCertificate(running)).json()).toEqual({ status: "unavailable", reason: "restart_required" });
            const expectedProxy = correction === "discard" ? "127.0.0.1" : "127.0.0.1,127.0.0.2";
            const restored = await post(running, "/v1/home/settings/set", owner.token, {
                expectedRevision: 2,
                ...(correction === "discard" ? { values: {}, discardPendingRestart: true } : { values: { [key]: expectedProxy } }),
            });
            expect(restored.statusCode, restored.body).toBe(200);
            expect(await readProxy(running)).toMatchObject({ value: expectedProxy, source: "home", applied: { pending: correction !== "discard" } });
            expect((await clear(3)).statusCode).toBe(200);
            await applyStartup();
            const restarted = app();
            expect(await readProxy(restarted)).toMatchObject({ value: null, applied: { value: null, pending: false } });
            expect((await testCertificate(restarted)).json()).toEqual({ status: "unavailable", reason: "setup_required" });
        } finally {
            vi.unstubAllEnvs();
            await loadStartupHomeEnv({ env: process.env, readStored: async () => ({ values: {}, secrets: {} }), log: () => {} });
        }
    });

    it("diagnoses the saved certificate setup while sign-in is off without creating a session", async () => {
        vi.stubEnv("HAPPIER_SERVER_TRUST_PROXY", "127.0.0.1");
        vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
        vi.stubEnv("HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED", "1");
        try {
            const owner = await createAccount("owner");
            const subject = "operator@example.test";
            const saved = await setHomeSettings({
                actorAccountId: owner.accountId,
                write: { expectedRevision: 0, values: { HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: true } },
            });
            expect(saved).toMatchObject({ status: "applied" });
            const identity = await db.accountIdentity.create({ data: {
                accountId: owner.accountId,
                provider: "mtls",
                providerUserId: subject,
                providerLogin: subject,
            } });

            const readEffects = async () => await Promise.all([
                db.account.findUniqueOrThrow({ where: { id: owner.accountId } }),
                db.accountIdentity.findUniqueOrThrow({ where: { id: identity.id } }),
                db.account.count(),
                db.accountSignIn.count(),
                db.repeatKey.count(),
                db.homeAdministrationEvent.count(),
            ]);
            const before = await readEffects();
            const app = createTestApp("certificate_gateway");
            registerExternalActionRoutes(app);
            const result = await app.inject({
                method: "POST",
                url: "/v1/home/mtls/test",
                headers: {
                    authorization: `Bearer ${owner.token}`,
                    "x-happier-client-cert-email": subject,
                },
                payload: {},
                remoteAddress: "127.0.0.1",
            });
            expect(result.statusCode, result.body).toBe(200);
            expect(result.json()).toMatchObject({ status: "recognized", eligibility: "existing" });
            const action = await app.inject({
                method: "POST",
                url: "/v1/actions/home.mtls.test",
                headers: {
                    authorization: `Bearer ${owner.token}`,
                    "x-happier-client-cert-email": subject,
                },
                payload: { v: 1, input: {} },
                remoteAddress: "127.0.0.1",
            });
            expect(action.statusCode, action.body).toBe(200);
            expect(action.json()).toMatchObject({ execution: { ok: true, result: result.json() } });

            const ordinary = createTestApp();
            registerExternalActionRoutes(ordinary);
            const withoutGateway = await ordinary.inject({
                method: "POST",
                url: "/v1/actions/home.mtls.test",
                headers: { authorization: `Bearer ${owner.token}` },
                payload: { v: 1, input: {} },
            });
            expect(withoutGateway.statusCode, withoutGateway.body).toBe(200);
            expect(withoutGateway.json()).toMatchObject({
                execution: { ok: true, result: { status: "unavailable", reason: "connection_required" } },
            });
            expect(await readEffects()).toEqual(before);
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it("lets a settings reader test only the saved certificate setup on their trusted connection", async () => {
        vi.stubEnv("HAPPIER_SERVER_TRUST_PROXY", "192.0.2.10");
        const owner = await createAccount("owner");
        const admin = await createAccount("admin");
        const member = await createAccount("member");
        const app = createTestApp("certificate_gateway");
        registerExternalActionRoutes(app);
        const write = { expectedRevision: 0, values: { HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: true } };
        expect((await post(app, "/v1/home/settings/set", owner.token, write)).statusCode).toBe(200);
        expect((await post(app, "/v1/home/settings/get", admin.token, {})).statusCode).toBe(200);
        expect((await post(app, "/v1/home/settings/get", member.token, {})).statusCode).toBe(403);
        expect((await post(app, "/v1/home/settings/set", admin.token, { ...write, expectedRevision: 1 })).statusCode).toBe(403);
        const subject = "operator@example.test";
        const diagnose = (token: string, remoteAddress = "192.0.2.10", payload: InjectOptions["payload"] = {}) => app.inject({
            method: "POST", url: "/v1/home/mtls/test", remoteAddress, payload,
            headers: { authorization: `Bearer ${token}`, "x-happier-client-cert-email": subject },
        });
        expect((await diagnose(owner.token)).json()).toEqual({
            status: "recognized", identity: { displayName: subject }, eligibility: "not_connected",
        });
        const saved = await diagnose(admin.token);
        expect.soft(saved.statusCode, saved.body).toBe(200);
        expect.soft(saved.json()).toEqual({
            status: "recognized", identity: { displayName: subject }, eligibility: "not_connected",
        });
        const wrongPeer = await diagnose(admin.token, "192.0.2.11");
        expect.soft(wrongPeer.json()).toEqual({ status: "unavailable", reason: "connection_required" });
        expect((await diagnose(member.token)).statusCode).toBe(403);
        expect((await diagnose(admin.token, "192.0.2.10", write)).statusCode).toBe(400);
        const action = await app.inject({
            method: "POST", url: "/v1/actions/home.mtls.test", remoteAddress: "192.0.2.10",
            headers: { authorization: `Bearer ${admin.token}`, "x-happier-client-cert-email": subject },
            payload: { v: 1, input: {} },
        });
        expect.soft(action.json()).toMatchObject({
            execution: { ok: true, result: {
                status: "recognized", identity: { displayName: subject }, eligibility: "not_connected",
            } },
        });
        const demotion = await post(app, "/v1/home/accounts/role/set", owner.token, {
            accountId: admin.accountId, homeRole: "member",
        });
        expect(demotion.statusCode, demotion.body).toBe(200);
        expect((await diagnose(admin.token)).statusCode).toBe(403);
    });

    it("agrees on Plain certificate signup after saving required storage and after applying it at startup", async () => {
        for (const [key, value] of Object.entries({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: undefined,
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_SERVER_TRUST_PROXY: "192.0.2.10",
            AUTH_SIGNUP_PROVIDERS: "mtls",
        })) vi.stubEnv(key, value);
        const deployment = { ...process.env };
        const owner = await createAccount("owner");
        await db.account.update({ where: { id: owner.accountId }, data: { encryptionMode: "e2ee" } });
        const buildServer = () => {
            const app = createTestApp("certificate_gateway");
            featuresRoutes(app, { resolveHomeHostFact: async () => ({ kind: "unknown" }) });
            registerMtlsAuthRoutes(app);
            return app;
        };
        const certificate = (subject: string) => ({
            remoteAddress: "192.0.2.10",
            headers: { "x-happier-client-cert-email": subject },
        });
        const inspect = async (app: ReturnType<typeof buildServer>, subject: string, provisionPlain?: true) => {
            const connection = certificate(subject);
            const test = await app.inject({
                method: "POST", url: "/v1/home/mtls/test", payload: {}, ...connection,
                headers: { ...connection.headers, authorization: `Bearer ${owner.token}` },
            });
            expect(test.statusCode, test.body).toBe(200);
            const offers = await app.inject({ url: "/v1/features" });
            expect(offers.statusCode).toBe(200);
            const methods = FeaturesResponseSchema.parse(offers.json()).capabilities.auth?.methods;
            const canCreate = methods?.find(({ id }) => id === "mtls")?.actions.some(
                ({ id, enabled }) => id === "provision" && enabled,
            ) ?? false;
            const admission = await app.inject({
                method: "POST", url: "/v1/auth/mtls", payload: { provisionPlain }, ...connection,
            });
            return { diagnostic: test.json().eligibility, canCreate, admission };
        };
        try {
            const startup = await loadStartupHomeEnv({
                env: deployment, readStored: async () => ({
                    values: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional" }, secrets: {},
                }), log: () => {},
            });
            freezeRuntimeHomeBaseEnv(startup.env);
            const running = buildServer();
            const save = (expectedRevision: number, storagePolicy: "optional" | "required_e2ee") => post(
                running, "/v1/home/policy/set", owner.token, { expectedRevision, authenticationPolicy: {
                    v: 1, permittedAccountModes: ["plain"], storagePolicy,
                } },
            );
            const plain = await save(0, "optional");
            expect(plain.statusCode, plain.body).toBe(200);
            const eligible = await inspect(running, "baseline@example.test");
            expect(eligible.diagnostic).toBe("would_provision");
            expect(eligible.canCreate).toBe(true);
            expect(eligible.admission.statusCode).toBe(403);
            expect(eligible.admission.json()).toEqual({ error: "keyed-authentication-required" });

            const pending = await save(1, "required_e2ee");
            expect(pending.statusCode, pending.body).toBe(200);
            const assertRefused = async (app: ReturnType<typeof buildServer>) => {
                const result = await inspect(app, "operator@example.test", true);
                expect.soft(result.diagnostic).toBe("not_connected");
                expect.soft(result.canCreate).toBe(false);
                expect(result.admission.statusCode).toBe(403);
                expect(result.admission.json()).toEqual({ error: "not-eligible" });
                expect(await db.account.count({ where: { encryptionMode: "plain" } })).toBe(0);
            };
            await assertRefused(running);

            await running.close();
            const restart = await loadStartupHomeEnv({ env: deployment, readStored: readStoredHomeSettingsForStartup, log: () => {} });
            expect(restart.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY).toBe("required_e2ee");
            freezeRuntimeHomeBaseEnv(restart.env);
            await assertRefused(buildServer());
        } finally {
            clearRuntimeHomeBaseEnv();
            await db.homeGovernancePolicy.deleteMany({});
            vi.unstubAllEnvs();
            await loadStartupHomeEnv({ env: process.env, readStored: async () => ({ values: {}, secrets: {} }), log: () => {} });
        }
    });

    it("shows the full verified certificate name when its common name contains a comma", async () => {
        vi.stubEnv("HAPPIER_SERVER_TRUST_PROXY", "127.0.0.1");
        vi.stubEnv("HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FORMAT", "nginx_escaped_pem");
        try {
            const owner = await createAccount("owner");
            expect(await setHomeSettings({
                actorAccountId: owner.accountId,
                write: { expectedRevision: 0, values: { HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: true } },
            })).toMatchObject({ status: "applied" });
            const pem = `-----BEGIN CERTIFICATE-----
MIIBwzCCAWmgAwIBAgIUVgcTroRifv6ORRUxC2eLG6OgZ3swCgYIKoZIzj0EAwIw
JjESMBAGA1UEAwwJRG9lLCBKYW5lMRAwDgYDVQQKDAdFeGFtcGxlMB4XDTI2MTIy
NjIyMTAxNVoXDTM2MTIyMzIyMTAxNVowJjESMBAGA1UEAwwJRG9lLCBKYW5lMRAw
DgYDVQQKDAdFeGFtcGxlMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEfNV+GvaO
55cI8Qjl3Xvgv0L9b2a2FUheUg3oeQB05sjLT9iss9wlbOGZAQSLoVmZNASiOX/n
ww1M2fMXXK2KjqN1MHMwHQYDVR0OBBYEFH1ahPetY6LZMyK9Ar3crHVjunceMB8G
A1UdIwQYMBaAFH1ahPetY6LZMyK9Ar3crHVjunceMA8GA1UdEwEB/wQFMAMBAf8w
IAYDVR0RBBkwF4EVb3BlcmF0b3JAZXhhbXBsZS50ZXN0MAoGCCqGSM49BAMCA0gA
MEUCIHZi5pXl1+ym62SX0Z3oOSCLbL9RcxU8dNsiHQ72R4jPAiEAyt49ga4yD9PF
mOvMdRJP81r2IOKlyrTv1776KSzPjLQ=
-----END CERTIFICATE-----
`;
            const result = await createTestApp("certificate_gateway").inject({
                method: "POST",
                url: "/v1/home/mtls/test",
                headers: {
                    authorization: `Bearer ${owner.token}`,
                    "x-happier-client-cert": encodeURIComponent(pem),
                },
                payload: {},
                remoteAddress: "127.0.0.1",
            });
            expect(result.statusCode, result.body).toBe(200);
            expect(result.json()).toMatchObject({
                status: "recognized", identity: { displayName: "Doe, Jane" },
            });
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it("reports an unmatched certificate as ineligible until the inherited mapping is reviewed", async () => {
        vi.stubEnv("HAPPIER_SERVER_TRUST_PROXY", "127.0.0.1");
        vi.stubEnv("HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS", "1");
        vi.stubEnv("HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION", "1");
        vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "plaintext_only");
        vi.stubEnv("HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED", "1");
        try {
            const owner = await createAccount("owner");
            await db.accountIdentity.create({ data: {
                accountId: owner.accountId, provider: "mtls", providerUserId: "bob@example.test",
                profile: { email: "bob@example.test" },
            } });
            const result = await createTestApp("certificate_gateway").inject({
                method: "POST",
                url: "/v1/home/mtls/test",
                headers: { authorization: `Bearer ${owner.token}`, "x-happier-client-cert-email": "alice@example.test" },
                payload: {},
                remoteAddress: "127.0.0.1",
            });
            expect(result.statusCode).toBe(200);
            expect(result.json()).toEqual({ status: "unavailable", reason: "not_eligible" });
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it("says what a good certificate still lacks: an account, or the key of an encrypted one", async () => {
        vi.stubEnv("HAPPIER_SERVER_TRUST_PROXY", "127.0.0.1");
        try {
            const owner = await createAccount("owner");
            expect(await setHomeSettings({
                actorAccountId: owner.accountId,
                write: { expectedRevision: 0, values: { HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: true } },
            })).toMatchObject({ status: "applied" });
            const subject = "operator@example.test";
            const app = createTestApp("certificate_gateway");
            const diagnose = async () => (await app.inject({
                method: "POST",
                url: "/v1/home/mtls/test",
                headers: { authorization: `Bearer ${owner.token}`, "x-happier-client-cert-email": subject },
                payload: {},
                remoteAddress: "127.0.0.1",
            })).json();
            // A fresh Home: new accounts are off and nobody has connected a certificate yet.
            expect(await diagnose()).toEqual({
                status: "recognized", identity: { displayName: subject }, eligibility: "not_connected",
            });
            await db.accountIdentity.create({ data: {
                accountId: owner.accountId, provider: "mtls", providerUserId: subject, providerLogin: subject,
            } });
            // This Home keeps only encrypted accounts, so sign-in refuses a certificate alone; the Test says the same.
            expect(await diagnose()).toEqual({ status: "unavailable", reason: "not_eligible" });
            await db.account.update({ where: { id: owner.accountId }, data: { encryptionMode: "e2ee" } });
            expect(await diagnose()).toEqual({
                status: "recognized", identity: { displayName: subject }, eligibility: "restore_required",
            });
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it.each([
        ["keyless", "would_provision"],
        ["keyed", "invitation_required"],
    ])("tests a keyed-only certificate offer when public signup denies %s", async (deniedMode, eligibility) => {
        vi.stubEnv("AUTH_ANONYMOUS_SIGNUP_ENABLED", "0");
        vi.stubEnv("HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED", "1");
        vi.stubEnv("HAPPIER_FEATURE_AUTH_MTLS__ENABLED", "0");
        vi.stubEnv("HAPPIER_FEATURE_AUTH_MTLS__MODE", "forwarded");
        vi.stubEnv("HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS", "1");
        vi.stubEnv("HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION", "1");
        vi.stubEnv("HAPPIER_SERVER_TRUST_PROXY", "127.0.0.1");
        vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "required_e2ee");
        vi.stubEnv("HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED", "0");
        vi.stubEnv("HAPPIER_AUTH_PUBLIC_PROVISION_DENY_METHODS", "mtls");
        vi.stubEnv("HAPPIER_AUTH_PUBLIC_PROVISION_DENY_MODES", deniedMode);
        vi.stubEnv("HAPPIER_AUTH_PUBLIC_PROVISION_DENY_IP_CLASSES", "*");
        try {
            const owner = await createAccount("owner");
            const app = createTestApp("certificate_gateway");
            const result = await app.inject({
                method: "POST",
                url: "/v1/home/mtls/test",
                headers: {
                    authorization: `Bearer ${owner.token}`,
                    "x-happier-client-cert-email": "new-operator@example.test",
                },
                payload: {},
                remoteAddress: "127.0.0.1",
            });
            expect(result.statusCode, result.body).toBe(200);
            expect(result.json()).toMatchObject({ status: "recognized", eligibility });
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it('projects the runtime configuration warning only to the owner on read and apply', async () => {
        const app = createTestApp();
        const owner = await createAccount('owner');
        const admin = await createAccount('admin');
        const getPath = homeDomainActionPathForMethod('home.settings.get', 'POST');
        const applyPath = homeDomainActionPathForMethod('home.settings.set', 'POST');
        const sample = 'change-me-to-a-long-random-string';
        const request = async (url: string, token: string, payload: object) => {
            const response = await app.inject({
                method: 'POST', url, payload,
                headers: { authorization: `Bearer ${token}` },
            });
            expect(response.statusCode).toBe(200);
            expect(response.body.includes(sample)).toBe(false);
            return response.json();
        };

        vi.stubEnv('HANDY_MASTER_SECRET', sample);
        try {
            expect((await request(getPath, admin.token, {})).configurationWarning).toBeUndefined();
            const read = await request(getPath, owner.token, {});
            expect.soft(read.configurationWarning).toBe('server_sample_master_secret');

            const applied = await request(applyPath, owner.token, {
                expectedRevision: read.revision, values: { HAPPIER_HOME_DISPLAY_NAME: 'A8 fixture' },
            });
            expect.soft(applied.configurationWarning).toBe('server_sample_master_secret');
            expect.soft((await request(applyPath, owner.token, {
                expectedRevision: applied.revision, values: {},
            })).configurationWarning).toBe('server_sample_master_secret');
        } finally {
            vi.unstubAllEnvs();
        }
        const normal = await request(getPath, owner.token, {});
        expect(normal.configurationWarning).toBeUndefined();
        expect((await request(applyPath, owner.token, {
            expectedRevision: normal.revision, values: {},
        })).configurationWarning).toBeUndefined();
    });

    it('pairs the Plans editor values with their captured revision even when another Apply commits mid-request', async () => {
        vi.stubEnv('HAPPIER_PLANS__CONFIG', 'cloud');
        try {
            const app = createTestApp();
            const owner = await createAccount('owner');
            const path = 'graceDays';
            const readPath = '/v1/home/plans/editor/read';
            const applyPath = '/v1/home/plans/editor/apply';
            let race: { url: string; expectedRevision: number; graceDays: number } | undefined;
            app.addHook('preHandler', async request => {
                if (!race || request.url !== race.url) return;
                const { expectedRevision, graceDays } = race;
                race = undefined;
                await readRequestHomeEnv(request);
                const apply = await post(app, applyPath, owner.token, {
                    expectedRevision, changes: [{ path, value: graceDays }],
                });
                expect(apply.statusCode, apply.body).toBe(200);
            });
            const readRevision = async () => {
                const read = await post(app, readPath, owner.token, {});
                expect(read.statusCode, read.body).toBe(200);
                return HomePlansEditorReadV1Schema.parse(read.json());
            };
            const initial = await readRevision();
            race = { url: readPath, expectedRevision: initial.revision, graceDays: 100 };
            const captured = await readRevision();
            expect(captured.fields.find(field => field.path === path)).toEqual(initial.fields.find(field => field.path === path));
            const latest = await readRevision();
            expect(latest.revision).toBe(initial.revision + 1);
            expect(latest.fields.find(field => field.path === path)?.effectiveValue).toBe(100);
            expect(captured.revision).toBe(initial.revision);

            race = { url: applyPath, expectedRevision: latest.revision, graceDays: 110 };
            const staleApply = await post(app, applyPath, owner.token, {
                expectedRevision: latest.revision + 1, changes: [{ path, value: 120 }],
            });
            expect(staleApply.statusCode, staleApply.body).toBe(409);
            expect(staleApply.json()).toEqual({ error: 'home_settings_revision_conflict' });
            expect((await readRevision()).fields.find(field => field.path === path)?.effectiveValue).toBe(110);
        } finally { vi.unstubAllEnvs(); }
    });

    it('sends the conflicting Collection settings in a save refusal', async () => {
        const { collectionMaxAccountRows, collectionMaxBatchRows } = FEATURE_ENV_KEYS;
        harness.resetEnv({ [collectionMaxAccountRows]: undefined, [collectionMaxBatchRows]: undefined });
        const app = createTestApp();
        const owner = await createAccount('owner');
        const refused = await post(app, '/v1/home/settings/set', owner.token, {
            expectedRevision: 0, values: { [collectionMaxAccountRows]: 50 },
        });
        expect(refused.statusCode, refused.body).toBe(400);
        const body = refused.json();
        expect(body).toMatchObject({
            error: 'home_settings_invalid',
            key: collectionMaxAccountRows,
            reason: 'out_of_bounds',
            message: expect.stringContaining(collectionMaxBatchRows),
        });
        expect(body.message).toContain(collectionMaxAccountRows);
    });

    it('identifies the Home setting when a provider offer URL is invalid', async () => {
        const key = 'HAPPIER_PROVIDER_OFFERS__CONFIG';
        vi.stubEnv(key, '');
        const app = createTestApp();
        const owner = await createAccount('owner');
        const submit = (expectedRevision: number, url: string) => post(app, '/v1/home/settings/set', owner.token, {
            expectedRevision,
            values: {},
            secrets: { [key]: { replace: JSON.stringify({ v: 1, offers: [{
                pluginId: 'happier.machine.example', descriptorId: 'account', kind: 'affiliate',
                url, audience: 'all', platformModes: ['web'],
                approvedAt: '2020-01-01T00:00:00.000Z', validUntil: '2099-01-01T00:00:00.000Z',
            }] }) } },
        });
        const saved = await submit(0, 'https://example.test/offer');
        expect(saved.statusCode, saved.body).toBe(200);
        const invalid = await submit(saved.json().revision, 'example.test/offer');
        expect(invalid.statusCode, invalid.body).toBe(400);
        expect(invalid.json()).toMatchObject({ error: 'home_settings_invalid', key });
    });

    it('reserves the commerce config for its owners and still saves unrelated Home settings', async () => {
        vi.stubEnv('HAPPIER_PLANS__CONFIG', '');
        try {
            const app = createTestApp();
            const owner = await createAccount('owner');
            const key = 'HAPPIER_PLANS__CONFIG';
            await db.homeSettings.create({ data: { id: 'home', revision: 1, values: { [key]: 'cloud' } } });
            const result = await post(app, '/v1/home/settings/set', owner.token,
                { expectedRevision: 1, values: { [key]: null, HAPPIER_HOME_DISPLAY_NAME: 'Changed by bypass' } });
            expect(result.statusCode).toBe(400);
            expect(result.json()).toEqual({ error: 'home_settings_invalid', key, reason: 'not_home_editable' });
            const saved = await post(app, '/v1/home/settings/set', owner.token,
                { expectedRevision: 1, values: { HAPPIER_HOME_DISPLAY_NAME: 'Owner Home' } });
            expect(saved.statusCode, saved.body).toBe(200);
            expect(saved.json().entries).toEqual(expect.arrayContaining([
                expect.objectContaining({ key: 'HAPPIER_HOME_DISPLAY_NAME', value: 'Owner Home' }),
            ]));
            expect(saved.json().entries).not.toEqual(expect.arrayContaining([expect.objectContaining({ key })]));
            expect((await readHomeConfigEnv())[key]).toBe('cloud');
        } finally { vi.unstubAllEnvs(); }
    });

    it('projects the enforced pin cap for the active and scheduled Plans editor values', async () => {
        const value = SESSION_ORGANIZATION_MAX_PINNED_SESSIONS + 50;
        vi.stubEnv('HAPPIER_PLANS__CONFIG', JSON.stringify({
            ...HAPPIER_CLOUD_PLANS_CONFIG_V1,
            plans: HAPPIER_CLOUD_PLANS_CONFIG_V1.plans.map(plan => plan.id === 'pro'
                ? { ...plan, limits: { ...plan.limits, pinnedSessions: value + 1 } } : plan),
        }));
        try {
            const app = createTestApp();
            const owner = await createAccount('owner');
            const path = 'plans.pro.limits.pinnedSessions';
            const preview = await post(app, '/v1/home/plans/editor/preview', owner.token, { changes: [{ path, value }] });
            expect(preview.statusCode, preview.body).toBe(200);
            expect(preview.json().candidate.plans.find((plan: { id: string }) => plan.id === 'pro')?.limits.pinnedSessions)
                .toBe(SESSION_ORGANIZATION_MAX_PINNED_SESSIONS);
            const applied = await post(app, '/v1/home/plans/editor/apply', owner.token,
                { expectedRevision: 0, changes: [{ path, value }] });
            expect(applied.statusCode, applied.body).toBe(200);
            const active = HomePlansEditorReadV1Schema.parse(applied.json());
            expect(active.effective.plans.find(plan => plan.id === 'pro')?.limits.pinnedSessions)
                .toBe(SESSION_ORGANIZATION_MAX_PINNED_SESSIONS);
            expect(active.fields.find(field => field.path === path)).toMatchObject({
                protocolDefault: SESSION_ORGANIZATION_MAX_PINNED_SESSIONS,
                effectiveValue: SESSION_ORGANIZATION_MAX_PINNED_SESSIONS,
                overrideValue: SESSION_ORGANIZATION_MAX_PINNED_SESSIONS,
            });
            const scheduled = await post(app, '/v1/home/plans/editor/apply', owner.token, {
                expectedRevision: active.revision, changes: [{ path, value: value + 1 }],
                effectiveAt: new Date(Date.now() + 86_400_000).toISOString(),
            });
            expect(scheduled.statusCode, scheduled.body).toBe(200);
            const waiting = HomePlansEditorReadV1Schema.parse(scheduled.json());
            expect(waiting.scheduled?.fields.find(field => field.path === path)?.effectiveValue)
                .toBe(SESSION_ORGANIZATION_MAX_PINNED_SESSIONS);
        } finally { vi.unstubAllEnvs(); }
    });

    it('restores the pin ceiling immediately after saving No limit', async () => {
        vi.stubEnv('HAPPIER_PLANS__CONFIG', 'cloud');
        try {
            const app = createTestApp();
            const owner = await createAccount('owner');
            const subscriber = await createAccount('member');
            await db.account.update({ where: { id: subscriber.accountId }, data: { plan: 'pro', planSource: 'manual' } });
            const path = 'plans.pro.limits.pinnedSessions';
            const editPins = (action: 'apply' | 'preview', value: number | null, expectedRevision?: number) =>
                post(app, `/v1/home/plans/editor/${action}`, owner.token, {
                    changes: [{ path, value }], ...(expectedRevision !== undefined && { expectedRevision }),
                });
            const ceiling = SESSION_ORGANIZATION_MAX_PINNED_SESSIONS;
            const unlimited = await editPins('apply', null, 0);
            expect(unlimited.statusCode, unlimited.body).toBe(200);
            const active = HomePlansEditorReadV1Schema.parse(unlimited.json());
            expect(active.fields.find(field => field.path === path)).toMatchObject({ overrideValue: null });

            const preview = await editPins('preview', ceiling);
            expect(preview.statusCode, preview.body).toBe(200);
            expect.soft(HomePlansEditorPreviewV1Schema.parse(preview.json()).impact)
                .toMatchObject({ status: 'ok', affectedAccounts: 0, plans: [] });
            const restored = await editPins('apply', ceiling, active.revision);
            expect.soft(restored.statusCode, restored.body).toBe(200);

            const lower = await editPins('preview', ceiling - 1);
            expect(lower.statusCode, lower.body).toBe(200);
            expect(HomePlansEditorPreviewV1Schema.parse(lower.json()).impact).toMatchObject({
                status: 'ok', affectedAccounts: 1, plans: [{ planId: 'pro', changedLimits: ['pinnedSessions'] }],
            });
            const revision = restored.statusCode === 200
                ? HomePlansEditorReadV1Schema.parse(restored.json()).revision : active.revision;
            if (restored.statusCode === 200) {
                expect(HomePlansEditorReadV1Schema.parse(restored.json()).fields.find(field => field.path === path))
                    .toMatchObject({ overrideValue: ceiling });
            }
            const refused = await editPins('apply', ceiling - 1, revision);
            expect(refused.statusCode, refused.body).toBe(400);
            expect(refused.json()).toEqual({ error: 'plan_lowering_notice_required' });
        } finally { vi.unstubAllEnvs(); }
    });

    it('lets the owner preview, schedule and reset subscriber intake against the live Plans catalog', async () => {
        vi.stubEnv('HAPPIER_PLANS__CONFIG', 'cloud');
        try {
            const app = createTestApp();
            const owner = await createAccount('owner');
            const member = await createAccount('member');
            const applyPath = '/v1/home/plans/editor/apply';
            const path = 'plans.pro.maxActiveSubscribers';
            const teamPath = 'teams.maxActiveSubscribers';
            const changes = [{ path, value: 0 }, { path: teamPath, value: 12 }];
            const initial = await post(app, '/v1/home/plans/editor/read', owner.token, {});
            const read = HomePlansEditorReadV1Schema.parse(initial.json());
            expect(read.fields).toEqual(expect.arrayContaining([
                { path, protocolDefault: null, effectiveValue: null, isOverridden: false },
                { path: teamPath, protocolDefault: null, effectiveValue: null, isOverridden: false },
            ]));

            const refused = await post(app, applyPath, member.token,
                { expectedRevision: read.revision, changes: [{ path: 'unrecognized', value: 1 }] });
            expect(refused.statusCode, refused.body).toBe(403);
            expect(refused.json()).toEqual({ error: 'home_governance_forbidden' });
            vi.stubEnv('HAPPIER_PLANS__OVERRIDES', '{"v":1,"active":{}}');
            const locked = await post(app, applyPath, owner.token, { expectedRevision: read.revision, changes });
            expect(locked.statusCode, locked.body).toBe(409);
            expect(locked.json()).toEqual({ error: 'plans_overrides_deployment_locked' });
            expect((await post(app, applyPath, member.token, { expectedRevision: read.revision, changes })).statusCode).toBe(403);
            vi.stubEnv('HAPPIER_PLANS__OVERRIDES', '');

            const preview = await post(app, '/v1/home/plans/editor/preview', owner.token, { changes });
            expect(preview.statusCode, preview.body).toBe(200);
            expect(preview.json()).toMatchObject({ candidate: { teams: { maxActiveSubscribers: 12 } },
                impact: { status: 'ok', affectedAccounts: 0 } });

            const effectiveAt = new Date(Date.now() + 86_400_000).toISOString();
            const scheduled = await post(app, applyPath, owner.token, { expectedRevision: read.revision, changes, effectiveAt });
            expect(scheduled.statusCode, scheduled.body).toBe(200);
            const waiting = HomePlansEditorReadV1Schema.parse(scheduled.json());
            expect(waiting.scheduled?.fields).toEqual(expect.arrayContaining([
                { path, protocolDefault: null, effectiveValue: 0, overrideValue: 0, isOverridden: true },
                { path: teamPath, protocolDefault: null, effectiveValue: 12, overrideValue: 12, isOverridden: true },
            ]));
            const env = await readHomeConfigEnv();
            const readCap = (when: Date) => {
                const result = readPlansConfig(env, when);
                if (!result.ok || !result.config) throw new Error('Missing Plans config');
                return result.config.plans.find(plan => plan.id === 'pro')?.maxActiveSubscribers;
            };
            expect(readCap(new Date())).toBeUndefined();
            expect(readCap(new Date(effectiveAt))).toBe(0);

            const live = await post(app, applyPath, owner.token, { expectedRevision: waiting.revision, changes: [{ path, value: 15 }] });
            expect(live.statusCode, live.body).toBe(200);
            const active = HomePlansEditorReadV1Schema.parse(live.json());
            expect(active.fields.find(field => field.path === path)?.effectiveValue).toBe(15);
            const reset = await post(app, applyPath, owner.token, { expectedRevision: active.revision, changes: [{ path, reset: true }] });
            expect(reset.statusCode, reset.body).toBe(200);
            expect(HomePlansEditorReadV1Schema.parse(reset.json()).fields.find(field => field.path === path))
                .toEqual({ path, protocolDefault: null, effectiveValue: null, isOverridden: false });
        } finally { vi.unstubAllEnvs(); }
    });

    it('lets only an owner preview and apply a live Cloud limit while retaining catalog prices', async () => {
        vi.stubEnv('HAPPIER_PLANS__CONFIG', 'cloud');
        try {
            const app = createTestApp();
            const owner = await createAccount('owner');
            const member = await createAccount('member');
            const pro = HAPPIER_CLOUD_PLANS_CONFIG_V1.plans.find(plan => plan.id === 'pro');
            if (!pro) throw new Error('missing Pro catalog plan');
            const path = 'plans.pro.limits.includedManagedServers';
            const next = (pro.limits.includedManagedServers ?? 0) + 1;
            const read = await post(app, '/v1/home/plans/editor/read', owner.token, {});
            expect(read.statusCode).toBe(200);
            expect(read.json().fields).toContainEqual({ path, protocolDefault: pro.limits.includedManagedServers,
                effectiveValue: pro.limits.includedManagedServers, isOverridden: false });
            const bypass = await post(app, '/v1/home/settings/set', owner.token,
                { expectedRevision: 0, values: { HAPPIER_PLANS__OVERRIDES: '{"v":1,"active":{}}' } });
            expect(bypass.statusCode).toBe(400);
            const denied = await post(app, '/v1/home/plans/editor/apply', member.token,
                { expectedRevision: 0, changes: [{ path, value: next }] });
            expect(denied.statusCode).toBe(403);
            const preview = await post(app, '/v1/home/plans/editor/preview', owner.token,
                { changes: [{ path, value: next }] });
            expect(preview.statusCode).toBe(200);
            expect(preview.json().impact.status).toBe('ok');
            const applied = await post(app, '/v1/home/plans/editor/apply', owner.token,
                { expectedRevision: 0, changes: [{ path, value: next }] });
            expect(applied.statusCode).toBe(200);
            const effective = readPlansConfig(await readHomeConfigEnv());
            expect(effective.ok && effective.config?.plans.find(plan => plan.id === 'pro')?.limits.includedManagedServers).toBe(next);
            expect(effective.ok && effective.config?.plans.find(plan => plan.id === 'pro')?.prices).toEqual(pro.prices);
            const tooSoon = new Date(Date.now() + 29 * 86_400_000).toISOString();
            const effectiveAt = new Date(Date.now() + 30 * 86_400_000 + 60_000).toISOString();
            const resetChange = { path, reset: true };
            const refusedPreview = await post(app, '/v1/home/plans/editor/preview', owner.token,
                { changes: [resetChange], effectiveAt: tooSoon });
            expect(refusedPreview.statusCode).toBe(400);
            expect(refusedPreview.json()).toEqual({ error: 'plan_lowering_notice_required' });
            const reset = await post(app, '/v1/home/plans/editor/preview', owner.token,
                { changes: [resetChange] });
            expect(reset.statusCode).toBe(200);
            expect(reset.json().impact.plans).toEqual(expect.arrayContaining([
                expect.objectContaining({ planId: 'pro', changedLimits: expect.arrayContaining(['includedManagedServers']) }),
            ]));
            const revision = applied.json().revision;
            const refusedNow = await post(app, '/v1/home/plans/editor/apply', owner.token,
                { expectedRevision: revision, changes: [resetChange] });
            expect(refusedNow.statusCode).toBe(400);
            expect(refusedNow.json()).toEqual({ error: 'plan_lowering_notice_required' });
            const refusedApply = await post(app, '/v1/home/plans/editor/apply', owner.token,
                { expectedRevision: revision, changes: [resetChange], effectiveAt: tooSoon });
            expect(refusedApply.statusCode).toBe(400);
            expect(refusedApply.json()).toEqual({ error: 'plan_lowering_notice_required' });
            const scheduled = await post(app, '/v1/home/plans/editor/apply', owner.token,
                { expectedRevision: revision, changes: [resetChange], effectiveAt });
            expect(scheduled.statusCode).toBe(200);
            expect(scheduled.json().scheduled?.effectiveAt).toBe(effectiveAt);
            expect(scheduled.json().fields).toContainEqual({ path, protocolDefault: pro.limits.includedManagedServers,
                effectiveValue: next, overrideValue: next, isOverridden: true });
            const env = await readHomeConfigEnv();
            const atActivation = readPlansConfig(env, new Date(effectiveAt));
            expect(atActivation.ok && atActivation.config?.plans.find(plan => plan.id === 'pro')?.limits.includedManagedServers)
                .toBe(pro.limits.includedManagedServers);
            vi.stubEnv('HAPPIER_PLANS__CONFIG', '');
            const hidden = await post(app, '/v1/home/plans/editor/read', owner.token, {});
            expect(hidden.statusCode).toBe(404);
        } finally { vi.unstubAllEnvs(); }
    });
    it('keeps a scheduled Cloud lowering when an owner applies an immediate increase', async () => {
        vi.stubEnv('HAPPIER_PLANS__CONFIG', 'cloud');
        try {
            const app = createTestApp();
            const owner = await createAccount('owner');
            const path = 'plans.pro.limits.includedManagedServers';
            const catalog = HAPPIER_CLOUD_PLANS_CONFIG_V1;
            const pro = catalog.plans.find(plan => plan.id === 'pro');
            if (!pro || pro.limits.includedManagedServers == null) throw new Error('missing Pro managed server limit');
            const raised = pro.limits.includedManagedServers + 1;
            const active = await post(app, '/v1/home/plans/editor/apply', owner.token,
                { expectedRevision: 0, changes: [{ path, value: raised }] });
            expect(active.statusCode, active.body).toBe(200);
            const effectiveAt = new Date(Date.now() + 31 * 86_400_000).toISOString();
            const scheduled = await post(app, '/v1/home/plans/editor/apply', owner.token, {
                expectedRevision: active.json().revision, changes: [{ path, reset: true }], effectiveAt,
            });
            expect(scheduled.statusCode, scheduled.body).toBe(200);

            const graceDays = catalog.graceDays + 1;
            const increased = await post(app, '/v1/home/plans/editor/apply', owner.token, {
                expectedRevision: scheduled.json().revision,
                changes: [{ path: 'graceDays', value: graceDays }, { path, value: raised + 1 }],
            });
            expect(increased.statusCode, increased.body).toBe(200);
            const current = HomePlansEditorReadV1Schema.parse(increased.json());
            expect(current.effective.plans.find(plan => plan.id === 'pro')?.limits.includedManagedServers).toBe(raised + 1);
            expect(current.scheduled?.effectiveAt).toBe(effectiveAt);
            const activated = readPlansConfig(await readHomeConfigEnv(), new Date(effectiveAt));
            expect(activated.ok && activated.config?.graceDays).toBe(graceDays);
            expect(activated.ok && activated.config?.plans.find(plan => plan.id === 'pro')?.limits.includedManagedServers)
                .toBe(pro.limits.includedManagedServers);
        } finally { vi.unstubAllEnvs(); }
    });

    it('refuses to turn a scheduled Cloud increase into a short-notice lowering', async () => {
        vi.stubEnv('HAPPIER_PLANS__CONFIG', 'cloud');
        try {
            const app = createTestApp();
            const owner = await createAccount('owner');
            const path = 'graceDays';
            const graceDays = HAPPIER_CLOUD_PLANS_CONFIG_V1.graceDays;
            const effectiveAt = new Date(Date.now() + 86_400_000).toISOString();
            const scheduled = await post(app, '/v1/home/plans/editor/apply', owner.token, {
                expectedRevision: 0, changes: [{ path, value: graceDays + 1 }], effectiveAt,
            });
            expect(scheduled.statusCode, scheduled.body).toBe(200);
            const refused = await post(app, '/v1/home/plans/editor/apply', owner.token, {
                expectedRevision: scheduled.json().revision, changes: [{ path, value: graceDays + 2 }],
            });
            expect(refused.statusCode, refused.body).toBe(400);
            expect(refused.json()).toEqual({ error: 'plan_lowering_notice_required' });
        } finally { vi.unstubAllEnvs(); }
    });

    it('keeps public subpath links default-off and owner-controlled, with live values, revision safety and deployment locks', async () => {
        const key = 'HAPPIER_PUBLIC_SHARES_ALLOW_SUBPATH';
        vi.stubEnv(key, '');
        try {
            const app = createTestApp();
            const owner = await createAccount('owner');
            const admin = await createAccount('admin');
            const before = await post(app, '/v1/home/settings/get', admin.token, {});
            expect(before.statusCode).toBe(200);
            expect(before.json().entries.find((entry: { key: string }) => entry.key === key)).toMatchObject({
                value: false, source: 'default', fixed: false, editable: 'home', apply: 'live',
            });
            const denied = await post(app, '/v1/home/settings/set', admin.token, {
                expectedRevision: 0, values: { [key]: true },
            });
            expect(denied.statusCode).toBe(403);
            const saved = await post(app, '/v1/home/settings/set', owner.token, {
                expectedRevision: 0, values: { [key]: true },
            });
            expect(saved.statusCode).toBe(200);
            expect(saved.json().entries.find((entry: { key: string }) => entry.key === key)).toMatchObject({
                value: true, source: 'home', fixed: false,
            });
            expect((await readHomeConfigEnv({}))[key]).toBe('true');
            const stale = await post(app, '/v1/home/settings/set', owner.token, {
                expectedRevision: 0, values: { [key]: false },
            });
            expect(stale.statusCode).toBe(409);
            expect(stale.json()).toEqual({ error: 'home_settings_revision_conflict' });
            vi.stubEnv(key, '0');
            const locked = await post(app, '/v1/home/settings/get', owner.token, {});
            expect(locked.json().entries.find((entry: { key: string }) => entry.key === key)).toMatchObject({
                value: false, source: 'deployment', fixed: true,
            });
            // Deployment locks the effective value and console, not the stored Home override.
            const underDeployment = await post(app, '/v1/home/settings/set', owner.token, {
                expectedRevision: saved.json().revision, values: { [key]: true },
            });
            expect(underDeployment.statusCode).toBe(200);
            expect(underDeployment.json().entries.find((entry: { key: string }) => entry.key === key)).toMatchObject({
                value: false, source: 'deployment', fixed: true,
            });
            expect((await readHomeConfigEnv(process.env))[key]).toBe('0');
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it('registers Home rate limits from saved startup values after the route modules were imported', async () => {
        const keys = resolveRateLimitEnvKeysForId('account.settings');
        const claimKeys = resolveRateLimitEnvKeysForId('home.governance.claim');
        const mailKeys = resolveRateLimitEnvKeysForId('home.mailDelivery.test');
        vi.stubEnv(keys.maxEnvKey, '');
        vi.stubEnv(claimKeys.maxEnvKey, '');
        vi.stubEnv(mailKeys.maxEnvKey, '');
        try {
            const startup = await loadStartupHomeEnv({ env: {}, readStored: async () => ({ values: { [keys.maxEnvKey]: 17, [claimKeys.maxEnvKey]: 7, [mailKeys.maxEnvKey]: 5 }, secrets: {} }), log: () => {} });
            applyStartupHomeEnvToProcess(startup, process.env);
            const app = trackApp(Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>());
            const limits = new Map<string, unknown>();
            app.addHook('onRoute', (route) => { limits.set(route.url, route.config?.rateLimit); });
            enableAuthentication(app);
            homeGovernanceRoutes(app);
            registerHomeSettingsRoutes(app, { authEmailDelivery: createPerSendAuthEmailDelivery({ readEnv: () => readHomeConfigEnv({}), createSmtpTransport: () => ({ async send() {} }) }) });
            registerHomeReachabilityRoutes(app);
            registerHomeRetentionRoutes(app);
            expect(limits.get('/v1/home/settings/get')).toMatchObject({ max: 17 });
            expect(limits.get('/v1/home/governance/get')).toMatchObject({ max: 17 });
            expect(limits.get(homeDomainActionPathForMethod('identity.providers.list', 'POST'))).toMatchObject({ max: 17 });
            expect(limits.get(homeDomainActionPathForMethod('home.reachability.get', 'POST'))).toMatchObject({ max: 17 });
            expect(limits.get(homeDomainActionPathForMethod('home.retention.dryRun', 'POST'))).toMatchObject({ max: 17 });
            expect(limits.get(homeDomainActionPathForMethod('home.governance.claim', 'POST'))).toMatchObject({ max: 7 });
            expect(limits.get(homeDomainActionPathForMethod('home.mailDelivery.test', 'POST'))).toMatchObject({ max: 5 });
        } finally {
            vi.unstubAllEnvs();
            await loadStartupHomeEnv({ env: {}, readStored: async () => ({ values: {}, secrets: {} }), log: () => {} });
        }
    });

    it("uses saved live log locations, auth diagnostics and UI fallback disclosure on the next request", async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-home-live-diagnostics-'));
        const path = join(dir, 'server.log');
        await writeFile(path, 'Home diagnostic marker\n');
        const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
        vi.stubEnv('NODE_ENV', 'production');
        try {
            const owner = await createAccount('owner');
            const saved = await setHomeSettings({ actorAccountId: owner.accountId, write: { expectedRevision: 0, values: {
                HAPPIER_BUG_REPORTS_SERVER_DIAGNOSTICS_ENABLED: true,
                HAPPIER_BUG_REPORTS_SERVER_DIAGNOSTICS_ACCESS_MODE: 'authenticated',
                HAPPIER_BUG_REPORTS_SERVER_LOG_PATH: path,
                HAPPIER_AUTH_DECORATOR_DIAGNOSTIC_LOGS: true,
                HAPPIER_SERVER_UI_DEBUG_PATH: true,
            } } });
            expect(saved.status).toBe('applied');
            const app = createTestApp();
            bugReportDiagnosticsRoutes(app);
            enableServeUi(app, { dir: join(dir, 'missing-ui'), prefix: '/', mountRoot: true, required: false });
            const snapshot = await app.inject({ method: 'GET', url: '/v1/diagnostics/bug-report-snapshot', headers: { authorization: `Bearer ${owner.token}` } });
            expect(snapshot.statusCode).toBe(200);
            expect(snapshot.json().logs.tail).toContain('Home diagnostic marker');
            expect(info.mock.calls.some(([entry]) => typeof entry === 'object' && entry !== null && 'module' in entry && entry.module === 'auth-decorator')).toBe(true);
            const fallback = await app.inject({ method: 'GET', url: '/' });
            expect(fallback.body).toContain(join(dir, 'missing-ui', 'index.html'));
            await setHomeSettings({ actorAccountId: owner.accountId, write: { expectedRevision: 1, values: {
                HAPPIER_BUG_REPORTS_SERVER_LOG_PATH: null,
                HAPPIER_SELF_HOST_LOG_DIR: dir,
                HAPPIER_SERVER_UI_DEBUG_PATH: false,
            } } });
            const byDirectory = await app.inject({ method: 'GET', url: '/v1/diagnostics/bug-report-snapshot', headers: { authorization: `Bearer ${owner.token}` } });
            expect(byDirectory.json().logs.tail).toContain('Home diagnostic marker');
            const hidden = await app.inject({ method: 'GET', url: '/' });
            expect(hidden.body).not.toContain(join(dir, 'missing-ui', 'index.html'));
        } finally {
            info.mockRestore();
            vi.unstubAllEnvs();
            await rm(dir, { recursive: true, force: true });
        }
    });

    it("saves SMTP from the console and the next test email uses the stored password, which no read ever returns", async () => {
        const passwordKey = "HAPPIER_AUTH_EMAIL_SMTP_PASSWORD";
        const deploymentPassword = "deployment-smtp-fixture";
        vi.stubEnv(passwordKey, undefined);
        vi.stubEnv("HAPPIER_AUTH_EMAIL_SMTP_HOST", undefined);
        vi.stubEnv("HAPPIER_AUTH_EMAIL_SMTP_USERNAME", undefined);
        vi.stubEnv("HAPPIER_AUTH_EMAIL_FROM_ADDRESS", undefined);
        const app = createTestApp();
        const owner = await createAccount("owner");
        const admin = await createAccount("admin");

        const before = await post(app, "/v1/home/mail-delivery/get", owner.token, {});
        expect(before.statusCode).toBe(200);
        expect(before.json()).toMatchObject({ transportConfigured: false, linkOrigin: null, ready: false, passwordUnreadable: false });

        const saved = await post(app, "/v1/home/settings/set", owner.token, {
            expectedRevision: 0,
            values: {
                HAPPIER_AUTH_EMAIL_SMTP_HOST: "smtp.home.test",
                HAPPIER_AUTH_EMAIL_SMTP_USERNAME: "mailer",
                HAPPIER_AUTH_EMAIL_FROM_ADDRESS: "home@home.test",
            },
            secrets: { HAPPIER_AUTH_EMAIL_SMTP_PASSWORD: { replace: PASSWORD } },
        });
        expect(saved.statusCode).toBe(200);
        expect(saved.body).not.toContain(PASSWORD);

        const test = await post(app, "/v1/home/mail-delivery/test", owner.token, { to: "owner@bücher.test" });
        expect(test.statusCode).toBe(200);
        expect(test.json()).toEqual({ status: "sent" });
        expect(sent.map(({ password, ...message }) => ({ ...message, usedStoredPassword: password === PASSWORD })))
            .toEqual([{ kind: "mail_delivery_test", to: "owner@xn--bcher-kva.test", usedStoredPassword: true, host: "smtp.home.test" }]);

        const readiness = await post(app, "/v1/home/mail-delivery/get", admin.token, {});
        expect(readiness.json()).toMatchObject({ transportConfigured: true, passwordUnreadable: false });

        const read = await post(app, "/v1/home/settings/get", admin.token, {});
        expect(read.statusCode).toBe(200);
        expect(read.body).not.toContain(PASSWORD);
        const password = read.json().entries.find((entry: { key: string }) => entry.key === "HAPPIER_AUTH_EMAIL_SMTP_PASSWORD");
        expect(password).toMatchObject({ value: null, secretSet: true, source: "home" });

        const { result: audit, readSnapshots, writeTransactions } = await captureSqliteTransactionModes("HomeAdministrationEvent", () =>
            post(app, "/v1/home/audit/list", admin.token, {}));
        expect({ readSnapshots, writeTransactions }).toEqual({ readSnapshots: 1, writeTransactions: 0 });
        expect(audit.statusCode).toBe(200);
        expect(audit.body).not.toContain(PASSWORD);
        expect(audit.json().items).toEqual(expect.arrayContaining([
            expect.objectContaining({
                action: "home.settings.set",
                actor: expect.objectContaining({ kind: "account", accountId: owner.accountId }),
                target: { kind: "setting", id: "HAPPIER_AUTH_EMAIL_SMTP_PASSWORD", profile: null },
                summary: { secret: true, key: "HAPPIER_AUTH_EMAIL_SMTP_PASSWORD", from: "unset", to: "set" },
            }),
        ]));

        await db.homeSettings.update({
            where: { id: "home" },
            data: {
                encryptedSecrets: new TextEncoder().encode(JSON.stringify({
                    [passwordKey]: Buffer.from("unreadable test fixture").toString("base64"),
                })),
            },
        });

        vi.stubEnv(passwordKey, deploymentPassword);
        const withOverride = await post(app, "/v1/home/mail-delivery/get", admin.token, {});
        expect(withOverride.statusCode).toBe(200);
        expect(withOverride.json()).toMatchObject({ transportConfigured: true, passwordUnreadable: false });
        const sentWithOverride = await post(app, "/v1/home/mail-delivery/test", owner.token, { to: "owner@home.test" });
        expect(sentWithOverride.statusCode).toBe(200);
        expect(sentWithOverride.json()).toEqual({ status: "sent" });
        expect(sent.at(-1)?.password === deploymentPassword).toBe(true);

        vi.stubEnv(passwordKey, undefined);
        const withoutOverride = await post(app, "/v1/home/mail-delivery/get", admin.token, {});
        expect(withoutOverride.statusCode).toBe(200);
        expect(withoutOverride.json()).toMatchObject({ passwordUnreadable: true });
        const refused = await post(app, "/v1/home/mail-delivery/test", owner.token, { to: "owner@home.test" });
        expect(refused.statusCode).toBe(200);
        expect(refused.json()).toEqual({ status: "failed", reason: "password_unreadable" });
        expect(sent).toHaveLength(2);
    });

    it("keeps writes and the test send to owners and names the refused key", async () => {
        const app = createTestApp();
        const owner = await createAccount("owner");
        const admin = await createAccount("admin");
        const member = await createAccount("member");

        expect((await post(app, "/v1/home/settings/get", member.token, {})).statusCode).toBe(403);
        expect((await post(app, "/v1/home/settings/set", admin.token, { expectedRevision: 0, values: { METRICS_PORT: 9191 } })).statusCode).toBe(403);
        expect((await post(app, "/v1/home/mail-delivery/test", admin.token, { to: "a@home.test" })).statusCode).toBe(403);

        const bootstrap = await post(app, "/v1/home/settings/set", owner.token, { expectedRevision: 0, values: { HAPPIER_INSTANCE_ID: "replica-a" } });
        expect(bootstrap.statusCode).toBe(400);
        expect(bootstrap.json()).toEqual({ error: "home_settings_invalid", key: "HAPPIER_INSTANCE_ID", reason: "not_home_editable" });

        await post(app, "/v1/home/settings/set", owner.token, { expectedRevision: 0, values: { METRICS_PORT: 9191 } });
        const stale = await post(app, "/v1/home/settings/set", owner.token, { expectedRevision: 0, values: { METRICS_PORT: 9292 } });
        expect(stale.statusCode).toBe(409);
        expect(stale.json()).toEqual({ error: "home_settings_revision_conflict" });

        const notConfigured = await post(app, "/v1/home/mail-delivery/test", owner.token, { to: "owner@home.test" });
        expect(notConfigured.json()).toEqual({ status: "failed", reason: "not_configured" });
        expect(sent).toEqual([]);
    });

    it('lets a secret owner read only their own hosted-use events', async () => {
        const app = createTestApp();
        const owner = await createAccount('owner');
        const member = await createAccount('member');
        const other = await createAccount('member');
        await db.homeAdministrationEvent.createMany({ data: [
            { actorKind: 'account', actorAccountId: owner.accountId, action: 'hosted_worker.secret_used',
                targetKind: 'account', targetId: member.accountId,
                summary: { resourceId: 'secret-1', service: 'telegram', purpose: 'send_message' } },
            { actorKind: 'account', actorAccountId: owner.accountId, action: 'hosted_worker.secret_used',
                targetKind: 'account', targetId: other.accountId,
                summary: { resourceId: 'secret-2', service: 'telegram', purpose: 'send_message' } },
            { actorKind: 'account', actorAccountId: owner.accountId, action: 'account.role.set',
                targetKind: 'account', targetId: member.accountId,
                summary: { from: 'member', to: 'admin' } },
        ] });
        const own = await post(app, '/v1/home/audit/list', member.token, { targetId: member.accountId });
        expect(own.statusCode).toBe(200);
        expect(own.json().items).toEqual([expect.objectContaining({ action: 'hosted_worker.secret_used',
            summary: expect.objectContaining({ resourceId: 'secret-1' }) })]);
        expect((await post(app, '/v1/home/audit/list', member.token, { targetId: other.accountId })).statusCode).toBe(403);
    });

    it('shows members their own managed-machine Activity without exposing another machine or administrative events', async () => {
        const app = createTestApp();
        const member = await createAccount('member');
        const other = await createAccount('member');
        const [own, foreign] = await Promise.all([member, other].map(({ accountId }) => db.managedMachine.create({ data: {
            homeId: 'audit-home', custodianAccountId: accountId, admittedActionRequestId: accountId, admittedInput: {},
            launch: {}, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        } })));
        await db.homeAdministrationEvent.createMany({ data: [
            { actorKind: 'managed_controller', action: 'machine.infrastructure_action',
                targetKind: 'machine', targetId: own.id, summary: { operation: 'start' } },
            { actorKind: 'managed_controller', action: 'machine.infrastructure_action',
                targetKind: 'machine', targetId: foreign.id, summary: { operation: 'stop' } },
            { actorKind: 'managed_controller', action: 'machine.infrastructure_action',
                targetKind: 'account', targetId: own.id, summary: { operation: 'create' } },
            { actorKind: 'account', actorAccountId: other.accountId, action: 'account.role.set',
                targetKind: 'account', targetId: member.accountId, summary: { from: 'member', to: 'admin' } },
            { actorKind: 'managed_controller', action: 'hosted_worker.secret_used', targetKind: 'account',
                targetId: member.accountId, summary: { resourceId: 'secret-1', service: 'telegram', purpose: 'send_message' } },
        ] });

        const path = '/v1/home/audit/list';
        const response = await post(app, path, member.token, { limit: 1 });
        expect(response.statusCode, response.body).toBe(200);
        const first = HomeAuditListResultV1Schema.parse(response.json());
        expect(first.nextCursor).toBeTruthy();
        const secondResponse = await post(app, path, member.token, { limit: 1, cursor: first.nextCursor });
        expect(secondResponse.statusCode, secondResponse.body).toBe(200);
        const second = HomeAuditListResultV1Schema.parse(secondResponse.json());
        const items = [...first.items, ...second.items];
        expect(items).toHaveLength(2);
        expect(items).toEqual(expect.arrayContaining([
            expect.objectContaining({ action: 'machine.infrastructure_action', target: expect.objectContaining({ kind: 'machine', id: own.id }) }),
            expect.objectContaining({ action: 'hosted_worker.secret_used', target: expect.objectContaining({ kind: 'account', id: member.accountId }) }),
        ]));
        expect(second.nextCursor).toBeNull();
        const selected = await post(app, path, member.token, { targetId: own.id });
        expect(selected.statusCode, selected.body).toBe(200);
        expect(HomeAuditListResultV1Schema.parse(selected.json()).items).toEqual([
            expect.objectContaining({ action: 'machine.infrastructure_action', target: expect.objectContaining({ kind: 'machine', id: own.id }) }),
        ]);
        expect((await post(app, path, member.token, { targetId: foreign.id })).statusCode).toBe(403);
    });

    async function linkGitHub(accountId: string, providerLogin: string, eligibilityStatus: "eligible" | "ineligible") {
        await db.accountIdentity.create({ data: { accountId, provider: "github", providerUserId: accountId, providerLogin, profile: {},
            token: encryptString(["user", accountId, "github", "token"], "member-token"), eligibilityStatus, eligibilityCheckedAt: new Date() } });
    }

    // The socket layer of a running Server registers this; it forgets earlier sign-in answers.
    const forgetSignInAnswersOnChange = () => registerSignInPolicyEviction({
        sockets: () => [], onSignInPolicyChange: listener => eventRouter.onSignInPolicyChange(listener) });

    it.each([
        { stored: "eligible", reopened: "unknown", member: false, before: 200, after: 403 },
        { stored: "ineligible", reopened: "ineligible", member: true, before: 403, after: 200 },
    ] as const)("asks GitHub again after the way of checking changes, about the deployment's organizations (stored $stored)", async ({ stored, reopened, member, before, after }) => {
        vi.stubEnv("AUTH_REQUIRED_LOGIN_PROVIDERS", "github");
        vi.stubEnv("AUTH_GITHUB_ALLOWED_ORGS", "acme");
        vi.stubEnv("AUTH_GITHUB_ORG_MEMBERSHIP_SOURCE", undefined);
        vi.stubEnv("AUTH_OFFBOARDING_ENABLED", "0");
        const app = createTestApp();
        const owner = await createAccount("owner");
        const admin = await createAccount("admin");
        await linkGitHub(owner.accountId, "home-owner", "eligible");
        await linkGitHub(admin.accountId, "octocat", stored);
        const release = forgetSignInAnswersOnChange();
        const asked: string[] = [];
        vi.stubGlobal("fetch", async (input: string | URL) => {
            const url = String(input);
            if (url.includes("octocat")) asked.push(url);
            return new Response(null, { status: member || !url.includes("octocat") ? 204 : 404 });
        });
        try {
            const read = async () => (await post(app, "/v1/home/settings/get", admin.token, {})).statusCode;
            expect(await read()).toBe(before);
            expect(asked).toEqual([]);

            const saved = await post(app, "/v1/home/settings/set", owner.token, {
                expectedRevision: 0, values: { AUTH_GITHUB_ORG_MEMBERSHIP_SOURCE: "oauth_user_token" },
            });
            expect(saved.statusCode, saved.body).toBe(200);
            // Organizations are still required, so a refusal stands until GitHub answers.
            expect(await db.accountIdentity.findFirst({ where: { accountId: admin.accountId } })).toMatchObject({ eligibilityStatus: reopened, eligibilityCheckedAt: null });
            expect(await read()).toBe(after);
            expect(asked).toEqual([expect.stringContaining("/orgs/acme/")]);
        } finally {
            release();
            vi.unstubAllGlobals();
        }
    });

    it("keeps the stored GitHub answers when the GitHub App that would check waits for a restart", async () => {
        vi.stubEnv("AUTH_REQUIRED_LOGIN_PROVIDERS", "github");
        vi.stubEnv("AUTH_GITHUB_ALLOWED_ORGS", "acme");
        vi.stubEnv("AUTH_GITHUB_ORG_MEMBERSHIP_SOURCE", undefined);
        vi.stubEnv("AUTH_OFFBOARDING_ENABLED", "0");
        for (const key of ["AUTH_GITHUB_APP_ID", "AUTH_GITHUB_APP_PRIVATE_KEY", "AUTH_GITHUB_APP_INSTALLATION_ID_BY_ORG"]) vi.stubEnv(key, undefined);
        await db.homeSettings.create({ data: { id: "home", revision: 1, values: { AUTH_GITHUB_ORG_MEMBERSHIP_SOURCE: "oauth_user_token" } } });
        const app = createTestApp();
        const owner = await createAccount("owner");
        const refused = await createAccount("member");
        await linkGitHub(owner.accountId, "home-owner", "eligible");
        await linkGitHub(refused.accountId, "octocat", "ineligible");
        const answers = () => db.accountIdentity.findMany({ orderBy: { providerLogin: "asc" },
            select: { providerLogin: true, eligibilityStatus: true, eligibilityCheckedAt: true, eligibilityNextCheckAt: true } });
        const before = await answers();
        const release = forgetSignInAnswersOnChange();
        try {
            const saved = await post(app, "/v1/home/settings/set", owner.token, {
                expectedRevision: 1, values: { AUTH_GITHUB_ORG_MEMBERSHIP_SOURCE: "github_app" },
            });
            expect(saved.statusCode, saved.body).toBe(200);
            expect((await post(app, "/v1/home/settings/get", owner.token, {})).statusCode).toBe(200);
            expect(await answers()).toEqual(before);
        } finally {
            release();
        }
    });

    it.each(["0", "1"])("lets the owner back in after the restart when organizations and the GitHub App are saved together (regular checks %s)", async regularChecks => {
        vi.stubEnv("AUTH_REQUIRED_LOGIN_PROVIDERS", "github");
        vi.stubEnv("AUTH_OFFBOARDING_ENABLED", regularChecks);
        vi.stubEnv("AUTH_OFFBOARDING_INTERVAL_SECONDS", "86400");
        for (const key of ["AUTH_GITHUB_ALLOWED_ORGS", "AUTH_GITHUB_ORG_MEMBERSHIP_SOURCE", "AUTH_GITHUB_APP_ID", "AUTH_GITHUB_APP_PRIVATE_KEY", "AUTH_GITHUB_APP_INSTALLATION_ID_BY_ORG"]) vi.stubEnv(key, undefined);
        const app = createTestApp();
        const owner = await createAccount("owner");
        const outsider = await createAccount("admin");
        await linkGitHub(owner.accountId, "home-owner", "eligible");
        await linkGitHub(outsider.accountId, "octocat", "eligible");
        const release = forgetSignInAnswersOnChange();
        vi.stubGlobal("fetch", async (input: string | URL | Request) => {
            const url = input instanceof Request ? input.url : String(input);
            if (url.includes("/access_tokens")) return Response.json({ token: "installation-token" }, { status: 201 });
            return url.endsWith("/orgs/acme/members/home-owner") ? new Response(null, { status: 204 }) : Response.json({ message: "Not Found" }, { status: 404 });
        });
        const read = async () => [(await post(app, "/v1/home/settings/get", owner.token, {})).statusCode, (await post(app, "/v1/home/settings/get", outsider.token, {})).statusCode];
        try {
            const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
            const saved = await post(app, "/v1/home/settings/set", owner.token, { expectedRevision: 0,
                values: { AUTH_GITHUB_ALLOWED_ORGS: ["acme"], AUTH_GITHUB_APP_ID: "42", AUTH_GITHUB_APP_INSTALLATION_ID_BY_ORG: "acme=7" },
                secrets: { AUTH_GITHUB_APP_PRIVATE_KEY: { replace: privateKey } } });
            expect(saved.statusCode, saved.body).toBe(200);
            expect(await read()).toEqual([403, 403]);

            // The next start loads the App and remembers no earlier answer.
            applyStartupHomeEnvToProcess(await loadStartupHomeEnv({ env: process.env, readStored: readStoredHomeSettingsForStartup, log: () => {} }), process.env);
            eventRouter.announceSignInPolicyChange();
            expect(await read()).toEqual([200, 403]);
        } finally {
            release();
            vi.unstubAllGlobals();
            vi.unstubAllEnvs();
            await loadStartupHomeEnv({ env: process.env, readStored: async () => ({ values: {}, secrets: {} }), log: () => {} });
        }
    });

    it("records role changes in the audit trail about the person", async () => {
        const app = createTestApp();
        const owner = await createAccount("owner");
        const member = await createAccount("member");

        expect((await post(app, "/v1/home/accounts/role/set", owner.token, { accountId: member.accountId, homeRole: "admin" })).statusCode).toBe(200);
        const audit = await post(app, "/v1/home/audit/list", owner.token, { targetId: member.accountId });
        expect(audit.json().items).toEqual([
            expect.objectContaining({
                action: "account.role.set",
                summary: { from: "member", to: "admin" },
                target: expect.objectContaining({ kind: "account", id: member.accountId }),
            }),
        ]);
    });
});
