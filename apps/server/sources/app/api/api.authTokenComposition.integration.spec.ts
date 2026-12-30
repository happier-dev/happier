import { createKeyChallengeProofSigningInputV3 } from "@happier-dev/protocol/auth/keyChallenge";
import { signAccountContentKeyBindingV1 } from "@happier-dev/protocol/crypto/accountContentKeyBindingV1";
import Fastify from "fastify";
import { createHash } from "node:crypto";
import { ZodTypeProvider } from "fastify-type-provider-zod";
import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import * as privacyKit from "privacy-kit";
import tweetnacl from "tweetnacl";
import {
    ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
    NATIVE_AUTH_EMAIL_VERIFY_REQUEST_PATH_V1,
    type FeaturesResponse,
    createHomeCredentialDestinationDigestV1,
    decodeBase64,
    encodeBase64,
    type HomeLoginAssertionV1,
    type KeyChallengeV2IssueResponse,
} from "@happier-dev/protocol";
import { ACCOUNT_DIRECTORY_MAX_HOME_LOGIN_CREDENTIAL_PLAINTEXT_BYTES, getHomeLoginAdmissionId } from "@happier-dev/protocol/auth/accountDirectory";
import { openHomeEnrollmentTokenOther } from "@happier-dev/protocol/crypto/homeEnrollmentTokenOther";
import { openBoxBundleWithSecretKey } from "@happier-dev/protocol/crypto/boxBundle";
import { createHomeEnrollmentTokenRecipient, getHomeEnrollmentTokenRecipientProfile } from "@happier-dev/protocol/crypto/homeEnrollmentTokenRecipient";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// The GitHub endpoints and avatar host are faked through the global fetch stub below.
vi.mock("@/app/net/outboundIdentityFetch", () => import("@/testkit/outboundFetchViaGlobalFetch"));

import { auth } from "@/app/auth/auth";
import type { AuthEmailDelivery, AuthEmailMessage } from "@/app/auth/email/authEmailDelivery";
import { getOrCreateServerIdentityId, initializeServerIdentityCache } from "@/app/serverIdentity/serverIdentity";
import {
    resetHomeConnectionDescriptorRevisionOwnerForTests,
} from "@/app/features/homeConnectionDescriptorPublication";
import type {
    HomeConnectionDescriptorContinuityStore,
} from "@/app/features/homeConnectionDescriptorContinuity";
import {
    createHomeConnectionDescriptorContinuityStoreForServer,
    createSimpleCacheHomeConnectionDescriptorContinuityStore,
    createHomeConnectionDescriptorContentKey,
    HOME_CONNECTION_DESCRIPTOR_CONTINUITY_CACHE_KEY,
} from "@/app/features/homeConnectionDescriptorContinuity";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import {
    createLightSqliteHarness,
    type LightSqliteHarness,
} from "@/testkit/lightSqliteHarness";

import { registerApiRoutes } from "./api";
import type { Fastify as TypedFastify } from "./types";
import { enableAuthentication } from "./utils/enableAuthentication";
import { resolveApiRateLimitPluginOptions } from "./utils/apiRateLimitPolicy";
import { canonicalHomeLoginAssertionBytes } from "@/app/accountDirectory/accountDirectorySigner";
import { plainPrivateLabel, preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";

const DIRECTORY_PROOF = "directory-composition-proof";
const DIRECTORY_PROOF_HASH = createHash("sha256")
    .update(DIRECTORY_PROOF, "utf8")
    .digest("hex");
const SERVING_ENDPOINT_URL = "https://accounts-composition.example.test";

function encodeOwned(bytes: Uint8Array): string {
    return privacyKit.encodeBase64(new Uint8Array(bytes));
}

function copyOwnedBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return copy;
}

