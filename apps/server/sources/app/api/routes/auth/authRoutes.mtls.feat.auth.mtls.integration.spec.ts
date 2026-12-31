import { TeamInvitationPostAuthContinuationV1Schema } from "@happier-dev/protocol/teams/invitation";
import { readTeamInvitationPostAuthContinuationInTx } from "@/app/teams/invitations/postAuthContinuation";
import { createApiServer } from "../../apiServer";
import { beforeEach, describe, expect, it } from "vitest";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";
import { createHash } from "node:crypto";
import type { InjectOptions } from "fastify";
import * as privacyKit from "privacy-kit";
import tweetnacl from "tweetnacl";
import {
    createKeyChallengeProofSigningInputV3,
    createMtlsAccountEnrollmentContinuationV1,
    KeyChallengeV2IssueResponseSchema,
} from "@happier-dev/protocol/auth/keyChallenge";
import { PASSWORD_ENVELOPE_WRITER_PROFILE_V1, signAccountContentKeyBindingV1 } from "@happier-dev/protocol";
import { AuthEntryProjectionV1Schema } from "@happier-dev/protocol/auth/entry";
import { AUTHORITY_CEILING_HEADER_V1 } from "@happier-dev/protocol/actions/invocationAuthority";

import { db } from "@/storage/db";
import { auth } from "@/app/auth/auth";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { hashPasswordMaterial } from "@/app/auth/password/passwordMaterialVerifier";
import { registerMtlsAuthRoutes } from "@/app/auth/providers/mtls/registerMtlsAuthRoutes";
import { registerKeyChallengeAuthRoute } from "./registerKeyChallengeAuthRoute";
import { registerAuthEntryRoute } from "./registerAuthEntryRoute";
import { registerTeamRoutes } from "@/app/teams/registerTeamRoutes";
import { homeDomainActionPathForMethod } from "@/app/api/routes/actions/homeDomainActionRoute";
import { createAppCloseTracker } from "../../testkit/appLifecycle";
import { readAuthMtlsFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { enableAuthentication } from "../../utils/enableAuthentication";
import { inTx } from "@/storage/inTx";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import {
    consumeAccountEncryptionFirstKeyExternalAuthProofInTx,
} from "@/app/auth/accountEncryptionFirstKeyExternalAuthProof";
import { digestTeamInvitationToken, mintTeamInvitationToken } from "@/app/teams/invitations/token";
import { isEffectiveHomeAuthMethodActionEnabled } from "@/app/auth/methods/effectiveHomeAuthMethods";
import { resolveTeamAuthenticationPolicyInTx } from "@/app/auth/entry/resolveTeamAuthenticationPolicy";
import { qualifyTeamAuthenticationInTx } from "@/app/auth/entry/qualifyTeamAuthentication";
import { readHomeConfigEnv, setHomeSettings } from "@/app/home/settings/homeSettings";
import { setHomeGovernancePolicy } from "@/app/home/governance/governancePolicy";
import { readHomeGovernanceProjectionInTx } from "@/app/home/governance/homeGovernanceService";
import { applyStartupHomeEnvToProcess, buildStartupHomeEnv } from "@/app/home/settings/startupHomeEnv";
import { SERVER_CONFIG_REGISTRY } from "@/config/serverConfigRegistry";
import { readStoredHomeSettingsForStartup } from "@/app/home/settings/startupHomeSettingsRead";

const { trackApp, closeTrackedApps } = createAppCloseTracker();


function createTestApp() {
    const app = createApiServer();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as any;
    return trackApp(typed);
}

describe("authRoutes (mTLS) (integration)", () => {
    let harness: LightSqliteHarness;
    let captureSqliteStatement: ((sql: string) => void) | undefined;

    beforeEach(async () => {
        const testHarness = await createLightSqliteHarness({
            tempDirPrefix: "happier-auth-mtls-",
            initAuth: true,
            onSqliteStatementAttempt: sql => captureSqliteStatement?.(sql),
        });
        harness = testHarness;
        return async () => {
            try {
                await closeTrackedApps();
            } finally {
                await testHarness.close();
            }
        };
    }, 120_000);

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
        const app = createTestApp();
        registerMtlsAuthRoutes(app);
        const enter = (subject: string, upn = subject, provisionPlain?: true) => app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers: { "x-happier-client-cert-email": subject, "x-happier-client-cert-upn": upn },
            ...(mode === "keyed" ? {
                payload: { purpose: "mtls_account_enrollment", proofHash: createHash("sha256").update(subject).digest("hex") },
            } : { payload: { provisionPlain } }),
        });
        return { app, enter };
    }

    it.each(["san_email", "san_upn"] as const)("records the %s mapping for two successive enrollments on a new Home", async (source) => {
        const { app, enter } = useDeploymentCertificateMapping("keyless");
        if (source === "san_email") delete process.env.HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE;
        await app.ready();
        const first = await enter("alice@example.com", undefined, true);
        expect(first.statusCode, first.body).toBe(200);
        const second = await enter("bob@example.com", undefined, true);
        expect(second.statusCode, second.body).toBe(200);
        expect(first.json().token).not.toBe(second.json().token);
        const settings = await db.homeSettings.findUniqueOrThrow({ where: { id: "home" } });
        expect(settings.values).toMatchObject({
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FORMAT: "legacy_headers",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: source,
        });
        expect(await db.accountIdentity.count({ where: { provider: "mtls" } })).toBe(2);

        process.env.HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE = source === "san_email" ? "san_upn" : "san_email";
        const changed = await enter("carol@example.com");
        expect(changed.statusCode).toBe(403);
        expect(changed.json()).toEqual({ error: "not-eligible" });
        expect(await db.accountIdentity.count({ where: { provider: "mtls" } })).toBe(2);
    });

    it.each(["keyless", "keyed"] as const)("refuses %s certificate enrollment after a legacy link or a changed deployment mapping", async (mode) => {
        const { app, enter } = useDeploymentCertificateMapping(mode);
        const legacyAccount = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
        await db.accountIdentity.create({ data: { provider: "mtls", providerUserId: "previous@example.com", accountId: legacyAccount.id } });
        await app.ready();
        const inherited = await enter("alice@example.com");
        expect(inherited.statusCode).toBe(403);
        expect(inherited.json()).toEqual({ error: "not-eligible" });
        expect(await db.homeSettings.count()).toBe(0);

        await db.homeSettings.create({ data: { id: "home", revision: 1, values: {
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FORMAT: "legacy_headers",
        } } });
        const changed = await enter("alice@example.com");
        expect(changed.statusCode).toBe(403);
        expect(changed.json()).toEqual({ error: "not-eligible" });
        expect(await db.accountIdentity.count({ where: { provider: "mtls" } })).toBe(1);
    });

    it.each(["keyless", "keyed"] as const)("refuses a second %s Account while the default matches none of the inherited links", async (mode) => {
        const { app, enter } = useDeploymentCertificateMapping(mode);
        const key = "HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE";
        delete process.env[key];
        const alice = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
        await db.accountIdentity.create({ data: {
            accountId: alice.id, provider: "mtls", providerUserId: "alice@directory.example.com",
            profile: { email: "alice@example.com", upn: "alice@directory.example.com", subject: null, fingerprint: null, issuer: null },
        } });
        await app.ready();

        const refused = await enter("alice@example.com", "alice@directory.example.com");
        expect(refused.statusCode).toBe(403);
        expect(refused.json()).toEqual({ error: "not-eligible" });
        expect(await db.account.count()).toBe(1);

        process.env[key] = "san_upn";
        const restored = await enter("alice@example.com", "alice@directory.example.com");
        if (mode === "keyless") {
            expect(restored.statusCode).toBe(200);
            expect(await auth.verifyToken(restored.json().token)).toMatchObject({ userId: alice.id });
        }
        expect(await db.account.count()).toBe(1);
    });

    it.each(["keyless", "keyed"] as const)("detects a person’s link under a former source before creating a second %s Account", async (mode) => {
        const { app, enter } = useDeploymentCertificateMapping(mode);
        const key = "HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE";
        delete process.env[key];
        // Both links were made by UPN. Bob's email is the same, so his also fits the default; Alice's is not.
        const retain = async (email: string, upn: string) => {
            const { id: accountId } = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
            await db.accountIdentity.create({ data: { accountId, provider: "mtls", providerUserId: upn, profile: {
                email, upn, subject: null, fingerprint: null, issuer: null,
            } } });
            return accountId;
        };
        await retain("bob@example.com", "bob@example.com");
        const alice = await retain("alice@example.com", "alice@directory.example.com");
        await db.homeSettings.create({ data: { id: "home", revision: 1, values: { [key]: "san_email" } } });
        await app.ready();
        const enterAlice = () => enter("alice@example.com", "alice@directory.example.com");
        const expectOnlyNewcomersEnter = async (newcomer: string) => {
            const before = await db.account.count();
            const refused = await enterAlice();
            expect(refused.statusCode, refused.body).toBe(403);
            expect(refused.json()).toEqual({ error: "not-eligible" });
            expect(await db.account.count()).toBe(before);
            // A resembling name, or Alice's own email in another field, is not Alice.
            for (const [email, upn] of [[`alice.${newcomer}@example.com`, `alice.${newcomer}@directory.example.com`], [`${newcomer}@example.com`, "alice@example.com"]]) {
                const admitted = await enter(email!, upn, true);
                expect(admitted.statusCode, admitted.body).toBe(200);
                if (mode === "keyed") expect(admitted.json()).toMatchObject({ pending: expect.any(String) });
            }
        };
        await expectOnlyNewcomersEnter("carol");

        await db.homeSettings.deleteMany();
        process.env[key] = "san_upn";
        if (mode === "keyless") {
            const restored = await enterAlice();
            expect(restored.statusCode, restored.body).toBe(200);
            expect(await auth.verifyToken(restored.json().token)).toMatchObject({ userId: alice });
        }
    });

    it("compares the expected Home before it starts a browser certificate sign-in", async () => {
        const { app, enter } = useDeploymentCertificateMapping("keyless");
        await app.ready();

        const enrolled = await enter("alice@example.com", undefined, true);
        expect(enrolled.statusCode, enrolled.body).toBe(200);
        const account = await auth.verifyToken(enrolled.json().token);
        const returnTo = "happier://auth/return";
        const proof = "initiating-app-proof";
        const proofHash = createHash("sha256").update(proof).digest("hex");
        const query = new URLSearchParams({ returnTo, proofHash });
        const homeId = await getOrCreateServerIdentityId();
        const headers = { "x-happier-client-cert-upn": "alice@example.com" };
        const attempts = await db.repeatKey.count();
        const accounts = await db.account.count();
        const wrong = await app.inject({ url: `/v1/auth/mtls/start?${query}&expectedHomeServerIdentityId=srv_other_home`, headers });
        expect(wrong.statusCode, wrong.body).toBe(302);
        const refused = new URL(String(wrong.headers.location));
        expect(refused.searchParams.get("error")).toBe("different-home");
        expect(refused.searchParams.get("code")).toBeNull();
        expect(await db.repeatKey.count()).toBe(attempts);
        expect(await db.account.count()).toBe(accounts);

        const start = await app.inject({ url: `/v1/auth/mtls/start?${query}&expectedHomeServerIdentityId=${homeId}`, headers });
        expect(start.statusCode, start.body).toBe(302);
        const complete = new URL(String(start.headers.location), "https://gateway.example.test");
        expect(complete.pathname).toBe("/v1/auth/mtls/complete");
        expect(complete.searchParams.get("handoffReference")).toBeTruthy();

        const completed = await app.inject({ url: `${complete.pathname}${complete.search}`, headers });
        expect(completed.statusCode, completed.body).toBe(302);
        const result = new URL(String(completed.headers.location));
        expect(result.searchParams.get("error")).toBeNull();
        const code = result.searchParams.get("code");
        expect(code).toEqual(expect.any(String));
        const claimed = await app.inject({ method: "POST", url: "/v1/auth/mtls/claim", payload: { code, proof } });
        expect(claimed.statusCode, claimed.body).toBe(200);
        expect(await auth.verifyToken(claimed.json().token)).toMatchObject({ userId: account?.userId });
    });

    it("tells two people with one common name apart by the field the Home reads now", async () => {
        const { app } = useDeploymentCertificateMapping("keyless");
        delete process.env.HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE;
        process.env.HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_SUBJECT_HEADER = "x-happier-client-cert-subject";
        const retain = async (providerUserId: string, email: string, subject: string) => {
            const { id: accountId } = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
            await db.accountIdentity.create({ data: { accountId, provider: "mtls", providerUserId, profile: {
                email, upn: null, subject, fingerprint: null, issuer: null,
            } } });
        };
        await retain("bob@example.com", "bob@example.com", "CN=Bob");
        await retain("Sam Lee", "sam.old@example.com", "CN=Sam Lee");
        await db.homeSettings.create({ data: { id: "home", revision: 1, values: {
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
        } } });
        await app.ready();
        const enterSam = (email: string, provisionPlain?: true) => app.inject({
            method: "POST", url: "/v1/auth/mtls",
            payload: { provisionPlain },
            headers: { "x-happier-client-cert-email": email, "x-happier-client-cert-subject": "CN=Sam Lee" },
        });
        const own = await enterSam("sam.old@example.com");
        expect(own.statusCode, own.body).toBe(403);
        const namesake = await enterSam("sam.new@example.com", true);
        expect(namesake.statusCode, namesake.body).toBe(200);
    });

    it("keeps passwords available on the Home while a member's certificate link does not fit the identity field", async () => {
        useDeploymentCertificateMapping("keyless");
        const key = "HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE";
        delete process.env[key];
        process.env.HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED = "1";
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), homeRole: "owner" } });
        await db.account.create({ data: {
            publicKey: null, encryptionMode: "plain",
            AccountIdentity: { create: [
                { provider: "email", providerUserId: "alice@example.com" },
                { provider: "mtls", providerUserId: "alice@directory.example.com", profile: {
                    email: "alice@example.com", upn: "alice@directory.example.com", subject: null, fingerprint: null, issuer: null,
                } },
            ] },
            AccountPasswordCredential: { create: { credential: {
                v: 1, kind: "password_verifier",
                kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" },
                authVerifier: { v: 1, hash: "test-only" },
            } } },
        } });
        const removePassword = async () => setHomeGovernancePolicy({
            actorAccountId: owner.id,
            env: await readHomeConfigEnv(),
            patch: { expectedRevision: 0, authenticationPolicy: { v: 1, enabledMethodIds: ["key_challenge", "mtls"] } },
        });
        expect(await removePassword()).toEqual({ status: "refused", code: "account_would_lose_all_login_routes" });
        process.env[key] = "san_upn";
        process.env.HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS = "example.com";
        expect(await removePassword()).toEqual({ status: "refused", code: "account_would_lose_all_login_routes" });
        delete process.env.HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS;
        expect(await removePassword()).toMatchObject({ status: "applied" });
    });

    it.each([false, true])("reviews an inherited default mapping with an agreeing neighbor: %s", async (withBob) => {
        const { app } = useDeploymentCertificateMapping("keyless");
        const key = "HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE";
        delete process.env[key];
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), homeRole: "owner" } });
        const retain = async (providerUserId: string, email: string, upn: string | null) => {
            const { id: accountId } = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
            await db.accountIdentity.create({ data: { accountId, provider: "mtls", providerUserId, profile: {
                email, upn, subject: null, fingerprint: null, issuer: null,
            } } });
            return accountId;
        };
        const alice = await retain("alice@directory.example.com", "alice@example.com", "alice@directory.example.com");
        if (withBob) await retain("bob@example.com", "bob@example.com", null);
        await app.ready();
        const enter = (email: string) => app.inject({
            method: "POST", url: "/v1/auth/mtls", headers: { "x-happier-client-cert-email": email },
        });
        if (withBob) expect((await enter("bob@example.com")).statusCode).toBe(200);
        expect((await enter("alice@example.com")).statusCode).toBe(403);
        const write = { expectedRevision: 0, values: { [key]: "san_email" } };
        expect(await setHomeSettings({ actorAccountId: owner.id, write })).toMatchObject({
            status: "mtls_mapping_review",
            review: { confirmation: null, impact: { items: expect.arrayContaining([
                expect.objectContaining({ accountId: alice, status: "needs_attention" }),
            ]) } },
        });
        expect(await db.homeSettings.count()).toBe(0);
    });

    it("records the unchanged inherited default after a confirmable review", async () => {
        const { app, enter } = useDeploymentCertificateMapping("keyless");
        const key = "HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE";
        delete process.env[key];
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), homeRole: "owner" } });
        const { id: accountId } = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
        await db.accountIdentity.create({ data: { accountId, provider: "mtls", providerUserId: "bob@example.com", profile: {
            email: "bob@example.com", upn: null, subject: null, fingerprint: null, issuer: null,
        } } });
        await app.ready();
        const write = { expectedRevision: 0, values: { [key]: "san_email" } };
        const preview = await setHomeSettings({ actorAccountId: owner.id, write });
        if (preview.status !== "mtls_mapping_review" || !preview.review.confirmation) throw new Error("expected a confirmable mapping review");
        expect((await enter("carol@example.com")).statusCode).toBe(403);
        expect(await setHomeSettings({
            actorAccountId: owner.id, write: { ...write, mtlsMappingConfirmation: preview.review.confirmation },
        })).toMatchObject({ status: "applied" });
        expect((await enter("carol@example.com", undefined, true)).statusCode).toBe(200);
    });

    it("reviews the first recording of the deployed forwarding format even when the source is saved", async () => {
        useDeploymentCertificateMapping("keyless");
        const source = "HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE";
        const format = "HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FORMAT";
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), homeRole: "owner" } });
        process.env[source] = "san_email";
        await db.homeSettings.create({ data: { id: "home", revision: 1, values: { [source]: "san_email" } } });
        const account = await db.account.create({ data: { publicKey: crypto.randomUUID() } });
        await db.accountIdentity.create({ data: { accountId: account.id, provider: "mtls",
            providerUserId: "bob@example.com", profile: {
                email: "bob@example.com", upn: null, subject: null, fingerprint: null, issuer: null,
            },
        } });
        process.env[format] = "rfc9440_client_cert";
        expect(await setHomeSettings({
            actorAccountId: owner.id, write: { expectedRevision: 1, values: { [format]: "rfc9440_client_cert" } },
        })).toMatchObject({
            status: "mtls_mapping_review",
            review: { confirmation: null, impact: { items: [
                expect.objectContaining({ accountId: account.id, status: "needs_attention" }),
            ] } },
        });
        expect((await db.homeSettings.findFirstOrThrow()).revision).toBe(1);
    });

    it("protects the member password when the deployed certificate mapping disagrees with the saved mapping", async () => {
        const { app, enter } = useDeploymentCertificateMapping("keyless");
        process.env.HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED = "1";
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), homeRole: "owner" } });
        const mappingKey = "HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE";
        process.env[mappingKey] = "san_email";
        expect(await setHomeSettings({
            actorAccountId: owner.id,
            write: { expectedRevision: 0, values: { [mappingKey]: "san_email" } },
        })).toMatchObject({ status: "applied" });
        registerAuthEntryRoute(app, { isEmailDeliveryReady: () => false });
        await app.ready();
        expect((await enter("member@example.com", undefined, true)).statusCode).toBe(200);
        const binding = await db.accountIdentity.findFirstOrThrow({ where: { provider: "mtls" } });
        await db.accountIdentity.create({ data: {
            accountId: binding.accountId, provider: "email", providerUserId: "member@example.com",
        } });
        await db.accountPasswordCredential.create({ data: {
            accountId: binding.accountId,
            credential: {
                v: 1, kind: "password_verifier",
                kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" },
                authVerifier: { v: 1, hash: "test-only" },
            },
        } });
        const certificateIsOffered = async () => {
            const response = await app.inject({
                method: "POST",
                url: "/v1/auth/entry",
                payload: { v: 1, scope: { kind: "home" } },
            });
            expect(response.statusCode).toBe(200);
            const projection = AuthEntryProjectionV1Schema.parse(response.json());
            if (projection.state !== "ready") throw new Error("expected ready Home entry");
            return projection.actions.some((action) => action.kind === "authenticate" && action.methodId === "mtls");
        };
        expect(await certificateIsOffered()).toBe(true);
        const removePassword = async () => setHomeGovernancePolicy({
            actorAccountId: owner.id,
            env: await readHomeConfigEnv(),
            patch: { expectedRevision: 0, authenticationPolicy: { v: 1, enabledMethodIds: ["key_challenge", "mtls"] } },
        });
        process.env[mappingKey] = "san_upn";
        const refusedLogin = await enter("member@example.com");
        expect(refusedLogin.json()).toEqual({ error: "not-eligible" });
        expect(await certificateIsOffered()).toBe(false);
        // An unset enable flag lets the operator choose a method when its prerequisites are met.
        delete process.env.HAPPIER_FEATURE_AUTH_MTLS__ENABLED;
        const env = await readHomeConfigEnv();
        const choices = await inTx(tx => readHomeGovernanceProjectionInTx(tx, {
            viewerAccountId: owner.id, env, teamsEnabled: false, emailDeliveryReady: false,
        }));
        expect(choices).toMatchObject({ status: "ok", result: { authenticationOptions: { methods: expect.arrayContaining([
            expect.objectContaining({ id: "mtls", unavailable: { requires: expect.any(Array) } }),
        ]) } } });
        process.env.HAPPIER_FEATURE_AUTH_MTLS__ENABLED = "1";
        expect(await removePassword()).toEqual({ status: "refused", code: "account_would_lose_all_login_routes" });
        await expect(db.homeGovernancePolicy.count()).resolves.toBe(0);
        process.env[mappingKey] = "san_email";
        expect(await certificateIsOffered()).toBe(true);
        expect((await enter("member@example.com")).statusCode).toBe(200);
        expect(await removePassword()).toMatchObject({ status: "applied" });
    });

    it("accepts live certificate sign-in after the initial gateway restart", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: "1",
            HAPPIER_PUBLIC_SERVER_URL: "https://gateway.example.test/home",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
        });
        const owner = await db.account.create({
            data: { publicKey: crypto.randomUUID(), encryptionMode: "e2ee", homeRole: "owner" },
        });
        expect(await setHomeSettings({
            actorAccountId: owner.id,
            write: { expectedRevision: 0, values: {
                HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
                HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: true,
            } },
        })).toMatchObject({ status: "applied" });

        const startup = buildStartupHomeEnv({
            env: { ...process.env },
            stored: await readStoredHomeSettingsForStartup(),
            registry: SERVER_CONFIG_REGISTRY,
            now: new Date(),
        });
        expect(startup.snapshot.applied).toContain("HAPPIER_SERVER_TRUST_PROXY");
        applyStartupHomeEnvToProcess(startup, process.env);
        const app = createTestApp();
        registerMtlsAuthRoutes(app);
        await app.ready();

        const certificateAccount = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
        await db.accountIdentity.create({ data: {
            accountId: certificateAccount.id,
            provider: "mtls",
            providerUserId: "alice@example.com",
        } });
        const certificate = {
            method: "POST",
            url: "/v1/auth/mtls",
            headers: { "x-happier-client-cert-email": "alice@example.com" },
            remoteAddress: "127.0.0.1",
        } as const;
        expect((await app.inject(certificate)).statusCode).toBe(404);

        const enable = await setHomeGovernancePolicy({
            actorAccountId: owner.id,
            env: await readHomeConfigEnv(),
            patch: {
                expectedRevision: 0,
                authenticationPolicy: { v: 1, enabledMethodIds: ["key_challenge", "email_password", "mtls"], permittedAccountModes: ["e2ee", "plain"] },
                confirmWidening: true,
            },
        });
        expect(enable).toMatchObject({ status: "applied" });
        const readsByTransaction = new Map<string, number>();
        const stop = observeSqliteRequests({ before: ({ model, transactionId, action }) => {
            if (model === "HomeGovernancePolicy" && transactionId && action === "findUnique") {
                readsByTransaction.set(transactionId, (readsByTransaction.get(transactionId) ?? 0) + 1);
            }
        } });
        const login = await app.inject(certificate).finally(stop);
        expect([...readsByTransaction.values()]).toEqual([1, 1]);
        expect(login.statusCode, login.body).toBe(200);
        expect(login.json()).toMatchObject({ success: true, token: expect.any(String) });

        const proof = "native-certificate-initiator";
        const proofHash = createHash("sha256").update(proof).digest("hex");
        const query = new URLSearchParams({ proofHash, returnTo: "happier:///mtls" });
        const repeatKeyStatements: Array<{ action: string; transactionId: string | undefined }> = [];
        const stopRepeatKeyObservation = observeSqliteRequests({ before: ({ model, action, transactionId }) => {
            if (model === "RepeatKey") repeatKeyStatements.push({ action, transactionId });
        } });
        const start = await app.inject({ url: `/v1/auth/mtls/start?${query}` }).finally(stopRepeatKeyObservation);
        expect(repeatKeyStatements).toEqual([{ action: "createOne", transactionId: expect.any(String) }]);
        expect(start.statusCode, start.body).toBe(302);
        const completion = new URL(String(start.headers.location), "https://gateway.example.test");
        expect(completion.pathname).toBe("/home/v1/auth/mtls/complete");
        const complete = await app.inject({
            url: completion.pathname.replace(/^\/home/, "") + completion.search,
            headers: certificate.headers,
            remoteAddress: certificate.remoteAddress,
        });
        expect(complete.statusCode, complete.body).toBe(302);
        const code = new URL(String(complete.headers.location)).searchParams.get("code");
        expect(code).toEqual(expect.any(String));

        await db.accountIdentity.create({ data: {
            accountId: certificateAccount.id, provider: "email", providerUserId: "alice@example.com",
        } });
        await db.accountPasswordCredential.create({ data: {
            accountId: certificateAccount.id,
            credential: {
                v: 1,
                kind: "password_verifier",
                kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash: await hashPasswordMaterial(new TextEncoder().encode("certificate-account recovery password")) },
            },
        } });
        const disabled = await setHomeGovernancePolicy({
            actorAccountId: owner.id,
            env: await readHomeConfigEnv(),
            patch: {
                expectedRevision: 1,
                authenticationPolicy: { v: 1, enabledMethodIds: ["key_challenge", "email_password"], permittedAccountModes: ["e2ee", "plain"] },
            },
        });
        expect(disabled).toMatchObject({ status: "applied" });
        const claim = { method: "POST", url: "/v1/auth/mtls/claim", payload: { code, proof } } as const;
        expect((await app.inject(certificate)).statusCode).toBe(404);
        expect((await app.inject(claim)).statusCode).toBe(404);

        const restarted = createTestApp();
        registerMtlsAuthRoutes(restarted);
        await restarted.ready();
        expect((await restarted.inject(certificate)).statusCode).toBe(404);
        expect((await restarted.inject(claim)).statusCode).toBe(404);
    });

    it("refuses direct certificate evidence decoded before a live mapping change", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
        });
        delete process.env.HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE;
        const owner = await db.account.create({
            data: { publicKey: crypto.randomUUID(), encryptionMode: "e2ee", homeRole: "owner" },
        });
        const app = createTestApp();
        let changeBeforeHandler = true;
        app.addHook("preHandler", async () => {
            if (!changeBeforeHandler) return;
            changeBeforeHandler = false;
            expect(await setHomeSettings({
                actorAccountId: owner.id,
                write: { expectedRevision: 0, values: { HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_upn" } },
            })).toMatchObject({ status: "applied" });
        });
        registerMtlsAuthRoutes(app);
        await app.ready();

        const certificate = {
            method: "POST",
            url: "/v1/auth/mtls",
            headers: {
                "x-happier-client-cert-email": "alice@example.com",
                "x-happier-client-cert-upn": "alice@directory.example.com",
            },
            payload: { provisionPlain: true },
            remoteAddress: "127.0.0.1",
        } as const;
        const stale = await app.inject(certificate);
        expect(stale.statusCode, stale.body).toBe(403);
        expect(stale.json()).toEqual({ error: "not-eligible" });
        expect(await db.accountIdentity.count({ where: { provider: "mtls" } })).toBe(0);
        const fresh = await app.inject(certificate);
        expect(fresh.statusCode, fresh.body).toBe(200);
        expect(await db.accountIdentity.findMany({ where: { provider: "mtls" }, select: { providerUserId: true } }))
            .toEqual([{ providerUserId: "alice@directory.example.com" }]);
    });

    it("requires a choice before provisioning with saved Home mTLS policy and refuses provisioning after it is disabled", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0",
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            AUTH_SIGNUP_PROVIDERS: "",

            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",

            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: "example.com",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_ISSUERS: "cn=example root ca",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FINGERPRINT_HEADER: "x-happier-client-cert-sha256",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_ISSUER_HEADER: "x-happier-client-cert-issuer",
        });
        delete process.env.HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION;
        await db.homeSettings.create({ data: {
            id: "home",
            values: { HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: true },
        } });
        expect(readAuthMtlsFeatureEnv(process.env).allowedIssuers).toEqual(["cn=example root ca"]);

        const app = createTestApp();
        registerMtlsAuthRoutes(app);
        await app.ready();
        const request = {
            method: "POST" as const,
            url: "/v1/auth/mtls",
            headers: {
                "x-happier-client-cert-email": "alice@example.com",
                "x-happier-client-cert-sha256": "sha256:abc123",
                "x-happier-client-cert-issuer": "  CN=Example Root CA  ",
            },
        };
        const unanswered = await app.inject(request);
        expect(unanswered.statusCode).toBe(403);
        expect(unanswered.json()).toEqual({ error: "keyed-authentication-required" });
        expect(await db.account.count()).toBe(0);
        const res = await app.inject({ ...request, payload: { provisionPlain: true } });

        expect(res.statusCode, res.body).toBe(200);
        const body = res.json() as any;
        expect(body.success).toBe(true);
        expect(typeof body.token).toBe("string");
        expect(body.token.length).toBeGreaterThan(10);

        const accounts = await db.account.findMany({
            include: { AccountIdentity: { orderBy: { provider: "asc" } } },
            orderBy: { createdAt: "asc" },
        });
        expect(accounts).toHaveLength(1);
        expect(accounts[0]?.publicKey).toBeNull();
        expect(accounts[0]?.encryptionMode).toBe("plain");
        const returning = await app.inject(request);
        expect(returning.statusCode).toBe(200);
        expect(await auth.verifyToken(returning.json().token)).toMatchObject({ userId: accounts[0]?.id });
        expect(accounts[0]?.AccountIdentity?.[0]?.provider).toBe("mtls");
        expect(accounts[0]?.AccountIdentity?.[0]?.providerUserId).toBe("alice@example.com");

        await db.homeSettings.update({ where: { id: "home" }, data: {
            values: { HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: false },
        } });
        const disabledProvisioning = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers: {
                "x-happier-client-cert-email": "bob@example.com",
                "x-happier-client-cert-sha256": "sha256:bob",
                "x-happier-client-cert-issuer": "CN=Example Root CA",
            },
        });
        expect(disabledProvisioning.statusCode).toBe(403);
        expect(disabledProvisioning.json()).toEqual({ error: "not-eligible" });
        expect(await db.account.count()).toBe(1);

        await db.account.update({ where: { id: accounts[0]!.id }, data: { status: "suspended" } });
        const inactive = await app.inject({ method: "POST", url: "/v1/auth/mtls", headers: {
            "x-happier-client-cert-email": "alice@example.com",
            "x-happier-client-cert-sha256": "sha256:abc123",
            "x-happier-client-cert-issuer": "CN=Example Root CA",
        } });
        expect(inactive.statusCode).toBe(403);
        expect(inactive.json()).toEqual({ error: "account-disabled" });
        const invalidProof = await app.inject({ method: "POST", url: "/v1/auth/mtls" });
        expect(invalidProof.statusCode).toBe(401);
        expect(invalidProof.json().error).not.toBe("account-disabled");

        await app.close();
    });

    it.each(["mtls", "key_challenge"] as const)("uses one exact Team invitation to atomically provision an mTLS Account without requiring %s qualification", async (acceptedMethod) => {
        harness.resetEnv({
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: "example.com",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_ISSUERS: "cn=example root ca",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FINGERPRINT_HEADER: "x-happier-client-cert-sha256",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_ISSUER_HEADER: "x-happier-client-cert-issuer",
        });
        await db.homeGovernancePolicy.create({
            data: {
                id: "home",
                authenticationPolicy: {
                    v: 1,
                    enabledMethodIds: ["mtls"],
                    admission: "invitation_only",
                },
            },
        });
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const team = await db.team.create({ data: {
            name: "mTLS invitation Team",
            admissionMode: "invite_only",
            authenticationPolicy: {
                v: 1,
                mode: "restricted",
                accepted: [{ kind: "home_method", methodId: acceptedMethod }],
            },
        } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const invitationToken = mintTeamInvitationToken();
        const invitation = await db.teamInvitation.create({ data: {
            teamId: team.id,
            tokenHash: Buffer.from(digestTeamInvitationToken(invitationToken)),
            role: "member",
            historyAccess: "from_membership",
            createdByAccountId: owner.id,
            expiresAt: new Date(Date.now() + 60_000),
        } });
        const app = createTestApp();
        registerMtlsAuthRoutes(app);
        await app.ready();
        await expect(isEffectiveHomeAuthMethodActionEnabled({
            env: process.env,
            methodId: "mtls",
            actionId: "provision",
            mode: "keyless",
            admission: { kind: "team_invitation" },
        })).resolves.toBe(true);
        await expect(inTx((tx) => resolveTeamAuthenticationPolicyInTx(tx, {
            env: process.env,
            teamId: team.id,
            policy: team.authenticationPolicy,
            admission: { kind: "team_invitation" },
        }))).resolves.toMatchObject({
            resolution: {
                status: "restricted",
                choices: [expect.objectContaining({
                    reference: { kind: "home_method", methodId: acceptedMethod },
                })],
            },
        });
        const headers = {
            "x-happier-client-cert-email": "joiner@example.com",
            "x-happier-client-cert-sha256": "sha256:team-joiner",
            "x-happier-client-cert-issuer": "CN=Example Root CA",
        };

        process.env.HAPPIER_BUILD_FEATURES_DENY = "teams";
        const featureDenied = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers,
            payload: { admission: { kind: "team_invitation", token: invitationToken } },
        });
        expect(featureDenied.statusCode, featureDenied.body).toBe(403);
        expect(featureDenied.json()).toEqual({ error: "not-eligible" });
        expect(await db.accountIdentity.findFirst({
            where: { provider: "mtls", providerUserId: "joiner@example.com" },
        })).toBeNull();
        expect(await db.account.count()).toBe(1);
        expect(await db.teamMembership.count({ where: { teamId: team.id } })).toBe(1);
        await expect(db.teamInvitation.findUniqueOrThrow({
            where: { id: invitation.id },
            select: { acceptedAt: true, acceptedByAccountId: true },
        })).resolves.toEqual({ acceptedAt: null, acceptedByAccountId: null });
        delete process.env.HAPPIER_BUILD_FEATURES_DENY;

        const unanswered = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers,
            payload: { admission: { kind: "team_invitation", token: invitationToken } },
        });
        expect(unanswered.statusCode).toBe(403);
        expect(unanswered.json()).toEqual({ error: "keyed-authentication-required", teamInvitation: true });
        expect(await db.account.count()).toBe(1);
        expect(await db.teamMembership.count({ where: { teamId: team.id } })).toBe(1);
        expect(await db.teamSeatRequest.count({ where: { teamId: team.id } })).toBe(0);
        await expect(db.teamInvitation.findUniqueOrThrow({
            where: { id: invitation.id },
            select: { acceptedAt: true, acceptedByAccountId: true },
        })).resolves.toEqual({ acceptedAt: null, acceptedByAccountId: null });

        // The database boundary changes the newly admitted Account before the
        // real token owner revalidates it. No internal finalizer is mocked out.
        await db.$executeRawUnsafe(`CREATE TRIGGER mtls_invitation_mint_failure
            AFTER INSERT ON TeamMembership WHEN NEW.role = 'member'
            BEGIN UPDATE Account SET status = 'suspended' WHERE id = NEW.accountId; END`);
        const failed = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers,
            payload: { provisionPlain: true, admission: { kind: "team_invitation", token: invitationToken } },
        });
        expect(failed.statusCode).toBe(403);
        expect(await db.accountIdentity.findFirst({
            where: { provider: "mtls", providerUserId: "joiner@example.com" },
        })).toBeNull();
        expect(await db.account.count()).toBe(1);
        expect(await db.teamMembership.count({ where: { teamId: team.id } })).toBe(1);
        await expect(db.teamInvitation.findUniqueOrThrow({
            where: { id: invitation.id },
            select: { acceptedAt: true, acceptedByAccountId: true },
        })).resolves.toEqual({ acceptedAt: null, acceptedByAccountId: null });

        await db.$executeRawUnsafe('DROP TRIGGER mtls_invitation_mint_failure');
        const response = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers,
            payload: { provisionPlain: true, admission: { kind: "team_invitation", token: invitationToken } },
        });

        expect(response.statusCode, JSON.stringify({
            body: response.body,
            accounts: await db.account.count(),
            identities: await db.accountIdentity.count(),
            invitations: await db.teamInvitation.findMany({
                select: { acceptedAt: true, acceptedByAccountId: true },
            }),
        })).toBe(200);
        const account = await db.accountIdentity.findFirstOrThrow({
            where: { provider: "mtls", providerUserId: "joiner@example.com" },
        });
        await expect(db.teamMembership.findUnique({
            where: { teamId_accountId: { teamId: team.id, accountId: account.accountId } },
        })).resolves.toMatchObject({ role: "member" });

        if (acceptedMethod === "key_challenge") {
            const principal = await auth.verifyToken(response.json().token);
            expect(principal).not.toBeNull();
            const qualification = await inTx((tx) => qualifyTeamAuthenticationInTx(tx, {
                env: process.env,
                team,
                accountId: account.accountId,
                verifiedCredentialEvidence: principal?.authenticationEvidence,
                operationContext: { kind: "present_user" },
            }));
            expect(qualification.status).not.toBe("satisfied");
        }

        const replay = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers: { ...headers, "x-happier-client-cert-email": "other@example.com" },
            payload: { admission: { kind: "team_invitation", token: invitationToken } },
        });
        expect(replay.statusCode).toBe(403);
        await expect(db.accountIdentity.findFirst({
            where: { provider: "mtls", providerUserId: "other@example.com" },
        })).resolves.toBeNull();
        await app.close();
    });

    it("returns the Home sign-in without Team membership when a bound invitation needs a paid seat", async () => {
        harness.resetEnv({
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FINGERPRINT_HEADER: "x-happier-client-cert-sha256",
            HAPPIER_FEATURE_PLANS__ENABLED: "true",
            HAPPIER_PLANS__CONFIG: "cloud",
            POLAR_ACCESS_TOKEN: "test-token",
        });
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "Paid mTLS Team", admissionMode: "invite_only", paidSeats: 1 } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const token = mintTeamInvitationToken();
        const invitation = await db.teamInvitation.create({ data: {
            teamId: team.id, tokenHash: Buffer.from(digestTeamInvitationToken(token)), role: "member",
            historyAccess: "from_membership", createdByAccountId: owner.id, expiresAt: new Date(Date.now() + 60_000),
        } });
        const app = createTestApp();
        registerMtlsAuthRoutes(app);
        try {
            const response = await app.inject({
                method: "POST", url: "/v1/auth/mtls",
                headers: { "x-happier-client-cert-email": "wait@example.com", "x-happier-client-cert-sha256": "sha256:mtls-seat" },
                payload: { provisionPlain: true, teamId: team.id, admission: { kind: "team_invitation", token } },
            });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ token: expect.any(String), teamId: null });
            const identity = await db.accountIdentity.findFirstOrThrow({ where: { provider: "mtls", providerUserId: "wait@example.com" } });
            expect(await db.teamMembership.count({ where: { teamId: team.id, accountId: identity.accountId } })).toBe(0);
            expect(await db.teamSeatRequest.findFirst({ where: { teamId: team.id, accountId: identity.accountId } }))
                .toMatchObject({ status: "pending_approval", invitationId: invitation.id });
        } finally {
            await app.close();
        }
    });

    it("rejects direct mTLS login when persisted Home policy disables mTLS", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "0",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
            HAPPIER_FEATURE_AUTH_MTLS__RETURN_TO_ALLOW_PREFIXES: "https://app.example.test",
        });
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
        await db.accountIdentity.create({ data: {
            accountId: account.id,
            provider: "mtls",
            providerUserId: "policy-disabled@example.com",
            profile: {},
        } });
        await db.homeGovernancePolicy.create({ data: {
            id: "home",
            authenticationPolicy: { v: 1, enabledMethodIds: ["key_challenge"] },
        } });
        const app = createTestApp();
        registerMtlsAuthRoutes(app);
        await app.ready();

        const response = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers: { "x-happier-client-cert-email": "policy-disabled@example.com" },
        });
        expect(response.statusCode, response.body).toBe(403);
        expect(response.json()).toEqual({ error: "not-eligible" });

        // A page opened before certificates were turned off still has its button: the browser goes back to the app.
        const browse = (path: "start" | "complete", returnTo: string, purpose = "") => app.inject({
            method: "GET", url: `/v1/auth/mtls/${path}?proofHash=${"a".repeat(64)}${purpose}&returnTo=${encodeURIComponent(returnTo)}`,
        });
        const expectTurnedOff = async () => {
            for (const path of ["start", "complete"] as const) {
                for (const purpose of ["", "&purpose=mtls_account_enrollment"]) {
                    const returned = await browse(path, "https://app.example.test/mtls?from=setup", purpose);
                    expect(returned.statusCode, returned.body).toBe(302);
                    expect(returned.headers.location).toBe("https://app.example.test/mtls?from=setup&error=method-off");
                }
                for (const elsewhere of ["https://elsewhere.test/mtls", "https://app.example.test.elsewhere.test/mtls", "not an address"]) {
                    const refused = await browse(path, elsewhere);
                    expect(refused.statusCode).toBe(404);
                    expect(refused.headers.location).toBeUndefined();
                }
            }
        };
        await expectTurnedOff();
        process.env.HAPPIER_FEATURE_AUTH_MTLS__ENABLED = "0";
        await expectTurnedOff();
    });

    it("authenticates an existing forwarded-mTLS Account without silently accepting its Team invitation", async () => {
        harness.resetEnv({
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: "example.com",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
        });
        await db.homeGovernancePolicy.create({ data: {
            id: "home",
            authenticationPolicy: {
                v: 1,
                enabledMethodIds: ["mtls"],
                admission: "invitation_only",
            },
        } });
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
        await db.accountIdentity.create({ data: {
            accountId: account.id,
            provider: "mtls",
            providerUserId: "forwarded-existing@example.com",
            profile: {},
        } });
        const team = await db.team.create({ data: {
            name: "Forwarded existing Team",
            admissionMode: "invite_only",
            authenticationPolicy: {
                v: 1,
                mode: "restricted",
                accepted: [{ kind: "home_method", methodId: "mtls" }],
            },
        } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const invitationToken = mintTeamInvitationToken();
        const invitation = await db.teamInvitation.create({ data: {
            teamId: team.id,
            tokenHash: Buffer.from(digestTeamInvitationToken(invitationToken)),
            role: "member",
            historyAccess: "from_membership",
            createdByAccountId: owner.id,
            expiresAt: new Date(Date.now() + 60_000),
        } });
        const app = createTestApp();
        registerMtlsAuthRoutes(app);
        await app.ready();

        const response = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers: { "x-happier-client-cert-email": "forwarded-existing@example.com" },
            payload: { admission: { kind: "team_invitation", token: invitationToken } },
        });

        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({
            success: true,
            token: expect.any(String),
        });
        const responseToken = (response.json() as { token: string }).token;
        expect((await auth.verifyToken(responseToken))?.authenticationEvidence).toEqual([
            { kind: "home_method", methodId: "mtls" },
        ]);
        expect(response.json()).not.toHaveProperty("teamInvitationContinuation");
        expect(await db.teamMembership.findUnique({
            where: { teamId_accountId: { teamId: team.id, accountId: account.id } },
        })).toBeNull();
        await expect(db.teamInvitation.findUniqueOrThrow({
            where: { id: invitation.id },
            select: { acceptedAt: true, acceptedByAccountId: true },
        })).resolves.toEqual({ acceptedAt: null, acceptedByAccountId: null });
    });

    it("rolls back a fresh Account when the identity write fails", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
        });
        // Inject a storage failure at the real database boundary, keeping the
        // authentication, admission and identity lifecycle implementations real.
        await db.$executeRawUnsafe(`CREATE TRIGGER fail_mtls_identity_insert
            BEFORE INSERT ON AccountIdentity WHEN NEW.provider = 'mtls'
            BEGIN SELECT RAISE(ABORT, 'identity storage unavailable'); END`);
        try {
            const app = createTestApp();
            enableAuthentication(app);
            registerMtlsAuthRoutes(app);
            await app.ready();
            const response = await app.inject({
                method: "POST",
                url: "/v1/auth/mtls",
                headers: { "x-happier-client-cert-email": "alice@example.com" },
                payload: { provisionPlain: true },
            });
            expect(response.statusCode).toBe(500);
            expect(await db.account.count()).toBe(0);
            expect(await db.accountIdentity.count()).toBe(0);
        } finally {
            await db.$executeRawUnsafe("DROP TRIGGER fail_mtls_identity_insert");
        }
    });

    it.each([
        ["account_encryption_first_key", `aemrb1_${"A".repeat(43)}`],
        ["account_password_enrollment", "A".repeat(43)],
    ] as const)("uses the existing mTLS claim lifecycle for request-bound %s", async (purpose, requestDigest) => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0",
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            AUTH_SIGNUP_PROVIDERS: "",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "0",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: "example.com",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_ISSUERS: "cn=example root ca",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_ISSUER_HEADER: "x-happier-client-cert-issuer",
        });
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "mtls",
                providerUserId: "alice@example.com",
                profile: {},
            },
        });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
        const proof = "fresh-mtls-browser-proof";
        const proofHash = createHash("sha256")
            .update(proof, "utf8")
            .digest("hex");
        const app = createTestApp();
        enableAuthentication(app);
        registerMtlsAuthRoutes(app);
        await app.ready();

        const missingBearer = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers: {
                "x-happier-client-cert-email": "alice@example.com",
                "x-happier-client-cert-issuer": "CN=Example Root CA",
            },
            payload: {
                purpose,
                proofHash,
                requestDigest,
            },
        });
        expect(missingBearer.statusCode).toBe(401);

        const malformedStepUp = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers: {
                authorization: `Bearer ${token}`,
                "x-happier-client-cert-email": "alice@example.com",
                "x-happier-client-cert-issuer": "CN=Example Root CA",
            },
            payload: {
                purpose,
                proofHash,
            },
        });
        expect(malformedStepUp.statusCode, malformedStepUp.body).toBe(400);
        expect(malformedStepUp.json()).toEqual({
            error: "invalid-step-up-request",
        });

        const response = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers: {
                authorization: `Bearer ${token}`,
                "x-happier-client-cert-email": "alice@example.com",
                "x-happier-client-cert-issuer": "CN=Example Root CA",
            },
            payload: {
                purpose,
                proofHash,
                requestDigest,
            },
        });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toEqual({
            success: true,
            pending: expect.any(String),
        });
        const pending = response.json().pending as string;
        const row = await db.repeatKey.findUnique({
            where: { key: `mtls_claim_${pending}` },
        });
        expect(JSON.parse(row!.value)).toEqual({
            userId: account.id,
            purpose,
            providerUserId: "alice@example.com",
            proofHash,
            securityBinding: expect.stringMatching(/^[0-9a-f]{64}$/),
            requestDigest,
        });
        const proofOwner = await import("@/app/auth/accountEncryptionFirstKeyExternalAuthProof");
        const consume = purpose === "account_password_enrollment"
            ? proofOwner.consumeAccountPasswordEnrollmentExternalAuthProofInTx
            : consumeAccountEncryptionFirstKeyExternalAuthProofInTx;
        await expect(inTx(async (tx) =>
            await consume(
                tx,
                {
                    accountId: account.id,
                    requestDigest,
                    externalAuthProof: {
                        provider: "mtls",
                        pending,
                        proof,
                    },
                },
            ))).resolves.toEqual({
            ok: true,
            provider: "mtls",
            providerUserId: "alice@example.com",
        });
        await expect(inTx(async (tx) =>
            await consume(
                tx,
                {
                    accountId: account.id,
                    requestDigest,
                    externalAuthProof: {
                        provider: "mtls",
                        pending,
                        proof,
                    },
                },
            ))).resolves.toEqual({
            ok: false,
            reason: "invalid_or_consumed",
        });

        await app.close();
    });

    it("binds confirmation to the signed-in Account and replaces only its certificate lifetime", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_upn",
        });
        const [account, other] = await db.account.createManyAndReturn({ data: [
            { publicKey: null, encryptionMode: "plain" },
            { publicKey: null, encryptionMode: "plain" },
        ] });
        const token = (id: string) => auth.createToken(id, undefined, {
            signIn: { none: "readiness" }, kind: "account", authority: "present_user",
        });
        const headers = { authorization: `Bearer ${await token(account!.id)}` };
        const otherHeaders = { authorization: `Bearer ${await token(other!.id)}` };
        const app = createTestApp();
        enableAuthentication(app);
        registerMtlsAuthRoutes(app);
        const proof = "account-link-initiator-proof";
        const prepare = (upn: string, intent: "connect" | "replace" = "connect") => app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers: { ...headers, "x-happier-client-cert-upn": upn, "x-happier-client-cert-email": "shared@example.com" },
            payload: { purpose: `account_identity_${intent}`, proofHash: createHash("sha256").update(proof).digest("hex") },
        });
        const confirm = (code: string, intent: "connect" | "replace" = "connect", confirmationHeaders = headers, verifier = proof) => app.inject({
            method: "POST", url: "/v1/auth/mtls/claim", headers: confirmationHeaders,
            payload: { code, purpose: `account_identity_${intent}`, proof: verifier },
        });
        const first = await prepare("first@example.com");
        expect(first.statusCode, first.body).toBe(200);
        expect(first.json()).toMatchObject({ intent: "connect", identity: { displayName: "first@example.com" } });
        expect(await db.accountIdentity.count()).toBe(0);
        const pending = first.json().pending;
        expect((await confirm(pending, "connect", otherHeaders)).statusCode).toBe(403);
        expect((await confirm(pending, "connect", headers, "wrong-verifier")).statusCode).toBe(403);
        const proofless = await app.inject({
            method: "POST", url: "/v1/auth/mtls/claim", headers,
            payload: { code: pending, purpose: "account_identity_connect" },
        });
        expect(proofless.statusCode, proofless.body).toBe(400);
        expect(proofless.json()).toEqual({ error: "invalid-code" });
        expect((await confirm(pending)).json()).toEqual({ success: true, connected: true });
        const linked = await db.accountIdentity.findFirstOrThrow({ where: { accountId: account!.id } });
        expect((await prepare("second@example.com")).statusCode).toBe(409);
        const stale = await prepare("stale@example.com", "replace");
        const replacement = await prepare("second@example.com", "replace");
        expect(replacement.json()).toMatchObject({ intent: "replace", identity: { displayName: "second@example.com" } });
        expect((await confirm(replacement.json().pending)).statusCode).toBe(403);
        expect((await confirm(replacement.json().pending, "replace")).statusCode).toBe(200);
        expect((await confirm(stale.json().pending, "replace")).statusCode).toBe(409);
        expect((await confirm(replacement.json().pending, "replace")).statusCode).toBe(403);
        const replaced = await db.accountIdentity.findFirstOrThrow({ where: { accountId: account!.id } });
        expect(replaced).toMatchObject({ providerUserId: "second@example.com", showOnProfile: false });
        expect(replaced.id).not.toBe(linked.id);
        expect(await db.accountIdentity.count()).toBe(1);
        expect(await db.account.count()).toBe(2);
    });

    it.each(["terminal", "account_automation"] as const)("refuses Team certificate Connect from %s at start and confirmation", async (credential) => {
        const gateway = "https://gateway.example.test";
        const returnTo = "https://app.example.test/mtls";
        harness.resetEnv({
            HAPPIER_CANONICAL_SERVER_URL: "https://api.example.test",
            HAPPIER_PUBLIC_SERVER_URL: gateway,
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "required_e2ee",
            HAPPIER_FEATURE_TEAMS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_upn",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: "example.com",
            HAPPIER_FEATURE_AUTH_MTLS__RETURN_TO_ALLOW_PREFIXES: returnTo,
        });
        const account = await db.account.create({ data: { encryptionMode: "e2ee", publicKey: crypto.randomUUID() } });
        const team = await db.team.create({ data: { name: "Certificate Team", authenticationPolicy: {
            v: 1, mode: "restricted", accepted: [{ kind: "home_method", methodId: "mtls" }],
        } } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: "member" } });
        const appToken = await auth.createToken(account.id, undefined, { signIn: "new", kind: "account", authority: "present_user" });
        const appHeaders = { authorization: `Bearer ${appToken}` };
        const refusedHeaders = credential === "terminal"
            ? { authorization: `Bearer ${await auth.createToken(account.id, undefined, {
                signIn: "new", kind: "terminal", authority: "account_automation",
            })}` }
            : { ...appHeaders, [AUTHORITY_CEILING_HEADER_V1]: "account_automation" };
        const app = createTestApp();
        enableAuthentication(app);
        registerMtlsAuthRoutes(app);
        const purpose = "account_identity_connect";
        const proof = "team-certificate-connection-proof";
        const proofHash = createHash("sha256").update(proof).digest("hex");
        const intent = { purpose, proofHash, teamId: team.id };
        const upn = `${credential}@example.com`;
        const prepare = (headers: typeof appHeaders) => app.inject({
            method: "POST", url: "/v1/auth/mtls",
            headers: { ...headers, "x-happier-client-cert-upn": upn, "x-happier-client-cert-email": upn }, payload: intent,
        });
        const prepared = await prepare(appHeaders);
        expect(prepared.statusCode).toBe(200);
        const payload = { purpose, code: prepared.json().pending, proof };
        const claim = (headers: typeof appHeaders) => app.inject({ method: "POST", url: "/v1/auth/mtls/claim", headers, payload });
        const browser = await app.inject({
            method: "POST", url: "/v1/auth/mtls/start", headers: refusedHeaders, payload: { ...intent, returnTo },
        });
        const outcomes = {
            device: await prepare(refusedHeaders),
            browser,
            confirmation: await claim(refusedHeaders),
        };
        for (const [step, response] of Object.entries(outcomes)) {
            const body = response.json();
            expect.soft({ step, status: response.statusCode, error: body.error, hasToken: typeof body.token === "string" })
                .toEqual({ step, status: 403, error: "not-eligible", hasToken: false });
        }
        await expect(db.accountIdentity.count({ where: { accountId: account.id, provider: "mtls" } })).resolves.toBe(0);

        const confirmed = await claim(appHeaders);
        const { success, token, teamId } = confirmed.json();
        expect({ status: confirmed.statusCode, success, teamId, hasToken: typeof token === "string" })
            .toEqual({ status: 200, success: true, teamId: team.id, hasToken: true });
    });

    it.each(["device", "browser"] as const)("qualifies a recovered Team member with a %s certificate without changing Account keys", async (carrier) => {
        const gateway = "https://gateway.example.test";
        const returnTo = "https://app.example.test/mtls";
        harness.resetEnv({
            HAPPIER_CANONICAL_SERVER_URL: "https://api.example.test",
            HAPPIER_PUBLIC_SERVER_URL: gateway,
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "required_e2ee",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "0",
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
            HAPPIER_FEATURE_TEAMS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_upn",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: "example.com",
            HAPPIER_FEATURE_AUTH_MTLS__RETURN_TO_ALLOW_PREFIXES: returnTo,
        });
        const signing = tweetnacl.sign.keyPair();
        const contentPublicKey = new Uint8Array(tweetnacl.box.keyPair().publicKey);
        const accountKeys = {
            publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)),
            contentPublicKey,
            contentPublicKeySig: new Uint8Array(signAccountContentKeyBindingV1({
                accountSigningSecretKey: signing.secretKey, contentPublicKey,
            })),
            encryptionMode: "e2ee" as const,
        };
        const account = await db.account.create({ data: accountKeys });
        const stranger = await db.account.create({ data: { publicKey: privacyKit.encodeHex(new Uint8Array(tweetnacl.sign.keyPair().publicKey)), encryptionMode: "e2ee" } });
        const certificatePolicy = {
            v: 1, mode: "restricted", accepted: [{ kind: "home_method", methodId: "mtls" }],
        };
        const team = await db.team.create({ data: { name: "Certificate Team", authenticationPolicy: certificatePolicy } });
        const unrelatedTeam = await db.team.create({ data: { name: "Unrelated Team", authenticationPolicy: certificatePolicy } });
        const member = await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: "member" } });
        const app = createTestApp();
        enableAuthentication(app);
        registerMtlsAuthRoutes(app);
        registerKeyChallengeAuthRoute(app);
        registerTeamRoutes(app);

        const issued = await app.inject({ method: "POST", url: "/v1/auth/challenge", payload: { expectedAccountId: account.id } });
        expect(issued.statusCode).toBe(200);
        const challenge = KeyChallengeV2IssueResponseSchema.parse(issued.json());
        const signature = tweetnacl.sign.detached(createKeyChallengeProofSigningInputV3({
            proofSuite: "ed25519", purpose: "account", credentialKind: "account", locator: signing.publicKey,
            challenge: { ...challenge, expectedAccountId: account.id },
        }), signing.secretKey);
        const restored = await app.inject({
            method: "POST", url: "/v1/auth",
            payload: {
                publicKey: privacyKit.encodeBase64(signing.publicKey),
                signature: privacyKit.encodeBase64(signature),
                proofSuite: "ed25519",
                challengeId: challenge.challengeId,
                expectedAccountId: account.id,
                contentPublicKey: privacyKit.encodeBase64(contentPublicKey),
                contentPublicKeySig: privacyKit.encodeBase64(accountKeys.contentPublicKeySig),
            },
        });
        expect(restored.statusCode).toBe(200);
        const restoredToken: string = restored.json().token;
        const headers = { authorization: `Bearer ${restoredToken}` };
        const strangerToken = await auth.createToken(stranger.id, undefined, { signIn: "new", kind: "account", authority: "present_user" });
        const strangerHeaders = { authorization: `Bearer ${strangerToken}` };
        const readTeam = (token: string) => app.inject({
            method: "POST",
            url: homeDomainActionPathForMethod("teams.get", "POST"),
            headers: { authorization: `Bearer ${token}` },
            payload: { v: 1, teamId: team.id },
        });

        const purpose = "account_identity_connect";
        const proof = "team-certificate-connection-proof";
        const proofHash = createHash("sha256").update(proof).digest("hex");
        const certificate = (upn: string) => ({ "x-happier-client-cert-upn": upn, "x-happier-client-cert-email": upn });
        const post = (body: { purpose: string; proofHash: string; teamId?: string }, upn: string, requestHeaders = headers) => app.inject({
            method: "POST", url: "/v1/auth/mtls", headers: { ...requestHeaders, ...certificate(upn) }, payload: body,
        });
        const claim = (code: string, requestHeaders = headers) => app.inject({
            method: "POST", url: "/v1/auth/mtls/claim", headers: requestHeaders, payload: { purpose, code, proof },
        });
        const prepare = async (teamId: string, upn = "member@example.com") => {
            if (carrier === "device") return await post({ purpose, proofHash, teamId }, upn);
            const start = await app.inject({
                method: "POST", url: "/v1/auth/mtls/start", headers, payload: { purpose, proofHash, returnTo, teamId },
            });
            if (start.statusCode !== 200) return start;
            const started = await app.inject({ url: start.json().startUrl });
            expect(started.statusCode).toBe(302);
            const complete = await app.inject({ url: String(started.headers.location), headers: certificate(upn), remoteAddress: "127.0.0.1" });
            expect(complete.statusCode).toBe(302);
            const code = new URL(String(complete.headers.location)).searchParams.get("code");
            expect(code).toEqual(expect.any(String));
            return app.inject({ method: "POST", url: "/v1/auth/mtls", headers, payload: { purpose, code, proof } });
        };
        const expectRefusal = (response: Awaited<ReturnType<typeof claim>>, code: string, status = 403) => {
            expect(response.statusCode).toBe(status);
            expect(response.json()).toEqual({ error: code });
        };

        // Ordinary Account Security establishes the existing-link control without minting Team proof.
        if (carrier === "browser") {
            const ordinary = await post({ purpose, proofHash }, "member@example.com");
            expect(ordinary.statusCode).toBe(200);
            expect((await claim(ordinary.json().pending)).json()).toEqual({ success: true, connected: true });
        } else {
            const otherCertificate = "other-account@example.com";
            const ordinary = await post({ purpose, proofHash }, otherCertificate, strangerHeaders);
            expect(ordinary.statusCode).toBe(200);
            expect((await claim(ordinary.json().pending, strangerHeaders)).json()).toEqual({ success: true, connected: true });
            const alreadyOwned = await prepare(team.id, otherCertificate);
            expect(alreadyOwned.statusCode).toBe(200);
            expectRefusal(await claim(alreadyOwned.json().pending), "identity-unavailable", 409);
        }
        const originalLink = await db.accountIdentity.findUnique({ where: { accountId_provider: { accountId: account.id, provider: "mtls" } } });
        const prepared = await prepare(team.id);
        expect(prepared.statusCode).toBe(200);
        expect(prepared.json()).toMatchObject({ success: true, intent: "connect", identity: { displayName: "member@example.com" } });
        const pending: string = prepared.json().pending;
        const before = await readTeam(restoredToken);
        expect(before.statusCode).toBe(403);
        expect(before.json()).toMatchObject({ error: "team_authentication_required" });
        expectRefusal(await claim(pending, strangerHeaders), "invalid-code");
        await db.team.update({ where: { id: team.id }, data: { authenticationPolicy: {
            v: 1, mode: "restricted", accepted: [{ kind: "home_method", methodId: "key_challenge" }],
        } } });
        expect((await readTeam(restoredToken)).statusCode).toBe(200);
        expectRefusal(await claim(pending), "not-eligible");
        await db.team.update({ where: { id: team.id }, data: { authenticationPolicy: certificatePolicy } });
        await db.teamMembership.update({ where: { id: member.id }, data: { status: "suspended" } });
        expectRefusal(await claim(pending), "not-eligible");
        await db.teamMembership.update({ where: { id: member.id }, data: { status: "active" } });
        expect(await db.accountIdentity.findUnique({ where: { accountId_provider: { accountId: account.id, provider: "mtls" } } }))
            .toEqual(originalLink);
        const beforeClaim = await readTeam(restoredToken);
        expect(beforeClaim.statusCode).toBe(403);

        const qualified = await claim(pending);
        expect(qualified.statusCode).toBe(200);
        const { success, teamId, token } = qualified.json();
        expect({ success, teamId, hasToken: typeof token === "string" }).toEqual({ success: true, teamId: team.id, hasToken: true });
        const replacementToken: string = qualified.json().token;
        const initiating = await auth.verifyToken(restoredToken);
        expect(await auth.verifyToken(replacementToken)).toMatchObject({
            userId: account.id,
            signIn: { id: initiating?.signIn?.id },
            authenticationEvidence: expect.arrayContaining([
                { kind: "home_method", methodId: "key_challenge" },
                { kind: "home_method", methodId: "mtls" },
            ]),
        });
        expect((await readTeam(replacementToken)).statusCode).toBe(200);
        expectRefusal(await claim(pending), "invalid-code");
        await expect(db.account.findUnique({ where: { id: account.id } })).resolves.toMatchObject(accountKeys);
        await expect(db.accountSignIn.count({ where: { accountId: account.id } })).resolves.toBe(1);
        await expect(db.teamMembership.count({ where: { accountId: account.id } })).resolves.toBe(1);
        const currentLink = await db.accountIdentity.findFirstOrThrow({ where: { accountId: account.id, provider: "mtls" } });
        if (originalLink) expect(currentLink.id).toBe(originalLink.id);

        if (carrier === "device") {
            const unrelated = await prepare(unrelatedTeam.id);
            expectRefusal(await claim(unrelated.json().pending), "not-eligible");
            const wrongCertificate = await prepare(team.id, "different@example.com");
            expectRefusal(await claim(wrongCertificate.json().pending), "identity-unavailable", 409);
            expectRefusal(await prepare(team.id, "member@unlisted.example"), "not-eligible");
            const withdrawn = await prepare(team.id);
            await db.accountIdentity.update({ where: { id: currentLink.id }, data: { eligibilityStatus: "ineligible" } });
            expectRefusal(await claim(withdrawn.json().pending), "not-eligible");
        }
    });

    it("returns an Account-bound browser certificate preview without linking before confirmation", async () => {
        const gateway = "https://gateway.example.test/home";
        const returnTo = "https://app.example.test/mtls";
        harness.resetEnv({
            HAPPIER_CANONICAL_SERVER_URL: "https://api.example.test",
            HAPPIER_PUBLIC_SERVER_URL: gateway,
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_upn",
            HAPPIER_FEATURE_AUTH_MTLS__RETURN_TO_ALLOW_PREFIXES: returnTo,
        });
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
        const other = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
        const authorization = (accountId: string) => auth.createToken(accountId, undefined, {
            signIn: { none: "readiness" }, kind: "account", authority: "present_user",
        }).then(token => ({ authorization: `Bearer ${token}` }));
        const [headers, otherHeaders] = await Promise.all([authorization(account.id), authorization(other.id)]);
        const app = createTestApp();
        enableAuthentication(app);
        registerMtlsAuthRoutes(app);
        const proof = "browser-certificate-connection-proof";
        const proofHash = createHash("sha256").update(proof).digest("hex");
        const start = (purpose: string, startHeaders: Record<string, string> = headers) => app.inject({
            method: "POST", url: "/v1/auth/mtls/start", headers: startHeaders, payload: { purpose, returnTo, proofHash },
        });
        const get = (url: URL, upn?: string) => app.inject({
            url: `${url.pathname.slice("/home".length)}${url.search}`,
            ...(upn ? { headers: { "x-happier-client-cert-upn": upn }, remoteAddress: "127.0.0.1" } : {}),
        });
        const post = (url: string, purpose: string, code: string, claimHeaders = headers, verifier = proof) => app.inject({
            method: "POST", url: `/v1/auth/mtls${url}`, headers: claimHeaders, payload: { purpose, code, proof: verifier },
        });
        expect((await start("account_identity_connect", {})).statusCode).toBe(401);
        expect((await start("account_identity_replace")).statusCode).toBe(409);
        const browser = async (purpose: string, upn: string) => {
            const prepared = await start(purpose);
            expect(prepared.statusCode, prepared.body).toBe(200);
            const preparedPath = prepared.json().startUrl;
            expect(preparedPath).toMatch(/^\/v1\/auth\/mtls\/start\?/);
            const startUrl = new URL(`.${preparedPath}`, `${gateway}/`);
            expect(startUrl.searchParams.has("proofHash")).toBe(false);
            const wrongPurpose = new URL(startUrl);
            wrongPurpose.searchParams.set("purpose", "mtls_account_enrollment");
            const wrongPurposeReturn = await get(wrongPurpose);
            expect(wrongPurposeReturn.statusCode, wrongPurposeReturn.body).toBe(302);
            expect(wrongPurposeReturn.headers.location).toBe(`${returnTo}?error=invalid-code`);
            const started = await get(startUrl);
            expect(started.statusCode, started.body).toBe(302);
            const completeUrl = new URL(String(started.headers.location), gateway);
            const withoutCertificate = await get(completeUrl);
            expect(withoutCertificate.statusCode).toBe(302);
            expect(new URL(String(withoutCertificate.headers.location)).searchParams.get("error")).toBe("mtls-required");
            const completed = await get(completeUrl, upn);
            expect(completed.statusCode, completed.body).toBe(302);
            const returned = new URL(String(completed.headers.location));
            expect(`${returned.origin}${returned.pathname}`).toBe(returnTo);
            const repeated = new URL(String((await get(completeUrl, upn)).headers.location));
            expect(Object.fromEntries(repeated.searchParams)).toEqual({ error: "invalid-code" });
            return returned.searchParams.get("code")!;
        };

        const connect = "account_identity_connect";
        const code = await browser(connect, "first@example.com");
        // The person's own sign-in is fine, only the certificate check is refused: a 401 would end their session.
        const expectRefusedCheck = async (response: Awaited<ReturnType<typeof post>>) => {
            expect(response.statusCode, response.body).toBe(403);
            expect(response.json()).toEqual({ error: "invalid-code" });
        };
        await expectRefusedCheck(await post("", connect, code, otherHeaders));
        await expectRefusedCheck(await post("", connect, code, headers, "different-proof"));
        await expectRefusedCheck(await post("", "account_identity_replace", code));
        expect((await post("", connect, code)).json()).toMatchObject({ intent: "connect", identity: { displayName: "first@example.com" } });
        expect(await db.accountIdentity.count()).toBe(0);
        await expectRefusedCheck(await post("/claim", connect, code, otherHeaders));
        expect((await post("/claim", connect, code)).json()).toEqual({ success: true, connected: true });
        await expectRefusedCheck(await post("", connect, code));

        const replace = "account_identity_replace";
        const stale = await browser(replace, "stale@example.com");
        const replacement = await browser(replace, "second@example.com");
        expect((await post("", replace, replacement)).json()).toMatchObject({ intent: "replace", identity: { displayName: "second@example.com" } });
        expect((await db.accountIdentity.findFirstOrThrow()).providerUserId).toBe("first@example.com");
        expect((await post("/claim", replace, replacement)).statusCode).toBe(200);
        expect((await post("/claim", replace, stale)).statusCode).toBe(409);
        expect(await db.accountIdentity.findMany({ select: { accountId: true, providerUserId: true } })).toEqual([
            { accountId: account.id, providerUserId: "second@example.com" },
        ]);
    });


    async function addOtherCertificateLinks(people: number): Promise<void> {
        for (let index = 1; index < people; index++) {
            await db.account.create({ data: {
                encryptionMode: "plain",
                AccountIdentity: { create: { provider: "mtls", providerUserId: `other-${index}@example.com` } },
            } });
        }
    }

    async function measureCertificateRequest(request: InjectOptions, app: ReturnType<typeof createTestApp>) {
        const statements: string[] = [];
        captureSqliteStatement = statement => statements.push(statement);
        try {
            return { response: await app.inject(request), statements };
        } finally { captureSqliteStatement = undefined; }
    }

    it.each([2, 20])("returns restore-required for a linked encrypted Account among %i certificate links", async (people) => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0",
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            AUTH_SIGNUP_PROVIDERS: "",

            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",

            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "0",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: "example.com",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_ISSUERS: "cn=example root ca",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FINGERPRINT_HEADER: "x-happier-client-cert-sha256",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_ISSUER_HEADER: "x-happier-client-cert-issuer",
        });

        const account = await db.account.create({
            data: {
                publicKey: crypto.randomUUID(),
                encryptionMode: "e2ee",
            },
            select: { id: true },
        });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "mtls",
                providerUserId: "alice@example.com",
                providerLogin: "alice@example.com",
                profile: { issuer: "CN=Example Root CA" } as any,
                showOnProfile: false,
            },
        });

        const app = createTestApp();
        registerMtlsAuthRoutes(app);
        await app.ready();

        await addOtherCertificateLinks(people);
        const { response: res, statements } = await measureCertificateRequest({
            method: "POST",
            url: "/v1/auth/mtls",
            headers: {
                "x-happier-client-cert-email": "alice@example.com",
                "x-happier-client-cert-sha256": "sha256:abc123",
                "x-happier-client-cert-issuer": "CN=Example Root CA",
            },
        }, app);
        const identityReads = statements.filter(statement => /^SELECT\b/iu.test(statement.trim()) && /\bAccountIdentity\b/u.test(statement)).length;
        process.stderr.write(`Certificate restore decision cost ${JSON.stringify({ people, statements: statements.length, identityReads })}\n`);
        expect(identityReads).toBe(1);

        expect(res.statusCode).toBe(409);
        expect(res.json()).toEqual({ error: "restore-required" });

        await db.account.update({ where: { id: account.id }, data: { status: "suspended" } });
        const inactive = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers: {
                "x-happier-client-cert-email": "alice@example.com",
                "x-happier-client-cert-sha256": "sha256:abc123",
                "x-happier-client-cert-issuer": "CN=Example Root CA",
            },
        });
        expect(inactive.statusCode).toBe(403);
        expect(inactive.json()).toEqual({ error: "account-disabled" });

        await app.close();
    });

    it("returns not-eligible when public provisioning denylist blocks mTLS auto-provision", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0",
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            AUTH_SIGNUP_PROVIDERS: "",

            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",

            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: "example.com",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_ISSUERS: "cn=example root ca",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FINGERPRINT_HEADER: "x-happier-client-cert-sha256",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_ISSUER_HEADER: "x-happier-client-cert-issuer",
            HAPPIER_AUTH_PUBLIC_PROVISION_DENY_METHODS: "mtls",
            HAPPIER_AUTH_PUBLIC_PROVISION_DENY_MODES: "keyless",
        });

        const app = createTestApp();
        registerMtlsAuthRoutes(app);
        await app.ready();

        const res = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers: {
                "x-happier-client-cert-email": "alice@example.com",
                "x-happier-client-cert-sha256": "sha256:abc123",
                "x-happier-client-cert-issuer": "CN=Example Root CA",
                "x-forwarded-for": "203.0.113.10",
            },
        });

        expect(res.statusCode).toBe(403);
        expect(res.json()).toEqual({ error: "not-eligible" });

        await app.close();
    });

    it("rejects a forwarded identity when an issuer allowlist is configured and the issuer does not match", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0",
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            AUTH_SIGNUP_PROVIDERS: "",

            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",

            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: "example.com",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_ISSUERS: "cn=trusted ca",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_ISSUER_HEADER: "x-happier-client-cert-issuer",
        });

        const app = createTestApp();
        registerMtlsAuthRoutes(app);
        await app.ready();

        const res = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers: {
                "x-happier-client-cert-email": "alice@example.com",
                "x-happier-client-cert-issuer": "CN=Untrusted CA",
            },
        });

        expect(res.statusCode).toBe(403);
        expect(res.json()).toEqual({ error: "not-eligible" });

        await app.close();
    });

    it("accepts an issuer allowlist match when the forwarded issuer is a full DN (CN extracted)", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0",
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            AUTH_SIGNUP_PROVIDERS: "",

            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",

            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: "example.com",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_ISSUERS: "Example Root CA",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_ISSUER_HEADER: "x-happier-client-cert-issuer",
        });

        const app = createTestApp();
        registerMtlsAuthRoutes(app);
        await app.ready();

        const res = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            payload: { provisionPlain: true },
            headers: {
                "x-happier-client-cert-email": "alice@example.com",
                "x-happier-client-cert-issuer": "C=US, O=Example Corp, CN=Example Root CA",
            },
        });

        expect(res.statusCode, res.body).toBe(200);

        await app.close();
    });

    it("rejects issuer allowlist entries that are full DNs when the forwarded issuer has the same CN but a different DN", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0",
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            AUTH_SIGNUP_PROVIDERS: "",

            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",

            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: "example.com",
            // Full DN allowlist entry (intended to be exact-match, not just CN-match).
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_ISSUERS: "C=US, O=Example Corp, CN=Example Root CA",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_ISSUER_HEADER: "x-happier-client-cert-issuer",
        });

        const app = createTestApp();
        registerMtlsAuthRoutes(app);
        await app.ready();

        const res = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers: {
                "x-happier-client-cert-email": "alice@example.com",
                // Same CN but different organization.
                "x-happier-client-cert-issuer": "C=US, O=Other Corp, CN=Example Root CA",
            },
        });

        expect(res.statusCode).toBe(403);
        expect(res.json()).toEqual({ error: "not-eligible" });

        await app.close();
    });

    it("enforces allowed email domains when identitySource=san_upn", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0",
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            AUTH_SIGNUP_PROVIDERS: "",

            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",

            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_upn",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: "example.com",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_ISSUERS: "cn=example root ca",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_UPN_HEADER: "x-happier-client-cert-upn",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_ISSUER_HEADER: "x-happier-client-cert-issuer",
        });

        const app = createTestApp();
        registerMtlsAuthRoutes(app);
        await app.ready();

        const res = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers: {
                "x-happier-client-cert-upn": "alice@evil.example",
                "x-happier-client-cert-issuer": "CN=Example Root CA",
            },
        });

        expect(res.statusCode).toBe(403);
        expect(res.json()).toEqual({ error: "not-eligible" });

        await app.close();
    });

    it.each(([2, 20] as const).flatMap(people => (["native start", "terminal start", "browser claim"] as const)
        .map(entry => ({ people, entry }))))("reuses Plain enrollment admission at $entry among $people certificate links", async ({ people, entry }) => {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://gateway.example.test",
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            AUTH_SIGNUP_PROVIDERS: "mtls",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__RETURN_TO_ALLOW_PREFIXES: "happier://",
        });
        const app = createTestApp();
        registerMtlsAuthRoutes(app);
        await app.ready();

        const certificate = {
            headers: { "x-happier-client-cert-email": `${entry.replace(" ", "-")}@example.com` },
            remoteAddress: "127.0.0.1",
        } as const;
        const initial = await app.inject({ method: "POST", url: "/v1/auth/mtls", payload: { provisionPlain: true }, ...certificate });
        expect(initial.statusCode, initial.body).toBe(200);
        const created = await auth.verifyToken(initial.json().token);
        if (!created) throw new Error("expected a verified starting credential");
        const account = await db.account.findUniqueOrThrow({ where: { id: created.userId }, select: { id: true, encryptionMode: true } });
        expect(account.encryptionMode).toBe("plain");
        await addOtherCertificateLinks(people);

        const purpose = "mtls_account_enrollment";
        const proof = "native-certificate-enrollment-initiating-app-proof";
        const proofHash = createHash("sha256").update(proof).digest("hex");
        let request: InjectOptions = {
            method: "POST", url: "/v1/auth/mtls", ...certificate,
            payload: { purpose, proofHash, ...(entry === "terminal start" ? { credentialKind: "terminal" } : {}) },
        };
        let code: string | null = null;
        const costs: Record<string, number> = {};
        if (entry === "browser claim") {
            const query = new URLSearchParams({ purpose, proofHash, returnTo: "happier://auth/return" });
            const start = await measureCertificateRequest({ url: `/v1/auth/mtls/start?${query}` }, app);
            expect(start.response.statusCode).toBe(302);
            costs.browserStart = start.statements.length;
            const complete = await measureCertificateRequest({ url: String(start.response.headers.location), ...certificate }, app);
            expect(complete.response.statusCode).toBe(302);
            costs.browserReturn = complete.statements.length;
            code = new URL(String(complete.response.headers.location)).searchParams.get("code");
            expect(code).toEqual(expect.any(String));
            request = { method: "POST", url: "/v1/auth/mtls/claim", payload: { purpose, code, proof } };
        }

        const { response: signedIn, statements: sql } = await measureCertificateRequest(request, app);
        costs.exchange = sql.length;
        process.stderr.write(`Certificate sign-in cost ${JSON.stringify({ people, entry, ...costs })}\n`);
        expect(signedIn.statusCode).toBe(200);
        expect(signedIn.json()).toMatchObject({ success: true, token: expect.any(String) });
        expect(await auth.verifyToken(signedIn.json().token)).toMatchObject({
            userId: account.id,
            authTokenKind: entry === "terminal start" ? "terminal" : "account",
            authTokenMintedAuthority: entry === "terminal start" ? "account_automation" : "present_user",
        });

        const selects = sql.filter(statement => /^SELECT\b/iu.test(statement.trim()));
        expect({
            identityReads: selects.filter(statement => /\bAccountIdentity\b/u.test(statement)).length,
            currentnessReads: selects.filter(statement =>
                /\bAccount\b/u.test(statement) && /\bcontentPublicKeySig\b/u.test(statement)).length,
            fences: sql.filter(statement => statement === 'UPDATE "Account" SET "settingsVersion" = "settingsVersion" WHERE "id" = ?').length,
        }).toEqual({ identityReads: 1, currentnessReads: 1, fences: 1 });
        if (code) {
            const replay = await app.inject(request);
            expect(replay.statusCode).toBe(401);
            expect(replay.json()).toEqual({ error: "invalid-code" });
        }
    });

    it("starts a purpose-bound browser enrollment without enabling keyless login", async () => {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://gateway.example.test",
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            AUTH_SIGNUP_PROVIDERS: "mtls",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "required_e2ee",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "e2ee",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "0",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: "example.com",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
            HAPPIER_FEATURE_AUTH_MTLS__RETURN_TO_ALLOW_PREFIXES: "happier://",
        });
        await db.homeGovernancePolicy.create({ data: {
            id: "home",
            authenticationPolicy: {
                v: 1,
                enabledMethodIds: ["key_challenge", "mtls"],
                admission: "self_service",
                permittedAccountModes: ["e2ee"],
            },
        } });
        const app = createTestApp();
        registerMtlsAuthRoutes(app);
        await app.ready();

        const returnTo = "happier://auth/return";
        const proof = "native-certificate-enrollment-initiating-app-proof";
        const purpose = "mtls_account_enrollment";
        const query = new URLSearchParams({
            returnTo,
            proofHash: createHash("sha256").update(proof).digest("hex"),
        });
        const returningStart = await app.inject({ method: "GET", url: `/v1/auth/mtls/start?${query}` });
        expect(returningStart.statusCode, returningStart.body).toBe(302);
        const returningCompletion = await app.inject({
            method: "GET", url: String(returningStart.headers.location),
            headers: { "x-happier-client-cert-email": "alice@example.com" },
        });
        expect(returningCompletion.statusCode, returningCompletion.body).toBe(302);
        const returningCode = new URL(String(returningCompletion.headers.location)).searchParams.get("code");
        expect(returningCode).toEqual(expect.any(String));
        const unlinked = await app.inject({
            method: "POST", url: "/v1/auth/mtls/claim", payload: { code: returningCode, proof },
        });
        expect(unlinked.statusCode, unlinked.body).toBe(403);
        expect(unlinked.json()).toEqual({ error: "not-eligible" });
        expect(await db.account.count()).toBe(0);

        query.set("purpose", purpose);
        const start = await app.inject({ method: "GET", url: `/v1/auth/mtls/start?${query}` });
        expect(start.statusCode, start.body).toBe(302);
        const completed = await app.inject({
            method: "GET", url: String(start.headers.location),
            headers: { "x-happier-client-cert-email": "alice@example.com" },
        });
        expect(completed.statusCode, completed.body).toBe(302);
        const callback = new URL(String(completed.headers.location));
        const code = callback.searchParams.get("code");
        expect(code).toBeTruthy();
        expect(callback.searchParams.has("proof")).toBe(false);

        const prior = await app.inject({
            method: "POST", url: "/v1/auth/mtls/claim", payload: { purpose, code, proof: "different-initiator" },
        });
        expect(prior.statusCode).toBe(401);
        const admitted = await app.inject({
            method: "POST", url: "/v1/auth/mtls/claim", payload: { purpose, code, proof },
        });
        expect(admitted.statusCode, admitted.body).toBe(200);
        expect(admitted.json()).toEqual({ success: true, pending: code });
        expect(await db.account.count()).toBe(0);
        expect(await db.accountIdentity.count()).toBe(0);
        await app.close();
    });

    it("supports browser handoff via /start -> /complete -> /claim with saved Home mTLS policy", async () => {
        const proof = "native-certificate-sign-in-initiating-app-proof";
        const proofHash = createHash("sha256").update(proof).digest("hex");
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://gateway.example.test",
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0",
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            AUTH_SIGNUP_PROVIDERS: "",

            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",

            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: "example.com",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_ISSUERS: "cn=example root ca",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FINGERPRINT_HEADER: "x-happier-client-cert-sha256",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_ISSUER_HEADER: "x-happier-client-cert-issuer",
            HAPPIER_FEATURE_AUTH_MTLS__RETURN_TO_ALLOW_PREFIXES: "happier://",
        });
        delete process.env.HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION;
        await db.homeSettings.create({ data: {
            id: "home",
            values: { HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: true },
        } });

        const app = createTestApp();
        registerMtlsAuthRoutes(app);
        await app.ready();

        const startBrowser = async () => {
            const response = await app.inject({
                method: "GET",
                url: `/v1/auth/mtls/start?proofHash=${proofHash}&returnTo=${encodeURIComponent("happier://auth/return")}`,
            });
            expect(response.statusCode).toBe(302);
            return String(response.headers.location);
        };
        const completeUrl = await startBrowser();
        expect(completeUrl).toContain("/v1/auth/mtls/complete");

        const completeRes = await app.inject({
            method: "GET",
            url: completeUrl,
            headers: {
                "x-happier-client-cert-email": "alice@example.com",
                "x-happier-client-cert-sha256": "sha256:abc123",
                "x-happier-client-cert-issuer": "CN=Example Root CA",
            },
        });
        expect(completeRes.statusCode, completeRes.body).toBe(302);
        const returnUrl = String(completeRes.headers.location ?? "");
        const parsed = new URL(returnUrl);
        expect(parsed.protocol).toBe("happier:");
        const code = parsed.searchParams.get("code");
        expect(typeof code).toBe("string");
        expect(code?.length ?? 0).toBeGreaterThan(10);

        const proofless = await app.inject({ method: "POST", url: "/v1/auth/mtls/claim", payload: { code } });
        expect(proofless.statusCode, proofless.body).toBe(400);
        expect(proofless.json()).toEqual({ error: "invalid-code" });
        const wrongProof = await app.inject({ method: "POST", url: "/v1/auth/mtls/claim", payload: { code, proof: "different-initiating-app" } });
        expect(wrongProof.statusCode).toBe(401);
        const unanswered = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls/claim",
            payload: { proof, code },
        });
        expect(unanswered.statusCode).toBe(403);
        expect(unanswered.json()).toEqual({ error: "keyed-authentication-required" });
        expect(await db.account.count()).toBe(0);
        const claimRes = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls/claim",
            payload: { proof, code, provisionPlain: true },
        });
        expect(claimRes.statusCode).toBe(200);
        const claimBody = claimRes.json() as any;
        expect(claimBody.success).toBe(true);
        expect(typeof claimBody.token).toBe("string");
        const browser = await auth.verifyToken(claimBody.token);
        expect(browser).toMatchObject({
            authTokenKind: "account", authTokenMintedAuthority: "present_user",
        });

        const terminal = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers: {
                "x-happier-client-cert-email": "alice@example.com",
                "x-happier-client-cert-sha256": "sha256:abc123",
                "x-happier-client-cert-issuer": "CN=Example Root CA",
            },
            payload: { credentialKind: "terminal" },
        });
        expect(terminal.statusCode, terminal.body).toBe(200);
        expect(await auth.verifyToken(terminal.json().token)).toMatchObject({
            userId: browser?.userId, authTokenKind: "terminal", authTokenMintedAuthority: "account_automation",
        });

        // Claim codes must be single-use to avoid replay within the TTL window.
        const claimRes2 = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls/claim",
            payload: { proof, code },
        });
        expect(claimRes2.statusCode).toBe(401);
        expect(claimRes2.json()).toEqual({ error: "invalid-code" });

        const nextComplete = await app.inject({
            method: "GET",
            url: await startBrowser(),
            headers: {
                "x-happier-client-cert-email": "alice@example.com",
                "x-happier-client-cert-sha256": "sha256:abc123",
                "x-happier-client-cert-issuer": "CN=Example Root CA",
            },
        });
        expect(nextComplete.statusCode).toBe(302);
        const pendingCode = new URL(String(nextComplete.headers.location)).searchParams.get("code");
        expect(pendingCode).toBeTruthy();
        const identity = await db.accountIdentity.findFirstOrThrow({ where: { provider: "mtls", providerUserId: "alice@example.com" } });
        await db.account.update({ where: { id: identity.accountId }, data: { status: "suspended" } });
        const inactiveClaim = await app.inject({ method: "POST", url: "/v1/auth/mtls/claim", payload: { proof, code: pendingCode } });
        expect(inactiveClaim.statusCode).toBe(403);
        expect(inactiveClaim.json()).toEqual({ error: "account-disabled" });
        const retainedClaim = await app.inject({ method: "POST", url: "/v1/auth/mtls/claim", payload: { proof, code: pendingCode } });
        expect(retainedClaim.statusCode).toBe(403);
        expect(retainedClaim.json()).toEqual({ error: "account-disabled" });
        expect(await db.repeatKey.findUnique({ where: { key: `mtls_claim_${pendingCode}` } })).not.toBeNull();
        await db.account.update({ where: { id: identity.accountId }, data: { status: "active" } });
        const recoveredClaim = await app.inject({ method: "POST", url: "/v1/auth/mtls/claim", payload: { proof, code: pendingCode } });
        expect(recoveredClaim.statusCode, recoveredClaim.body).toBe(200);
        await db.account.update({ where: { id: identity.accountId }, data: { status: "suspended" } });

        const inactiveComplete = await app.inject({
            method: "GET",
            url: await startBrowser(),
            headers: {
                "x-happier-client-cert-email": "alice@example.com",
                "x-happier-client-cert-sha256": "sha256:abc123",
                "x-happier-client-cert-issuer": "CN=Example Root CA",
            },
        });
        expect(inactiveComplete.statusCode).toBe(302);
        const inactiveReturn = new URL(String(inactiveComplete.headers.location));
        expect(inactiveReturn.searchParams.has("error")).toBe(false);
        const inactiveCompleteCode = inactiveReturn.searchParams.get("code");
        expect(inactiveCompleteCode).toBeTruthy();
        const inactiveCompleteClaim = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls/claim",
            payload: { proof, code: inactiveCompleteCode },
        });
        expect(inactiveCompleteClaim.statusCode).toBe(403);
        expect(inactiveCompleteClaim.json()).toEqual({ error: "account-disabled" });
        expect(await db.repeatKey.findUnique({
            where: { key: `mtls_claim_${inactiveCompleteCode}` },
        })).not.toBeNull();
        // The person's browser is on this address, so every refusal returns to the app that can explain it.
        const refusedUrl = await startBrowser();
        const refusal = async (url: string, headers: Record<string, string> = {}) => {
            const response = await app.inject({ method: "GET", url, headers });
            expect(response.statusCode, response.body).toBe(302);
            const returned = new URL(String(response.headers.location));
            expect(`${returned.protocol}//${returned.host}${returned.pathname}`).toBe("happier://auth/return");
            expect(returned.searchParams.has("code")).toBe(false);
            return returned.searchParams.get("error");
        };
        const certificate = (email: string) => ({
            "x-happier-client-cert-email": email,
            "x-happier-client-cert-sha256": "sha256:abc123",
            "x-happier-client-cert-issuer": "CN=Example Root CA",
        });
        expect(await refusal(refusedUrl)).toBe("mtls-required");
        expect(await refusal(refusedUrl, certificate("alice@elsewhere.test"))).toBe("not-eligible");
        expect(await refusal(completeUrl, certificate("alice@example.com"))).toBe("invalid-code");
        const oldLink = `/v1/auth/mtls/start?handoffReference=used-or-expired&returnTo=${encodeURIComponent("happier://auth/return")}`;
        expect(await refusal(oldLink)).toBe("invalid-code");
        const elsewhere = new URL(refusedUrl, "https://gateway.example.test");
        elsewhere.searchParams.set("returnTo", "https://elsewhere.test/");
        const notAllowed = await app.inject({ method: "GET", url: `${elsewhere.pathname}${elsewhere.search}` });
        expect(notAllowed.statusCode).toBe(400);
        expect(notAllowed.headers.location).toBeUndefined();

        await app.close();
    });

    it.each(["join", "paid seat", "encrypted return", "keyed enrollment race"] as const)(
        "keeps the browser invitation exact and handles %s",
        async (outcome) => {
        const proof = "native-certificate-sign-in-initiating-app-proof";
        const enrollmentRace = outcome === "keyed enrollment race";
        const proofHash = createHash("sha256").update(proof).digest("hex");
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://gateway.example.test",
            HAPPIER_SERVER_IDENTITY_ID: "srv_mtls_invitation",
            ...(outcome === "paid seat" ? {
                HAPPIER_FEATURE_PLANS__ENABLED: "true",
                HAPPIER_PLANS__CONFIG: "cloud",
                POLAR_ACCESS_TOKEN: "test-token",
            } : {}),
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: "example.com",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_ISSUERS: "cn=example root ca",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_ISSUER_HEADER: "x-happier-client-cert-issuer",
            HAPPIER_FEATURE_AUTH_MTLS__RETURN_TO_ALLOW_PREFIXES: "happier://",
        });
        await db.homeGovernancePolicy.create({
            data: {
                id: "home",
                authenticationPolicy: {
                    v: 1,
                    enabledMethodIds: ["mtls", "key_challenge"],
                    admission: enrollmentRace ? "self_service" : "invitation_only",
                },
            },
        });
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const team = await db.team.create({ data: {
            name: "Native mTLS Team",
            ...(outcome === "paid seat" ? { paidSeats: 1 } : {}),
            admissionMode: "invite_only",
            authenticationPolicy: {
                v: 1,
                mode: "restricted",
                accepted: [{ kind: "home_method", methodId: "key_challenge" }],
            },
        } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const invitationToken = mintTeamInvitationToken();
        await db.teamInvitation.create({ data: {
            teamId: team.id,
            tokenHash: Buffer.from(digestTeamInvitationToken(invitationToken)),
            role: "member",
            historyAccess: "from_membership",
            createdByAccountId: owner.id,
            expiresAt: new Date(Date.now() + 60_000),
        } });
        const app = createTestApp();
        if (enrollmentRace) {
            enableAuthentication(app);
            registerKeyChallengeAuthRoute(app);
        }
        registerMtlsAuthRoutes(app);
        await app.ready();

        process.env.HAPPIER_BUILD_FEATURES_DENY = "teams";
        const deniedPreparation = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls/start",
            payload: {
                returnTo: "happier://auth/return",
                proofHash,
                teamId: team.id,
                admission: { kind: "team_invitation", token: invitationToken },
            },
        });
        expect(deniedPreparation.statusCode, deniedPreparation.body).toBe(403);
        expect(deniedPreparation.json()).toEqual({ error: "not-eligible" });
        await expect(db.teamInvitation.findFirstOrThrow({
            where: { teamId: team.id },
            select: { acceptedAt: true, acceptedByAccountId: true },
        })).resolves.toEqual({ acceptedAt: null, acceptedByAccountId: null });
        delete process.env.HAPPIER_BUILD_FEATURES_DENY;

        await db.team.update({ where: { id: team.id }, data: { admissionMode: "jit" } });
        const admissionPolicyDeniedPreparation = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls/start",
            payload: {
                returnTo: "happier://auth/return",
                proofHash,
                teamId: team.id,
                admission: { kind: "team_invitation", token: invitationToken },
            },
        });
        expect(admissionPolicyDeniedPreparation.statusCode, admissionPolicyDeniedPreparation.body).toBe(403);
        await db.team.update({ where: { id: team.id }, data: { admissionMode: "invite_only" } });

        const prepared = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls/start",
            payload: {
                returnTo: "happier://auth/return",
                proofHash,
                teamId: team.id,
                ...(enrollmentRace ? { purpose: "mtls_account_enrollment" } : {}),
                admission: { kind: "team_invitation", token: invitationToken },
            },
        });
        expect(prepared.statusCode, prepared.body).toBe(200);
        const preparation = prepared.json() as { startUrl: string; admissionReference: string };
        expect(preparation.admissionReference.length).toBeGreaterThan(10);
        expect(preparation.startUrl).toMatch(/^\/v1\/auth\/mtls\/start\?/);
        expect(preparation.startUrl).not.toContain(invitationToken);
        expect(preparation.startUrl).toContain(encodeURIComponent(preparation.admissionReference));

        const started = await app.inject({ method: "GET", url: preparation.startUrl });
        expect(started.statusCode, started.body).toBe(302);
        const completeUrl = String(started.headers.location);
        expect(completeUrl).not.toContain(invitationToken);
        if (enrollmentRace) {
            const headers = {
                "x-happier-client-cert-email": "native-joiner@example.com",
                "x-happier-client-cert-issuer": "CN=Example Root CA",
            };
            const completed = await app.inject({ method: "GET", url: completeUrl, headers });
            expect(completed.statusCode).toBe(302);
            const code = new URL(String(completed.headers.location)).searchParams.get("code");
            if (!code) throw new Error("expected a browser enrollment code");
            const probe = await app.inject({
                method: "POST", url: "/v1/auth/mtls/claim",
                payload: { purpose: "mtls_account_enrollment", proof, code, admissionReference: preparation.admissionReference },
            });
            expect(probe.statusCode, probe.body).toBe(200);
            expect(probe.json()).toEqual({ success: true, pending: code, teamInvitation: true });
            expect(await db.account.count()).toBe(1);
            expect(await db.teamMembership.count({ where: { teamId: team.id } })).toBe(1);
            expect(await db.teamSeatRequest.count({ where: { teamId: team.id } })).toBe(0);
            const prepareClaim = async (pending: string, deviceProof: string, admissionReference?: string) => {
                const operation = createMtlsAccountEnrollmentContinuationV1(pending);
                const issued = await app.inject({
                    method: "POST", url: "/v1/auth/challenge", payload: { continuation: operation },
                });
                expect(issued.statusCode).toBe(200);
                const challenge = KeyChallengeV2IssueResponseSchema.parse(issued.json());
                const signing = tweetnacl.sign.keyPair();
                const contentPublicKey = tweetnacl.box.keyPair().publicKey;
                const signature = tweetnacl.sign.detached(createKeyChallengeProofSigningInputV3({
                    proofSuite: "ed25519", credentialKind: "account", purpose: operation.kind,
                    locator: signing.publicKey, continuation: operation.digest, challenge,
                }), signing.secretKey);
                const contentPublicKeySig = signAccountContentKeyBindingV1({
                    accountSigningSecretKey: signing.secretKey, contentPublicKey,
                });
                return () => app.inject({
                    method: "POST", url: "/v1/auth/mtls/claim",
                    payload: {
                        purpose: operation.kind, code: pending, proof: deviceProof, challengeId: challenge.challengeId,
                        ...(admissionReference ? { admissionReference } : {}),
                        proofSuite: "ed25519",
                        publicKey: privacyKit.encodeBase64(signing.publicKey),
                        signature: privacyKit.encodeBase64(signature),
                        contentPublicKey: privacyKit.encodeBase64(contentPublicKey),
                        contentPublicKeySig: privacyKit.encodeBase64(contentPublicKeySig),
                    },
                });
            };
            const finishInvitedEnrollment = await prepareClaim(code, proof, preparation.admissionReference);
            const otherProof = "second-device-certificate-enrollment";
            const otherDevice = await app.inject({
                method: "POST", url: "/v1/auth/mtls", headers,
                payload: { purpose: "mtls_account_enrollment", proofHash: createHash("sha256").update(otherProof).digest("hex") },
            });
            expect(otherDevice.statusCode).toBe(200);
            const finishOtherEnrollment = await prepareClaim(otherDevice.json().pending, otherProof);
            expect((await finishOtherEnrollment()).statusCode).toBe(200);

            const restore = await finishInvitedEnrollment();
            expect(restore.statusCode).toBe(409);
            expect(restore.json()).toMatchObject({ error: "restore-required" });
            const continuation = TeamInvitationPostAuthContinuationV1Schema.parse(restore.json().teamInvitationContinuation);
            const identity = await db.accountIdentity.findFirstOrThrow({ where: { provider: "mtls" } });
            await expect(inTx(tx => readTeamInvitationPostAuthContinuationInTx(tx, {
                continuation, accountId: identity.accountId,
            }))).resolves.toMatchObject({ stored: { teamId: team.id, accountId: identity.accountId } });
            await expect(db.teamMembership.count({ where: { teamId: team.id, accountId: identity.accountId } })).resolves.toBe(0);
            await expect(db.teamInvitation.findFirstOrThrow({
                where: { teamId: team.id }, select: { acceptedAt: true },
            })).resolves.toEqual({ acceptedAt: null });
            await app.close();
            return;
        }
        process.env.HAPPIER_BUILD_FEATURES_DENY = "teams";
        const deniedAfterStart = await app.inject({
            method: "GET",
            url: completeUrl,
            headers: {
                "x-happier-client-cert-email": "native-joiner@example.com",
                "x-happier-client-cert-issuer": "CN=Example Root CA",
            },
        });
        expect(deniedAfterStart.statusCode, deniedAfterStart.body).toBe(302);
        const code = new URL(String(deniedAfterStart.headers.location)).searchParams.get("code");
        expect(code).not.toBe(preparation.admissionReference);
        expect(await db.accountIdentity.findFirst({
            where: { provider: "mtls", providerUserId: "native-joiner@example.com" },
        })).toBeNull();
        expect(await db.teamMembership.count({ where: { teamId: team.id } })).toBe(1);
        await expect(db.teamInvitation.findFirstOrThrow({
            where: { teamId: team.id },
            select: { acceptedAt: true, acceptedByAccountId: true },
        })).resolves.toEqual({ acceptedAt: null, acceptedByAccountId: null });
        const deniedClaim = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls/claim",
            payload: { proof, code, admissionReference: preparation.admissionReference },
        });
        expect(deniedClaim.statusCode, deniedClaim.body).toBe(403);
        expect(await db.repeatKey.findUnique({
            where: { key: `mtls_claim_${code}` },
        })).not.toBeNull();
        delete process.env.HAPPIER_BUILD_FEATURES_DENY;

        process.env.HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_ISSUERS = "cn=another root ca";
        const deniedByCurrentMtlsPolicy = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls/claim",
            payload: { proof, code, admissionReference: preparation.admissionReference },
        });
        expect(deniedByCurrentMtlsPolicy.statusCode, deniedByCurrentMtlsPolicy.body).toBe(401);
        expect(await db.accountIdentity.findFirst({
            where: { provider: "mtls", providerUserId: "native-joiner@example.com" },
        })).toBeNull();
        expect(await db.repeatKey.findUnique({
            where: { key: `mtls_claim_${code}` },
        })).not.toBeNull();
        process.env.HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_ISSUERS = "cn=example root ca";

        await db.team.update({
            where: { id: team.id },
            data: { admissionMode: "jit" },
        });
        const deniedByCurrentAdmission = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls/claim",
            payload: { proof, code, admissionReference: preparation.admissionReference },
        });
        expect(deniedByCurrentAdmission.statusCode, deniedByCurrentAdmission.body).toBe(403);
        expect(await db.accountIdentity.findFirst({
            where: { provider: "mtls", providerUserId: "native-joiner@example.com" },
        })).toBeNull();
        expect(await db.account.count()).toBe(1);
        expect(await db.teamMembership.count({ where: { teamId: team.id } })).toBe(1);
        expect(await db.repeatKey.findUnique({
            where: { key: `mtls_claim_${code}` },
        })).not.toBeNull();
        await db.team.update({
            where: { id: team.id },
            data: { admissionMode: "invite_only" },
        });

        await db.team.update({
            where: { id: team.id },
            data: {
                authenticationPolicy: {
                    v: 1,
                    mode: "restricted",
                    accepted: [{ kind: "home_method", methodId: "key_challenge" }],
                },
            },
        });
        let returning: { id: string } | null = null;
        if (outcome === "encrypted return") {
            const signing = tweetnacl.sign.keyPair();
            const contentPublicKey = new Uint8Array(tweetnacl.box.keyPair().publicKey);
            const contentPublicKeySig = signAccountContentKeyBindingV1({
                accountSigningSecretKey: signing.secretKey, contentPublicKey,
            });
            returning = await db.account.create({ data: {
                publicKey: Buffer.from(signing.publicKey).toString("hex"),
                encryptionMode: "e2ee",
                contentPublicKey,
                contentPublicKeySig,
            } });
        }
        if (returning) await db.accountIdentity.create({ data: {
            accountId: returning.id, provider: "mtls", providerUserId: "native-joiner@example.com", profile: {},
        } });
        if (!returning) {
            const unanswered = await app.inject({
                method: "POST",
                url: "/v1/auth/mtls/claim",
                payload: { proof, code, admissionReference: preparation.admissionReference },
            });
            expect(unanswered.statusCode).toBe(403);
            expect(unanswered.json()).toEqual({ error: "keyed-authentication-required", teamInvitation: true });
            expect(await db.account.count()).toBe(1);
            expect(await db.teamMembership.count({ where: { teamId: team.id } })).toBe(1);
            expect(await db.teamSeatRequest.count({ where: { teamId: team.id } })).toBe(0);
            await expect(db.teamInvitation.findFirstOrThrow({
                where: { teamId: team.id },
                select: { acceptedAt: true, acceptedByAccountId: true },
            })).resolves.toEqual({ acceptedAt: null, acceptedByAccountId: null });
        }
        const claimed = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls/claim",
            payload: { proof, code, admissionReference: preparation.admissionReference, ...(returning ? {} : { provisionPlain: true }) },
        });
        expect(claimed.statusCode).toBe(returning ? 409 : 200);
        const identity = await db.accountIdentity.findFirstOrThrow({
            where: { provider: "mtls", providerUserId: "native-joiner@example.com" },
        });
        const membership = await db.teamMembership.findUnique({
            where: { teamId_accountId: { teamId: team.id, accountId: identity.accountId } },
        });
        if (outcome === "join") {
            expect(claimed.json()).toMatchObject({ success: true, token: expect.any(String), teamId: team.id });
            expect(membership).toMatchObject({ role: "member" });
            expect(await db.repeatKey.findUnique({ where: { key: `mtls_claim_${code}` } })).toBeNull();
        } else {
            expect(membership).toBeNull();
            const continuation = TeamInvitationPostAuthContinuationV1Schema.parse(claimed.json().teamInvitationContinuation);
            expect(continuation.teamId).toBe(team.id);
            await expect(inTx(tx => readTeamInvitationPostAuthContinuationInTx(tx, {
                continuation, accountId: owner.id,
            }))).resolves.toBeNull();
            await expect(inTx(tx => readTeamInvitationPostAuthContinuationInTx(tx, {
                continuation, accountId: identity.accountId,
            }))).resolves.toMatchObject({ stored: { teamId: team.id, accountId: identity.accountId } });
            if (returning) {
                expect(claimed.json()).toMatchObject({ error: "restore-required" });
                expect(claimed.json().token).toBeUndefined();
                expect(identity.accountId).toBe(returning.id);
            } else {
                expect(claimed.json()).toMatchObject({ success: true, token: expect.any(String), teamId: null });
                await expect(db.teamSeatRequest.findFirst({ where: { teamId: team.id, accountId: identity.accountId } }))
                    .resolves.toMatchObject({ status: "pending_approval" });
            }
        }
        const replay = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls/claim",
            payload: { proof, code, admissionReference: preparation.admissionReference },
        });
        expect(replay.statusCode).toBe(401);
        await app.close();
    });

    it("binds native invitation references exactly for an existing Account and rejects expiry, revocation, mismatch, and replay", async () => {
        const proof = "native-certificate-sign-in-initiating-app-proof";
        const proofHash = createHash("sha256").update(proof).digest("hex");
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://gateway.example.test",
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: "example.com",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_ISSUERS: "cn=example root ca",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_ISSUER_HEADER: "x-happier-client-cert-issuer",
            HAPPIER_FEATURE_AUTH_MTLS__RETURN_TO_ALLOW_PREFIXES: "happier://",
        });
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        await db.homeSettings.create({ data: { id: "home", revision: 1, values: {
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
        } } });
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
        await db.accountIdentity.create({ data: {
            accountId: account.id,
            provider: "mtls",
            providerUserId: "existing@example.com",
            profile: {},
        } });
        const team = await db.team.create({ data: { name: "Existing Account Team", admissionMode: "invite_only" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const app = createTestApp();
        registerMtlsAuthRoutes(app);
        await app.ready();
        const createInvitation = async () => {
            const token = mintTeamInvitationToken();
            const invitation = await db.teamInvitation.create({ data: {
                teamId: team.id,
                tokenHash: Buffer.from(digestTeamInvitationToken(token)),
                role: "member",
                historyAccess: "from_membership",
                createdByAccountId: owner.id,
                expiresAt: new Date(Date.now() + 60_000),
            } });
            return { invitation, token };
        };
        const prepare = async (token: string) => app.inject({
            method: "POST",
            url: "/v1/auth/mtls/start",
            payload: { returnTo: "happier://auth/return", proofHash, teamId: team.id, admission: { kind: "team_invitation", token } },
        });
        const headers = {
            "x-happier-client-cert-email": "existing@example.com",
            "x-happier-client-cert-issuer": "CN=Example Root CA",
        };

        const expiring = (await prepare((await createInvitation()).token)).json() as { startUrl: string; admissionReference: string };
        await db.repeatKey.update({
            where: { key: `mtls_claim_${expiring.admissionReference}` },
            data: { expiresAt: new Date(Date.now() - 1) },
        });
        const expired = await app.inject({ method: "GET", url: expiring.startUrl });
        expect(expired.statusCode).toBe(302);
        expect(expired.headers.location).toBe("happier://auth/return?error=invalid-code");
        expect(await db.teamMembership.findUnique({
            where: { teamId_accountId: { teamId: team.id, accountId: account.id } },
        })).toBeNull();

        const revokedSource = await createInvitation();
        const revokedPreparation = (await prepare(revokedSource.token)).json() as { startUrl: string; admissionReference: string };
        const revokedStart = await app.inject({ method: "GET", url: revokedPreparation.startUrl });
        await db.teamInvitation.update({ where: { id: revokedSource.invitation.id }, data: { revokedAt: new Date() } });
        const accountCountBeforeRevokedCompletion = await db.account.count();
        const revokedHeaders = {
            ...headers,
            "x-happier-client-cert-email": "revoked-new@example.com",
        };
        const revokedComplete = await app.inject({
            method: "GET",
            url: String(revokedStart.headers.location),
            headers: revokedHeaders,
        });
        expect(revokedComplete.statusCode, revokedComplete.body).toBe(302);
        const revokedCode = new URL(String(revokedComplete.headers.location)).searchParams.get("code");
        expect(revokedCode).not.toBe(revokedPreparation.admissionReference);
        expect(await db.account.count()).toBe(accountCountBeforeRevokedCompletion);
        expect(await db.accountIdentity.findFirst({
            where: { provider: "mtls", providerUserId: "revoked-new@example.com" },
        })).toBeNull();
        expect(await db.teamMembership.findUnique({
            where: { teamId_accountId: { teamId: team.id, accountId: account.id } },
        })).toBeNull();
        const revokedClaim = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls/claim",
            payload: { proof, code: revokedCode, admissionReference: revokedPreparation.admissionReference },
        });
        expect(revokedClaim.statusCode).toBe(401);
        expect(await db.account.count()).toBe(accountCountBeforeRevokedCompletion);
        expect(await db.accountIdentity.findFirst({
            where: { provider: "mtls", providerUserId: "revoked-new@example.com" },
        })).toBeNull();
        expect(await db.repeatKey.findUnique({
            where: { key: `mtls_claim_${revokedCode}` },
        })).not.toBeNull();

        const active = await createInvitation();
        const prepared = (await prepare(active.token)).json() as { startUrl: string; admissionReference: string };
        const started = await app.inject({ method: "GET", url: prepared.startUrl });
        expect((await app.inject({ method: "GET", url: prepared.startUrl })).headers.location).toBe("happier://auth/return?error=invalid-code");
        const completed = await app.inject({ method: "GET", url: String(started.headers.location), headers });
        expect(completed.statusCode).toBe(302);
        const code = new URL(String(completed.headers.location)).searchParams.get("code");
        expect(code).not.toBe(prepared.admissionReference);
        expect(await db.teamMembership.findUnique({
            where: { teamId_accountId: { teamId: team.id, accountId: account.id } },
        })).toBeNull();
        await expect(db.teamInvitation.findUniqueOrThrow({
            where: { id: active.invitation.id },
            select: { acceptedAt: true, acceptedByAccountId: true },
        })).resolves.toEqual({ acceptedAt: null, acceptedByAccountId: null });
        const wrongClaim = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls/claim",
            payload: { proof, code, admissionReference: "wrong-reference" },
        });
        expect(wrongClaim.statusCode).toBe(401);
        const claim = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls/claim",
            payload: { proof, code, admissionReference: prepared.admissionReference },
        });
        expect(claim.statusCode, claim.body).toBe(200);
        expect(claim.json()).toMatchObject({
            teamId: team.id,
            token: expect.any(String),
            teamInvitationContinuation: {
                v: 1,
                kind: "post_auth_invitation",
                reference: `mtls_claim_${code}`,
                teamId: team.id,
            },
        });
        expect(await db.teamMembership.findUnique({
            where: { teamId_accountId: { teamId: team.id, accountId: account.id } },
        })).toBeNull();
        await expect(db.teamInvitation.findUniqueOrThrow({
            where: { id: active.invitation.id },
            select: { acceptedAt: true, acceptedByAccountId: true },
        })).resolves.toEqual({ acceptedAt: null, acceptedByAccountId: null });
        const replay = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls/claim",
            payload: { proof, code, admissionReference: prepared.admissionReference },
        });
        expect(replay.statusCode).toBe(401);
        expect(await db.repeatKey.findUnique({
            where: { key: `mtls_claim_${code}` },
        })).not.toBeNull();
    });

    it("returns Team navigation context through an initiator-bound certificate handoff at the public mount", async () => {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://gateway.example.test:8443/happier",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "0",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
            HAPPIER_FEATURE_AUTH_MTLS__RETURN_TO_ALLOW_PREFIXES: "happier://",
        });
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
        await db.accountIdentity.create({ data: {
            accountId: account.id,
            provider: "mtls",
            providerUserId: "direct@example.com",
            profile: {},
        } });
        const team = await db.team.create({ data: { name: "Direct Team", admissionMode: "invite_only" } });
        const proof = crypto.randomUUID();
        const proofHash = createHash("sha256").update(proof).digest("hex");
        const app = createTestApp();
        registerMtlsAuthRoutes(app);
        await app.ready();
        await db.team.update({
            where: { id: team.id },
            data: {
                authenticationPolicy: {
                    v: 1,
                    mode: "restricted",
                    accepted: [{ kind: "home_method", methodId: "key_challenge" }],
                },
            },
        });
        const policyDeniedStart = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls/start",
            payload: { returnTo: "happier://auth/return", teamId: team.id, proofHash },
        });
        expect(policyDeniedStart.statusCode).toBe(403);
        await db.team.update({ where: { id: team.id }, data: { authenticationPolicy: null } });
        const prepared = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls/start",
            payload: { returnTo: "happier://auth/return", teamId: team.id, proofHash },
        });
        expect(prepared.statusCode, prepared.body).toBe(200);
        const preparation = prepared.json() as { startUrl: string; admissionReference: string };
        expect(preparation.startUrl).toMatch(/^\/v1\/auth\/mtls\/start\?/);
        const directStartUrl = new URL(`.${preparation.startUrl}`, "https://gateway.example.test:9443/happier/");
        expect(directStartUrl.origin).toBe("https://gateway.example.test:9443");
        expect(directStartUrl.pathname).toBe("/happier/v1/auth/mtls/start");
        // Exercise the upstream path after the gateway strips its public mount.
        const gatewayUpstreamPath = (url: URL) => `${url.pathname.slice("/happier".length)}${url.search}`;
        const started = await app.inject({ method: "GET", url: gatewayUpstreamPath(directStartUrl) });
        expect(started.statusCode, started.body).toBe(302);
        const completeUrl = new URL(String(started.headers.location), directStartUrl);
        expect(completeUrl.origin).toBe(directStartUrl.origin);
        expect(completeUrl.pathname).toBe("/happier/v1/auth/mtls/complete");
        const completed = await app.inject({
            method: "GET",
            url: gatewayUpstreamPath(completeUrl),
            headers: { "x-happier-client-cert-email": "direct@example.com" },
            remoteAddress: "127.0.0.1",
        });
        expect(completed.statusCode, completed.body).toBe(302);
        const callback = new URL(String(completed.headers.location));
        const code = callback.searchParams.get("code");
        expect(code).toEqual(expect.any(String));
        expect(code).not.toBe(preparation.admissionReference);
        expect([...callback.searchParams.values()]).not.toContain(proof);
        const claimed = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls/claim",
            payload: { code, proof, admissionReference: preparation.admissionReference },
        });
        expect(claimed.statusCode, claimed.body).toBe(200);
        expect(claimed.json()).toMatchObject({ teamId: team.id, token: expect.any(String) });
        expect(await db.teamMembership.findUnique({
            where: { teamId_accountId: { teamId: team.id, accountId: account.id } },
        })).toBeNull();
    });

    it("allows only one successful /claim even under concurrent attempts", async () => {
        const proof = "native-certificate-sign-in-initiating-app-proof";
        const proofHash = createHash("sha256").update(proof).digest("hex");
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://gateway.example.test",
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0",
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            AUTH_SIGNUP_PROVIDERS: "",

            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",

            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: "example.com",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_ISSUERS: "cn=example root ca",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_ISSUER_HEADER: "x-happier-client-cert-issuer",
            HAPPIER_FEATURE_AUTH_MTLS__RETURN_TO_ALLOW_PREFIXES: "happier://",
        });

        const app = createTestApp();
        registerMtlsAuthRoutes(app);
        await app.ready();

        const startRes = await app.inject({
            method: "GET",
            url: `/v1/auth/mtls/start?proofHash=${proofHash}&returnTo=${encodeURIComponent("happier://auth/return")}`,
        });
        expect(startRes.statusCode).toBe(302);

        const completeRes = await app.inject({
            method: "GET",
            url: String(startRes.headers.location ?? ""),
            headers: {
                "x-happier-client-cert-email": "alice@example.com",
                "x-happier-client-cert-issuer": "CN=Example Root CA",
            },
        });
        expect(completeRes.statusCode).toBe(302);

        const returnUrl = new URL(String(completeRes.headers.location ?? ""));
        const code = returnUrl.searchParams.get("code");
        expect(code).toBeTruthy();

        const [c1, c2] = await Promise.all([
            app.inject({ method: "POST", url: "/v1/auth/mtls/claim", payload: { proof, code, provisionPlain: true } }),
            app.inject({ method: "POST", url: "/v1/auth/mtls/claim", payload: { proof, code, provisionPlain: true } }),
        ]);

        const statuses = [c1.statusCode, c2.statusCode].sort();
        expect(statuses).toEqual([200, 401]);

        await app.close();
    });

    it("rejects returnTo values that only match by string prefix but do not match the allowed origin", async () => {
        const proof = "native-certificate-sign-in-initiating-app-proof";
        const proofHash = createHash("sha256").update(proof).digest("hex");
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://gateway.example.test",
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0",
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            AUTH_SIGNUP_PROVIDERS: "",

            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",

            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: "example.com",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FINGERPRINT_HEADER: "x-happier-client-cert-sha256",

            // A common operator config: "only allow returnTo into the webapp origin".
            HAPPIER_FEATURE_AUTH_MTLS__RETURN_TO_ALLOW_PREFIXES: "https://app.happier.dev",
        });

        const app = createTestApp();
        registerMtlsAuthRoutes(app);
        await app.ready();

        const res = await app.inject({
            method: "GET",
            url:
                `/v1/auth/mtls/start?proofHash=${proofHash}&returnTo=` +
                encodeURIComponent("https://app.happier.dev.evil.com/oauth/mtls"),
        });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toEqual({ error: "invalid-returnTo" });

        // A person's browser gets the same refusal as a page: no way onward, and never the address it was sent.
        for (const path of [`start?proofHash=${proofHash}&`, "complete?handoffReference=unused&"]) {
            const page = await app.inject({
                method: "GET",
                url: `/v1/auth/mtls/${path}returnTo=${encodeURIComponent("https://app.happier.dev.evil.com/oauth/mtls")}`,
                headers: { accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
            });
            expect(page.statusCode).toBe(400);
            expect(page.headers["content-type"]).toContain("text/html");
            expect(page.headers["cache-control"]).toBe("no-store");
            expect(page.headers.location).toBeUndefined();
            expect(page.body).toContain("<h1>");
            expect(page.body).not.toMatch(/evil|href|invalid-returnTo/);
        }

        await app.close();
    });

    it("refuses an unlinked certificate for sign-in on a required-E2EE Home", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            AUTH_SIGNUP_PROVIDERS: "",

            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "required_e2ee",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "e2ee",

            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: "example.com",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FINGERPRINT_HEADER: "x-happier-client-cert-sha256",
        });

        const app = createTestApp();
        registerMtlsAuthRoutes(app);
        await app.ready();

        const accountsBefore = await db.account.count();
        const res = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers: {
                "x-happier-client-cert-email": "alice@example.com",
                "x-happier-client-cert-sha256": "sha256:abc123",
            },
        });

        expect(res.statusCode, res.body).toBe(403);
        expect(res.json()).toEqual({ error: "not-eligible" });
        expect(await db.account.count()).toBe(accountsBefore);

        await app.close();
    });

    it.each([
        { credentialKind: "account", address: "https://stable.example.test/home" },
        { credentialKind: "terminal", address: "https://stable.example.test/home" },
        { credentialKind: "account", address: "" },
    ] as const)("completes proof-bound certificate enrollment as $credentialKind on a required-E2EE Home at '$address'", async ({ credentialKind, address }) => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            AUTH_SIGNUP_PROVIDERS: "mtls",
            HAPPIER_CANONICAL_SERVER_URL: address,
            HAPPIER_PUBLIC_SERVER_URL: address && "https://gateway.example.test",
            HAPPIER_SERVER_IDENTITY_ID: "srv_mtls_keyed_enrollment",

            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "required_e2ee",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "e2ee",

            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "0",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_upn",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_UPN_HEADER: "x-happier-client-cert-upn",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: "example.com",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FINGERPRINT_HEADER: "x-happier-client-cert-sha256",
            HAPPIER_FEATURE_AUTH_MTLS__RETURN_TO_ALLOW_PREFIXES: "happier://",
        });

        await db.homeGovernancePolicy.create({ data: {
            id: "home",
            authenticationPolicy: {
                v: 1,
                enabledMethodIds: ["key_challenge", "mtls"],
                admission: "self_service",
                permittedAccountModes: ["e2ee"],
            },
        } });
        const app = createTestApp();
        enableAuthentication(app);
        registerMtlsAuthRoutes(app);
        registerKeyChallengeAuthRoute(app);
        registerAuthEntryRoute(app, { isEmailDeliveryReady: () => false });
        await app.ready();

        const entry = await app.inject({
            method: "POST",
            url: "/v1/auth/entry",
            payload: { v: 1, scope: { kind: "home" } },
        });
        expect(entry.statusCode).toBe(200);
        const projection = AuthEntryProjectionV1Schema.parse(entry.json());
        expect(projection).toMatchObject({ state: "ready", scope: { kind: "home" } });
        if (projection.state !== "ready" || projection.scope.kind !== "home") throw new Error("expected ready Home entry");
        expect(projection.actions.flatMap((action) =>
            action.kind === "authenticate" && action.methodId === "mtls" ? [{ action: action.action, mode: action.mode }] : [],
        )).toEqual([{ action: "provision", mode: "keyed" }]);

        const certificateEmail = `alice-${credentialKind}@example.com`;
        const originalAccountCount = await db.account.count();
        const secondCertificateEmail = `bob-${credentialKind}@example.com`;
        const identityWhere = { provider: "mtls", providerUserId: certificateEmail };
        const verifiedPeer = (email: string) => ({ "x-happier-client-cert-email": email, "x-happier-client-cert-upn": email });
        const res = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers: {
                ...verifiedPeer(certificateEmail),
                "x-happier-client-cert-sha256": "sha256:abc123",
            },
        });

        expect(res.statusCode).toBeGreaterThanOrEqual(400);
        expect(res.statusCode).toBeLessThan(500);
        expect(res.json()).not.toHaveProperty("token");
        expect(await db.account.count()).toBe(originalAccountCount);

        const headers = verifiedPeer(certificateEmail);
        const prepare = (proof: string, peerHeaders = headers) => app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers: peerHeaders,
            payload: {
                purpose: "mtls_account_enrollment",
                proofHash: createHash("sha256").update(proof).digest("hex"),
                ...(credentialKind === "terminal" ? { credentialKind } : {}),
            },
        });
        const prepareDevice = async (proof: string, peerHeaders = headers) => {
            const prepared = await prepare(proof, peerHeaders);
            expect(prepared.statusCode, prepared.body).toBe(200);
            const { pending: code }: { pending: string } = prepared.json();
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
            const signature = tweetnacl.sign.detached(createKeyChallengeProofSigningInputV3({
                proofSuite: "ed25519",
                credentialKind,
                purpose: operation.kind,
                locator: signing.publicKey,
                continuation: operation.digest,
                challenge,
            }), signing.secretKey);
            const complete = (proofSignature = signature, requestedKind = credentialKind) => app.inject({
                method: "POST",
                url: "/v1/auth/mtls/claim",
                payload: {
                    purpose: "mtls_account_enrollment",
                    code, proof, challengeId: challenge.challengeId,
                    publicKey: privacyKit.encodeBase64(signing.publicKey),
                    signature: privacyKit.encodeBase64(proofSignature),
                    proofSuite: "ed25519",
                    ...(requestedKind === "terminal" ? { credentialKind: requestedKind } : {}),
                    contentPublicKey: privacyKit.encodeBase64(contentPublicKey),
                    contentPublicKeySig: privacyKit.encodeBase64(contentPublicKeySig),
                },
            });
            return { signature, signingPublicKey: signing.publicKey, contentPublicKey, complete };
        };
        const firstDevice = await prepareDevice("mtls-enrollment-first-device-proof");
        const otherDevice = await prepareDevice("mtls-enrollment-other-device-proof");
        const mismatched = await firstDevice.complete(firstDevice.signature, credentialKind === "terminal" ? "account" : "terminal");
        expect(mismatched.statusCode, mismatched.body).toBe(401);
        expect(mismatched.json()).toEqual({ error: "invalid-code" });
        const tampered = new Uint8Array(firstDevice.signature);
        tampered[0] = tampered[0]! ^ 1;
        expect((await firstDevice.complete(tampered)).statusCode).toBe(401);
        expect(await db.account.count()).toBe(originalAccountCount);
        expect(await db.accountIdentity.count({ where: identityWhere })).toBe(0);
        expect(await db.homeSettings.count()).toBe(0);

        const claimStartedAt = Math.floor(Date.now() / 1000);
        const attempts = await Promise.all([firstDevice, otherDevice].map(async (device) => ({
            device,
            response: await device.complete(),
        })));
        const claimCompletedAt = Math.floor(Date.now() / 1000);
        expect(attempts.map(({ response }) => response.statusCode).sort()).toEqual([200, 409]);
        const winner = attempts.find(({ response }) => response.statusCode === 200)!;
        const { token }: { token: string } = winner.response.json();
        expect(await auth.verifyToken(token)).toMatchObject({
            authTokenKind: credentialKind,
            authTokenMintedAuthority: credentialKind === "terminal" ? "account_automation" : "present_user",
        });
        const bearer = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8")) as { exp?: number };
        const lifetimeSeconds = 30 * 24 * 60 * 60;
        expect(bearer.exp).toEqual(expect.any(Number));
        expect(bearer.exp).toBeGreaterThanOrEqual(claimStartedAt + lifetimeSeconds);
        expect(bearer.exp).toBeLessThanOrEqual(claimCompletedAt + lifetimeSeconds);
        const loser = attempts.find(({ response }) => response.statusCode === 409)!;
        expect(loser.response.json()).toEqual({ error: "restore-required" });
        const account = await db.account.findUniqueOrThrow({
            where: { publicKey: privacyKit.encodeHex(new Uint8Array(winner.device.signingPublicKey)) },
            include: { AccountIdentity: true },
        });
        expect(account.encryptionMode).toBe("e2ee");
        expect(Buffer.from(account.contentPublicKey ?? [])).toEqual(Buffer.from(winner.device.contentPublicKey));
        expect(account.AccountIdentity).toMatchObject([identityWhere]);
        expect((await winner.device.complete()).statusCode).toBe(401);
        expect((await prepare("mtls-enrollment-returning-device-proof")).json()).toEqual({ error: "restore-required" });

        const nextPerson = await prepareDevice("mtls-enrollment-second-person-proof", verifiedPeer(secondCertificateEmail));
        const second = await nextPerson.complete();
        expect(second.statusCode, second.body).toBe(200);
        expect(await auth.verifyToken(second.json().token)).toMatchObject({ authTokenKind: credentialKind });
        expect(await db.accountIdentity.count({ where: { ...identityWhere, providerUserId: secondCertificateEmail } })).toBe(1);
        const baseline = await db.homeSettings.findUniqueOrThrow({ where: { id: "home" } });
        expect(baseline.values).toMatchObject({ HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_upn" });
        expect(baseline.revision).toBe(1);

        await db.homeGovernancePolicy.update({
            where: { id: "home" },
            data: { authenticationPolicy: {
                v: 1,
                enabledMethodIds: ["key_challenge", "mtls"],
                admission: "invitation_only",
                permittedAccountModes: ["e2ee"],
            } },
        });
        const closedEntry = await app.inject({ method: "POST", url: "/v1/auth/entry", payload: { v: 1, scope: { kind: "home" } } });
        expect(closedEntry.statusCode).toBe(200);
        const closedProjection = AuthEntryProjectionV1Schema.parse(closedEntry.json());
        if (closedProjection.state !== "ready" || closedProjection.scope.kind !== "home") throw new Error("expected ready Home entry");
        expect(closedProjection.actions.flatMap(action =>
            action.kind === "authenticate" && action.methodId === "mtls" ? [{ action: action.action, mode: action.mode }] : [],
        )).toEqual([{ action: "login", mode: "keyed" }]);

        // The browser round needs the address of the certificate gateway.
        if (!address) {
            await app.close();
            return;
        }

        const proof = "returning-encrypted-account-browser-proof";
        const query = new URLSearchParams({ returnTo: "happier://auth/return", proofHash: createHash("sha256").update(proof).digest("hex") });
        const start = await app.inject({ url: `/v1/auth/mtls/start?${query}` });
        expect(start.statusCode, start.body).toBe(302);
        const complete = await app.inject({ url: String(start.headers.location), headers });
        expect(complete.statusCode, complete.body).toBe(302);
        const code = new URL(String(complete.headers.location)).searchParams.get("code");
        expect(code).toEqual(expect.any(String));
        const returning = await app.inject({ method: "POST", url: "/v1/auth/mtls/claim", payload: { code, proof } });
        expect(returning.statusCode, returning.body).toBe(409);
        expect(returning.json()).toEqual({ error: "restore-required" });
        expect(await db.account.count()).toBe(originalAccountCount + 2);
        expect(await db.accountIdentity.count({ where: identityWhere })).toBe(1);

        await app.close();
    });

    it("rejects identities that do not match allowed email domains", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0",
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            AUTH_SIGNUP_PROVIDERS: "",

            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",

            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: "example.com",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: "x-happier-client-cert-email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FINGERPRINT_HEADER: "x-happier-client-cert-sha256",
        });

        const app = createTestApp();
        registerMtlsAuthRoutes(app);
        await app.ready();

        const res = await app.inject({
            method: "POST",
            url: "/v1/auth/mtls",
            headers: {
                "x-happier-client-cert-email": "alice@evil.example",
                "x-happier-client-cert-sha256": "sha256:abc123",
            },
        });

        expect(res.statusCode).toBe(403);
        expect(res.json()).toEqual({ error: "not-eligible" });

        await app.close();
    });
});
