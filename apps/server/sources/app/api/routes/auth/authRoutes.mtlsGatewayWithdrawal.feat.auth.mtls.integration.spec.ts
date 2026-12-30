import { createHash } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import {
    AccountPasswordMutationResponseV1Schema,
    AccountSecurityRouteErrorV1Schema,
    PASSWORD_ENVELOPE_WRITER_PROFILE_V1,
} from "@happier-dev/protocol";
import type { TeamAuthenticationPolicyComparisonBasisV1 } from "@happier-dev/protocol/teams";
import { passwordSignInFixture, passwordSignInFixtureBytes } from "@/testkit/passwordSignInFixture";

import { registerAccountSecurityRoutes } from "./registerAccountSecurityRoutes";
import { registerNativeEmailPasswordRoutes } from "./registerNativeEmailPasswordRoutes";
import { connectConnectExternalRoutes } from "../connect/connectRoutes.connectExternal";
import { registerAccountProfileRoute } from "../account/registerAccountProfileRoute";
import { enableAuthentication } from "../../utils/enableAuthentication";
import { auth } from "@/app/auth/auth";


import { hashPasswordMaterial } from "@/app/auth/password/passwordMaterialVerifier";
import { registerMtlsAuthRoutes } from "@/app/auth/providers/mtls/registerMtlsAuthRoutes";
import { resolveTeamAuthenticationPolicyInTx } from "@/app/auth/entry/resolveTeamAuthenticationPolicy";
import { setHomeGovernancePolicy } from "@/app/home/governance/governancePolicy";
import { readHomeConfigEnv, setHomeSettings } from "@/app/home/settings/homeSettings";
import { applyStartupHomeEnvToProcess, clearRuntimeHomeBaseEnv, freezeRuntimeHomeBaseEnv, loadStartupHomeEnv } from "@/app/home/settings/startupHomeEnv";
import { readStoredHomeSettingsForStartup } from "@/app/home/settings/startupHomeSettingsRead";
import { setTeamPolicyInTx } from "@/app/teams/policy";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createApiServer } from "../../apiServer";
import { createAppCloseTracker } from "../../testkit/appLifecycle";
import type { Fastify } from "../../types";

const hashBoundary = vi.hoisted(() => ({ pauseNext: undefined as (() => Promise<void>) | undefined }));

vi.mock("node:crypto", async (importOriginal) => {
    const crypto = await importOriginal<typeof import("node:crypto")>();
    return {
        ...crypto,
        scrypt: (...args: Parameters<typeof crypto.scrypt>) => {
            const [material, salt, keyLength, options, callback] = args;
            const pause = hashBoundary.pauseNext;
            hashBoundary.pauseNext = undefined;
            crypto.scrypt(material, salt, keyLength, options, (error, derived) => {
                if (pause) void pause().then(() => callback(error, derived));
                else callback(error, derived);
            });
        },
    };
});

