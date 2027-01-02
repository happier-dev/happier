import { createApiServer } from "../../apiServer";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { enableSchemaValidation } from "../../utils/enableSchemaValidation";
import { createHash } from "node:crypto";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import * as privacyKit from "privacy-kit";
import tweetnacl from "tweetnacl";
import { PASSWORD_ENVELOPE_WRITER_PROFILE_V1, signAccountContentKeyBindingV1 } from "@happier-dev/protocol";
import { AuthEntryProjectionV1Schema } from "@happier-dev/protocol/auth/entry";
import { db } from "@/storage/db";
import { auth } from "@/app/auth/auth";
import { registerAccountDirectoryRoutes } from "@/app/accountDirectory/accountDirectoryRoutes";
import { registerAccountProfileRoute } from "@/app/api/routes/account/registerAccountProfileRoute";
import { registerMtlsAuthRoutes } from "@/app/auth/providers/mtls/registerMtlsAuthRoutes";
import { registerKeyChallengeAuthRoute } from "./registerKeyChallengeAuthRoute";
import { registerAuthEntryRoute } from "./registerAuthEntryRoute";
import { featuresRoutes } from "../features/featuresRoutes";
import { clearRuntimeHomeBaseEnv, freezeRuntimeHomeBaseEnv, loadStartupHomeEnv } from "@/app/home/settings/startupHomeEnv";
import { HOME_GOVERNANCE_POLICY_ID } from "@/app/home/governance/governancePolicy";
import type { Fastify } from "../../types";
import { createAppCloseTracker } from "../../testkit/appLifecycle";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { enableAuthentication } from "../../utils/enableAuthentication";
import { createKeyChallengeProofSigningInputV3, createMtlsAccountEnrollmentContinuationV1, KeyChallengeV2IssueResponseSchema } from "@happier-dev/protocol/auth/keyChallenge";

const { trackApp, closeTrackedApps } = createAppCloseTracker();


