import Fastify, { type FastifyRequest } from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createBuiltinRelayAccessSelection } from "@happier-dev/cli-common/relayAccess";
import { resolveHomeIrohEndpointKeyPath } from "@happier-dev/cli-common/firstPartyRuntime/server";

import { auth } from "@/app/auth/auth";
import { createPerSendAuthEmailDelivery } from "@/app/auth/email/resolveAuthEmailDelivery";
import { createFileHomeConnectionDescriptorContinuityStore } from "@/app/features/homeConnectionDescriptorContinuity";
import { readHomeGovernancePolicy, setHomeGovernancePolicy } from "@/app/home/governance/governancePolicy";
import { readHomeConfigEnv, setHomeSettings } from "@/app/home/settings/homeSettings";
import { readRequestHomeEnvAndSettingsRevision } from "@/app/home/settings/requestHomeEnv";
import { resetPublicServerUrlInferenceCacheForTests } from "@/app/integrations/publicUrl/publicServerUrlInference";
import { markHomeIrohEndpointRetired, registerHomeIrohComposition, resetHomeIrohEndpointStateForTests } from "@/app/iroh/homeIrohEndpoint";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { db } from "@/storage/db";

import { createAppCloseTracker } from "../../testkit/appLifecycle";
import { enableAuthentication } from "../../utils/enableAuthentication";
import { homeGovernanceRoutes } from "./homeGovernanceRoutes";
import { registerHomeReachabilityRoutes } from "./homeReachabilityRoutes";
import { registerHomeSettingsRoutes } from "./homeSettingsRoutes";

const { trackApp, closeTrackedApps } = createAppCloseTracker();

const REACH_ENV_KEYS = [
    "HAPPIER_PUBLIC_SERVER_URL",
    "HAPPIER_WEBAPP_URL",
    "HAPPIER_CANONICAL_SERVER_URL",
    "HAPPIER_HOME_DIR",
    "HAPPIER_RELAY_ACCESS_INFER_PUBLIC_URL",
    "HAPPIER_TAILSCALE_INFER_PUBLIC_URL",
    "HAPPIER_HOME_IROH_MODE",
] as const;

function createTestApp(beforeRoutes?: (request: FastifyRequest) => Promise<void>) {
    const app = Fastify({ logger: false });
    if (beforeRoutes) app.addHook("onRequest", beforeRoutes);
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as any;
    enableAuthentication(typed);
    homeGovernanceRoutes(typed);
    registerHomeSettingsRoutes(typed, {
        authEmailDelivery: createPerSendAuthEmailDelivery({
            readEnv: () => readHomeConfigEnv({}),
            createSmtpTransport: () => ({ async send() {} }),
        }),
    });
    registerHomeReachabilityRoutes(typed);
    return trackApp(typed);
}

let harness: LightSqliteHarness;
let sequence = 0;
let homeDir: string;
const savedEnv: Partial<Record<(typeof REACH_ENV_KEYS)[number], string | undefined>> = {};

async function createAccount(homeRole: "owner" | "admin" | "member"): Promise<Readonly<{ id: string; token: string }>> {
    sequence += 1;
    const account = await db.account.create({
        data: { publicKey: `pk_home_reach_${sequence}`, encryptionMode: "plain", homeRole },
        select: { id: true },
    });
    const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" },
        kind: "account",
        authority: "present_user",
        authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
    });
    return { id: account.id, token };
}

async function post(app: ReturnType<typeof createTestApp>, url: string, token: string, payload: unknown) {
    return await app.inject({ method: "POST", url, headers: { authorization: `Bearer ${token}` }, payload });
}

async function configureRelayAccess(config: Record<string, unknown>): Promise<void> {
    await mkdir(join(homeDir, "relay", "access"), { recursive: true });
    await writeFile(join(homeDir, "relay", "access", "local.json"), JSON.stringify(config), "utf8");
}

beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: "happier-home-reach-routes-",
        initAuth: true,
        initEncrypt: true,
        initFiles: true,
    });
    for (const key of REACH_ENV_KEYS) savedEnv[key] = process.env[key];
}, 120_000);
afterAll(async () => {
    for (const key of REACH_ENV_KEYS) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
    }
    await harness.close();
});
beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), "happier-home-reach-"));
    for (const key of REACH_ENV_KEYS) delete process.env[key];
    process.env.HAPPIER_HOME_DIR = homeDir;
    process.env.HAPPIER_CANONICAL_SERVER_URL = "http://127.0.0.1:43123";
    process.env.HAPPIER_TAILSCALE_INFER_PUBLIC_URL = "0";
    resetPublicServerUrlInferenceCacheForTests();
});
afterEach(async () => {
    await closeTrackedApps();
    await db.homeAdministrationEvent.deleteMany({});
    await db.homeSettings.deleteMany({});
    await db.homeGovernancePolicy.deleteMany({});
    await db.account.deleteMany({});
    await rm(homeDir, { recursive: true, force: true });
});

const LISTENER = { host: "127.0.0.1", port: 43123 };

describe("home.reachability routes", () => {
    it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("reports Iroh retirement pending when the committed disable cannot remove the key", async () => {
        const app = createTestApp();
        const owner = await createAccount("owner");
        process.env.HAPPIER_PUBLIC_SERVER_URL = "https://home.test";
        const env = { ...process.env, HAPPIER_SERVER_LIGHT_DATA_DIR: homeDir };
        const keyPath = resolveHomeIrohEndpointKeyPath({ env });
        const keyDir = dirname(keyPath);
        await mkdir(keyDir, { recursive: true });
        await writeFile(keyPath, Buffer.alloc(32, 7));
        registerHomeIrohComposition({
            env,
            listener: LISTENER,
            apiPort: 43123,
            continuityStore: createFileHomeConnectionDescriptorContinuityStore(join(homeDir, "descriptor.json")),
            native: null,
        });

        try {
            const read = await post(app, "/v1/home/reachability/get", owner.token, {});
            expect(read.statusCode).toBe(200);
            expect(read.json().iroh).toMatchObject({ availability: "available", mode: "enabled" });
            await chmod(keyDir, 0o500);

            const disable = await post(app, "/v1/home/reachability/iroh/set", owner.token, { mode: "disabled" });
            expect((await db.homeSettings.findUniqueOrThrow({ where: { id: "home" } })).values)
                .toMatchObject({ HAPPIER_HOME_IROH_MODE: "disabled" });
            expect(disable.statusCode, disable.body).toBe(200);
            const pending = await post(app, "/v1/home/reachability/get", owner.token, {});
            expect(pending.json().iroh).toMatchObject({ mode: "disabled", state: "failed", failureReason: "endpoint_cleanup_pending", endpointId: null });
            await expect(stat(keyPath)).resolves.toBeDefined();

            await chmod(keyDir, 0o700);
            const retry = await post(app, "/v1/home/reachability/iroh/set", owner.token, { mode: "disabled" });
            expect(retry.statusCode).toBe(200);
            const retired = await post(app, "/v1/home/reachability/get", owner.token, {});
            expect(retired.json().iroh).toMatchObject({ mode: "disabled", state: "retired", failureReason: null, endpointId: null });
            await expect(stat(keyPath)).rejects.toMatchObject({ code: "ENOENT" });
        } finally {
            await chmod(keyDir, 0o700);
            await resetHomeIrohEndpointStateForTests();
        }
    });

    it("judges a later start of direct connections by the settings of that moment", async () => {
        const owner = await createAccount("owner");
        const app = createTestApp();
        // The Home started without direct connections: only this computer reaches it, and nobody can sign up.
        registerHomeIrohComposition({
            env: { ...process.env, HAPPIER_SERVER_LIGHT_DATA_DIR: homeDir, AUTH_ANONYMOUS_SIGNUP_ENABLED: "0" },
            listener: LISTENER,
            apiPort: 43123,
            continuityStore: createFileHomeConnectionDescriptorContinuityStore(join(homeDir, "descriptor.json")),
            native: null,
        });
        markHomeIrohEndpointRetired();
        const start = async () => {
            const response = await post(app, "/v1/home/reachability/iroh/set", owner.token, { mode: "enabled" });
            expect(response.statusCode, response.body).toBe(200);
            return response.json().iroh;
        };
        const allowSignup = async (value: boolean) => {
            const { revision: expectedRevision } = await readHomeGovernancePolicy();
            expect(await setHomeGovernancePolicy({ actorAccountId: owner.id, env: await readHomeConfigEnv(),
                patch: { expectedRevision, confirmWidening: true, authenticationPolicy: { v: 1, anonymousSignup: value } } })).toMatchObject({ status: "applied" });
        };

        try {
            await allowSignup(true);
            expect(await start()).toMatchObject({ mode: "enabled", state: "unavailable", failureReason: "exposure_proof_missing" });
            await allowSignup(false);
            // Past the check, this test's missing native runtime is what stops it.
            expect((await start()).failureReason).not.toBe("exposure_proof_missing");
        } finally {
            await resetHomeIrohEndpointStateForTests();
        }
    });

    it("does not apply Reach from a superseded settings revision", async () => {
        process.env.HAPPIER_PUBLIC_SERVER_URL = "https://home.test";
        const owner = await createAccount("owner");
        const env = { ...process.env, HAPPIER_SERVER_LIGHT_DATA_DIR: homeDir };
        registerHomeIrohComposition({
            env,
            listener: LISTENER,
            apiPort: 43123,
            continuityStore: createFileHomeConnectionDescriptorContinuityStore(join(homeDir, "descriptor.json")),
            native: null,
        });
        let captureDifferentRevision = true;
        const app = createTestApp(async request => {
            if (!captureDifferentRevision || request.url !== "/v1/home/reachability/iroh/set") return;
            captureDifferentRevision = false;
            const { revision } = await readRequestHomeEnvAndSettingsRevision(request);
            expect(await setHomeSettings({
                actorAccountId: owner.id,
                write: { expectedRevision: revision, values: { HAPPIER_WEBAPP_URL: "https://app.home.test" } },
            })).toMatchObject({ status: "applied" });
        });

        try {
            const stale = await post(app, "/v1/home/reachability/iroh/set", owner.token, { mode: "disabled" });
            expect(stale.statusCode, stale.body).toBe(409);
            expect(stale.json()).toEqual({ error: "home_settings_revision_conflict" });
            expect(await db.homeSettings.findUniqueOrThrow({ where: { id: "home" } })).toMatchObject({
                revision: 1, values: { HAPPIER_WEBAPP_URL: "https://app.home.test" },
            });
            expect((await post(app, "/v1/home/reachability/get", owner.token, {})).json().iroh.mode).toBe("enabled");
            const fresh = await post(app, "/v1/home/reachability/iroh/set", owner.token, { mode: "disabled" });
            expect(fresh.statusCode, fresh.body).toBe(200);
            expect(fresh.json()).toMatchObject({
                publicAddress: { url: "https://home.test", source: "deployment" },
                iroh: { mode: "disabled", state: "retired" },
            });
        } finally {
            await resetHomeIrohEndpointStateForTests();
        }
    });

    it("resolves the public address env → stored → inferred → none, and a stored address beats an inferred one (I2)", async () => {
        const app = createTestApp();
        const owner = await createAccount("owner");

        const none = await post(app, "/v1/home/reachability/get", owner.token, {});
        expect(none.statusCode).toBe(200);
        expect(none.json()).toMatchObject({
            publicAddress: { url: null, source: "none" },
            webApp: { url: "https://cloud.happier.dev", source: "default" },
            hostAccess: null,
            iroh: { availability: "not_available", mode: "enabled", modeFixed: false },
        });

        const credentialAccountId = "tunnel-account-private-reference";
        await configureRelayAccess(createBuiltinRelayAccessSelection("cloudflareNamed", { hostname: "tunnel.home.test" }, [{
            purpose: "tunnel.manage", credentialRef: { kind: "connectedAccount", account: {
                service: { pluginId: "happier.deploy.cloudflare", localId: "cloudflare" }, accountId: credentialAccountId,
            } },
        }]));
        const unverified = await post(app, "/v1/home/reachability/get", owner.token, {});
        expect(unverified.json()).toMatchObject({
            publicAddress: { url: null, source: "none" },
            hostAccess: { method: "cloudflare_tunnel", exposure: "public", shareUrl: null },
        });
        expect(unverified.body).not.toContain(credentialAccountId);

        // A desired tunnel hostname is not verified reachability. A configured
        // LAN/custom URL is reported directly by its real access provider.
        await configureRelayAccess(createBuiltinRelayAccessSelection("lan", { url: "https://custom.home.test" }));
        const inferred = await post(app, "/v1/home/reachability/get", owner.token, {});
        expect(inferred.json()).toMatchObject({
            publicAddress: { url: "https://custom.home.test", source: "inferred", inferredFrom: "relay_access" },
            hostAccess: { method: "lan", exposure: "private", shareUrl: "https://custom.home.test" },
        });
        expect(inferred.body).not.toContain(credentialAccountId);
        // Inference is read-only: nothing was written to the environment or stored as a setting.
        expect(process.env.HAPPIER_PUBLIC_SERVER_URL).toBeUndefined();
        expect(await db.homeSettings.count()).toBe(0);

        const plain = await post(app, "/v1/home/settings/set", owner.token, {
            expectedRevision: 0,
            values: { HAPPIER_PUBLIC_SERVER_URL: "http://home.test" },
        });
        expect(plain.statusCode).toBe(400);
        expect(plain.json()).toEqual({ error: "home_settings_invalid", key: "HAPPIER_PUBLIC_SERVER_URL", reason: "out_of_bounds" });

        const stored = await post(app, "/v1/home/settings/set", owner.token, {
            expectedRevision: 0,
            values: { HAPPIER_PUBLIC_SERVER_URL: "https://home.test" },
        });
        expect(stored.statusCode).toBe(200);
        const home = await post(app, "/v1/home/reachability/get", owner.token, {});
        expect(home.json().publicAddress).toEqual({ url: "https://home.test", source: "home" });

        process.env.HAPPIER_PUBLIC_SERVER_URL = "https://ops.home.test";
        const deployment = await post(app, "/v1/home/reachability/get", owner.token, {});
        expect(deployment.json().publicAddress).toEqual({ url: "https://ops.home.test", source: "deployment" });
    });

    it("lets administrators read, keeps the Iroh switch owner-only, and refuses it where direct connections are not composed", async () => {
        const app = createTestApp();
        const owner = await createAccount("owner");
        const admin = await createAccount("admin");
        const member = await createAccount("member");

        expect((await post(app, "/v1/home/reachability/get", member.token, {})).statusCode).toBe(403);
        expect((await post(app, "/v1/home/reachability/get", admin.token, {})).statusCode).toBe(200);
        expect((await post(app, "/v1/home/reachability/iroh/set", admin.token, { mode: "disabled" })).statusCode).toBe(403);

        const unavailable = await post(app, "/v1/home/reachability/iroh/set", owner.token, { mode: "disabled" });
        expect(unavailable.statusCode).toBe(409);
        expect(unavailable.json()).toEqual({ error: "home_iroh_not_available" });

        // The mode is written only with its transition, never as a bare setting.
        const bare = await post(app, "/v1/home/settings/set", owner.token, {
            expectedRevision: 0,
            values: { HAPPIER_HOME_IROH_MODE: "disabled" },
        });
        expect(bare.statusCode).toBe(400);
        expect(bare.json()).toMatchObject({ key: "HAPPIER_HOME_IROH_MODE", reason: "not_home_editable" });
    });
});