function createDirectoryKeyLoginPayload(
    signing: tweetnacl.SignKeyPair,
    challenge: KeyChallengeV2IssueResponse,
) {
    const contentPublicKey = tweetnacl.box.keyPair().publicKey;
    return {
        contentPublicKey: encodeOwned(contentPublicKey),
        contentPublicKeySig: encodeOwned(signAccountContentKeyBindingV1({
            accountSigningSecretKey: signing.secretKey,
            contentPublicKey,
        })),
        proofSuite: "ed25519",
        challengeId: challenge.challengeId,
        publicKey: encodeOwned(signing.publicKey),
        signature: encodeOwned(
            tweetnacl.sign.detached(
                createKeyChallengeProofSigningInputV3({ proofSuite: "ed25519", purpose: "account_directory", credentialKind: "account_directory", locator: signing.publicKey, challenge }),
                signing.secretKey,
            ),
        ),
    };
}

function createProductionCompositionApp(params: Readonly<{
    homeConnectionDescriptorContinuityStore?: HomeConnectionDescriptorContinuityStore | null;
    authEmailDelivery?: AuthEmailDelivery;
}> = {}) {
    const app = Fastify({ logger: false });
    app.register(
        import("@fastify/rate-limit"),
        resolveApiRateLimitPluginOptions(process.env),
    );
    enableSchemaValidation(app);
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as TypedFastify;
    enableAuthentication(typed);
    registerApiRoutes(typed, params);
    return app;
}