describe("Account Service certificate entry (integration)", () => {
    let harness: LightSqliteHarness;
    let configuredStartup = false;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-auth-mtls-",
            initAuth: true,
        });
    }, 120_000);
    afterEach(async () => {
        await closeTrackedApps();
        harness.resetEnv();
        if (configuredStartup) {
            clearRuntimeHomeBaseEnv();
            await loadStartupHomeEnv({
                env: process.env, readStored: async () => ({ values: {}, secrets: {} }), log: () => {},
            });
            configuredStartup = false;
        }
        await db.team.deleteMany();
        await db.homeSettings.deleteMany();
        await db.homeGovernancePolicy.deleteMany();
        await db.accountDirectoryLink.deleteMany();
        await db.accountHomeDirectoryEntry.deleteMany();
        await db.accountIdentity.deleteMany().catch(() => {});
        await db.account.deleteMany().catch(() => {});
    });

    afterAll(async () => {
        await harness.close();
    });

    function useDeploymentCertificateMapping(mode: "keyless" | "keyed") {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://gateway.example.test",
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            AUTH_SIGNUP_PROVIDERS: "mtls",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: mode === "keyless" ? "optional" : "required_e2ee",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: mode === "keyless" ? "plain" : "e2ee",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: mode === "keyless" ? "1" : "0",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_upn",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_UPN_HEADER: "x-happier-client-cert-upn",
        });
        const app = trackApp(createApiServer().withTypeProvider<ZodTypeProvider>() as unknown as Fastify);
        registerMtlsAuthRoutes(app);
        const enter = (subject: string, upn = subject) => app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers: { "x-happier-client-cert-email": subject, "x-happier-client-cert-upn": upn },
            ...(mode === "keyed" ? {
                payload: { purpose: "mtls_account_enrollment", proofHash: createHash("sha256").update(subject).digest("hex") },
            } : { payload: { provisionPlain: true } }),
        });
        return { app, enter };
    }

    function service(mode: "keyless" | "keyed" = "keyless") {
        const { app, enter: enterHome } = useDeploymentCertificateMapping(mode);
        process.env.HAPPIER_AUTH_SIGN_IN_SERVICE_MODE = "self";
        process.env.HAPPIER_CANONICAL_SERVER_URL = "https://gateway.example.test";
        process.env.HAPPIER_FEATURE_AUTH_MTLS__RETURN_TO_ALLOW_PREFIXES = "happier://";
        enableSchemaValidation(app);
        enableAuthentication(app);
        registerAccountDirectoryRoutes(app);
        registerAccountProfileRoute(app);
        registerAuthEntryRoute(app);

        const certificate = (address: string) => ({
            "x-happier-client-cert-email": address,
            "x-happier-client-cert-upn": address,
        });
        const enter = (address: string, extra: Record<string, unknown> = {}) => app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers: certificate(address),
            payload: { credentialKind: "account_directory", ...extra },
        });
        const link = async (address: string, mode: "plain" | "e2ee") => {
            const account = await db.account.create({
                data: { publicKey: mode === "e2ee" ? "example-public-key" : null, encryptionMode: mode },
            });
            await db.accountIdentity.create({ data: {
                accountId: account.id, provider: "mtls", providerLogin: address, providerUserId: address,
                profile: { email: address, upn: address, subject: null, fingerprint: null, issuer: null },
                showOnProfile: false,
            } });
            return account;
        };
        return { app, enter, enterHome, link, certificate };
    }

    it.each(["plain", "e2ee"] as const)("issues restricted credentials for linked %s Accounts", async mode => {
        const { app, enter, link } = service(mode === "plain" ? "keyless" : "keyed");
        const account = await link("returning@example.com", mode);
        await app.ready();

        const signedIn = await enter("returning@example.com");
        expect(signedIn.statusCode).toBe(200);
        const { token } = signedIn.json<{ token: string }>();
        expect(await auth.verifyToken(token)).toMatchObject({
            userId: account.id, authTokenKind: "account_directory", authTokenMintedAuthority: "present_user",
        });
        const headers = { authorization: `Bearer ${token}` };
        expect((await app.inject({ url: "/v1/account-directory/me", headers })).statusCode).toBe(200);
        const homes = await app.inject({ url: "/v1/account-directory/homes", headers });
        expect(homes.statusCode).toBe(200);
        expect(homes.json()).toMatchObject({
            homes: [{ canonicalServerUrl: "https://gateway.example.test", preferred: true }],
        });
        expect((await app.inject({ url: "/v1/account/profile", headers })).statusCode).toBe(403);
    });

    it("requires explicit fresh-account approval and never uses it to re-open a linked Account", async () => {
        const { app, enter, enterHome } = service();
        await app.ready();
        const first = await enterHome("returning@example.com");
        expect(first.statusCode).toBe(200);
        const firstCredential = await auth.verifyToken(first.json<{ token: string }>().token);
        expect(firstCredential?.userId).toBeTruthy();
        const refused = await enter("new@example.com");
        expect(refused.statusCode).toBe(403);
        expect(refused.json()).toMatchObject({ error: "keyed-authentication-required" });
        expect(await db.account.count()).toBe(1);

        const created = await enter("new@example.com", { provisionPlain: true });
        expect(created.statusCode).toBe(200);
        const { token } = created.json<{ token: string }>();
        const credential = await auth.verifyToken(token);
        expect(credential).toMatchObject({ authTokenKind: "account_directory" });
        expect(credential?.userId).not.toBe(firstCredential?.userId);
        expect(await db.account.count()).toBe(2);

        expect((await enter("returning@example.com", { provisionPlain: true })).statusCode).toBe(403);
        expect((await enter("returning@example.com", { teamId: "team" })).statusCode).toBe(400);
        expect((await enter("returning@example.com", {
            admission: { kind: "team_invitation", token: "t".repeat(43) },
        })).statusCode).toBe(400);
        expect(await db.account.count()).toBe(2);
    });

    it("refuses disabled links and a changed certificate mapping", async () => {
        const { app, enterHome, enter } = service();
        const signedIn = await enterHome("mapping@example.com");
        expect(signedIn.statusCode).toBe(200);
        const verified = await auth.verifyToken(signedIn.json<{ token: string }>().token);
        if (!verified) throw new Error("expected Home sign-in");
        await db.account.update({ where: { id: verified.userId }, data: { status: "disabled" } });
        const disabled = await enter("mapping@example.com");
        expect(disabled.statusCode).toBe(403);
        expect(disabled.json()).toMatchObject({ error: "account-disabled" });
        await db.account.update({ where: { id: verified.userId }, data: { status: "active" } });
        await db.homeSettings.update({ where: { id: "home" }, data: { values: {
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FORMAT: "legacy_headers",
        } } });
        const changed = await enter("mapping@example.com");
        expect(changed.statusCode).toBe(403);
        expect(changed.json()).toMatchObject({ error: "not-eligible" });
    });

    it("offers certificate signup only when the Account Service is also its own Home", async () => {
        const { app } = service();
        const entry = async () => {
            const response = await app.inject({
                method: "POST", url: "/v1/auth/entry",
                payload: { v: 1, purpose: "account_service", scope: { kind: "home" } },
            });
            expect(response.statusCode).toBe(200);
            const projection = AuthEntryProjectionV1Schema.parse(response.json());
            if (projection.state !== "ready" || projection.scope.kind !== "home") throw new Error("expected ready Account Service entry");
            return projection.actions.flatMap(action =>
                action.kind === "authenticate" && action.methodId === "mtls" ? [action.action] : []);
        };
        expect(await entry()).toEqual(expect.arrayContaining(["login", "provision"]));
        delete process.env.HAPPIER_AUTH_SIGN_IN_SERVICE_MODE;
        expect(await entry()).toEqual(["login"]);
    });

    async function featuresOfferPlainCertificate(app: Fastify, headers?: Record<string, string>) {
        const response = await app.inject({ headers, url: "/v1/features" });
        expect(response.statusCode).toBe(200);
        const methods = response.json<{ capabilities: { auth: { methods: Array<{
            id: string; actions: Array<{ id: string; mode: string; enabled: boolean }>;
        }> } } }>().capabilities.auth.methods;
        return methods.find(({ id }) => id === "mtls")?.actions.some(
            ({ id, mode, enabled }) => id === "provision" && mode === "keyless" && enabled,
        ) ?? false;
    }

    it.each([
        { name: "default signup and storage settings", setup: "default", directoryError: "signup-provider-disabled", homeError: "not-eligible" },
        { name: "Account Service signup provider disabled", setup: "provider", directoryError: "signup-provider-disabled" },
        { name: "an Account Service other than its own Home", setup: "external", directoryError: "keyed-authentication-required" },
        { name: "public Plain signup explicitly enabled", setup: "allowed" },
        { name: "public certificate Plain signup denied", setup: "public-denied", directoryError: "not-eligible", homeError: "not-eligible" },
        { name: "Plain-only storage", setup: "plain-only" },
        { name: "encryption required", setup: "required", directoryError: "not-eligible", homeError: "not-eligible" },
        { name: "encryption required at the next start", setup: "pending", directoryError: "not-eligible", homeError: "not-eligible" },
    ] as const)("publishes the certificate Plain signup it admits with $name", async (scenario) => {
        const { app, certificate } = service();
        if (scenario.setup === "default" || scenario.setup === "provider") delete process.env.AUTH_SIGNUP_PROVIDERS;
        if (scenario.setup === "default" || scenario.setup === "plain-only") {
            delete process.env.HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED;
            delete process.env.HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE;
        }
        if (scenario.setup === "default" || scenario.setup === "pending") delete process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY;
        if (scenario.setup === "external") delete process.env.HAPPIER_AUTH_SIGN_IN_SERVICE_MODE;
        if (scenario.setup === "plain-only") process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY = "plaintext_only";
        if (scenario.setup === "required") process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY = "required_e2ee";
        process.env.HAPPIER_FEATURE_TEAMS__ENABLED = "1";
        if (scenario.setup === "pending") {
            const startup = await loadStartupHomeEnv({
                env: { ...process.env },
                readStored: async () => ({
                    values: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional" }, secrets: {},
                }),
                log: () => {},
            });
            freezeRuntimeHomeBaseEnv(startup.env);
            configuredStartup = true;
            await db.homeGovernancePolicy.create({ data: {
                id: HOME_GOVERNANCE_POLICY_ID, authenticationPolicy: { v: 1, storagePolicy: "required_e2ee" },
            } });
        }
        if (scenario.setup === "public-denied") {
            process.env.HAPPIER_AUTH_PUBLIC_PROVISION_DENY_METHODS = "mtls";
            process.env.HAPPIER_AUTH_PUBLIC_PROVISION_DENY_MODES = "keyless";
        }
        featuresRoutes(app, { resolveHomeHostFact: async () => ({ kind: "unknown" }) });
        await app.ready();

        const network = { headers: { "x-forwarded-for": "8.8.8.8" } };
        const team = await db.team.create({ data: { name: "Certificate Team", admissionMode: "invite_only" } });
        const offersPlain = async (purpose: "account_service" | "home", teamId?: string) => {
            const response = await app.inject({
                ...network, method: "POST", url: "/v1/auth/entry",
                payload: { v: 1, purpose, scope: teamId ? { kind: "team", teamId } : { kind: "home" } },
            });
            expect(response.statusCode).toBe(200);
            const entry = AuthEntryProjectionV1Schema.parse(response.json());
            if (entry.state !== "ready" && entry.state !== "admission_required") throw new Error("expected authentication actions");
            return entry.actions.some(action => action.kind === "authenticate"
                && action.methodId === "mtls" && action.action === "provision" && action.mode === "keyless");
        };
        const featureOffersPlain = await featuresOfferPlainCertificate(app, network.headers);
        const serviceOffersPlain = await offersPlain("account_service");
        const homeOffersPlain = await offersPlain("home");
        const teamOffersPlain = await offersPlain("home", team.id);

        const proof = "certificate-confirmation-from-the-app";
        const query = new URLSearchParams({
            returnTo: "happier://auth/return",
            proofHash: createHash("sha256").update(proof).digest("hex"),
            purpose: "account_directory",
        });
        const start = await app.inject({ url: `/v1/auth/mtls/start?${query}` });
        expect(start.statusCode).toBe(302);
        const complete = await app.inject({
            url: String(start.headers.location), headers: certificate("directory-new@example.com"),
        });
        expect(complete.statusCode).toBe(302);
        const code = new URL(String(complete.headers.location)).searchParams.get("code");
        const claim = await app.inject({
            ...network, method: "POST", url: "/v1/auth/mtls/claim",
            payload: { code, proof, purpose: "account_directory", provisionPlain: true },
        });
        const directoryError = "directoryError" in scenario ? scenario.directoryError : undefined;
        expect(claim.statusCode).toBe(directoryError ? 403 : 200);
        if (directoryError) expect(claim.json()).toEqual({ error: directoryError });
        expect(await db.account.count({ where: { encryptionMode: "plain" } })).toBe(directoryError ? 0 : 1);

        const home = await app.inject({
            method: "POST", url: "/v1/auth/mtls",
            headers: { ...network.headers, ...certificate("home-new@example.com") },
            payload: { provisionPlain: true },
        });
        const homeError = "homeError" in scenario ? scenario.homeError : undefined;
        expect(home.statusCode).toBe(homeError ? 403 : 200);
        if (homeError) expect(home.json()).toEqual({ error: homeError });
        expect({ serviceOffersPlain, homeOffersPlain, featureOffersPlain, teamOffersPlain }).toEqual({
            serviceOffersPlain: !directoryError, homeOffersPlain: !homeError, featureOffersPlain: !homeError, teamOffersPlain: !homeError,
        });
    });

    it("updates public certificate signup after a gateway change is saved for restart", async () => {
        const { app, enter } = useDeploymentCertificateMapping("keyless");
        enableSchemaValidation(app);
        enableAuthentication(app);
        delete process.env.HAPPIER_PUBLIC_SERVER_URL;
        delete process.env.HAPPIER_SERVER_TRUST_PROXY;
        const gatewayValues = { HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1" };
        const startup = await loadStartupHomeEnv({
            env: { ...process.env },
            readStored: async () => ({ values: gatewayValues, secrets: {} }),
            log: () => {},
        });
        freezeRuntimeHomeBaseEnv(startup.env);
        configuredStartup = true;
        await db.homeSettings.create({ data: { id: "home", revision: 1, values: gatewayValues } });
        featuresRoutes(app, { resolveHomeHostFact: async () => ({ kind: "unknown" }) });
        await app.ready();

        expect(await featuresOfferPlainCertificate(app)).toBe(true);
        await db.homeSettings.update({ where: { id: "home" }, data: { revision: 2, values: {} } });
        const refused = await enter("home-new@example.com");
        expect(refused.statusCode).toBe(403);
        expect(refused.json()).toEqual({ error: "not-eligible" });
        expect(await featuresOfferPlainCertificate(app)).toBe(false);
    });

    it("refuses directory sign-in on a Home without Account Service signing", async () => {
        const { enter, link } = service();
        await link("home-only@example.com", "plain");
        delete process.env.HANDY_MASTER_SECRET;
        const refused = await enter("home-only@example.com");
        expect(refused.statusCode).toBe(403);
        expect(refused.json()).toMatchObject({ error: "not-eligible" });
    });

    it("asks an unanswered newcomer to choose when the Account Service offers only encrypted signup", async () => {
        const { enter } = service("keyed");
        const response = await enter("newcomer@example.com");
        expect(response.statusCode).toBe(403);
        expect(response.json()).toEqual({ error: "keyed-authentication-required" });
        expect(await db.account.count()).toBe(0);
    });

    it("requires explicit consent and a directory proof for fresh encrypted enrollment", async () => {
        const { app, enter } = service("keyed");
        registerKeyChallengeAuthRoute(app);
        const subject = "enroll@example.com";
        const proof = "certificate-confirmation-from-the-app";
        const proofHash = createHash("sha256").update(proof).digest("hex");
        expect((await enter(subject)).statusCode).toBe(403);
        expect(await db.account.count()).toBe(0);
        const started = await enter(subject, { provisionE2ee: true, proofHash });
        expect(started.statusCode).toBe(200);
        const { pending: code } = started.json<{ pending: string }>();
        const operation = createMtlsAccountEnrollmentContinuationV1(code);
        const issued = await app.inject({
            method: "POST", url: "/v1/auth/challenge", payload: { continuation: operation },
        });
        expect(issued.statusCode).toBe(200);
        const challenge = KeyChallengeV2IssueResponseSchema.parse(issued.json());
        const signing = tweetnacl.sign.keyPair();
        const contentPublicKey = new Uint8Array(tweetnacl.box.keyPair().publicKey);
        const contentPublicKeySig = signAccountContentKeyBindingV1({
            accountSigningSecretKey: signing.secretKey, contentPublicKey,
        });
        const complete = (credentialKind: "account" | "account_directory") => {
            const signature = tweetnacl.sign.detached(createKeyChallengeProofSigningInputV3({
                proofSuite: "ed25519", credentialKind, purpose: operation.kind, locator: signing.publicKey,
                continuation: operation.digest, challenge,
            }), signing.secretKey);
            return app.inject({
                method: "POST", url: "/v1/auth/mtls/claim",
                payload: {
                    provisionE2ee: true, purpose: "account_directory", code, proof, challengeId: challenge.challengeId,
                    publicKey: privacyKit.encodeBase64(signing.publicKey), signature: privacyKit.encodeBase64(signature),
                    proofSuite: "ed25519", contentPublicKey: privacyKit.encodeBase64(contentPublicKey),
                    contentPublicKeySig: privacyKit.encodeBase64(contentPublicKeySig),
                },
            });
        };
        expect((await complete("account")).statusCode).toBe(401);
        expect(await db.account.count()).toBe(0);
        const completed = await complete("account_directory");
        expect(completed.statusCode).toBe(200);
        const credential = await auth.verifyToken(completed.json<{ token: string }>().token);
        expect(credential).toMatchObject({ authTokenKind: "account_directory", authTokenMintedAuthority: "present_user" });
        expect((await db.account.findFirst({ select: { encryptionMode: true } }))?.encryptionMode).toBe("e2ee");
        expect((await complete("account_directory")).statusCode).toBe(401);
    });

    it("keeps ordinary and service browser claims purpose-bound and single use", async () => {
        const { app, link, certificate } = service();
        const account = await link("returning@example.com", "plain");
        await app.ready();
        const proof = "certificate-confirmation-from-the-app";
        const proofHash = createHash("sha256").update(proof).digest("hex");
        const returnTo = "happier://auth/return";
        const browserClaim = async (purpose?: "account_directory") => {
            const query = new URLSearchParams({ returnTo, proofHash, ...(purpose ? { purpose } : {}) });
            const start = await app.inject({ url: `/v1/auth/mtls/start?${query}` });
            expect(start.statusCode).toBe(302);
            const complete = await app.inject({
                url: String(start.headers.location), headers: certificate("returning@example.com"),
            });
            expect(complete.statusCode).toBe(302);
            return new URL(String(complete.headers.location)).searchParams.get("code");
        };
        const consume = (code: string | null, purpose?: "account_directory") =>
            app.inject({ method: "POST", url: "/v1/auth/mtls/claim", payload: { code, proof, ...(purpose ? { purpose } : {}) } });

        const directoryCode = await browserClaim("account_directory");
        expect((await consume(directoryCode)).statusCode).toBe(401);
        const directory = await consume(directoryCode, "account_directory");
        expect(directory.statusCode).toBe(200);
        expect(await auth.verifyToken(directory.json<{ token: string }>().token)).toMatchObject({
            userId: account.id, authTokenKind: "account_directory",
        });
        expect((await consume(directoryCode, "account_directory")).statusCode).toBe(401);

        const homeCode = await browserClaim();
        expect((await consume(homeCode, "account_directory")).statusCode).toBe(401);
        const home = await consume(homeCode);
        expect(home.statusCode).toBe(200);
        expect(await auth.verifyToken(home.json<{ token: string }>().token)).toMatchObject({
            userId: account.id, authTokenKind: "account",
        });
    });
});
