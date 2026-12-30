import { computeAccountEncryptionMigrateKeyFingerprintV1, signAccountContentKeyBindingV1 } from "@happier-dev/protocol";
import { HAPPIER_CLOUD_TERMS_VERSION } from "@happier-dev/protocol/auth/hostedTermsAcceptance";
import { signExternalOAuthFinalize } from "./testkit/externalOAuthFinalizeProof";
import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// The GitHub endpoints and avatar host are faked through the global fetch stub below.
vi.mock("@/app/net/outboundIdentityFetch", () => import("@/testkit/outboundFetchViaGlobalFetch"));
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ZodTypeProvider } from "fastify-type-provider-zod";
import * as privacyKit from "privacy-kit";
import tweetnacl from "tweetnacl";

import { db } from "@/storage/db";
import { connectRoutes } from "./connectRoutes";
import { auth } from "@/app/auth/auth";
import { authPendingSchema } from "./oauthExternal/oauthExternalSchemas";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { createAppCloseTracker } from "../../testkit/appLifecycle";
import { enableAuthentication } from "../../utils/enableAuthentication";

const { trackApp, closeTrackedApps } = createAppCloseTracker();

import { deleteAccountFixtures } from "@/testkit/deleteAccountFixtures";
import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { authRoutes } from "@/app/api/routes/auth/authRoutes";
import { accountRoutes } from "@/app/api/routes/account/accountRoutes";
import { ACCOUNT_DIRECTORY_ERROR_CODES_V1, buildAccountDirectoryHomeLoginAssertionHttpPathV1, HomeConnectionDescriptorV1Schema, getHomeLoginAdmissionId, HOME_LOGIN_HTTP_PATH_V1, HomeLoginAssertionResponseV1Schema, HomeLoginRedemptionResponseV1Schema } from "@happier-dev/protocol/auth/accountDirectory";
import { createHomeEnrollmentTokenRecipient, getHomeEnrollmentTokenRecipientProfile } from "@happier-dev/protocol/crypto/homeEnrollmentTokenRecipient";
import { openDirectoryHomeLoginToken } from "@happier-dev/cli-common/accountService";
import { projectAuthenticationMethodCatalogFromAuthEntry } from "@happier-dev/cli-common/authentication/authMethodCatalog";
import { fetchCliHomeAuthEntry } from "../../../../../../cli/src/auth/accountService/cliAuthEntryClient";
import { authenticateCliAccountService } from "../../../../../../cli/src/auth/accountService/cliAccountServiceAuth";

import { startServerLight } from "../../../../../../../packages/tests/src/testkit/process/serverLight";
import { resolveServerSourceModeDefaults } from "../../../../../../../packages/tests/src/testkit/process/providerSourcePreparation.mjs";
import { reserveAvailablePort } from "../../../../../../../packages/tests/src/testkit/network/reserveAvailablePort";

const DIRECTORY_PROOF = "directory-proof-secret";
const DIRECTORY_PROOF_HASH = createHash("sha256").update(DIRECTORY_PROOF, "utf8").digest("hex");
const SERVING_ENDPOINT_URL = "https://accounts.example.test";
const CANONICAL_SERVER_URL = "https://accounts.internal.example.test";

function createTestApp() {
    const app = Fastify({ logger: false });
    enableSchemaValidation(app);
    const typed = app.withTypeProvider<ZodTypeProvider>() as any;
    enableAuthentication(typed);
    typed.get(
        "/_test/account-directory-admission",
        {
            config: { allowAccountDirectoryToken: true },
            preHandler: typed.authenticate,
        },
        async () => ({ ok: true }),
    );
    typed.get(
        "/_test/full-account-only",
        { preHandler: typed.authenticate },
        async () => ({ ok: true }),
    );
    return trackApp(typed);
}

function applyDirectoryOAuthEnv(
    harness: LightSqliteHarness,
    overrides: Record<string, string | undefined> = {},
): void {
    harness.resetEnv({
        HAPPIER_AUTH_SIGN_IN_SERVICE_MODE: "self",
        HAPPIER_SERVER_IDENTITY_ID: "srv_directory_oauth_test",
        HAPPIER_CANONICAL_SERVER_URL: CANONICAL_SERVER_URL,
        HAPPIER_PUBLIC_SERVER_URL: SERVING_ENDPOINT_URL,
        GITHUB_CLIENT_ID: "gh_client",
        GITHUB_CLIENT_SECRET: "gh_secret",
        GITHUB_REDIRECT_URL: "https://api.example.test/v1/oauth/github/callback",
        HAPPIER_WEBAPP_URL: "https://app.example.test",
        AUTH_SIGNUP_PROVIDERS: "github",
        HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_ENABLED: "1",
        HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_PROVIDERS: "github",
        HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
        ...overrides,
    });
}

function stubGithubProviderNetwork(profile: unknown = { id: 123, login: "octocat" }): void {
    globalThis.fetch = (async (url: any) => {
        if (typeof url === "string" && url.includes("https://github.com/login/oauth/access_token")) {
            return { ok: true, json: async () => ({ access_token: "tok_1" }) } as any;
        }
        if (typeof url === "string" && url.includes("https://api.github.com/user")) {
            return { ok: true, json: async () => profile } as any;
        }
        throw new Error(`Unexpected fetch: ${String(url)}`);
    }) as any;
}

async function seedLinkedAccount(params: { providerUserId: string; encryptionMode?: string }) {
    const account = await db.account.create({
        data: {
            publicKey: null,
            encryptionMode: params.encryptionMode ?? "plain",
        },
        select: { id: true },
    });
    await db.accountIdentity.create({
        data: {
            accountId: account.id,
            provider: "github",
            providerUserId: params.providerUserId,
            providerLogin: "octocat",
        },
    });
    return account;
}

async function requestDirectoryParams(
    app: any,
    query: Record<string, string | undefined>,
) {
    const search = new URLSearchParams();
    const withDefaults = query.purpose === "account_directory" && query.canonicalServerUrl === undefined
        ? { canonicalServerUrl: CANONICAL_SERVER_URL, ...query }
        : query;
    for (const [key, value] of Object.entries(withDefaults)) {
        if (value !== undefined) search.set(key, value);
    }
    return await app.inject({
        method: "GET",
        url: `/v1/auth/external/github/params?${search.toString()}`,
    });
}

async function runCallback(app: any, authorizeUrl: string) {
    const state = new URL(authorizeUrl).searchParams.get("state");
    expect(state).toBeTruthy();
    return await app.inject({
        method: "GET",
        url: `/v1/oauth/github/callback?code=c1&state=${encodeURIComponent(state!)}`,
    });
}

async function readHomeModeAfterDirectoryLogin(
    request: (path: string, init?: RequestInit) => Promise<Response>,
    serverIdentityId: string,
    directoryToken: string,
) {
    const recipient = await createHomeEnrollmentTokenRecipient(
        getHomeEnrollmentTokenRecipientProfile(), (size) => new Uint8Array(randomBytes(size)));
    const post = (path: string, body: object, token?: string) => request(path, {
        method: "POST", body: JSON.stringify(body),
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    });
    const assertionResponse = await post(buildAccountDirectoryHomeLoginAssertionHttpPathV1(serverIdentityId), {
        v: 1, homeServerIdentityId: serverIdentityId, clientBoxPublicKeyBase64: privacyKit.encodeBase64(new Uint8Array(recipient.publicKey)),
    }, directoryToken);
    const assertion = HomeLoginAssertionResponseV1Schema.parse(await assertionResponse.json());
    const entered = await post(HOME_LOGIN_HTTP_PATH_V1, { v: 1, assertion });
    const redemption = HomeLoginRedemptionResponseV1Schema.parse(await entered.json());
    if (!("homeAccountId" in redemption)) throw new Error("The Home did not name its Account");
    const home = await openDirectoryHomeLoginToken({
        redemption, assertion, secretKey: recipient.secretKey,
        admission: { homeId: serverIdentityId, accountId: redemption.homeAccountId, admissionId: getHomeLoginAdmissionId(assertion) },
    });

    const homeEncryption = await request("/v1/account/encryption", { headers: { authorization: `Bearer ${home!.token}` } });
    expect(homeEncryption.status).toBe(200);
    return (await homeEncryption.json() as { mode: unknown }).mode;
}