describe("API auth-token composition (integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-api-auth-composition-",
            sqliteConnectionLimit: 1,
            initAuth: true,
            initEncrypt: true,
            env: {
                AUTH_REQUIRED_LOGIN_PROVIDERS: "",
                AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: "0",
            },
        });
        await initializeServerIdentityCache(process.env);
    }, 120_000);

    afterEach(async () => {
        harness.resetEnv();
        resetHomeConnectionDescriptorRevisionOwnerForTests();
        vi.unstubAllGlobals();
        await db.repeatKey.deleteMany();
        await db.accountIdentity.deleteMany();
        await db.accountDirectoryLink.deleteMany();
        await db.artifact.deleteMany();
        await db.authPairingSession.deleteMany();
        await db.account.deleteMany();
        await db.simpleCache.deleteMany({ where: { key: HOME_CONNECTION_DESCRIPTOR_CONTINUITY_CACHE_KEY } });
    });

    afterAll(async () => {
        await harness.close();
    });

    it("admits a restricted Directory credential only through the production Directory registrations", async () => {
        const account = await db.account.create({
            data: { publicKey: "api-auth-composition-directory" },
            select: { id: true },
        });
        const [directoryToken, accountToken, terminalToken, apiToken] = await Promise.all([
            auth.createToken(account.id, undefined, { signIn: { none: "readiness" },
                kind: "account_directory",
                authority: "present_user",
            }),
            auth.createToken(account.id, undefined, { signIn: { none: "readiness" },
                kind: "account",
                authority: "present_user",
            }),
            auth.createToken(account.id, { session: "composition-terminal" }, { signIn: { none: "readiness" },
                kind: "terminal",
                authority: "account_automation",
            }),
            auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, "Composition PAT") }),
        ]);
        const app = createProductionCompositionApp();

        try {
            await app.ready();
            const directoryResponse = await app.inject({
                method: "GET",
                url: "/v1/account-directory/me",
                headers: { authorization: `Bearer ${directoryToken}` },
            });
            expect(directoryResponse.statusCode).toBe(200);
            expect(directoryResponse.json()).toMatchObject({
                v: 1,
                accountId: account.id,
            });
            const accountDirectoryResponse = await app.inject({
                method: "GET",
                url: "/v1/account-directory/me",
                headers: { authorization: `Bearer ${accountToken}` },
            });
            expect(accountDirectoryResponse.statusCode).toBe(403);
            expect(accountDirectoryResponse.json()).toEqual({ error: "invalid_request" });
            const forbiddenMutation = await app.inject({
                method: "PUT",
                url: "/v1/account-directory/homes/srv_forbidden_home",
                headers: { authorization: `Bearer ${accountToken}` },
                payload: {
                    v: 1,
                    label: plainPrivateLabel("Must not be written"),
                    connectionDescriptor: {
                        v: 1,
                        homeServerIdentityId: "srv_forbidden_home",
                        canonicalServerUrl: "https://forbidden-home.example.test",
                        revision: 1,
                        endpoints: [{ kind: "https", url: "https://forbidden-home.example.test" }],
                    },
                },
            });
            expect(forbiddenMutation.statusCode).toBe(403);
            expect(forbiddenMutation.json()).toEqual({ error: "invalid_request" });
            expect(await db.accountHomeDirectoryEntry.count({ where: { accountId: account.id } }))
                .toBe(0);

            for (const url of [
                "/v1/auth/ping",
                "/v1/machines",
                "/v2/sessions",
                "/v1/artifacts",
            ]) {
                const response = await app.inject({
                    method: "GET",
                    url,
                    headers: { authorization: `Bearer ${directoryToken}` },
                });
                expect(response.statusCode, url).toBe(403);
                expect(response.json(), url).toEqual({
                    error: "present_user_required",
                });
            }
            const apiTokenManagementResponse = await app.inject({
                method: "POST",
                url: ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
                payload: {},
                headers: { authorization: `Bearer ${directoryToken}` },
            });
            expect(apiTokenManagementResponse.statusCode).toBe(403);
            expect(apiTokenManagementResponse.json()).toEqual({
                error: "present_user_required",
            });
            for (const restrictedToken of [terminalToken, apiToken.token]) {
                const response = await app.inject({
                    method: "GET",
                    url: "/v1/account-directory/me",
                    headers: { authorization: `Bearer ${restrictedToken}` },
                });
                expect(response.statusCode).toBe(403);
                expect(response.json()).toEqual({
                    error: "invalid_request",
                });
            }
        } finally {
            await app.close();
        }
    });

    it("acquires a restricted Directory credential through production OAuth and enforces production route admission", async () => {
        harness.resetEnv({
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
        });
        vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url.includes("https://github.com/login/oauth/access_token")) {
                return new Response(JSON.stringify({ access_token: "tok_composition" }), {
                    status: 200,
                    headers: { "content-type": "application/json" },
                });
            }
            if (url.includes("https://api.github.com/user")) {
                return new Response(JSON.stringify({ id: 741, login: "composition-user" }), {
                    status: 200,
                    headers: { "content-type": "application/json" },
                });
            }
            throw new Error(`Unexpected fetch: ${url}`);
        }));

        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "github",
                providerUserId: "741",
                providerLogin: "composition-user",
            },
        });
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        const app = createProductionCompositionApp();

        try {
            await app.ready();
            const params = new URLSearchParams({
                purpose: "account_directory",
                mode: "keyless",
                proofHash: DIRECTORY_PROOF_HASH,
                endpointUrl: SERVING_ENDPOINT_URL,
                endpointServerIdentityId: serverIdentityId,
                canonicalServerUrl: SERVING_ENDPOINT_URL,
            });
            const paramsResponse = await app.inject({
                method: "GET",
                url: `/v1/auth/external/github/params?${params.toString()}`,
            });
            expect(paramsResponse.statusCode).toBe(200);
            const paramsBody = paramsResponse.json() as {
                url: string;
                purpose: string;
                credentialTarget: string;
                endpointUrl: string;
                endpointServerIdentityId: string;
                canonicalServerUrl: string;
            };
            expect(paramsBody).toMatchObject({
                purpose: "account_directory",
                credentialTarget: "account_directory",
                endpointUrl: SERVING_ENDPOINT_URL,
                endpointServerIdentityId: serverIdentityId,
                canonicalServerUrl: SERVING_ENDPOINT_URL,
            });
            const authorizeUrl = paramsBody.url;
            const state = new URL(authorizeUrl).searchParams.get("state");
            expect(state).toBeTruthy();

            const callbackResponse = await app.inject({
                method: "GET",
                url: `/v1/oauth/github/callback?code=composition-code&state=${encodeURIComponent(state!)}`,
            });
            expect(callbackResponse.statusCode).toBe(302);
            const callbackRedirect = new URL(callbackResponse.headers.location!);
            expect(callbackRedirect.searchParams.get("purpose"))
                .toBe("account_directory");
            expect(callbackRedirect.searchParams.get("credentialTarget"))
                .toBe("account_directory");
            expect(callbackRedirect.searchParams.get("endpointUrl"))
                .toBe(SERVING_ENDPOINT_URL);
            expect(callbackRedirect.searchParams.get("endpointServerIdentityId"))
                .toBe(serverIdentityId);
            expect(callbackRedirect.searchParams.get("canonicalServerUrl"))
                .toBe(SERVING_ENDPOINT_URL);
            const pending = callbackRedirect.searchParams.get("pending");
            expect(pending).toMatch(/^oauth_pending_/);

            const finalizeResponse = await app.inject({
                method: "POST",
                url: "/v1/auth/external/github/finalize-keyless",
                headers: { "content-type": "application/json" },
                payload: { pending, proof: DIRECTORY_PROOF },
            });
            expect(finalizeResponse.statusCode).toBe(200);
            const { token } = finalizeResponse.json() as { token: string };

            expect(await auth.verifyToken(token)).toMatchObject({
                userId: account.id,
                authTokenKind: "account_directory",
                authority: "present_user",
            });

            const directoryResponse = await app.inject({
                method: "GET",
                url: "/v1/account-directory/me",
                headers: { authorization: `Bearer ${token}` },
            });
            expect(directoryResponse.statusCode).toBe(200);
            expect(directoryResponse.json()).toMatchObject({
                v: 1,
                accountId: account.id,
            });

            const homeResponse = await app.inject({
                method: "GET",
                url: "/v1/auth/ping",
                headers: { authorization: `Bearer ${token}` },
            });
            expect(homeResponse.statusCode).toBe(403);
            expect(homeResponse.json()).toEqual({
                error: "present_user_required",
            });
        } finally {
            await app.close();
        }
    });

    it("acquires a v2-only restricted Directory credential through production key routes and enforces production admission", async () => {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: SERVING_ENDPOINT_URL,
            HAPPIER_SERVER_IDENTITY_ID: "srv_account_service_composition",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",
        });
        const app = createProductionCompositionApp();
        const signing = tweetnacl.sign.keyPair();

        try {
            await app.ready();
            const issueResponse = await app.inject({
                method: "POST",
                url: "/v1/auth/account-directory/challenge",
                payload: {},
            });
            expect(issueResponse.statusCode).toBe(200);
            const challenge = issueResponse.json() as KeyChallengeV2IssueResponse;
            expect(challenge.challengeId).toMatch(/^account_directory:/);

            const loginResponse = await app.inject({
                method: "POST",
                url: "/v1/auth/account-directory",
                payload: createDirectoryKeyLoginPayload(signing, challenge),
            });
            expect(loginResponse.statusCode).toBe(200);
            const { token } = loginResponse.json() as { token: string };
            expect(await auth.verifyToken(token)).toMatchObject({
                authTokenKind: "account_directory",
                authority: "present_user",
            });

            const directoryResponse = await app.inject({
                method: "GET",
                url: "/v1/account-directory/me",
                headers: { authorization: `Bearer ${token}` },
            });
            expect(directoryResponse.statusCode).toBe(200);
            // Its key protects the Account, although this Home makes plain Accounts by default.
            expect(directoryResponse.json()).toMatchObject({ encryptionMode: "e2ee" });

            const homeResponse = await app.inject({
                method: "GET",
                url: "/v1/auth/ping",
                headers: { authorization: `Bearer ${token}` },
            });
            expect(homeResponse.statusCode).toBe(403);
            expect(homeResponse.json()).toEqual({
                error: "present_user_required",
            });
        } finally {
            await app.close();
        }
    });

    it.each([
        ["default", false, "plain"], ["file", false, "e2ee"], ["database", false, "e2ee"],
        ["database", true, "plain"], ["database", true, "e2ee"],
    ] as const)("redeems the selected Home token profile with %s continuity and interactive approval %s (%s)", async (continuity, requiresApproval, mode) => {
        const profile = getHomeEnrollmentTokenRecipientProfile();
        const canonicalServerUrl = "https://home-assertion-credential.example.test";
        harness.resetEnv({
            HAPPIER_CANONICAL_SERVER_URL: canonicalServerUrl,
            HAPPIER_PUBLIC_SERVER_URL: canonicalServerUrl,
            HAPPIER_HOME_DEVICE_APPROVAL_REQUIRED: requiresApproval ? "1" : "0",
        });
        resetHomeConnectionDescriptorRevisionOwnerForTests();

        const homeServerIdentityId = await initializeServerIdentityCache(process.env);
        if (!homeServerIdentityId) throw new Error("Home identity was not initialized");
        const descriptor = {
            v: 1 as const,
            homeServerIdentityId,
            canonicalServerUrl,
            revision: 1,
            endpoints: [{ kind: "https" as const, url: canonicalServerUrl }],
        };
        const issuerKeyPair = tweetnacl.sign.keyPair();
        const clientKeyPair = await createHomeEnrollmentTokenRecipient(getHomeEnrollmentTokenRecipientProfile(), tweetnacl.randomBytes);
        const account = await db.account.create({
            data: { publicKey: "api-home-assertion-credential-account", encryptionMode: mode },
            select: { id: true },
        });
        const issuerServerIdentityId = "srv_home_assertion_credential_issuer";
        const issuerSigningKeyId = createHash("sha256")
            .update(issuerKeyPair.publicKey)
            .digest("hex");
        await db.accountDirectoryLink.create({
            data: {
                accountId: account.id,
                issuerServerIdentityId,
                issuerSubjectId: account.id,
                issuerSigningKeyId,
                issuerSigningPublicKey: copyOwnedBytes(issuerKeyPair.publicKey),
            },
        });
        const nowMs = Date.now();
        const unsignedAssertion: Omit<HomeLoginAssertionV1, "signatureBase64Url"> = {
            v: 1,
            purpose: "happier.home-login",
            issuerServerIdentityId,
            issuerSubjectId: account.id,
            audienceHomeServerIdentityId: homeServerIdentityId,
            credentialDestinationDigestBase64Url: createHomeCredentialDestinationDigestV1(descriptor),
            clientBoxPublicKeyBase64: encodeOwned(clientKeyPair.publicKey),
            issuedAtMs: nowMs,
            expiresAtMs: nowMs + 120_000,
            keyId: issuerSigningKeyId,
        };
        const assertion: HomeLoginAssertionV1 = {
            ...unsignedAssertion,
            signatureBase64Url: encodeBase64(
                tweetnacl.sign.detached(
                    canonicalHomeLoginAssertionBytes(unsignedAssertion),
                    issuerKeyPair.secretKey,
                ),
                "base64url",
            ),
        };
        // Exercise the production API resolver as well as the route's default resolver.
        // The database store is the same owner used by PostgreSQL/MySQL deployments.
        const app = createProductionCompositionApp(continuity === "default" ? {} : {
            homeConnectionDescriptorContinuityStore: continuity === "file"
                ? createHomeConnectionDescriptorContinuityStoreForServer(process.env)
                : createSimpleCacheHomeConnectionDescriptorContinuityStore(),
        });

        try {
            await app.ready();
            let approvalId: string | undefined;
            if (requiresApproval) {
                const pending = await app.inject({
                    method: "POST",
                    url: "/v1/auth/home-login",
                    payload: { v: 1, assertion },
                });
                expect(pending.statusCode, pending.body).toBe(202);
                expect(pending.json()).toMatchObject({ outcome: "approval_required" });
                if (profile === "xwing-other") expect(pending.json()).toHaveProperty("homeAccountId", account.id);
                else expect(pending.json()).not.toHaveProperty("homeAccountId");
                expect(pending.json()).not.toHaveProperty("sealedHomeTokenBase64Url");
                approvalId = pending.json<{ approvalId: string }>().approvalId;
                const approver = await auth.createToken(account.id, undefined, {
                    signIn: "new", kind: "account", authority: "present_user",
                });
                const decision = await app.inject({
                    method: "POST",
                    url: `/v1/auth/home-login/approvals/${approvalId}/decision`,
                    headers: { authorization: `Bearer ${approver}` },
                    payload: { decision: "approve" },
                });
                expect(decision.statusCode, decision.body).toBe(200);
            }
            const response = await app.inject({
                method: "POST",
                url: "/v1/auth/home-login",
                payload: { v: 1, assertion, ...(approvalId ? { approvalId } : {}) },
            });

            expect(response.statusCode, response.body).toBe(200);
            const body = response.json<{ sealedHomeTokenBase64Url: string; homeAccountId?: string }>();
            const envelope = decodeBase64(body.sealedHomeTokenBase64Url, "base64url");
            let opened: Uint8Array | null;
            if (profile === "xwing-other") {
                expect(body.homeAccountId).toBe(account.id);
                const carrier = {
                    purpose: "home-directory-approval",
                    admission: { homeId: homeServerIdentityId, accountId: account.id, admissionId: getHomeLoginAdmissionId(assertion, approvalId) },
                    envelope,
                    recipient: clientKeyPair,
                    maxPlaintextBytes: ACCOUNT_DIRECTORY_MAX_HOME_LOGIN_CREDENTIAL_PLAINTEXT_BYTES,
                } as const;
                opened = await openHomeEnrollmentTokenOther(carrier);
                if (requiresApproval) {
                    await expect(openHomeEnrollmentTokenOther({
                        ...carrier,
                        admission: { ...carrier.admission, admissionId: assertion.signatureBase64Url },
                    })).resolves.toBeNull();
                }
            } else {
                expect(body).not.toHaveProperty("homeAccountId");
                opened = openBoxBundleWithSecretKey({ bundle: envelope, recipientSecretKey: clientKeyPair.secretKey });
            }
            expect(opened).not.toBeNull();
            const credential = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(opened!)) as { token: string };
            const verified = await auth.verifyToken(credential.token);
            expect(verified).toMatchObject({
                userId: account.id,
                authTokenKind: "account",
                authority: "present_user",
            });
            expect(verified).not.toHaveProperty("authenticationEvidence");
            await expect(db.accountSignIn.findMany({
                where: { accountId: account.id, method: { not: null } },
                select: { kind: true, method: true },
            })).resolves.toEqual([{ kind: "account", method: "account_directory" }]);
        } finally {
            await app.close();
        }
    });

    it("uses the feature request's descriptor for mail readiness and reads current publication when issuing mail", async () => {
        const canonical = "https://mail-home.example.test";
        const env = {
            HAPPIER_CANONICAL_SERVER_URL: canonical,
            HAPPIER_PUBLIC_SERVER_URL: canonical,
            HAPPIER_WEBAPP_URL: "https://app.example.test",
            HAPPIER_AUTH_EMAIL_SMTP_HOST: "smtp.example.test",
            HAPPIER_AUTH_EMAIL_FROM_ADDRESS: "home@example.test",
            HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__PROVISION_ENABLED: "1",
        };
        harness.resetEnv(env);
        const account = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const restricted = await auth.createApiToken({
            accountId: account.id, tokenId: crypto.randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, "Feature fixture"),
        });
        const present = await auth.createToken(account.id, undefined, { signIn: "new", kind: "account", authority: "present_user" });

        type Continuity = Parameters<HomeConnectionDescriptorContinuityStore["write"]>[0];
        let committed: Continuity | null = null;
        const write = vi.fn(async (continuity: Continuity) => {
            committed = continuity;
            return { status: "committed" as const, continuity };
        });
        const messages: AuthEmailMessage[] = [];
        let transportReady = false;
        const server = createProductionCompositionApp({
            homeConnectionDescriptorContinuityStore: { read: async () => committed, write },
            authEmailDelivery: {
                isReady: async () => transportReady,
                deliver: async message => {
                    messages.push(message);
                    return { status: "sent" };
                },
            },
        });
        const getFeatures = async (token?: string) => {
            const response = await server.inject({ method: "GET", url: token ? "/v1/features/authenticated" : "/v1/features",
                ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}) });
            expect(response.statusCode).toBe(200);
            return response.json<FeaturesResponse>();
        };
        const provision = (features: FeaturesResponse) => features.capabilities.auth.methods
            ?.find(method => method.id === "email_password")?.actions.find(action => action.id === "provision");
        try {
            await server.ready();
            expect(write).not.toHaveBeenCalled();
            transportReady = true;
            for (const token of [undefined, restricted.token]) {
                const cold = await getFeatures(token);
                expect(write).not.toHaveBeenCalled();
                expect(cold.homeConnectionDescriptor).toBeUndefined();
                expect(provision(cold)).toMatchObject({ enabled: false });
            }
            const authenticated = await getFeatures(present);
            expect(write).toHaveBeenCalledTimes(1);
            expect(authenticated.homeConnectionDescriptor).toMatchObject({ canonicalServerUrl: canonical });
            expect(provision(authenticated)).toMatchObject({ enabled: true });
            for (const token of [undefined, restricted.token]) {
                const warm = await getFeatures(token);
                expect(warm.homeConnectionDescriptor).toMatchObject({ canonicalServerUrl: canonical });
                expect(provision(warm)).toMatchObject({ enabled: true });
                expect(write).toHaveBeenCalledTimes(1);
            }
            const moved = "https://moved-mail-home.example.test";
            harness.resetEnv({ ...env, HAPPIER_CANONICAL_SERVER_URL: moved, HAPPIER_PUBLIC_SERVER_URL: moved });
            const request = await server.inject({ method: "POST", url: NATIVE_AUTH_EMAIL_VERIFY_REQUEST_PATH_V1,
                payload: { v: 1, email: "person@example.test" } });
            expect(request.statusCode).toBe(200);
            expect(write.mock.calls[1]?.[0].revision).toBeGreaterThan(write.mock.calls[0]![0].revision);
            expect(messages).toHaveLength(1);
            const message = messages[0];
            if (message?.kind !== "native_email_verification") throw new Error("Expected verification mail");
            expect(JSON.parse(new URL(message.verifyUrl).searchParams.get("target")!))
                .toMatchObject({ descriptor: { canonicalServerUrl: moved } });
        } finally {
            await server.close();
        }
    });

    it("commits database descriptor continuity through an existing transaction", async () => {
        const store = createSimpleCacheHomeConnectionDescriptorContinuityStore();
        const predecessor = {
            revision: 1,
            contentKey: createHomeConnectionDescriptorContentKey({
                homeServerIdentityId: "srv_home_continuity",
                canonicalServerUrl: "https://home.example.test",
                endpoints: [{ kind: "https", url: "https://home.example.test" }],
            }),
        };
        const successor = {
            revision: 2,
            contentKey: createHomeConnectionDescriptorContentKey({
                homeServerIdentityId: "srv_home_continuity",
                canonicalServerUrl: "https://home.example.test",
                endpoints: [{ kind: "https", url: "https://new-home.example.test" }],
            }),
        };
        await inTx(async (tx) => {
            await expect(store.write(predecessor, tx)).resolves.toMatchObject({ status: "committed" });
            await expect(store.read(tx)).resolves.toEqual(predecessor);
            await expect(store.write(successor, tx)).resolves.toMatchObject({ status: "committed" });
        });
        await expect(store.read()).resolves.toEqual(successor);
    });

    it("uses the lifecycle-selected descriptor continuity owner for Home-login redemption", async () => {
        const canonicalServerUrl = "https://home-descriptor-owner.example.test";
        harness.resetEnv({
            HAPPIER_CANONICAL_SERVER_URL: canonicalServerUrl,
            HAPPIER_PUBLIC_SERVER_URL: canonicalServerUrl,
            HAPPIER_HOME_DEVICE_APPROVAL_REQUIRED: "0",
        });
        resetHomeConnectionDescriptorRevisionOwnerForTests();

        const homeServerIdentityId = await initializeServerIdentityCache(process.env);
        if (!homeServerIdentityId) throw new Error("Home identity was not initialized");
        const descriptor = {
            v: 1 as const,
            homeServerIdentityId,
            canonicalServerUrl,
            revision: 1,
            endpoints: [{ kind: "https" as const, url: canonicalServerUrl }],
        };
        const issuerKeyPair = tweetnacl.sign.keyPair();
        const clientKeyPair = await createHomeEnrollmentTokenRecipient(getHomeEnrollmentTokenRecipientProfile(), tweetnacl.randomBytes);
        const account = await db.account.create({
            data: { publicKey: "api-descriptor-owner-account" },
            select: { id: true },
        });
        const issuerServerIdentityId = "srv_descriptor_owner_issuer";
        const issuerSigningKeyId = createHash("sha256")
            .update(issuerKeyPair.publicKey)
            .digest("hex");
        await db.accountDirectoryLink.create({
            data: {
                accountId: account.id,
                issuerServerIdentityId,
                issuerSubjectId: account.id,
                issuerSigningKeyId,
                issuerSigningPublicKey: copyOwnedBytes(issuerKeyPair.publicKey),
            },
        });
        const nowMs = Date.now();
        const unsignedAssertion: Omit<HomeLoginAssertionV1, "signatureBase64Url"> = {
            v: 1,
            purpose: "happier.home-login",
            issuerServerIdentityId,
            issuerSubjectId: account.id,
            audienceHomeServerIdentityId: homeServerIdentityId,
            credentialDestinationDigestBase64Url: createHomeCredentialDestinationDigestV1(descriptor),
            clientBoxPublicKeyBase64: encodeOwned(clientKeyPair.publicKey),
            issuedAtMs: nowMs,
            expiresAtMs: nowMs + 120_000,
            keyId: issuerSigningKeyId,
        };
        const assertion: HomeLoginAssertionV1 = {
            ...unsignedAssertion,
            signatureBase64Url: encodeBase64(
                tweetnacl.sign.detached(
                    canonicalHomeLoginAssertionBytes(unsignedAssertion),
                    issuerKeyPair.secretKey,
                ),
                "base64url",
            ),
        };
        const lifecycleStore: HomeConnectionDescriptorContinuityStore = {
            read: async () => {
                throw new Error("lifecycle descriptor owner unavailable");
            },
            write: async (continuity) => ({ status: "committed", continuity }),
        };
        const app = createProductionCompositionApp({
            homeConnectionDescriptorContinuityStore: lifecycleStore,
        });

        try {
            await app.ready();
            const response = await app.inject({
                method: "POST",
                url: "/v1/auth/home-login",
                payload: { v: 1, assertion },
            });

            expect(response.statusCode).toBe(503);
            expect(response.json()).toEqual({ error: "home_unavailable" });
        } finally {
            await app.close();
        }
    });
});