describe("saved certificate gateway withdrawal (integration)", () => {
    let harness: LightSqliteHarness;
    const { trackApp, closeTrackedApps } = createAppCloseTracker();

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-gateway-withdrawal-", initAuth: true });
    }, 120_000);

    afterEach(async () => {
        await closeTrackedApps();
        clearRuntimeHomeBaseEnv();
        await loadStartupHomeEnv({ env: {}, readStored: async () => ({ values: {}, secrets: {} }), log: () => {} });
        harness.resetEnv();
        await db.teamMembership.deleteMany();
        await db.team.deleteMany();
        await db.homeGovernancePolicy.deleteMany();
        await db.homeSettings.deleteMany();
        await db.accountIdentity.deleteMany();
        await db.accountPasswordCredential.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => { await harness.close(); });

    function createTestApp() {
        const app = createApiServer();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        return trackApp(app.withTypeProvider<ZodTypeProvider>() as unknown as Fastify);
    }

    async function startHomeWithSavedGateway(
        github = false,
        mapping: Readonly<{ allowedIssuers?: string; identitySource?: "san_email" | "san_upn" | "fingerprint" }> = {},
    ) {
        harness.resetEnv({
            ...(github ? {
                GITHUB_CLIENT_ID: "test-client",
                GITHUB_CLIENT_SECRET: "test-secret",
                GITHUB_REDIRECT_URL: "https://gateway.example.test/v1/oauth/github/callback",
            } : {}),
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_ISSUERS: mapping.allowedIssuers,
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: mapping.identitySource,
            HAPPIER_PUBLIC_SERVER_URL: "https://gateway.example.test",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
        });
        const owner = await db.account.create({ data: {
            publicKey: crypto.randomUUID(), encryptionMode: "e2ee", homeRole: "owner",
        } });
        const saveGateway = async (value: string) => setHomeSettings({
            actorAccountId: owner.id,
            write: {
                expectedRevision: (await db.homeSettings.findUnique({ where: { id: "home" } }))?.revision ?? 0,
                values: { HAPPIER_SERVER_TRUST_PROXY: value },
            },
        });
        expect(await saveGateway("127.0.0.1")).toMatchObject({ status: "applied" });
        const deployment = { ...process.env, HAPPIER_SERVER_TRUST_PROXY: undefined };
        const restart = async (allowedDomains?: string) => {
            const env = allowedDomains === undefined
                ? { ...deployment }
                : { ...deployment, HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: allowedDomains };
            const startup = await loadStartupHomeEnv({ env, readStored: readStoredHomeSettingsForStartup, log: () => {} });
            applyStartupHomeEnvToProcess(startup, process.env);
            freezeRuntimeHomeBaseEnv(startup.env);
            const app = createTestApp();
            registerMtlsAuthRoutes(app);
            await app.ready();
            type CertificateFields = Readonly<{ upn?: string; issuer?: string; fingerprint?: string }>;
            const certificate = (subject: string, fields: CertificateFields = {}) => ({
                headers: {
                    "x-happier-client-cert-email": subject,
                    ...(fields.upn === undefined ? {} : { "x-happier-client-cert-upn": fields.upn }),
                    ...(fields.issuer === undefined ? {} : { "x-happier-client-cert-issuer": fields.issuer }),
                    ...(fields.fingerprint === undefined ? {} : { "x-happier-client-cert-sha256": fields.fingerprint }),
                },
                remoteAddress: "127.0.0.1",
            });
            const enter = (subject: string, provisionPlain?: true, fields?: CertificateFields) => app.inject({
                method: "POST", url: "/v1/auth/mtls", ...certificate(subject, fields), payload: { provisionPlain },
            });
            const enterInBrowser = async (subject: string, fields?: CertificateFields) => {
                const proof = `browser proof of ${subject}`;
                const query = new URLSearchParams({
                    returnTo: "happier://auth/return", proofHash: createHash("sha256").update(proof).digest("hex"),
                });
                const start = await app.inject({ url: `/v1/auth/mtls/start?${query}`, ...certificate(subject, fields) });
                const complete = await app.inject({ url: String(start.headers.location), ...certificate(subject, fields) });
                const code = new URL(String(complete.headers.location)).searchParams.get("code");
                expect(code).toEqual(expect.any(String));
                return app.inject({ method: "POST", url: "/v1/auth/mtls/claim", payload: { code, proof } });
            };
            return Object.assign(enter, { inBrowser: enterInBrowser });
        };
        const enter = await restart();
        expect(await setHomeGovernancePolicy({
            actorAccountId: owner.id,
            env: await readHomeConfigEnv(),
            patch: {
                expectedRevision: 0,
                authenticationPolicy: { v: 1, enabledMethodIds: ["key_challenge", "email_password", "mtls", ...(github ? ["github"] : [])], permittedAccountModes: ["e2ee", "plain"] },
                confirmWidening: true,
            },
        })).toMatchObject({ status: "applied" });
        return { owner, enter, restart, saveGateway, withdraw: () => saveGateway("false") };
    }

    it.each([false, true])("protects fresh certificate sign-in across withdrawal (password fallback: %s)", async (fallback) => {
        const { enter, restart, withdraw } = await startHomeWithSavedGateway();
        const existing = "existing@example.test";
        const login = await enter(existing, true);
        expect(login.statusCode).toBe(200);
        const { accountId } = await db.accountIdentity.findFirstOrThrow({ where: { provider: "mtls", providerUserId: existing } });
        if (fallback) {
            await db.accountIdentity.create({ data: { accountId, provider: "email", providerUserId: existing } });
            await db.accountPasswordCredential.create({ data: {
                accountId,
                credential: {
                    v: 1, kind: "password_verifier",
                    kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" },
                    authVerifier: { v: 1, hash: await hashPasswordMaterial(new TextEncoder().encode("test recovery password")) },
                },
            } });
        }
        expect(await withdraw()).toMatchObject({ status: fallback ? "applied" : "refused" });
        expect((await enter(existing)).statusCode).toBe(200);
        const fresh = "fresh@example.test";
        const before = await db.account.count();
        const signup = await enter(fresh, fallback ? undefined : true);
        if (fallback) {
            expect(signup.statusCode).toBe(403);
            expect(signup.json()).toMatchObject({ error: "not-eligible" });
            const browserSignup = await enter.inBrowser(fresh);
            expect(browserSignup.statusCode, browserSignup.body).toBe(403);
            expect(browserSignup.json()).toEqual({ error: "not-eligible" });
            expect(await db.account.count()).toBe(before);
        } else {
            expect(signup.statusCode).toBe(200);
        }
        const enterAfterRestart = await restart();
        expect((await enterAfterRestart(fallback ? existing : fresh)).statusCode).toBe(fallback ? 404 : 200);
    });

    it.each([
        { identitySource: "san_email", allowed: false },
        { identitySource: "san_email", allowed: true },
        { identitySource: "san_upn", allowed: false },
        { identitySource: "san_upn", allowed: true },
    ] as const)("checks the saved $identitySource domain during gateway withdrawal (allowed: $allowed)", async ({
        identitySource, allowed,
    }) => {
        const { enter, restart, saveGateway, withdraw } = await startHomeWithSavedGateway(false, { identitySource });
        const email = "member@email.example.test";
        const upn = "member@directory.example.test";
        const emailMapping = identitySource === "san_email";
        const allowedDomain = emailMapping === allowed ? "email.example.test" : "directory.example.test";
        const providerUserId = emailMapping ? email : upn;
        expect((await enter(email, true, { upn })).statusCode).toBe(200);
        const link = await db.accountIdentity.findFirstOrThrow({ where: { provider: "mtls", providerUserId } });

        const enterAfterDomainChange = await restart(allowedDomain);
        const response = await enterAfterDomainChange(email, undefined, { upn });
        expect(response.statusCode).toBe(allowed ? 200 : 403);
        if (!allowed) expect(response.json()).toEqual({ error: "not-eligible" });

        expect((await saveGateway("127.0.0.1,127.0.0.2")).status).toBe("applied");
        const result = await withdraw();
        expect(result.status).toBe(allowed ? "refused" : "applied");
        if (allowed) expect(result).toMatchObject({ code: "account_would_lose_all_login_routes" });

        const enterAfterGatewayChange = await restart(allowedDomain);
        const reopened = await enterAfterGatewayChange(email, undefined, { upn });
        expect(reopened.statusCode).toBe(allowed ? 200 : 404);
        if (allowed) expect(await auth.verifyToken(reopened.json().token)).toMatchObject({ userId: link.accountId });
    });

    it.each([
        { issuer: null, eligibilityStatus: "eligible", outcome: "refused" },
        { issuer: "CN=Previous Test CA", eligibilityStatus: "eligible", outcome: "refused" },
        { issuer: null, eligibilityStatus: "ineligible", outcome: "applied" },
    ] as const)("protects only a potentially usable certificate link (issuer: $issuer, status: $eligibilityStatus)", async ({
        issuer, eligibilityStatus, outcome,
    }) => {
        const { enter, restart, saveGateway, withdraw } = await startHomeWithSavedGateway(false, { allowedIssuers: "cn=allowed test ca" });
        const email = "older-link@example.test";
        const certificate = { issuer: "CN=Allowed Test CA" };
        expect((await enter(email, true, certificate)).statusCode).toBe(200);
        const link = await db.accountIdentity.findFirstOrThrow({ where: { provider: "mtls", providerUserId: email } });
        await db.accountIdentity.update({
            where: { id: link.id },
            data: { eligibilityStatus, profile: { email, upn: null, subject: null, fingerprint: null, issuer } },
        });
        const presented = eligibilityStatus === "ineligible" ? certificate : { issuer: issuer ?? undefined };
        const response = await enter(email, undefined, presented);
        expect(response.statusCode).toBe(403);
        expect(response.json()).toEqual({ error: "not-eligible" });

        const result = await withdraw();
        if (outcome === "refused") {
            expect(result.status).toBe("refused");
            expect(result).toMatchObject({ code: "account_would_lose_all_login_routes" });
            expect((await saveGateway("127.0.0.1,127.0.0.2")).status).toBe("applied");
        } else {
            expect(result).toMatchObject({ status: "applied" });
        }

        const enterAfterRestart = await restart();
        const reopened = await enterAfterRestart(email, undefined, certificate);
        expect(reopened.statusCode).toBe(outcome === "refused" ? 200 : 404);
        if (outcome === "refused") {
            expect(await auth.verifyToken(reopened.json().token)).toMatchObject({ userId: link.accountId });
        }
        await expect(db.accountIdentity.findUniqueOrThrow({ where: { id: link.id } }))
            .resolves.toMatchObject({ accountId: link.accountId, providerUserId: email });
    });

    it.each(["older link", "refreshed link", "ineligible link", "excluded domain", "refused mapping"] as const)(
        "checks a certificate-only Account before withdrawing policy sign-in (%s)", async scenario => {
            const issuer = "CN=Current Test CA";
            const identitySource = scenario === "refused mapping" ? "san_upn" : "san_email";
            const { owner, enter, restart } = await startHomeWithSavedGateway(false, { allowedIssuers: issuer, identitySource });
            const email = "member@example.test";
            const providerUserId = identitySource === "san_upn" ? "member@directory.example.test" : email;
            const presentation = { issuer, upn: providerUserId };
            const account = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
            await db.accountIdentity.create({ data: {
                accountId: account.id, provider: "mtls", providerUserId,
                eligibilityStatus: scenario === "ineligible link" ? "ineligible" : "eligible",
                profile: scenario === "refused mapping" ? {} : {
                    email, upn: providerUserId, subject: null, fingerprint: null, issuer: null,
                },
            } });
            const allowedDomains = scenario === "excluded domain" ? "other.example.test" : undefined;
            const enterBeforePolicy = allowedDomains ? await restart(allowedDomains) : enter;
            const protect = scenario === "older link" || scenario === "refreshed link";
            if (scenario !== "older link") {
                const before = await enterBeforePolicy(email, undefined, presentation);
                expect(before.statusCode, before.body).toBe(protect ? 200 : 403);
                if (protect) expect(await auth.verifyToken(before.json().token)).toMatchObject({ userId: account.id });
            }

            const result = await setHomeGovernancePolicy({
                actorAccountId: owner.id,
                env: await readHomeConfigEnv(),
                patch: {
                    expectedRevision: 1,
                    authenticationPolicy: { v: 1, enabledMethodIds: ["key_challenge", "email_password"], permittedAccountModes: ["e2ee", "plain"] },
                },
            });
            if (protect) {
                expect(result).toEqual({ status: "refused", code: "account_would_lose_all_login_routes" });
                await expect(db.homeGovernancePolicy.findUniqueOrThrow({ where: { id: "home" } })).resolves.toMatchObject({ revision: 1 });
                const enterAfterRestart = await restart();
                const after = await enterAfterRestart(email, undefined, presentation);
                expect(after.statusCode, after.body).toBe(200);
                expect(await auth.verifyToken(after.json().token)).toMatchObject({ userId: account.id });
            } else {
                expect(result).toMatchObject({ status: "applied" });
            }
        },
    );

    it("signs in to the same fingerprint-linked Account after the issuer spelling changes", async () => {
        const issuer = "CN=Test Issuing CA,O=Example";
        const { enter } = await startHomeWithSavedGateway(false, { allowedIssuers: issuer, identitySource: "fingerprint" });
        const email = "member@example.test";
        const fingerprint = "ab".repeat(32);
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
        await db.accountIdentity.create({ data: {
            accountId: account.id, provider: "mtls", providerUserId: fingerprint, eligibilityStatus: "eligible",
            profile: { email, upn: null, subject: null, fingerprint, issuer: "/O=Example/CN=Test Issuing CA" },
        } });

        const response = await enter(email, undefined, { fingerprint, issuer });
        expect(response.statusCode, response.body).toBe(200);
        expect(await auth.verifyToken(response.json().token)).toMatchObject({ userId: account.id });
    });

    it("protects the last link when a certificate with the matching subject can still sign in", async () => {
        const { enter, restart, withdraw } = await startHomeWithSavedGateway();
        const email = "retained@example.test";
        const upn = "retained@directory.example.test";
        const login = await enter(email, true, { upn });
        expect(login.statusCode).toBe(200);
        const link = await db.accountIdentity.findFirstOrThrow({ where: { provider: "mtls", providerUserId: email } });
        expect(await withdraw()).toEqual({ status: "refused", code: "account_would_lose_all_login_routes" });

        await db.accountIdentity.update({
            where: { id: link.id },
            data: { providerUserId: upn, providerLogin: null },
        });
        for (const response of [await enter(email, true, { upn }), await enter.inBrowser(email, { upn })]) {
            expect(response.statusCode).toBe(403);
            expect(response.json()).toEqual({ error: "not-eligible" });
        }
        const result = await withdraw();
        expect(result.status).toBe("refused");
        expect(result).toMatchObject({ code: "account_would_lose_all_login_routes" });
        const enterAfterRestart = await restart();
        const response = await enterAfterRestart(upn, undefined, { upn });
        expect(response.statusCode).toBe(200);
        expect(await auth.verifyToken(response.json().token)).toMatchObject({ userId: link.accountId });
    });

    it("allows gateway withdrawal when the inherited mapping refuses an unreadable link", async () => {
        const { enter, restart, withdraw } = await startHomeWithSavedGateway(false, { identitySource: "san_upn" });
        const email = "inherited@example.test";
        const upn = "inherited@directory.example.test";
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
        const link = await db.accountIdentity.create({ data: {
            accountId: account.id, provider: "mtls", providerUserId: upn, eligibilityStatus: "eligible",
            profile: { email, upn, subject: null, fingerprint: null, issuer: null },
        } });
        const admitted = await enter(email, undefined, { upn });
        expect(admitted.statusCode).toBe(200);
        expect(await auth.verifyToken(admitted.json().token)).toMatchObject({ userId: account.id });

        await db.accountIdentity.update({ where: { id: link.id }, data: { profile: {} } });
        const refused = await enter(email, undefined, { upn });
        expect(refused.statusCode).toBe(403);
        expect(refused.json()).toEqual({ error: "not-eligible" });
        expect((await withdraw()).status).toBe("applied");

        const enterAfterRestart = await restart();
        expect((await enterAfterRestart(email, undefined, { upn })).statusCode).toBe(404);
        await expect(db.accountIdentity.findUniqueOrThrow({ where: { id: link.id } }))
            .resolves.toMatchObject({ accountId: account.id, providerUserId: upn });
    });

    it.each([
        { withdrawalFirst: true, fallback: false }, { withdrawalFirst: false, fallback: false },
        { withdrawalFirst: true, fallback: true },
    ])("protects a Team across gateway withdrawal ($withdrawalFirst, $fallback)", async ({ withdrawalFirst, fallback }) => {
        const { owner, restart, withdraw } = await startHomeWithSavedGateway();
        await db.accountIdentity.create({ data: {
            accountId: owner.id, provider: "mtls", providerUserId: "owner@example.test", eligibilityStatus: "eligible",
        } });
        const team = await db.team.create({ data: { name: "Gateway Team" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const restrict = () => inTx(tx => setTeamPolicyInTx(tx, {
            teamId: team.id, actorAccountId: owner.id, previousAuthenticationPolicy: null,
            authenticationPolicy: {
                v: 1, mode: "restricted",
                accepted: [
                    { kind: "home_method", methodId: "mtls" },
                    ...(fallback ? [{ kind: "home_method" as const, methodId: "key_challenge" }] : []),
                ],
            },
            authentication: {
                authenticationAuthority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "mtls" }],
            },
        }));
        if (withdrawalFirst) expect(await withdraw()).toMatchObject({ status: "applied" });
        const restriction = await restrict();
        if (!withdrawalFirst) expect(await withdraw()).toMatchObject({ status: "mtls_mapping_review" });

        await restart();
        const savedTeam = await db.team.findUniqueOrThrow({ where: { id: team.id } });
        const { resolution } = await inTx(async tx => resolveTeamAuthenticationPolicyInTx(tx, {
            env: await readHomeConfigEnv(), teamId: team.id, policy: savedTeam.authenticationPolicy,
        }));
        if (withdrawalFirst && !fallback) {
            expect(restriction).toMatchObject({ ok: false, error: "team_authentication_policy_unavailable" });
            expect(resolution.status).toBe("inherit");
        } else {
            expect(restriction.ok).toBe(true);
            expect(resolution).toMatchObject({ status: "restricted", choices: expect.arrayContaining([
                expect.objectContaining({ availability: "usable", reference: {
                    kind: "home_method", methodId: fallback ? "key_challenge" : "mtls",
                } }),
            ]) });
        }
    });

    it.each([true, false])("preserves Team access with a pending gateway change (withdrawal first: %s)", async (withdrawalFirst) => {
        const { owner, restart, withdraw } = await startHomeWithSavedGateway();
        await db.accountIdentity.create({ data: {
            accountId: owner.id, provider: "mtls", providerUserId: "owner@example.test", eligibilityStatus: "eligible",
        } });
        const team = await db.team.create({ data: { name: "Gateway Team" } });
        const unrelated = await db.team.create({ data: { name: "Other Team" } });
        await db.teamMembership.createMany({ data: [team, unrelated].map(({ id }) => ({
            teamId: id, accountId: owner.id, role: "owner" as const,
        })) });
        const restrict = (teamId: string, methodId: "email_password" | "key_challenge") => inTx(tx => setTeamPolicyInTx(tx, {
            teamId, actorAccountId: owner.id, previousAuthenticationPolicy: null,
            authenticationPolicy: {
                v: 1, mode: "restricted",
                accepted: [
                    { kind: "home_method", methodId: "mtls" },
                    { kind: "home_method", methodId },
                ],
            },
            authentication: {
                authenticationAuthority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "mtls" }],
            },
        }));
        if (withdrawalFirst) {
            expect(await withdraw()).toMatchObject({ status: "applied" });
            expect(await restrict(team.id, "email_password")).toEqual({
                ok: false, error: "team_authentication_policy_unavailable",
            });
            expect(await restrict(team.id, "key_challenge")).toMatchObject({ ok: true });
        } else {
            expect(await restrict(team.id, "email_password")).toMatchObject({ ok: true });
            expect(await withdraw()).toMatchObject({ status: "mtls_mapping_review" });
        }
        await restart();

        const edit = (teamId: string, methodId: "mtls" | "key_challenge") => inTx(tx => setTeamPolicyInTx(tx, {
            teamId, actorAccountId: owner.id, sessionCreationPolicy: "team_default",
            authentication: {
                authenticationAuthority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId }],
            },
        }));
        expect(await edit(team.id, withdrawalFirst ? "key_challenge" : "mtls")).toMatchObject({ ok: true });
        expect(await db.team.findUniqueOrThrow({ where: { id: unrelated.id } })).toEqual(unrelated);
    });

    it.each([
        { restarted: false, withdrawMethod: "email_password", fallback: false },
        { restarted: true, withdrawMethod: "email_password", fallback: false },
        { restarted: true, withdrawMethod: "email_password", fallback: true },
        { restarted: false, withdrawMethod: "key_challenge", fallback: false },
        { restarted: true, withdrawMethod: "key_challenge", fallback: false },
        { restarted: true, withdrawMethod: "key_challenge", fallback: true },
    ])("protects the last Team sign-in choice when removing $withdrawMethod (restarted: $restarted, fallback: $fallback)", async ({
        restarted, withdrawMethod, fallback,
    }) => {
        const { owner, restart, withdraw } = await startHomeWithSavedGateway();
        const email = "owner@example.test";
        await db.accountIdentity.createMany({ data: [
            { accountId: owner.id, provider: "mtls", providerUserId: email, eligibilityStatus: "eligible" },
            { accountId: owner.id, provider: "email", providerUserId: email },
        ] });
        await db.accountPasswordCredential.create({ data: {
            accountId: owner.id,
            credential: {
                v: 1, kind: "password_verifier",
                kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" },
                authVerifier: { v: 1, hash: await hashPasswordMaterial(new TextEncoder().encode("test Team password")) },
            },
        } });
        const remainingMethod = withdrawMethod === "email_password" ? "key_challenge" : "email_password";
        const team = await db.team.create({ data: { name: "Team with a withdrawn certificate gateway" } });
        const other = await db.team.create({ data: { name: "Other Team" } });
        await db.teamMembership.createMany({ data: [team, other].map(({ id }) => ({
            teamId: id, accountId: owner.id, role: "owner" as const,
        })) });
        const restrict = (teamId: string, methodIds: string[], evidence: string) => inTx(tx => setTeamPolicyInTx(tx, {
            teamId, actorAccountId: owner.id, previousAuthenticationPolicy: null,
            authenticationPolicy: {
                v: 1, mode: "restricted",
                accepted: methodIds.map(methodId => ({ kind: "home_method" as const, methodId })),
            },
            authentication: {
                authenticationAuthority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: evidence }],
            },
        }));
        expect(await withdraw()).toMatchObject({ status: "applied" });
        const methods = ["mtls", withdrawMethod, ...(fallback ? [remainingMethod] : [])];
        expect(await restrict(team.id, methods, withdrawMethod)).toMatchObject({ ok: true });
        expect(await restrict(other.id, [remainingMethod], remainingMethod)).toMatchObject({ ok: true });
        if (restarted) await restart();
        const removeMethod = async () => setHomeGovernancePolicy({
            actorAccountId: owner.id,
            env: await readHomeConfigEnv(),
            patch: {
                expectedRevision: 1,
                authenticationPolicy: { v: 1, enabledMethodIds: [remainingMethod, "mtls"], permittedAccountModes: ["e2ee", "plain"] },
            },
        });
        if (fallback) {
            expect(await removeMethod()).toMatchObject({ status: "applied" });
        } else {
            expect(await removeMethod()).toEqual({ status: "refused", code: "home_policy_certificate_required_by_team" });
            await expect(db.homeGovernancePolicy.findUniqueOrThrow({ where: { id: "home" } })).resolves.toMatchObject({ revision: 1 });
        }
        if (!restarted) await restart();
        const savedTeam = await db.team.findUniqueOrThrow({ where: { id: team.id } });
        const teamPolicy = await inTx(async tx => resolveTeamAuthenticationPolicyInTx(tx, {
            env: await readHomeConfigEnv(), teamId: team.id, policy: savedTeam.authenticationPolicy,
        }));
        expect(teamPolicy.resolution).toMatchObject({ status: "restricted", choices: expect.arrayContaining([
            expect.objectContaining({ availability: "usable", reference: {
                kind: "home_method", methodId: fallback ? remainingMethod : withdrawMethod,
            } }),
        ]) });
        await expect(db.team.findUniqueOrThrow({ where: { id: other.id } })).resolves.toMatchObject({
            authenticationPolicy: { accepted: [{ kind: "home_method", methodId: remainingMethod }] },
        });
    });

    describe.each(["github", "email_password"] as const)("personal removal of %s", (method) => {
        it.each(["withdrawal first", "restriction first", "Team accepts Device key"] as const)(
            "protects enrolled Team sign-in (%s)", async (scenario) => {
                const { restart, withdraw } = await startHomeWithSavedGateway(method === "github");
                const password = "Team member password fixture";
                const email = "team-member@example.test";
                const provider = method === "github" ? "github" : "email";
                const member = await db.account.create({ data: {
                    encryptionMode: method === "github" ? "e2ee" : "plain",
                    publicKey: "a1".repeat(32),
                    AccountIdentity: { create: [
                        { provider: "mtls", providerUserId: email, eligibilityStatus: "eligible" },
                        { provider, providerUserId: method === "github" ? "github-subject" : email },
                    ] },
                } });
                if (method === "email_password") {
                    await db.accountPasswordCredential.create({ data: { accountId: member.id, credential: {
                        v: 1, kind: "password_verifier",
                        kdf: passwordSignInFixture(password).kdf,
                        authVerifier: { v: 1, hash: await hashPasswordMaterial(passwordSignInFixtureBytes(password)) },
                    } } });
                }
                const team = await db.team.create({ data: { name: "Restricted Team" } });
                await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: "owner" } });
                const restrictionFirst = scenario === "restriction first";
                const requiresFallback = scenario === "withdrawal first";
                if (!restrictionFirst) expect(await withdraw()).toMatchObject({ status: "applied" });
                const acceptedMethods = ["mtls", method, ...(scenario === "Team accepts Device key" ? ["key_challenge"] : [])];
                const restriction = await inTx(tx => setTeamPolicyInTx(tx, {
                    teamId: team.id, actorAccountId: member.id, previousAuthenticationPolicy: null,
                    authenticationPolicy: {
                        v: 1, mode: "restricted",
                        accepted: acceptedMethods.map(methodId => ({ kind: "home_method" as const, methodId })),
                    },
                    authentication: {
                        authenticationAuthority: "present_user",
                        authenticationEvidence: [{ kind: "home_method", methodId: "mtls" }],
                    },
                }));
                expect(restriction, JSON.stringify(restriction)).toMatchObject({ ok: true });

                const app = createTestApp();
                enableAuthentication(app);
                registerAccountProfileRoute(app);
                connectConnectExternalRoutes(app);
                registerAccountSecurityRoutes(app);
                const token = await auth.createToken(member.id, undefined, {
                    signIn: { replaces: { tokenEpoch: 0 } }, kind: "account", authority: "present_user",
                    authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
                });
                const headers = { authorization: `Bearer ${token}` };
                const remove = () => method === "email_password"
                    ? app.inject({
                        method: "POST", url: "/v1/account/password/remove", headers,
                        payload: {
                            v: 1, kind: "plain", expectedCredentialRevision: 1,
                            currentAuthKey: passwordSignInFixture(password).authKey,
                        },
                    })
                    : app.inject({ method: "DELETE", url: "/v1/connect/external/github", headers });
                const assertRefusal = async () => {
                    const refused = await remove();
                    expect(refused.statusCode, refused.body).toBe(409);
                    if (method === "email_password") {
                        expect(AccountSecurityRouteErrorV1Schema.parse(refused.json())).toEqual({ error: "last_login_method" });
                        await expect(db.accountPasswordCredential.findUniqueOrThrow({ where: { accountId: member.id } }))
                            .resolves.toMatchObject({ revision: 1 });
                    } else {
                        expect(refused.json()).toEqual({ error: "identity-management-denied", reason: "required_by_team" });
                    }
                    await expect(db.accountIdentity.count({ where: { accountId: member.id, provider } })).resolves.toBe(1);
                };
                if (requiresFallback) {
                    await assertRefusal();
                    if (method === "github") {
                        const profile = await app.inject({ url: "/v1/account/profile", headers });
                        expect(profile.statusCode).toBe(200);
                        expect(profile.json().linkedIdentityManagementV1).toEqual(expect.arrayContaining([
                            expect.objectContaining({ providerId: "github", canDisconnect: false, disconnectReason: "required_by_team" }),
                        ]));
                    }
                } else {
                    const result = await remove();
                    expect(result.statusCode, result.body).toBe(200);
                    expect(method === "email_password" ? AccountPasswordMutationResponseV1Schema.parse(result.json()) : result.json())
                        .toEqual(method === "email_password" ? { v: 1, status: "removed" } : { success: true });
                    await expect(db.accountIdentity.count({ where: { accountId: member.id, provider } })).resolves.toBe(0);
                }
                if (restrictionFirst) expect(await withdraw()).toMatchObject({ status: "mtls_mapping_review" });
                await restart();
                if (requiresFallback) await assertRefusal();
            },
        );
    });


    it("retains a password when a restricted Team cannot use the linked certificate", async () => {
        const { enter, restart } = await startHomeWithSavedGateway();
        const email = "member@example.test";
        const password = "Team member password fixture";
        const certificateLogin = await enter(email, true);
        expect(certificateLogin.statusCode).toBe(200);
        const { accountId } = await db.accountIdentity.findFirstOrThrow({ where: { provider: "mtls", providerUserId: email } });
        await db.account.update({ where: { id: accountId }, data: { publicKey: "a1".repeat(32) } });
        await db.accountIdentity.create({ data: { accountId, provider: "email", providerUserId: email } });
        const { kdf, authKey } = passwordSignInFixture(password);
        await db.accountPasswordCredential.create({ data: { accountId, credential: {
            v: 1, kind: "password_verifier", kdf,
            authVerifier: { v: 1, hash: await hashPasswordMaterial(passwordSignInFixtureBytes(password)) },
        } } });
        const team = await db.team.create({ data: { name: "Restricted Team" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId, role: "owner" } });
        const restrict = (methodIds: string[], previousAuthenticationPolicy: TeamAuthenticationPolicyComparisonBasisV1) => inTx(tx => setTeamPolicyInTx(tx, {
            teamId: team.id, actorAccountId: accountId, previousAuthenticationPolicy,
            authenticationPolicy: {
                v: 1, mode: "restricted",
                accepted: methodIds.map(methodId => ({ kind: "home_method" as const, methodId })),
            },
            authentication: {
                authenticationAuthority: "present_user",
                authenticationEvidence: [{ kind: "home_method", methodId: "email_password" }],
            },
        }));
        expect(await restrict(["mtls", "email_password"], null)).toMatchObject({ ok: true });

        const enterAfterRestart = await restart("other.example.test");
        expect((await enterAfterRestart(email)).json()).toEqual({ error: "not-eligible" });
        const app = createTestApp();
        enableAuthentication(app);
        registerNativeEmailPasswordRoutes(app);
        const signIn = () => app.inject({
            method: "POST", url: "/v1/auth/email/login", payload: { v: 1, email, authKey },
        });
        const login = await signIn();
        expect(login.statusCode, login.body).toBe(200);
        const remove = (token: string) => app.inject({
            method: "POST", url: "/v1/account/password/remove", headers: { authorization: `Bearer ${token}` },
            payload: { v: 1, kind: "plain", expectedCredentialRevision: 1, currentAuthKey: authKey },
        });
        const refused = await remove(login.json().token);
        expect(refused.statusCode, refused.body).toBe(409);
        expect(AccountSecurityRouteErrorV1Schema.parse(refused.json())).toEqual({ error: "last_login_method" });
        const reopened = await signIn();
        expect(reopened.statusCode, reopened.body).toBe(200);
        expect(await auth.verifyToken(reopened.json().token)).toMatchObject({ userId: accountId });

        expect(await restrict(["mtls", "email_password", "key_challenge"], { v: 1, mode: "restricted", accepted: ["mtls", "email_password"].map(methodId => ({ kind: "home_method", methodId })) })).toMatchObject({ ok: true });
        const removed = await remove(reopened.json().token);
        expect(removed.statusCode, removed.body).toBe(200);
        expect(AccountPasswordMutationResponseV1Schema.parse(removed.json())).toEqual({ v: 1, status: "removed" });
    });

    it.each(["gateway first", "password first"])("preserves the final sign-in method when both changes overlap (%s)", async (first) => {
        const { enter, restart, withdraw } = await startHomeWithSavedGateway();
        const email = "member@example.test";
        const password = "member password fixture";
        const login = await enter(email, true);
        expect(login.statusCode).toBe(200);
        const { accountId } = await db.accountIdentity.findFirstOrThrow({
            where: { provider: "mtls", providerUserId: email },
        });
        await db.accountIdentity.create({ data: { accountId, provider: "email", providerUserId: email } });
        const { kdf, authKey } = passwordSignInFixture(password);
        await db.accountPasswordCredential.create({ data: { accountId, credential: {
            v: 1, kind: "password_verifier", kdf,
            authVerifier: { v: 1, hash: await hashPasswordMaterial(passwordSignInFixtureBytes(password)) },
        } } });

        const createPasswordApp = () => {
            const app = createTestApp();
            enableAuthentication(app);
            registerNativeEmailPasswordRoutes(app);
            return app;
        };
        const passwordApp = createPasswordApp();
        const signInWithPassword = (app: ReturnType<typeof createPasswordApp>) => app.inject({
            method: "POST", url: "/v1/auth/email/login", payload: { v: 1, email, authKey },
        });
        expect((await signInWithPassword(passwordApp)).statusCode).toBe(200);
        const headers = { authorization: `Bearer ${login.json<{ token: string }>().token}` };
        const release = Promise.withResolvers<void>();
        const hashing = Promise.withResolvers<void>();
        hashBoundary.pauseNext = () => {
            hashing.resolve();
            return release.promise;
        };
        const removal = Promise.resolve(passwordApp.inject({
            method: "POST", url: "/v1/account/password/remove", headers,
            payload: { v: 1, kind: "plain", expectedCredentialRevision: 1, currentAuthKey: authKey },
        }));
        try {
            await Promise.race([hashing.promise, removal.then(response => {
                throw new Error(`Removal ended before password verification with status ${response.statusCode}`);
            })]);
            if (first === "gateway first") {
                expect(await withdraw()).toMatchObject({ status: "applied" });
            }
        } finally {
            hashBoundary.pauseNext = undefined;
            release.resolve();
            await removal;
        }
        const removed = await removal;
        if (first === "gateway first") {
            expect(removed.statusCode).toBe(409);
            expect(AccountSecurityRouteErrorV1Schema.parse(removed.json())).toEqual({ error: "last_login_method" });
            await expect(db.accountPasswordCredential.count({ where: { accountId } })).resolves.toBe(1);
            await expect(db.accountIdentity.count({ where: { accountId, provider: "email" } })).resolves.toBe(1);
            const enterAfterRestart = await restart();
            expect((await enterAfterRestart(email)).statusCode).toBe(404);
            expect((await signInWithPassword(createPasswordApp())).statusCode).toBe(200);
        } else {
            expect(removed.statusCode).toBe(200);
            expect(AccountPasswordMutationResponseV1Schema.parse(removed.json())).toMatchObject({ status: "removed" });
            expect(await withdraw()).toMatchObject({ status: "refused", code: "account_would_lose_all_login_routes" });
            const enterAfterRestart = await restart();
            expect((await enterAfterRestart(email)).statusCode).toBe(200);
        }
    });
});