describe("connectRoutes (Account Directory OAuth purpose)", () => {
    const originalFetch = globalThis.fetch;
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-oauth-account-directory-",
            initAuth: true,
            initEncrypt: true,
        });
    }, 120_000);

    afterEach(async () => {
        await closeTrackedApps();
        harness.resetEnv();
        vi.unstubAllGlobals();
        globalThis.fetch = originalFetch;
        await db.repeatKey.deleteMany();
        await db.homeSettings.deleteMany();
        await db.homeGovernancePolicy.deleteMany();
        await db.simpleCache.deleteMany({ where: { key: "server_identity_id" } }).catch(() => undefined);
        await db.accountIdentity.deleteMany();
        await deleteAccountFixtures();
    });

    afterAll(async () => {
        await harness.close();
        globalThis.fetch = originalFetch;
    });

    it("params binds the directory purpose and the serving-owner endpoint into the signed state", async () => {
        applyDirectoryOAuthEnv(harness);
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const paramsRes = await requestDirectoryParams(app, {
            purpose: "account_directory",
            mode: "keyless",
            proofHash: DIRECTORY_PROOF_HASH,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
        });
        expect(paramsRes.statusCode).toBe(200);
        const paramsJson = paramsRes.json() as {
            url: string;
            purpose: string;
            credentialTarget: string;
            endpointUrl: string;
            endpointServerIdentityId: string;
            canonicalServerUrl: string;
        };
        expect(paramsJson.purpose).toBe("account_directory");
        expect(paramsJson.credentialTarget).toBe("account_directory");
        expect(paramsJson.endpointUrl).toBe(SERVING_ENDPOINT_URL);
        expect(paramsJson.endpointServerIdentityId).toBe(serverIdentityId);
        expect(paramsJson.canonicalServerUrl).toBe(CANONICAL_SERVER_URL);

        const verifiedState = await auth.verifyOauthStateToken(
            new URL(paramsJson.url).searchParams.get("state")!,
        );
        expect(verifiedState).not.toBeNull();
        expect(verifiedState!.flow).toBe("auth");
        expect(verifiedState!.purpose).toBe("account_directory");
        expect(verifiedState!.userId).toBeNull();
        expect(verifiedState!.publicKey).toBeNull();
        expect(verifiedState!.proofHash).toBe(DIRECTORY_PROOF_HASH);
        expect(verifiedState!.endpointUrl).toBe(SERVING_ENDPOINT_URL);
        expect(verifiedState!.endpointServerIdentityId).toBe(serverIdentityId);
        expect(verifiedState!.canonicalServerUrl).toBe(CANONICAL_SERVER_URL);

        await app.close();
    });

    it("params fails closed when the directory endpoint is not the serving Account Service", async () => {
        applyDirectoryOAuthEnv(harness);
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const foreignUrl = await requestDirectoryParams(app, {
            purpose: "account_directory",
            mode: "keyless",
            proofHash: DIRECTORY_PROOF_HASH,
            endpointUrl: "https://evil.example.test",
            endpointServerIdentityId: serverIdentityId,
        });
        expect(foreignUrl.statusCode).toBe(400);
        expect(foreignUrl.json()).toEqual({ error: "invalid-account-directory-target" });

        const foreignIdentity = await requestDirectoryParams(app, {
            purpose: "account_directory",
            mode: "keyless",
            proofHash: DIRECTORY_PROOF_HASH,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: "srv_not_the_serving_owner",
        });
        expect(foreignIdentity.statusCode).toBe(400);
        expect(foreignIdentity.json()).toEqual({ error: "invalid-account-directory-target" });

        applyDirectoryOAuthEnv(harness, {
            HAPPIER_PUBLIC_SERVER_URL: undefined,
        });
        const noCanonicalUrl = await requestDirectoryParams(app, {
            purpose: "account_directory",
            mode: "keyless",
            proofHash: DIRECTORY_PROOF_HASH,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
        });
        expect(noCanonicalUrl.statusCode).toBe(400);

        await app.close();
    });

    it("params fails closed for unknown, contradictory, or unbound directory purpose requests", async () => {
        applyDirectoryOAuthEnv(harness);
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const unknownPurpose = await requestDirectoryParams(app, {
            purpose: "home_login",
            mode: "keyless",
            proofHash: DIRECTORY_PROOF_HASH,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
        });
        expect(unknownPurpose.statusCode).toBeGreaterThanOrEqual(400);

        const keyedDirectory = await requestDirectoryParams(app, {
            purpose: "account_directory",
            mode: "keyless",
            proofHash: DIRECTORY_PROOF_HASH,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
            publicKey: "dG90YWxseW5vdG9uZQ==",
        });
        expect(keyedDirectory.statusCode).toBeGreaterThanOrEqual(400);

        const unboundDirectory = await requestDirectoryParams(app, {
            purpose: "account_directory",
            mode: "keyless",
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
        });
        expect(unboundDirectory.statusCode).toBeGreaterThanOrEqual(400);

        const missingEndpoint = await requestDirectoryParams(app, {
            purpose: "account_directory",
            mode: "keyless",
            proofHash: DIRECTORY_PROOF_HASH,
        });
        expect(missingEndpoint.statusCode).toBeGreaterThanOrEqual(400);

        await app.close();
    });

    it("oauth state serialization fails closed for forged purpose bindings", async () => {
        applyDirectoryOAuthEnv(harness);
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);

        await expect(auth.createOauthStateToken({
            flow: "auth",
            provider: "github",
            sid: "sid-1",
            purpose: "home_login" as unknown as "account_directory",
        })).rejects.toThrow();

        await expect(auth.createOauthStateToken({
            flow: "auth",
            provider: "github",
            sid: "sid-1",
            purpose: "account_directory",
            userId: "someone",
            proofHash: DIRECTORY_PROOF_HASH,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
        })).rejects.toThrow();

        await expect(auth.createOauthStateToken({
            flow: "auth",
            provider: "github",
            sid: "sid-1",
            purpose: "account_directory",
            publicKey: "aa",
            proofHash: DIRECTORY_PROOF_HASH,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
        })).rejects.toThrow();

        await expect(auth.createOauthStateToken({
            flow: "auth",
            provider: "github",
            sid: "sid-1",
            proofHash: DIRECTORY_PROOF_HASH,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
        })).rejects.toThrow();

        await expect(auth.createOauthStateToken({
            flow: "connect",
            provider: "github",
            sid: "sid-1",
            userId: "someone",
            purpose: "account_directory",
            proofHash: DIRECTORY_PROOF_HASH,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
        })).rejects.toThrow();

        const state = await auth.createOauthStateToken({
            flow: "auth",
            provider: "github",
            sid: "sid-1",
            proofHash: DIRECTORY_PROOF_HASH,
            purpose: "account_directory",
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
            canonicalServerUrl: CANONICAL_SERVER_URL,
        });
        const verified = await auth.verifyOauthStateToken(state);
        expect(verified).toMatchObject({
            flow: "auth",
            provider: "github",
            purpose: "account_directory",
            userId: null,
            publicKey: null,
            proofHash: DIRECTORY_PROOF_HASH,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
            canonicalServerUrl: CANONICAL_SERVER_URL,
        });
    });

    it("completes the directory corridor through callback and finalize-keyless with exactly the restricted provenance", async () => {
        applyDirectoryOAuthEnv(harness);
        stubGithubProviderNetwork();
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        const account = await seedLinkedAccount({ providerUserId: "123" });

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const paramsRes = await requestDirectoryParams(app, {
            purpose: "account_directory",
            mode: "keyless",
            proofHash: DIRECTORY_PROOF_HASH,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
        });
        expect(paramsRes.statusCode).toBe(200);

        const callbackRes = await runCallback(app, (paramsRes.json() as { url: string }).url);
        expect(callbackRes.statusCode).toBe(302);
        const redirect = new URL(callbackRes.headers.location!);
        expect(redirect.searchParams.get("purpose")).toBe("account_directory");
        expect(redirect.searchParams.get("credentialTarget")).toBe("account_directory");
        expect(redirect.searchParams.has("provisioning")).toBe(false);
        expect(redirect.searchParams.get("endpointUrl")).toBe(SERVING_ENDPOINT_URL);
        expect(redirect.searchParams.get("endpointServerIdentityId")).toBe(serverIdentityId);
        const pendingKey = redirect.searchParams.get("pending");
        expect(pendingKey).toMatch(/^oauth_pending_/);

        const stored = await db.repeatKey.findUnique({ where: { key: pendingKey! } });
        expect(stored).not.toBeNull();
        const parsedPending = authPendingSchema.safeParse(JSON.parse(stored!.value));
        expect(parsedPending.success).toBe(true);
        if (parsedPending.success) {
            expect(parsedPending.data).toMatchObject({
                v: 2,
                purpose: "account_directory",
                proofHash: DIRECTORY_PROOF_HASH,
                canonicalServerUrl: CANONICAL_SERVER_URL,
            });
        }

        const finalizeRes = await app.inject({
            method: "POST",
            url: "/v1/auth/external/github/finalize-keyless",
            headers: { "content-type": "application/json" },
            payload: { pending: pendingKey, proof: DIRECTORY_PROOF },
        });
        expect(finalizeRes.statusCode).toBe(200);
        const { token } = finalizeRes.json() as { token: string };

        const verified = await auth.verifyToken(token);
        expect(verified).not.toBeNull();
        expect(verified!.userId).toBe(account.id);
        expect(verified!.authTokenKind).toBe("account_directory");
        expect(verified!.authority).toBe("present_user");

        const [directoryAdmission, fullOnlyAdmission] = await Promise.all([
            app.inject({
                method: "GET",
                url: "/_test/account-directory-admission",
                headers: { authorization: `Bearer ${token}` },
            }),
            app.inject({
                method: "GET",
                url: "/_test/full-account-only",
                headers: { authorization: `Bearer ${token}` },
            }),
        ]);
        expect(directoryAdmission.statusCode).toBe(200);
        expect(fullOnlyAdmission.statusCode).toBe(403);

        expect(await db.repeatKey.findUnique({ where: { key: pendingKey! } })).toBeNull();
        const identities = await db.accountIdentity.findMany({ where: { accountId: account.id } });
        expect(identities.length).toBe(1);
        expect(await db.accountHomeDirectoryEntry.findUnique({
            where: { accountId_homeServerIdentityId: { accountId: account.id, homeServerIdentityId: serverIdentityId } },
        })).toMatchObject({ accountId: account.id, homeServerIdentityId: serverIdentityId });
        expect(await db.accountDirectoryLink.findUnique({
            where: { issuerServerIdentityId_issuerSubjectId: { issuerServerIdentityId: serverIdentityId, issuerSubjectId: account.id } },
        })).toMatchObject({ accountId: account.id, issuerSubjectId: account.id });

        await app.close();
    });

    it.each([
        ["public endpoint", { HAPPIER_PUBLIC_SERVER_URL: "https://changed.example.test" }],
        ["canonical audience", { HAPPIER_CANONICAL_SERVER_URL: "https://changed.internal.example.test" }],
    ] as const)("rejects keyless finalization after the current %s changes", async (_label, changedEnv) => {
        applyDirectoryOAuthEnv(harness);
        stubGithubProviderNetwork();
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        await seedLinkedAccount({ providerUserId: "123" });

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const paramsRes = await requestDirectoryParams(app, {
            purpose: "account_directory",
            mode: "keyless",
            proofHash: DIRECTORY_PROOF_HASH,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
        });
        const callbackRes = await runCallback(
            app,
            (paramsRes.json() as { url: string }).url,
        );
        const pending = new URL(callbackRes.headers.location!)
            .searchParams.get("pending");
        expect(pending).toMatch(/^oauth_pending_/);

        Object.assign(process.env, changedEnv);
        const finalizeRes = await app.inject({
            method: "POST",
            url: "/v1/auth/external/github/finalize-keyless",
            headers: { "content-type": "application/json" },
            payload: { pending, proof: DIRECTORY_PROOF },
        });

        expect(finalizeRes.statusCode).toBe(400);
        expect(finalizeRes.json()).toEqual({ error: "invalid-pending" });
        expect(await db.repeatKey.findUnique({
            where: { key: pending! },
        })).toBeNull();

        await app.close();
    });

    it("atomically consumes one linked keyless Directory continuation across concurrent finalization", async () => {
        applyDirectoryOAuthEnv(harness);
        stubGithubProviderNetwork();
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        const account = await seedLinkedAccount({ providerUserId: "123" });

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const paramsRes = await requestDirectoryParams(app, {
            purpose: "account_directory",
            mode: "keyless",
            proofHash: DIRECTORY_PROOF_HASH,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
        });
        const callbackRes = await runCallback(
            app,
            (paramsRes.json() as { url: string }).url,
        );
        const pending = new URL(callbackRes.headers.location!)
            .searchParams.get("pending");
        expect(pending).toMatch(/^oauth_pending_/);

        const responses = await Promise.all([
            app.inject({
                method: "POST",
                url: "/v1/auth/external/github/finalize-keyless",
                headers: { "content-type": "application/json" },
                payload: { pending, proof: DIRECTORY_PROOF },
            }),
            app.inject({
                method: "POST",
                url: "/v1/auth/external/github/finalize-keyless",
                headers: { "content-type": "application/json" },
                payload: { pending, proof: DIRECTORY_PROOF },
            }),
        ]);
        const winner = responses.find((response) => response.statusCode === 200);
        const loser = responses.find((response) => response.statusCode !== 200);

        expect(responses.map((response) => response.statusCode).sort(), JSON.stringify(responses.map((response) => response.json()))).toEqual([
            200,
            400,
        ]);
        expect(loser?.json()).toEqual({ error: "invalid-pending" });
        expect(winner?.json()).toMatchObject({ success: true });
        expect(await auth.verifyToken(
            (winner?.json() as { token: string }).token,
        )).toMatchObject({
            userId: account.id,
            authTokenKind: "account_directory",
            authority: "present_user",
        });

        await app.close();
    });

    it.each([
        { storagePolicy: "plaintext_only", modes: "plain", mode: "plain" },
        { storagePolicy: "optional", modes: "plain,e2ee", mode: "plain" },
        { storagePolicy: "optional", modes: "plain,e2ee", mode: "e2ee" },
        { storagePolicy: "required_e2ee", modes: "e2ee", mode: "e2ee" },
        { storagePolicy: "required_e2ee", modes: "e2ee", mode: "e2ee", attemptMode: "keyed" },
        { storagePolicy: "optional", modes: "plain,e2ee", mode: "plain", changeRole: true },
        { storagePolicy: "optional", modes: "plain,e2ee", mode: "e2ee", changeRole: true },
    ])("adjudicates a new Directory sign-up ($storagePolicy, $mode, start: $attemptMode, role removed: $changeRole)", async ({
        storagePolicy, modes, mode, attemptMode = "keyless", changeRole = false,
    }) => {
        const canonicalServerUrl = "https://api.happier.dev";
        const serverIdentityId = "srv_directory_oauth_test";
        applyDirectoryOAuthEnv(harness, {
            HAPPIER_CANONICAL_SERVER_URL: canonicalServerUrl,
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: storagePolicy,
            HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_AUTO_PROVISION: "1",
        });
        stubGithubProviderNetwork({ id: 987, login: "new-account" });
        const app = createTestApp();
        connectRoutes(app);
        accountRoutes(app);
        await app.ready();

        const signingKeyPair = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(29));
        const params = await requestDirectoryParams(app, {
            purpose: "account_directory", mode: attemptMode,
            ...(attemptMode === "keyless" ? { proofHash: DIRECTORY_PROOF_HASH } : {
                publicKey: privacyKit.encodeBase64(signingKeyPair.publicKey),
            }),
            endpointUrl: SERVING_ENDPOINT_URL, endpointServerIdentityId: serverIdentityId, canonicalServerUrl,
        });
        expect(params.statusCode, params.body).toBe(200);
        const callback = await runCallback(app, params.json().url);
        expect(callback.statusCode).toBe(302);
        const redirect = new URL(callback.headers.location!);
        expect(Object.fromEntries(redirect.searchParams)).toMatchObject({
            mode: attemptMode, purpose: "account_directory", credentialTarget: "account_directory",
            endpointUrl: SERVING_ENDPOINT_URL, endpointServerIdentityId: serverIdentityId, canonicalServerUrl,
            storagePolicy, provisioning: "required", provisioningModes: modes,
        });
        expect(await db.account.count()).toBe(0);
        const pending = redirect.searchParams.get("pending")!;
        const contentPublicKey = tweetnacl.box.keyPair().publicKey;
        const contentPublicKeySig = signAccountContentKeyBindingV1({
            accountSigningSecretKey: signingKeyPair.secretKey, contentPublicKey,
        });
        const finalize = async (acceptTerms: boolean) => await app.inject({
            method: "POST",
            url: `/v1/auth/external/github/${mode === "plain" ? "finalize-keyless" : "finalize"}`,
            payload: {
                pending,
                ...(attemptMode === "keyless" ? { proof: DIRECTORY_PROOF } : {}),
                ...(mode === "plain" ? { provisionPlain: true } : {
                    ...await signExternalOAuthFinalize({ providerId: "github", pending, signingKeyPair, credentialKind: "account_directory" }),
                    contentPublicKey: privacyKit.encodeBase64(contentPublicKey),
                    contentPublicKeySig: privacyKit.encodeBase64(contentPublicKeySig),
                }),
                ...(acceptTerms ? { termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } } : {}),
            },
        });
        const needsTerms = await finalize(false);
        expect(needsTerms.statusCode, needsTerms.body).toBe(403);
        expect(needsTerms.json()).toEqual({ error: "terms_acceptance_required" });
        expect(await db.account.count()).toBe(0);

        if (changeRole) {
            await db.homeGovernancePolicy.create({
                data: { id: "home", authenticationPolicy: { v: 1, signInService: { mode: "disabled" } } },
            });
            const refused = await finalize(true);
            expect(refused.statusCode).toBe(403);
            expect(refused.json()).toEqual({ error: "not-eligible" });
            expect(await db.account.count()).toBe(0);
            return;
        }
        const accepted = await finalize(true);
        expect(accepted.statusCode, accepted.body).toBe(200);
        if (mode === "e2ee") expect(accepted.json()).toMatchObject({ accountCreated: true });
        const verified = await auth.verifyToken(accepted.json().token);
        expect(verified).toMatchObject({ authTokenKind: "account_directory", authority: "present_user" });
        const account = await db.account.findUniqueOrThrow({ where: { id: verified!.userId } });
        expect(account).toMatchObject({
            encryptionMode: mode, acceptedTermsVersion: HAPPIER_CLOUD_TERMS_VERSION,
            preferredHomeServerIdentityId: serverIdentityId,
        });
        if (mode === "e2ee") {
            expect(new Uint8Array(account.contentPublicKey!)).toEqual(contentPublicKey);
            expect(new Uint8Array(account.contentPublicKeySig!)).toEqual(contentPublicKeySig);
            const homeToken = await auth.createToken(account.id, undefined, {
                signIn: { none: "readiness" }, kind: "account", authority: "present_user",
            });
            const currentness = await app.inject({
                method: "GET", url: "/v1/account/encryption/currentness",
                headers: { authorization: `Bearer ${homeToken}` },
            });
            expect(currentness.statusCode, currentness.body).toBe(200);
            expect(currentness.json()).toMatchObject({
                mode: "e2ee",
                signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(signingKeyPair.publicKey),
                contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(contentPublicKey),
                recipientEnvelopeReadiness: { status: "unavailable", reason: "encryption_setup_required" },
            });
        } else {
            expect(account.contentPublicKey).toBeNull();
        }
        expect(await db.accountIdentity.count({ where: { accountId: account.id, provider: "github" } })).toBe(1);
    });

    it.each(["self", "disabled"] as const)("preserves the unlinked Directory fallback with Home sign-in service %s", async (serviceMode) => {
        applyDirectoryOAuthEnv(harness, {
            HAPPIER_AUTH_SIGN_IN_SERVICE_MODE: serviceMode,
            HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_AUTO_PROVISION: "1",
        });
        stubGithubProviderNetwork({
            id: 987,
            login: "unlinked-directory-user",
        });
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const paramsRes = await requestDirectoryParams(app, {
            purpose: "account_directory",
            mode: "keyless",
            proofHash: DIRECTORY_PROOF_HASH,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
        });
        expect(paramsRes.statusCode).toBe(200);

        const callbackRes = await runCallback(
            app,
            (paramsRes.json() as { url: string }).url,
        );
        expect(callbackRes.statusCode).toBe(302);
        const redirect = new URL(callbackRes.headers.location!);
        expect(redirect.searchParams.get("mode")).toBe("keyless");
        expect(redirect.searchParams.get("provisioning")).toBe(serviceMode === "self" ? "required" : null);
        const pending = redirect.searchParams.get("pending");
        expect(pending).toMatch(/^oauth_pending_/);

        const finalizeRes = await app.inject({
            method: "POST",
            url: "/v1/auth/external/github/finalize-keyless",
            headers: { "content-type": "application/json" },
            payload: {
                pending,
                proof: DIRECTORY_PROOF,
            },
        });
        expect(finalizeRes.statusCode).toBe(403);
        expect(finalizeRes.json()).toEqual({
            error: "keyed-authentication-required",
        });
        expect(await db.repeatKey.findUnique({
            where: { key: pending! },
        })).toBeNull();

        await app.close();
    });

    it("creates a first-time keyed Directory account and bootstraps its same-service Home through the canonical OAuth route", async () => {
        applyDirectoryOAuthEnv(harness);
        stubGithubProviderNetwork({
            id: 789,
            login: "directory-keyed-user",
        });
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        const keyPair = tweetnacl.sign.keyPair.fromSeed(
            new Uint8Array(32).fill(29),
        );
        const publicKey = privacyKit.encodeBase64(
            new Uint8Array(keyPair.publicKey),
        );

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const paramsRes = await requestDirectoryParams(app, {
            purpose: "account_directory",
            mode: "keyed",
            publicKey,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
        });
        expect(paramsRes.statusCode).toBe(200);
        const authorizeUrl = (paramsRes.json() as { url: string }).url;
        const state = new URL(authorizeUrl).searchParams.get("state");
        expect(state).toBeTruthy();
        expect(await auth.verifyOauthStateToken(state!)).toMatchObject({
            flow: "auth",
            provider: "github",
            purpose: "account_directory",
            publicKey: privacyKit.encodeHex(
                new Uint8Array(keyPair.publicKey),
            ),
            proofHash: null,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
        });

        const callbackRes = await runCallback(app, authorizeUrl);
        expect(callbackRes.statusCode).toBe(302);
        const redirect = new URL(callbackRes.headers.location!);
        expect(redirect.searchParams.get("mode")).toBe("keyed");
        expect(redirect.searchParams.get("purpose")).toBe("account_directory");
        const pending = redirect.searchParams.get("pending");
        expect(pending).toMatch(/^oauth_pending_/);

        const stored = await db.repeatKey.findUnique({
            where: { key: pending! },
        });
        const parsedStored = authPendingSchema.safeParse(
            JSON.parse(stored!.value),
        );
        if (!parsedStored.success) throw parsedStored.error;
        expect(JSON.parse(stored!.value)).toMatchObject({
            v: 2,
            flow: "auth",
            authMode: "keyed",
            purpose: "account_directory",
            publicKeyHex: privacyKit.encodeHex(
                new Uint8Array(keyPair.publicKey),
            ),
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
        });

        const finalizeRes = await app.inject({
            method: "POST",
            url: "/v1/auth/external/github/finalize",
            headers: { "content-type": "application/json" },
            payload: {
                pending,
                ...(await signExternalOAuthFinalize({ providerId: "github", pending: pending!, signingKeyPair: keyPair, credentialKind: "account_directory" })),
            },
        });
        expect(finalizeRes.statusCode).toBe(200);
        const verified = await auth.verifyToken(
            (finalizeRes.json() as { token: string }).token,
        );
        expect(verified).toMatchObject({
            authTokenKind: "account_directory",
            authority: "present_user",
        });
        const account = await db.account.findUnique({
            where: {
                publicKey: privacyKit.encodeHex(
                    new Uint8Array(keyPair.publicKey),
                ),
            },
            select: {
                id: true,
                encryptionMode: true,
                preferredHomeServerIdentityId: true,
            },
        });
        expect(account).toMatchObject({
            id: verified!.userId,
            encryptionMode: "e2ee",
            preferredHomeServerIdentityId: serverIdentityId,
        });
        await expect(db.accountHomeDirectoryEntry.findMany({
            where: { accountId: verified!.userId },
            select: {
                homeServerIdentityId: true,
                canonicalServerUrl: true,
            },
        })).resolves.toEqual([{
            homeServerIdentityId: serverIdentityId,
            canonicalServerUrl: CANONICAL_SERVER_URL,
        }]);
        await expect(db.accountDirectoryLink.findMany({
            where: { accountId: verified!.userId },
            select: {
                issuerServerIdentityId: true,
                issuerSubjectId: true,
            },
        })).resolves.toEqual([{
            issuerServerIdentityId: serverIdentityId,
            issuerSubjectId: verified!.userId,
        }]);

        await app.close();
    });

    it.each([
        { storagePolicy: "plaintext_only", mode: "plain", oauthMode: "keyless", serviceMode: "self" },
        { storagePolicy: "required_e2ee", mode: "e2ee", oauthMode: "keyed", serviceMode: "self" },
        { storagePolicy: "plaintext_only", mode: "plain", oauthMode: "keyless", serviceMode: "disabled" },
    ] as const)("applies $storagePolicy to first CLI provider sign-up with Home service mode $serviceMode", async ({
        storagePolicy, mode, oauthMode, serviceMode,
    }) => {
        applyDirectoryOAuthEnv(harness, {
            HAPPIER_AUTH_SIGN_IN_SERVICE_MODE: serviceMode,
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: storagePolicy,
            HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_AUTO_PROVISION: "1",
        });
        stubGithubProviderNetwork({ id: 790, login: "directory-cli-user" });
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        const app = createTestApp();
        connectRoutes(app as any);
        authRoutes(app as any);
        accountRoutes(app as any);
        await app.ready();
        const request = async (path: string, init: RequestInit = {}) => {
            const response = await app.inject({
                method: init.method ?? "GET", url: path,
                headers: Object.fromEntries(new Headers(init.headers)), payload: init.body,
            });
            return new Response(response.body, { status: response.statusCode });
        };

        const entry = await fetchCliHomeAuthEntry({
            serverUrl: SERVING_ENDPOINT_URL, purpose: "account_service",
            fetchImpl: (url, init) => {
                const target = new URL(String(url));
                return request(target.pathname + target.search, init);
            },
        });
        if (entry.kind !== "ready" || entry.projection.state !== "ready") {
            throw new Error("The Account Service did not publish an authentication catalog");
        }
        const catalog = projectAuthenticationMethodCatalogFromAuthEntry(entry.projection);
        const provision = catalog.methods.find(({ id }) => id === "github")?.enabledActions
            .filter(({ id }) => id === "provision");
        expect.soft(provision?.map(({ mode }) => mode)).toEqual([oauthMode]);
        const selected = provision?.find(({ mode }) => mode === oauthMode);
        if (!selected) throw new Error("Missing provider sign-up method");

        const signedUp = await authenticateCliAccountService({
            service: {
                endpoint: SERVING_ENDPOINT_URL, serverIdentityId, canonicalServerUrl: CANONICAL_SERVER_URL,
                advertisedMethods: { keyLoginAvailable: true, oauthProviderIds: ["github"], preferredProvisionProviderId: "github" },
            },
            method: { kind: "provider", providerId: "github", action: "provision", mode: oauthMode },
        }, {
            request,
            runBrowserCallback: async ({ resolveAuthorizationUrl }) => {
                const callback = await runCallback(app, await resolveAuthorizationUrl("http://127.0.0.1:34567"));
                const params = new URL(callback.headers.location!).searchParams;
                return {
                    pending: params.get("pending")!,
                    purpose: params.get("purpose")!,
                    credentialTarget: params.get("credentialTarget")!,
                    endpointUrl: params.get("endpointUrl")!,
                    endpointServerIdentityId: params.get("endpointServerIdentityId")!,
                    canonicalServerUrl: params.get("canonicalServerUrl")!,
                    provisioning: params.get("provisioning") ?? undefined,
                };
            },
        });
        if (serviceMode === "disabled") {
            expect(signedUp.kind).toBe("signup-disabled");
            expect(await db.account.count()).toBe(0);
            return;
        }
        if (!("credential" in signedUp)) throw new Error(`CLI sign-up ended as ${signedUp.kind}`);
        expect(Boolean(signedUp.recoveryKey)).toBe(mode === "e2ee");

        await expect(readHomeModeAfterDirectoryLogin(request, serverIdentityId, signedUp.credential.token))
            .resolves.toBe(mode);
    });

    it.each(["plaintext_only", "required_e2ee"] as const)("enforces %s for a new CLI Directory Account key", async (storagePolicy) => {
        applyDirectoryOAuthEnv(harness, {
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: storagePolicy,
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "1",
        });
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        const app = createTestApp();
        authRoutes(app);
        accountRoutes(app);
        await app.ready();
        const request = async (path: string, init: RequestInit = {}) => {
            const response = await app.inject({
                method: init.method ?? "GET", url: path,
                headers: Object.fromEntries(new Headers(init.headers)), payload: init.body,
            });
            return new Response(response.body, { status: response.statusCode });
        };
        const entry = await fetchCliHomeAuthEntry({
            serverUrl: SERVING_ENDPOINT_URL, purpose: "account_service",
            fetchImpl: (url, init) => request(new URL(String(url)).pathname, init),
        });
        if (entry.kind !== "ready" || entry.projection.state !== "ready") {
            throw new Error("The Account Service did not publish an authentication catalog");
        }
        const catalog = projectAuthenticationMethodCatalogFromAuthEntry(entry.projection);
        const offered = catalog.methods.find(({ id }) => id === "key_challenge")?.enabledActions
            .some(({ id }) => id === "provision");
        expect.soft(Boolean(offered)).toBe(storagePolicy === "required_e2ee");

        const outcome = await authenticateCliAccountService({
            service: {
                endpoint: SERVING_ENDPOINT_URL, serverIdentityId, canonicalServerUrl: CANONICAL_SERVER_URL,
                advertisedMethods: { keyLoginAvailable: true, oauthProviderIds: [], preferredProvisionProviderId: null },
            },
            method: { kind: "key", action: "provision", mode: "keyed" },
        }, { request });
        if (storagePolicy === "plaintext_only") {
            expect(outcome.kind).toBe("signup-disabled");
            expect(await db.account.count()).toBe(0);
        } else {
            if (!("credential" in outcome)) throw new Error(`CLI sign-up ended as ${outcome.kind}`);
            expect(Boolean(outcome.recoveryKey)).toBe(true);
            expect(await db.account.count({ where: { encryptionMode: "e2ee" } })).toBe(1);
            await expect(readHomeModeAfterDirectoryLogin(request, serverIdentityId, outcome.credential.token))
                .resolves.toBe("e2ee");
        }
    });

    it.each([
        { servicePolicy: "required_e2ee", homePolicy: "plaintext_only" },
        { servicePolicy: "optional", homePolicy: "required_e2ee" },
    ] as const)("refuses an unlinked $homePolicy Home after CLI signup on a separate $servicePolicy Account Service", async ({
        servicePolicy, homePolicy,
    }) => {
        applyDirectoryOAuthEnv(harness, {
            HAPPIER_AUTH_SIGN_IN_SERVICE_MODE: "disabled",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: servicePolicy,
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "1",
        });
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        const service = createTestApp();
        authRoutes(service);
        accountRoutes(service);
        const serviceAddress = await service.listen({ host: "127.0.0.1", port: 0 });

        const serviceRequest = (path: string, init?: RequestInit) => fetch(new URL(path, serviceAddress), init);
        const entry = await fetchCliHomeAuthEntry({
            serverUrl: SERVING_ENDPOINT_URL, purpose: "account_service",
            fetchImpl: (url, init) => serviceRequest(new URL(String(url)).pathname, init),
        });
        if (entry.kind !== "ready" || entry.projection.state !== "ready") {
            throw new Error("The separate Account Service did not publish its authentication catalog");
        }
        const catalog = projectAuthenticationMethodCatalogFromAuthEntry(entry.projection);
        expect(catalog.methods.find(({ id }) => id === "key_challenge")?.enabledActions)
            .toContainEqual(expect.objectContaining({ id: "provision", mode: "keyed" }));
        const signedIn = await authenticateCliAccountService({
            service: {
                endpoint: SERVING_ENDPOINT_URL, serverIdentityId, canonicalServerUrl: CANONICAL_SERVER_URL,
                advertisedMethods: { keyLoginAvailable: true, oauthProviderIds: [], preferredProvisionProviderId: null },
            },
            method: { kind: "key", action: "provision", mode: "keyed" },
        }, { request: serviceRequest });
        if (!("credential" in signedIn)) throw new Error(`CLI sign-up ended as ${signedIn.kind}`);
        const accounts = await db.account.findMany({ select: { id: true, encryptionMode: true } });
        expect(accounts).toEqual([{ id: expect.any(String), encryptionMode: "e2ee" }]);
        const [serviceAccount] = accounts;

        const port = await reserveAvailablePort();
        const homeAddress = `http://127.0.0.1:${port}`;
        const homeOrigin = "https://separate-home.example.test";
        const homeIdentityId = "srv_directory_oauth_external_home";
        const home = await startServerLight({
            testDir: join(harness.baseDir, `external-home-${homePolicy}`),
            dbProvider: "sqlite",
            port,
            extraEnv: {
                ...resolveServerSourceModeDefaults(process.env),
                HAPPIER_CANONICAL_SERVER_URL: homeOrigin,
                HAPPIER_PUBLIC_SERVER_URL: homeOrigin,
                HAPPIER_SERVER_IDENTITY_ID: homeIdentityId,
                HAPPIER_AUTH_SIGN_IN_SERVICE_MODE: "external",
                HAPPIER_AUTH_SIGN_IN_SERVICE_URL: SERVING_ENDPOINT_URL,
                HAPPIER_AUTH_SIGN_IN_SERVICE_SERVER_IDENTITY_ID: serverIdentityId,
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: homePolicy,
            },
        });
        try {
            expect(home.baseUrl).toBe(homeAddress);
            expect(home.baseUrl).not.toBe(serviceAddress);
            const descriptor = await vi.waitFor(async () => {
                const response = await fetch(new URL("/v1/features", home.baseUrl));
                expect(response.status).toBe(200);
                const features = await response.json() as { homeConnectionDescriptor?: unknown; capabilities?: unknown };
                expect(features.capabilities).toMatchObject({ encryption: { storagePolicy: homePolicy } });
                return HomeConnectionDescriptorV1Schema.parse(features.homeConnectionDescriptor);
            }, { timeout: 10_000 });
            expect(descriptor).toMatchObject({ homeServerIdentityId: homeIdentityId, canonicalServerUrl: homeOrigin });

            // Model a retained Directory listing for a Home with no local link for this Account.
            await db.accountHomeDirectoryEntry.create({
                data: {
                    accountId: serviceAccount!.id, homeServerIdentityId: homeIdentityId,
                    canonicalServerUrl: homeOrigin, connectionDescriptor: descriptor, label: "",
                },
            });
            const post = (body: object, bearer?: string): RequestInit => ({
                method: "POST", body: JSON.stringify(body),
                headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
            });
            const recipient = await createHomeEnrollmentTokenRecipient(
                getHomeEnrollmentTokenRecipientProfile(), (size) => new Uint8Array(randomBytes(size)));
            const issued = await serviceRequest(buildAccountDirectoryHomeLoginAssertionHttpPathV1(homeIdentityId),
                post({
                    v: 1, homeServerIdentityId: homeIdentityId,
                    clientBoxPublicKeyBase64: privacyKit.encodeBase64(new Uint8Array(recipient.publicKey)),
                }, signedIn.credential.token));
            expect(issued.status).toBe(200);
            const assertion = HomeLoginAssertionResponseV1Schema.parse(await issued.json());
            const entered = await fetch(new URL(HOME_LOGIN_HTTP_PATH_V1, home.baseUrl), post({ v: 1, assertion }));
            expect(entered.status).toBe(401);
            expect(await entered.json()).toEqual({ error: ACCOUNT_DIRECTORY_ERROR_CODES_V1.directoryLinkNotFound });

            const homeDb = new DatabaseSync(join(home.dataDir, "happier-server-light.sqlite"), { readOnly: true });
            try {
                const state = homeDb.prepare(`SELECT
                    (SELECT count(*) FROM "Account") AS accounts,
                    (SELECT count(*) FROM "AccountDirectoryLink") AS links,
                    (SELECT count(*) FROM "Machine") AS machines`).get();
                expect(state).toMatchObject({ accounts: 0, links: 0, machines: 0 });
            } finally {
                homeDb.close();
            }
        } finally {
            await home.stop();
        }
    }, 240_000);

    it.each(["keyless", "keyed"] as const)("finishes a %s Directory sign-in when only the Home's settings hold its address", async (mode) => {
        applyDirectoryOAuthEnv(harness, { HAPPIER_PUBLIC_SERVER_URL: undefined });
        stubGithubProviderNetwork({ id: 795, login: "directory-saved-address" });
        await db.homeSettings.create({ data: { id: "home", revision: 1, values: { HAPPIER_PUBLIC_SERVER_URL: SERVING_ENDPOINT_URL } } });
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        if (mode === "keyless") await seedLinkedAccount({ providerUserId: "795" });
        const keyPair = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(43));
        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const startAndReturn = async () => {
            const paramsRes = await requestDirectoryParams(app, {
                purpose: "account_directory",
                mode,
                ...(mode === "keyed"
                    ? { publicKey: privacyKit.encodeBase64(new Uint8Array(keyPair.publicKey)) }
                    : { proofHash: DIRECTORY_PROOF_HASH }),
                endpointUrl: SERVING_ENDPOINT_URL,
                endpointServerIdentityId: serverIdentityId,
            });
            expect(paramsRes.statusCode, paramsRes.body).toBe(200);
            const callbackRes = await runCallback(app, (paramsRes.json() as { url: string }).url);
            return new URL(callbackRes.headers.location!).searchParams.get("pending")!;
        };
        const finalize = async (pending: string) => await app.inject({
            method: "POST",
            url: `/v1/auth/external/github/${mode === "keyed" ? "finalize" : "finalize-keyless"}`,
            headers: { "content-type": "application/json" },
            payload: {
                pending,
                ...(mode === "keyed"
                    ? await signExternalOAuthFinalize({ providerId: "github", pending, signingKeyPair: keyPair, credentialKind: "account_directory" })
                    : { proof: DIRECTORY_PROOF }),
            },
        });

        const finalized = await finalize(await startAndReturn());
        expect(finalized.statusCode, finalized.body).toBe(200);
        const verified = await auth.verifyToken((finalized.json() as { token: string }).token);
        expect(verified).toMatchObject({ authTokenKind: "account_directory", authority: "present_user" });
        expect(await db.accountHomeDirectoryEntry.findMany({
            where: { accountId: verified!.userId }, select: { homeServerIdentityId: true },
        })).toEqual([{ homeServerIdentityId: serverIdentityId }]);

        const pendingBeforeMove = await startAndReturn();
        await db.homeSettings.update({
            where: { id: "home" }, data: { revision: 2, values: { HAPPIER_PUBLIC_SERVER_URL: "https://changed.example.test" } },
        });
        const refused = await finalize(pendingBeforeMove);
        expect(refused.statusCode).toBe(400);
        expect(refused.json()).toEqual({ error: "invalid-pending" });
    });

    it("rejects keyed finalization after the current Directory target changes", async () => {
        applyDirectoryOAuthEnv(harness);
        stubGithubProviderNetwork({ id: 791, login: "directory-keyed-stale-target" });
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        const keyPair = tweetnacl.sign.keyPair.fromSeed(
            new Uint8Array(32).fill(37),
        );
        const publicKey = privacyKit.encodeBase64(
            new Uint8Array(keyPair.publicKey),
        );

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const paramsRes = await requestDirectoryParams(app, {
            purpose: "account_directory",
            mode: "keyed",
            publicKey,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
        });
        const callbackRes = await runCallback(
            app,
            (paramsRes.json() as { url: string }).url,
        );
        const pending = new URL(callbackRes.headers.location!)
            .searchParams.get("pending");
        expect(pending).toMatch(/^oauth_pending_/);

        process.env.HAPPIER_PUBLIC_SERVER_URL = "https://changed.example.test";
        const finalizeRes = await app.inject({
            method: "POST",
            url: "/v1/auth/external/github/finalize",
            headers: { "content-type": "application/json" },
            payload: {
                pending,
                ...(await signExternalOAuthFinalize({ providerId: "github", pending: pending!, signingKeyPair: keyPair, credentialKind: "account_directory" })),
            },
        });

        expect(finalizeRes.statusCode).toBe(400);
        expect(finalizeRes.json()).toEqual({ error: "invalid-pending" });
        expect(await db.repeatKey.findUnique({
            where: { key: pending! },
        })).toBeNull();

        await app.close();
    });

    it("rejects keyless Directory finalization after the provider is disabled in current server policy", async () => {
        applyDirectoryOAuthEnv(harness);
        stubGithubProviderNetwork();
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        await seedLinkedAccount({ providerUserId: "123" });

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const paramsRes = await requestDirectoryParams(app, {
            purpose: "account_directory",
            mode: "keyless",
            proofHash: DIRECTORY_PROOF_HASH,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
        });
        expect(paramsRes.statusCode).toBe(200);
        const callbackRes = await runCallback(
            app,
            (paramsRes.json() as { url: string }).url,
        );
        const pending = new URL(callbackRes.headers.location!)
            .searchParams.get("pending");
        expect(pending).toMatch(/^oauth_pending_/);

        process.env.AUTH_SIGNUP_PROVIDERS = "gitlab";
        const finalizeRes = await app.inject({
            method: "POST",
            url: "/v1/auth/external/github/finalize-keyless",
            headers: { "content-type": "application/json" },
            payload: { pending, proof: DIRECTORY_PROOF },
        });

        expect(finalizeRes.statusCode).toBe(403);
        expect(finalizeRes.json()).toEqual({
            error: "signup-provider-disabled",
        });
        expect((finalizeRes.json() as { token?: unknown }).token)
            .toBeUndefined();
        // No authority is consumed by a rejected policy decision.
        expect(await db.repeatKey.findUnique({
            where: { key: pending! },
        })).not.toBeNull();

        await app.close();
    });

    it("rejects keyed Directory finalization after the provider is disabled in current server policy", async () => {
        applyDirectoryOAuthEnv(harness);
        stubGithubProviderNetwork({
            id: 793,
            login: "directory-keyed-disabled-provider",
        });
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        const keyPair = tweetnacl.sign.keyPair.fromSeed(
            new Uint8Array(32).fill(41),
        );
        const publicKey = privacyKit.encodeBase64(
            new Uint8Array(keyPair.publicKey),
        );

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const paramsRes = await requestDirectoryParams(app, {
            purpose: "account_directory",
            mode: "keyed",
            publicKey,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
        });
        expect(paramsRes.statusCode).toBe(200);
        const callbackRes = await runCallback(
            app,
            (paramsRes.json() as { url: string }).url,
        );
        const pending = new URL(callbackRes.headers.location!)
            .searchParams.get("pending");
        expect(pending).toMatch(/^oauth_pending_/);

        process.env.AUTH_SIGNUP_PROVIDERS = "gitlab";
        const finalizeRes = await app.inject({
            method: "POST",
            url: "/v1/auth/external/github/finalize",
            headers: { "content-type": "application/json" },
            payload: {
                pending,
                ...(await signExternalOAuthFinalize({ providerId: "github", pending: pending!, signingKeyPair: keyPair, credentialKind: "account_directory" })),
            },
        });

        expect(finalizeRes.statusCode).toBe(403);
        expect(finalizeRes.json()).toEqual({
            error: "signup-provider-disabled",
        });
        expect((finalizeRes.json() as { token?: unknown }).token)
            .toBeUndefined();
        expect(await db.repeatKey.findUnique({
            where: { key: pending! },
        })).not.toBeNull();
        expect(await db.account.findUnique({
            where: {
                publicKey: privacyKit.encodeHex(
                    new Uint8Array(keyPair.publicKey),
                ),
            },
            select: { id: true },
        })).toBeNull();

        await app.close();
    });

    it("atomically consumes one first-time keyed Directory continuation across concurrent finalization", async () => {
        applyDirectoryOAuthEnv(harness);
        stubGithubProviderNetwork({
            id: 790,
            login: "directory-keyed-concurrent-user",
        });
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        const keyPair = tweetnacl.sign.keyPair.fromSeed(
            new Uint8Array(32).fill(33),
        );
        const publicKey = privacyKit.encodeBase64(
            new Uint8Array(keyPair.publicKey),
        );

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const paramsRes = await requestDirectoryParams(app, {
            purpose: "account_directory",
            mode: "keyed",
            publicKey,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
        });
        const callbackRes = await runCallback(
            app,
            (paramsRes.json() as { url: string }).url,
        );
        const pending = new URL(callbackRes.headers.location!)
            .searchParams.get("pending");
        expect(pending).toMatch(/^oauth_pending_/);
        const payload = {
            pending,
            ...(await signExternalOAuthFinalize({ providerId: "github", pending: pending!, signingKeyPair: keyPair, credentialKind: "account_directory" })),
        };

        const responses = await Promise.all([
            app.inject({
                method: "POST",
                url: "/v1/auth/external/github/finalize",
                headers: { "content-type": "application/json" },
                payload,
            }),
            app.inject({
                method: "POST",
                url: "/v1/auth/external/github/finalize",
                headers: { "content-type": "application/json" },
                payload,
            }),
        ]);
        const winner = responses.find((response) => response.statusCode === 200);
        const loser = responses.find((response) => response.statusCode !== 200);

        // One submit spends the challenge and the continuation; what the other one finds missing first depends on timing.
        expect(responses.filter((response) => response.statusCode === 200)).toHaveLength(1);
        expect([400, 409], loser?.body).toContain(loser?.statusCode);
        expect(loser?.json()).not.toHaveProperty("token");
        expect(await auth.verifyToken(
            (winner?.json() as { token: string }).token,
        )).toMatchObject({
            authTokenKind: "account_directory",
            authority: "present_user",
        });

        await app.close();
    });

    it("writes no fresh Account state when exact pending custody is lost during identity preparation", async () => {
        applyDirectoryOAuthEnv(harness);
        const avatarUrl = "https://avatars.example.test/pending-race.png";
        stubGithubProviderNetwork({
            id: 791,
            login: "directory-keyed-lost-pending-user",
            avatar_url: avatarUrl,
        });
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        const keyPair = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(36));
        const publicKey = privacyKit.encodeBase64(new Uint8Array(keyPair.publicKey));
        const publicKeyHex = privacyKit.encodeHex(new Uint8Array(keyPair.publicKey));

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const paramsRes = await requestDirectoryParams(app, {
            purpose: "account_directory",
            mode: "keyed",
            publicKey,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
        });
        const callbackRes = await runCallback(app, (paramsRes.json() as { url: string }).url);
        const pending = new URL(callbackRes.headers.location!).searchParams.get("pending");
        expect(pending).toMatch(/^oauth_pending_/);

        let avatarRequested = false;
        globalThis.fetch = (async (url: unknown) => {
            if (url === avatarUrl) {
                avatarRequested = true;
                await db.repeatKey.deleteMany({ where: { key: pending! } });
                return { ok: false } as Response;
            }
            throw new Error(`Unexpected fetch: ${String(url)}`);
        }) as typeof fetch;

        const finalizeRes = await app.inject({
            method: "POST",
            url: "/v1/auth/external/github/finalize",
            headers: { "content-type": "application/json" },
            payload: {
                pending,
                username: "directory-lost-pending",
                ...(await signExternalOAuthFinalize({ providerId: "github", pending: pending!, signingKeyPair: keyPair, credentialKind: "account_directory", username: "directory-lost-pending" })),
            },
        });

        expect(avatarRequested, finalizeRes.body).toBe(true);
        expect(finalizeRes.statusCode).toBe(400);
        expect(finalizeRes.json()).toEqual({ error: "invalid-pending" });
        expect(await db.account.findUnique({ where: { publicKey: publicKeyHex } })).toBeNull();
        expect(await db.accountIdentity.count({ where: { provider: "github", providerUserId: "791" } })).toBe(0);
        expect(await db.accountHomeDirectoryEntry.count()).toBe(0);
        expect(await db.accountDirectoryLink.count()).toBe(0);

        await app.close();
    });

    it("writes no existing Account or identity state when exact pending custody is lost during identity preparation", async () => {
        applyDirectoryOAuthEnv(harness);
        const avatarUrl = "https://avatars.example.test/existing-pending-race.png";
        stubGithubProviderNetwork({
            id: 792,
            login: "directory-existing-lost-pending-user",
            avatar_url: avatarUrl,
        });
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        const keyPair = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(38));
        const publicKey = privacyKit.encodeBase64(new Uint8Array(keyPair.publicKey));
        const publicKeyHex = privacyKit.encodeHex(new Uint8Array(keyPair.publicKey));
        const account = await db.account.create({
            data: { publicKey: publicKeyHex, encryptionMode: "plain" },
            select: { id: true, username: true, updatedAt: true },
        });

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const paramsRes = await requestDirectoryParams(app, {
            purpose: "account_directory",
            mode: "keyed",
            publicKey,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
        });
        const callbackRes = await runCallback(app, (paramsRes.json() as { url: string }).url);
        const pending = new URL(callbackRes.headers.location!).searchParams.get("pending");
        expect(pending).toMatch(/^oauth_pending_/);

        let avatarRequested = false;
        globalThis.fetch = (async (url: unknown) => {
            if (url === avatarUrl) {
                avatarRequested = true;
                await db.repeatKey.deleteMany({ where: { key: pending! } });
                return { ok: false } as Response;
            }
            throw new Error(`Unexpected fetch: ${String(url)}`);
        }) as typeof fetch;

        const finalizeRes = await app.inject({
            method: "POST",
            url: "/v1/auth/external/github/finalize",
            headers: { "content-type": "application/json" },
            payload: {
                pending,
                username: "directory-existing-lost-pending",
                ...(await signExternalOAuthFinalize({ providerId: "github", pending: pending!, signingKeyPair: keyPair, credentialKind: "account_directory", username: "directory-existing-lost-pending" })),
            },
        });

        expect(avatarRequested, finalizeRes.body).toBe(true);
        expect(finalizeRes.statusCode).toBe(400);
        expect(finalizeRes.json()).toEqual({ error: "invalid-pending" });
        await expect(db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: { username: true, updatedAt: true },
        })).resolves.toEqual({ username: account.username, updatedAt: account.updatedAt });
        expect(await db.accountIdentity.count({ where: { accountId: account.id } })).toBe(0);
        expect(await db.accountHomeDirectoryEntry.count({ where: { accountId: account.id } })).toBe(0);
        expect(await db.accountDirectoryLink.count({ where: { accountId: account.id } })).toBe(0);

        await app.close();
    });

    it("atomically consumes one same-account keyed Directory continuation across concurrent reauthentication", async () => {
        applyDirectoryOAuthEnv(harness);
        stubGithubProviderNetwork({ id: 791, login: "directory-keyed-reauth" });
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        const keyPair = tweetnacl.sign.keyPair.fromSeed(
            new Uint8Array(32).fill(37),
        );
        const publicKey = privacyKit.encodeBase64(
            new Uint8Array(keyPair.publicKey),
        );
        const publicKeyHex = privacyKit.encodeHex(
            new Uint8Array(keyPair.publicKey),
        );
        const account = await db.account.create({
            data: {
                publicKey: publicKeyHex,
                encryptionMode: "e2ee",
            },
            select: { id: true },
        });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "github",
                providerUserId: "791",
                providerLogin: "directory-keyed-reauth",
            },
        });

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const paramsRes = await requestDirectoryParams(app, {
            purpose: "account_directory",
            mode: "keyed",
            publicKey,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
        });
        const callbackRes = await runCallback(
            app,
            (paramsRes.json() as { url: string }).url,
        );
        const pending = new URL(callbackRes.headers.location!)
            .searchParams.get("pending");
        expect(pending).toMatch(/^oauth_pending_/);
        const payload = {
            pending,
            ...(await signExternalOAuthFinalize({ providerId: "github", pending: pending!, signingKeyPair: keyPair, credentialKind: "account_directory" })),
        };

        const responses = await Promise.all([
            app.inject({
                method: "POST",
                url: "/v1/auth/external/github/finalize",
                headers: { "content-type": "application/json" },
                payload,
            }),
            app.inject({
                method: "POST",
                url: "/v1/auth/external/github/finalize",
                headers: { "content-type": "application/json" },
                payload,
            }),
        ]);
        const winner = responses.find((response) => response.statusCode === 200);
        const loser = responses.find((response) => response.statusCode !== 200);

        // One submit spends the challenge and the continuation; what the other one finds missing first depends on timing.
        expect(responses.filter((response) => response.statusCode === 200)).toHaveLength(1);
        expect([400, 409], loser?.body).toContain(loser?.statusCode);
        expect(loser?.json()).not.toHaveProperty("token");
        expect(await auth.verifyToken(
            (winner?.json() as { token: string }).token,
        )).toMatchObject({
            userId: account.id,
            authTokenKind: "account_directory",
            authority: "present_user",
        });
        expect(await db.accountHomeDirectoryEntry.findMany({ where: { accountId: account.id } })).toEqual([
            expect.objectContaining({ homeServerIdentityId: serverIdentityId }),
        ]);
        expect(await db.accountDirectoryLink.findMany({ where: { accountId: account.id } })).toEqual([
            expect.objectContaining({ issuerServerIdentityId: serverIdentityId, issuerSubjectId: account.id }),
        ]);
        expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toMatchObject({
            preferredHomeServerIdentityId: serverIdentityId,
        });

        await app.close();
    });

    it("atomically consumes one linked keyed Directory continuation across concurrent finalization", async () => {
        applyDirectoryOAuthEnv(harness);
        stubGithubProviderNetwork();
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        const account = await seedLinkedAccount({ providerUserId: "123" });
        const keyPair = tweetnacl.sign.keyPair.fromSeed(
            new Uint8Array(32).fill(41),
        );
        const publicKey = privacyKit.encodeBase64(
            new Uint8Array(keyPair.publicKey),
        );

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const paramsRes = await requestDirectoryParams(app, {
            purpose: "account_directory",
            mode: "keyed",
            publicKey,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: serverIdentityId,
        });
        const callbackRes = await runCallback(
            app,
            (paramsRes.json() as { url: string }).url,
        );
        const pending = new URL(callbackRes.headers.location!)
            .searchParams.get("pending");
        expect(pending).toMatch(/^oauth_pending_/);
        const payload = {
            pending,
            ...(await signExternalOAuthFinalize({ providerId: "github", pending: pending!, signingKeyPair: keyPair, credentialKind: "account_directory" })),
        };

        const responses = await Promise.all([
            app.inject({
                method: "POST",
                url: "/v1/auth/external/github/finalize",
                headers: { "content-type": "application/json" },
                payload,
            }),
            app.inject({
                method: "POST",
                url: "/v1/auth/external/github/finalize",
                headers: { "content-type": "application/json" },
                payload,
            }),
        ]);
        const winner = responses.find((response) => response.statusCode === 200);
        const loser = responses.find((response) => response.statusCode !== 200);

        // One submit spends the challenge and the continuation; what the other one finds missing first depends on timing.
        expect(responses.filter((response) => response.statusCode === 200)).toHaveLength(1);
        expect([400, 409], loser?.body).toContain(loser?.statusCode);
        expect(loser?.json()).not.toHaveProperty("token");
        expect(winner?.json()).toMatchObject({ success: true });
        expect(await auth.verifyToken(
            (winner?.json() as { token: string }).token,
        )).toMatchObject({
            userId: account.id,
            authTokenKind: "account_directory",
            authority: "present_user",
        });

        await app.close();
    });

    it("finalize fails closed on a forged directory continuation shape", async () => {
        applyDirectoryOAuthEnv(harness);
        await seedLinkedAccount({ providerUserId: "123" });

        const sharedPending = {
            v: 2 as const,
            flow: "auth" as const,
            provider: "github",
            proofHash: DIRECTORY_PROOF_HASH,
            profileEnc: "eA==",
            accessTokenEnc: "eA==",
        };
        expect(authPendingSchema.safeParse({
            ...sharedPending,
            endpointUrl: SERVING_ENDPOINT_URL,
            endpointServerIdentityId: "srv_accounts_1",
        }).success).toBe(false);
        expect(authPendingSchema.safeParse({
            ...sharedPending,
            purpose: "account_directory",
        }).success).toBe(false);

        const pendingKey = "oauth_pending_forgeddir1";
        await db.repeatKey.create({
            data: {
                key: pendingKey,
                value: JSON.stringify({
                    v: 2,
                    flow: "auth",
                    purpose: "account_directory",
                    provider: "github",
                    endpointUrl: SERVING_ENDPOINT_URL,
                    endpointServerIdentityId: "srv_accounts_1",
                    proofHash: DIRECTORY_PROOF_HASH,
                    userId: "attacker-account",
                    profileEnc: "eA==",
                    accessTokenEnc: "eA==",
                }),
                expiresAt: new Date(Date.now() + 60_000),
            },
        });

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const finalizeRes = await app.inject({
            method: "POST",
            url: "/v1/auth/external/github/finalize-keyless",
            headers: { "content-type": "application/json" },
            payload: { pending: pendingKey, proof: DIRECTORY_PROOF },
        });
        expect(finalizeRes.statusCode).toBe(400);
        expect(finalizeRes.json()).toEqual({ error: "invalid-pending" });
        expect(await db.repeatKey.findUnique({ where: { key: pendingKey } })).toBeNull();

        await app.close();
    });

    it("default keyless flow still mints a full account credential with no purpose", async () => {
        applyDirectoryOAuthEnv(harness);
        stubGithubProviderNetwork({ id: 456, login: "linked-cat" });
        const account = await seedLinkedAccount({ providerUserId: "456" });

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const paramsRes = await app.inject({
            method: "GET",
            url: `/v1/auth/external/github/params?mode=keyless&proofHash=${DIRECTORY_PROOF_HASH}`,
        });
        expect(paramsRes.statusCode).toBe(200);

        const callbackRes = await runCallback(app, (paramsRes.json() as { url: string }).url);
        expect(callbackRes.statusCode).toBe(302);
        const redirect = new URL(callbackRes.headers.location!);
        expect(redirect.searchParams.get("purpose")).toBeNull();
        expect(redirect.searchParams.get("endpointUrl")).toBeNull();
        const pendingKey = redirect.searchParams.get("pending");
        expect(pendingKey).toBeTruthy();

        const finalizeRes = await app.inject({
            method: "POST",
            url: "/v1/auth/external/github/finalize-keyless",
            headers: { "content-type": "application/json" },
            payload: { pending: pendingKey, proof: DIRECTORY_PROOF },
        });
        expect(finalizeRes.statusCode).toBe(200);

        const verified = await auth.verifyToken((finalizeRes.json() as { token: string }).token);
        expect(verified).not.toBeNull();
        expect(verified!.userId).toBe(account.id);
        expect(verified!.authTokenKind).toBe("account");
        expect(verified!.authority).toBe("present_user");

        await app.close();
    });
});
