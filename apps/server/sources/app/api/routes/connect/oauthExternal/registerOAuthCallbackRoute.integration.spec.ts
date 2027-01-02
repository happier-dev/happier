import { Response as NetworkResponse } from "undici/index.js";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";

import { db } from "@/storage/db";
import { auth } from "@/app/auth/auth";
import { createAccountSignInInTx } from "@/app/auth/accountSignIns";
import { resolveOAuthRuntimeById } from "@/app/auth/providers/identityProviderCatalog";
import { createOidcProviderModule } from "@/app/auth/providers/oidc/oidcProviderModuleFactory";
import { deploymentConfiguredOidcNetworkPolicy } from "@/app/oauth/providers/oidc/oidcDiscovery";
import { readDirectoryProvisionedIdentityCandidatesInTx } from "@/app/teams/directory/provisionedIdentityBinding";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createAppCloseTracker } from "../../../testkit/appLifecycle";
import { startOidcStubServer, type OidcStubServer } from "../../../testkit/oidcStub";
import { createExternalAuthorizeAttempt, createExternalAuthorizeUrl } from "./createExternalAuthorizeUrl";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerScopedIdentityRoutes, registerTeamIdentityRoutes } from "@/app/teams/identity/registerTeamIdentityRoutes";
import { registerOAuthCallbackRoute } from "./registerOAuthCallbackRoute";
import { connectConnectExternalRoutes } from "../connectRoutes.connectExternal";
import { resolveAuthEntry } from "@/app/auth/entry/resolveAuthEntry";
import { decryptString, encryptString } from "@/modules/encrypt";
import { inTx } from "@/storage/inTx";

const { trackApp, closeTrackedApps } = createAppCloseTracker();

async function authenticateAs(app: FastifyInstance, accountId: string): Promise<void> {
    const signInId = await inTx(tx => createAccountSignInInTx(tx, { accountId, kind: "account" }));
    const token = await auth.createToken(accountId, undefined, {
        kind: "account",
        authority: "present_user",
        signIn: { existing: signInId },
    });
    const credential = await auth.verifyToken(token);
    if (credential?.authority !== "present_user" || !credential.signIn || credential.tokenEpoch === undefined) {
        throw new Error("Missing current sign-in for fixture");
    }
    const authority = credential.authority;
    const signInIdFromCredential = credential.signIn.id;
    app.decorate("authenticate", async (request: FastifyRequest) => {
        request.userId = credential.userId;
        request.authTokenKind = credential.authTokenKind;
        request.authAuthority = authority;
        request.authSignInId = signInIdFromCredential;
        request.authTokenEpoch = credential.tokenEpoch;
    });
}

const issuerOrigin = "https://93.184.215.14";
const issuerResponse = vi.hoisted(() => vi.fn<(pathname: string) => NetworkResponse>());
vi.mock("undici/index.js", async (importOriginal) => {
    const undici = await importOriginal<typeof import("undici")>();
    return {
        ...undici,
        fetch: ((input: Parameters<typeof undici.fetch>[0], options?: Parameters<typeof undici.fetch>[1]) => {
            const url = new URL(String(input));
            if (url.origin !== issuerOrigin) return undici.fetch(input, options);
            return Promise.resolve(issuerResponse(url.pathname));
        }),
    };
});

const workosExchange = vi.hoisted(() => vi.fn());
// WorkOS is the external SDK boundary; catalog, normalization, OAuth and storage stay real.
vi.mock("@workos-inc/node", () => ({
    WorkOS: class {
        sso = {
            getAuthorizationUrl: ({ state }: { state: string }) =>
                `https://api.workos.test/sso/authorize?state=${encodeURIComponent(state)}`,
            getProfileAndToken: workosExchange,
        };
    },
}));

describe("OAuth callback provider security binding", () => {
    const originalFetch = globalThis.fetch;
    let harness: LightSqliteHarness;
    let oidc: OidcStubServer;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-oauth-binding-",
            initAuth: true,
            initEncrypt: true,
        });
        oidc = await startOidcStubServer({ includeRefreshToken: true });
    }, 120_000);

    afterEach(async () => {
        await closeTrackedApps();
        harness.resetEnv();
        globalThis.fetch = originalFetch;
        oidc.reset();
        await db.repeatKey.deleteMany();
        await db.accountIdentity.deleteMany();
        await db.teamMembership.deleteMany();
        await db.teamProvisionedIdentity.deleteMany();
        await db.account.deleteMany();
        await db.teamDirectorySource.deleteMany();
        await db.teamIdentityConnection.deleteMany();
        await db.identityProviderInstance.deleteMany();
        await db.team.deleteMany();
        await db.homeGovernancePolicy.deleteMany();
        workosExchange.mockReset();
    });

    afterAll(async () => {
        await harness.close();
        await oidc.close();
    });

    it.each(['automatic', 'prompt', 'edited_suggestion'] as const)(
        'carries %s username intent through callback, strict pending and connect finalization', async mode => {
            harness.resetEnv({
                AUTH_SIGNUP_PROVIDERS: 'okta',
                HAPPIER_WEBAPP_URL: 'https://app.example.test',
                AUTH_PROVIDERS_CONFIG_JSON: JSON.stringify([{
                    id: 'okta', type: 'oidc', displayName: 'Acme Okta', issuer: oidc.issuer, storeRefreshToken: true,
                    clientId: 'oidc_client', clientSecret: 'oidc_secret',
                    redirectUrl: 'https://api.example.test/v1/oauth/okta/callback',
                    claims: { login: 'preferred_username', email: 'email', groups: 'groups' },
                }]),
            });
            const account = await db.account.create({ data: { publicKey: 'a'.repeat(64), encryptionMode: 'plain' } });
            if (mode === 'prompt') await db.account.create({ data: { username: 'acme_user' } });
            const app = Fastify({ logger: false });
            app.setValidatorCompiler(validatorCompiler);
            app.setSerializerCompiler(serializerCompiler);
            trackApp(app);
            // Only the authenticated HTTP principal and external OIDC service are boundaries.
            await authenticateAs(app, account.id);
            const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as Parameters<typeof connectConnectExternalRoutes>[0];
            connectConnectExternalRoutes(typed);
            registerOAuthCallbackRoute(typed);
            const runtime = (await resolveOAuthRuntimeById(process.env, 'okta'))!;
            const authorizeUrl = await createExternalAuthorizeUrl({
                flow: 'connect', providerId: 'okta', provider: runtime.provider, reference: runtime.reference,
                env: process.env, userId: account.id, connectFinalization: 'credential_adoption_v1',
            });
            const authorized = await fetch(authorizeUrl!, { redirect: 'manual' });
            const callback = new URL(authorized.headers.get('location')!);
            const response = await app.inject({ method: 'GET', url: `${callback.pathname}${callback.search}` });
            const redirect = new URL(response.headers.location as string);
            expect(redirect.searchParams.get('status')).toBe(mode === 'prompt' ? 'username_required' : 'connected');
            const continuation = await db.repeatKey.findUniqueOrThrow({ where: { key: redirect.searchParams.get('pending')! } });
            const pending = JSON.parse(continuation.value);
            expect.soft(Object.hasOwn(pending, 'accessTokenEnc')).toBe(false);
            expect(typeof pending.refreshTokenEnc).toBe('string');

            const username = mode === 'automatic' ? 'acme_user' : 'chosen_user';
            const finalized = await app.inject({ method: 'POST', url: '/v1/connect/external/okta/finalize',
                payload: { pending: redirect.searchParams.get('pending'), username } });
            expect(finalized.statusCode, finalized.body).toBe(200);
            expect(await db.account.findUniqueOrThrow({ where: { id: account.id },
                select: { username: true, usernameAutoFillEnabled: true } }))
                .toEqual({ username, usernameAutoFillEnabled: mode === 'automatic' });
            const identity = await db.accountIdentity.findFirstOrThrow({ where: { accountId: account.id, provider: 'okta' } });
            expect(decryptString(['user', account.id, 'okta', 'refresh_token'], identity.token!)).toBe('rt_1');
        },
    );


    it.each([
        {
            field: "purpose",
            state: {
                purpose: "account_encryption_first_key" as const,
                userId: "account-1",
                proofHash: "a".repeat(64),
                requestDigest: `aemrb1_${"A".repeat(43)}`,
            },
        },
        {
            field: "Account",
            state: {
                purpose: "account_password_enrollment" as const,
                userId: "account-2",
                proofHash: "a".repeat(64),
                requestDigest: "A".repeat(43),
            },
        },
        {
            field: "proof hash",
            state: {
                purpose: "account_password_enrollment" as const,
                userId: "account-1",
                proofHash: "b".repeat(64),
                requestDigest: "A".repeat(43),
            },
        },
        {
            field: "request digest",
            state: {
                purpose: "account_password_enrollment" as const,
                userId: "account-1",
                proofHash: "a".repeat(64),
                requestDigest: `${"A".repeat(42)}Q`,
            },
        },
    ])("consumes an Account-security attempt whose signed-state $field was replaced before code exchange", async ({ state: replacement }) => {
        const config = {
            id: "okta", type: "oidc", displayName: "Acme Okta",
            issuer: oidc.issuer, clientId: "oidc_client", clientSecret: "oidc_secret",
            redirectUrl: "https://api.example.test/v1/oauth/okta/callback",
        };
        harness.resetEnv({
            AUTH_SIGNUP_PROVIDERS: "okta",
            AUTH_PROVIDERS_CONFIG_JSON: JSON.stringify([config]),
            HAPPIER_WEBAPP_URL: "https://app.example.test",
        });
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        trackApp(app);
        registerOAuthCallbackRoute(app.withTypeProvider<ZodTypeProvider>());
        const { provider, reference } = (await resolveOAuthRuntimeById(process.env, "okta"))!;
        const attempt = await createExternalAuthorizeAttempt({
            flow: "auth",
            providerId: "okta",
            provider,
            reference,
            env: process.env,
            publicKeyHex: null,
            proofHash: "a".repeat(64),
            purpose: "account_password_enrollment",
            userId: "account-1",
            requestDigest: "A".repeat(43),
        });
        expect(attempt).not.toBeNull();
        const tamperedState = await auth.createOauthStateToken({
            flow: "auth",
            provider: "okta",
            sid: attempt!.attemptId,
            publicKey: null,
            ...replacement,
        });
        const network = vi.fn(originalFetch);
        globalThis.fetch = network;

        const response = await app.inject({
            method: "GET",
            url: `/v1/oauth/okta/callback?state=${encodeURIComponent(tamperedState)}&code=code`,
        });

        expect(response.statusCode).toBe(302);
        expect(new URL(response.headers.location as string).searchParams.get("error")).toBe("invalid_state");
        expect(network).not.toHaveBeenCalled();
        expect(await db.repeatKey.count()).toBe(0);
        expect(await db.account.count()).toBe(0);
        expect(await db.accountIdentity.count()).toBe(0);
    });

    it("consumes a Team-admission attempt whose signed state lost its exact purpose before code exchange", async () => {
        const config = {
            id: "okta", type: "oidc", displayName: "Acme Okta",
            issuer: oidc.issuer, clientId: "oidc_client", clientSecret: "oidc_secret",
            redirectUrl: "https://api.example.test/v1/oauth/okta/callback",
        };
        harness.resetEnv({
            AUTH_SIGNUP_PROVIDERS: "okta",
            AUTH_PROVIDERS_CONFIG_JSON: JSON.stringify([config]),
            HAPPIER_WEBAPP_URL: "https://app.example.test",
        });
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        trackApp(app);
        registerOAuthCallbackRoute(app.withTypeProvider<ZodTypeProvider>());
        const { provider, reference } = (await resolveOAuthRuntimeById(process.env, "okta"))!;
        const attempt = await createExternalAuthorizeAttempt({
            flow: "auth",
            providerId: "okta",
            provider,
            reference,
            env: process.env,
            publicKeyHex: "a".repeat(64),
            proofHash: null,
            purpose: "team_admission",
        });
        expect(attempt).not.toBeNull();
        const replacedState = await auth.createOauthStateToken({
            flow: "auth",
            provider: "okta",
            sid: attempt!.attemptId,
            publicKey: "a".repeat(64),
        });
        const network = vi.fn(originalFetch);
        globalThis.fetch = network;

        const response = await app.inject({
            method: "GET",
            url: `/v1/oauth/okta/callback?state=${encodeURIComponent(replacedState)}&code=code`,
        });

        expect(response.statusCode).toBe(302);
        expect(new URL(response.headers.location as string).searchParams.get("error")).toBe("invalid_state");
        expect(network).not.toHaveBeenCalled();
        expect(await db.repeatKey.count()).toBe(0);
        expect(await db.account.count()).toBe(0);
        expect(await db.accountIdentity.count()).toBe(0);
    });

    it("rejects JIT admission when its server-held source no longer names the consumed OAuth attempt", async () => {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
            HAPPIER_WEBAPP_URL: "https://app.example.test",
        });
        const team = await db.team.create({ data: { name: "Exact JIT attempt", admissionMode: "jit" } });
        await db.homeGovernancePolicy.create({ data: {
            id: "home",
            teamProviderPolicy: {
                v: 1,
                allowedTeamProviderKinds: ["oidc"],
                teamJitAllowed: true,
                approvedGitHubEnterpriseOrigins: [],
            },
        } });
        const providerRow = await db.identityProviderInstance.create({ data: {
            ownerTeamId: team.id,
            kind: "oidc",
            displayName: "Exact JIT SSO",
            enabled: true,
            firstEnabledAt: new Date(),
            config: {
                v: 1,
                kind: "oidc",
                issuer: oidc.issuer,
                clientId: "oidc_client",
                clientAuthenticationMethod: "client_secret_post",
                scopes: "openid",
                httpTimeoutSeconds: 30,
                claims: { login: "preferred_username", email: "email", groups: "groups" },
                allow: { usersAllowlist: [], emailDomains: [], groupsAny: [], groupsAll: [] },
                fetchUserInfo: false,
                storeRefreshToken: false,
                ui: { buttonColor: null, iconHint: null },
            },
        } });
        await db.identityProviderInstance.update({ where: { id: providerRow.id }, data: {
            encryptedSecrets: encryptString(
                ["storage", "identity_provider_instance", providerRow.id, "oidc", "secrets", "v1"],
                JSON.stringify({ v: 1, kind: "oidc", clientSecret: "oidc_secret" }),
            ),
        } });
        const connection = await db.teamIdentityConnection.create({ data: {
            teamId: team.id,
            providerInstanceId: providerRow.id,
            enabled: true,
            firstEnabledAt: new Date(),
            externalReference: { v: 1, kind: "oidc" },
            settings: { v: 1, kind: "oidc", allowedUsers: [], allowedEmailDomains: [], groupsAny: [], groupsAll: [] },
        } });
        const runtime = await resolveOAuthRuntimeById(process.env, providerRow.id, { kind: "team", teamId: team.id });
        expect(runtime).not.toBeNull();
        // Attempt creation needs a real OIDC authorize URL, but this test's
        // managed runtime correctly rejects loopback HTTP. Reuse the
        // deployment-configured test boundary, whose explicit authority is
        // exactly what permits the local OIDC stub, while retaining the
        // managed runtime reference that the callback must bind.
        const testOidcConfig = {
            id: providerRow.id,
            type: "oidc" as const,
            displayName: "Exact JIT SSO",
            issuer: oidc.issuer,
            clientId: "oidc_client",
            clientSecret: "oidc_secret",
            clientAuthenticationMethod: "client_secret_post" as const,
            redirectUrl: `https://home.example.test/v1/oauth/${providerRow.id}/callback`,
            scopes: "openid",
            httpTimeoutSeconds: 30,
            claims: { login: "preferred_username", email: "email", groups: "groups" },
            allow: { usersAllowlist: [], emailDomains: [], groupsAny: [], groupsAll: [] },
            fetchUserInfo: false,
            storeRefreshToken: false,
            ui: { buttonColor: null, iconHint: null },
        };
        const testProvider = createOidcProviderModule(
            testOidcConfig,
            runtime!.reference.runtimeFingerprint,
            deploymentConfiguredOidcNetworkPolicy(testOidcConfig),
        ).oauth!;
        const attempt = await createExternalAuthorizeAttempt({
            flow: "auth",
            providerId: providerRow.id,
            provider: testProvider,
            reference: runtime!.reference,
            env: process.env,
            publicKeyHex: null,
            proofHash: "a".repeat(64),
            purpose: "team_admission",
            connection: { id: connection.id, revision: connection.revision },
            admission: {
                kind: "team_jit_identity",
                teamId: team.id,
                providerId: providerRow.id,
                connectionId: connection.id,
                connectionRevision: connection.revision,
                admissionMode: "jit",
            },
        });
        expect(attempt).not.toBeNull();
        const attemptRow = await db.repeatKey.findUniqueOrThrow({ where: { key: `oauth_state_${attempt!.attemptId}` } });
        const attemptValue = JSON.parse(attemptRow.value);
        await db.repeatKey.update({ where: { key: attemptRow.key }, data: { value: JSON.stringify({
            ...attemptValue,
            securityBinding: {
                ...attemptValue.securityBinding,
                admission: { ...attemptValue.securityBinding.admission, authAttemptId: "different-attempt" },
            },
        }) } });
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        trackApp(app);
        registerOAuthCallbackRoute(app.withTypeProvider<ZodTypeProvider>());
        const network = vi.fn(originalFetch);
        globalThis.fetch = network;
        const state = new URL(attempt!.url).searchParams.get("state")!;

        const response = await app.inject({ method: "GET", url:
            `/v1/oauth/${providerRow.id}/callback?state=${encodeURIComponent(state)}&code=code`,
        });

        expect(response.statusCode).toBe(302);
        expect(new URL(response.headers.location as string).searchParams.get("error")).toBe("invalid_state");
        expect(network).not.toHaveBeenCalled();
        expect(await db.repeatKey.count()).toBe(0);
        expect(await db.account.count()).toBe(0);
        expect(await db.accountIdentity.count()).toBe(0);
        expect(await db.teamMembership.count()).toBe(0);
    });

    it.each([
        { outcome: "exact", error: null },
        { outcome: "wrong_org", error: "workos_organization_mismatch" },
        { outcome: "wrong_connection", error: "workos_connection_mismatch" },
        { outcome: "changed_during_exchange", error: "auth_provider_configuration_changed" },
        { outcome: "changed_before_finalize", error: null },
        { outcome: "changed_before_start", error: "auth_provider_configuration_changed" },
        { outcome: "wrong_local_connection", error: "auth_provider_configuration_changed" },
    ])("binds Home company sign-in to its exact current connection ($outcome)", async ({ outcome, error }) => {
        harness.resetEnv({ HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
            HAPPIER_WEBAPP_URL: "https://app.example.test", WORKOS_API_KEY: "sk_test", WORKOS_CLIENT_ID: "client_test" });
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const providerRow = await db.identityProviderInstance.create({ data: {
            ownerTeamId: null, kind: "workos_sso", displayName: "Company Home", enabled: true,
            firstEnabledAt: new Date(), config: { v: 1, kind: "workos_sso" },
        } });
        const connection = await db.teamIdentityConnection.create({ data: {
            teamId: null, providerInstanceId: providerRow.id, enabled: true,
            externalReference: { v: 1, kind: "workos_sso", organizationId: "org_home", connectionId: "conn_home" },
            settings: { v: 1, kind: "workos_sso" },
        } });
        const runtime = await resolveOAuthRuntimeById(process.env, providerRow.id);
        expect(runtime).not.toBeNull();
        if (outcome === "changed_before_start") {
            await db.teamIdentityConnection.update({ where: { id: connection.id }, data: { revision: { increment: 1 } } });
            await expect(createExternalAuthorizeUrl({ flow: "connect", providerId: providerRow.id,
                provider: runtime!.provider, reference: runtime!.reference, env: process.env, userId: account.id,
                connectFinalization: "credential_adoption_v1" })).rejects.toThrow("auth_provider_configuration_changed");
            expect(await db.repeatKey.count()).toBe(0);
            expect(workosExchange).not.toHaveBeenCalled();
            return;
        }
        const url = await createExternalAuthorizeUrl({ flow: "connect", providerId: providerRow.id,
            provider: runtime!.provider, reference: runtime!.reference, env: process.env, userId: account.id,
            connectFinalization: "credential_adoption_v1" });
        if (outcome === "wrong_local_connection") {
            const attempt = await db.repeatKey.findFirstOrThrow();
            const value = JSON.parse(attempt.value);
            await db.repeatKey.update({ where: { key: attempt.key }, data: { value: JSON.stringify({ ...value,
                securityBinding: { ...value.securityBinding, connection: { id: "another-local-connection", revision: connection.revision } },
            }) } });
        }
        workosExchange.mockImplementationOnce(async () => {
            if (outcome === "changed_during_exchange") {
                await db.teamIdentityConnection.update({ where: { id: connection.id }, data: { revision: { increment: 1 }, enabled: false } });
            }
            return { accessToken: "ephemeral", profile: { id: "profile_home", email: "person@example.test",
                organizationId: outcome === "wrong_org" ? "org_other" : "org_home",
                connectionId: outcome === "wrong_connection" ? "conn_other" : "conn_home",
                role: "owner", roles: ["admin"], groups: ["everyone"], rawAttributes: { privileged: true } } };
        });
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        trackApp(app);
        // The authenticated HTTP adapter is the system boundary; linking, policy and storage stay real.
        await authenticateAs(app, account.id);
        const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as Parameters<typeof connectConnectExternalRoutes>[0];
        connectConnectExternalRoutes(typed);
        registerOAuthCallbackRoute(typed);
        const response = await app.inject({ method: "GET", url:
            `/v1/oauth/${providerRow.id}/callback?state=${encodeURIComponent(new URL(url!).searchParams.get("state")!)}&code=code` });
        const redirect = new URL(response.headers.location as string);
        expect(redirect.searchParams.get("error")).toBe(error);
        if (error === null) {
            const pending = await db.repeatKey.findUniqueOrThrow({ where: { key: redirect.searchParams.get("pending")! } });
            expect(JSON.parse(pending.value)).toMatchObject({
                securityBinding: { provider: runtime!.reference, connection: { id: connection.id, revision: connection.revision }, admission: null, purpose: null },
                userId: account.id,
            });
            expect(JSON.parse(pending.value)).not.toHaveProperty("accessTokenEnc");
        } else {
            expect(await db.repeatKey.count()).toBe(0);
        }
        expect(await db.account.count()).toBe(1);
        expect(await db.accountIdentity.count()).toBe(0);
        expect((await db.account.findUniqueOrThrow({ where: { id: account.id } })).homeRole).toBe("member");
        expect(await db.teamMembership.count()).toBe(0);
        if (error === null) {
            if (outcome === "changed_before_finalize") {
                await db.teamIdentityConnection.update({ where: { id: connection.id }, data: { revision: { increment: 1 } } });
            } else {
                const mailboxPeer = await db.account.create({ data: { encryptionMode: "plain" } });
                await db.accountIdentity.create({ data: {
                    accountId: mailboxPeer.id, provider: providerRow.id, providerUserId: "profile_other",
                    providerLogin: "person@example.test", profile: { email: "person@example.test" },
                } });
            }
            const finalized = await app.inject({ method: "POST", url: `/v1/connect/external/${providerRow.id}/finalize`,
                payload: { pending: redirect.searchParams.get("pending"), username: "companyperson" } });
            if (outcome === "changed_before_finalize") {
                expect(finalized.statusCode, finalized.body).toBe(409);
                expect(finalized.json()).toEqual({ error: "auth_provider_configuration_changed" });
                expect(await db.accountIdentity.count()).toBe(0);
            } else {
                expect(finalized.statusCode, finalized.body).toBe(200);
                const linked = await db.accountIdentity.findFirstOrThrow({ where: { accountId: account.id, provider: providerRow.id } });
                expect(linked).toMatchObject({ providerUserId: "profile_home", providerLogin: "person@example.test" });
                expect(linked.profile).not.toHaveProperty("roles");
                expect(linked.profile).not.toHaveProperty("groups");
                expect(linked.profile).not.toHaveProperty("rawAttributes");
                expect(await db.accountIdentity.count()).toBe(2);
                expect(await db.account.count()).toBe(2);
            }
            expect((await db.account.findUniqueOrThrow({ where: { id: account.id } })).homeRole).toBe("member");
            expect(await db.teamMembership.count()).toBe(0);
        }
    });

    it.each(["", "?desktopCallbackScheme=happier"])(
        "returns the bounded OIDC client authentication failure to a saved Home connection (%s)",
        async (returnScheme) => {
            harness.resetEnv({ HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
                HAPPIER_WEBAPP_URL: "https://home.example.test/private" });
            const owner = await db.account.create({ data: { homeRole: "owner" } });
            const provider = await db.identityProviderInstance.create({ data: {
                kind: "oidc", displayName: "Company OpenID", enabled: true, firstEnabledAt: new Date(),
                config: { v: 1, kind: "oidc", issuer: issuerOrigin, clientId: "fixture-client",
                    clientAuthenticationMethod: "client_secret_post", scopes: "openid", httpTimeoutSeconds: 30,
                    claims: { login: "preferred_username", email: "email", groups: "groups" },
                    allow: { usersAllowlist: [], emailDomains: [], groupsAny: [], groupsAll: [] },
                    fetchUserInfo: false, storeRefreshToken: false, ui: { buttonColor: null, iconHint: null } },
            } });
            await db.identityProviderInstance.update({ where: { id: provider.id }, data: {
                encryptedSecrets: encryptString(["storage", "identity_provider_instance", provider.id, "oidc", "secrets", "v1"],
                    JSON.stringify({ v: 1, kind: "oidc", clientSecret: "fixture-secret" })),
            } });
            const connection = await db.teamIdentityConnection.create({ data: {
                providerInstanceId: provider.id,
                externalReference: { v: 1, kind: "oidc" },
                settings: { v: 1, kind: "oidc", allowedUsers: [], allowedEmailDomains: [], groupsAny: [], groupsAll: [] },
            } });
            issuerResponse.mockReset().mockImplementation(path => {
                if (path === "/.well-known/openid-configuration") return NetworkResponse.json({
                    issuer: issuerOrigin, authorization_endpoint: `${issuerOrigin}/authorize`,
                    token_endpoint: `${issuerOrigin}/token`, jwks_uri: `${issuerOrigin}/jwks`,
                    response_types_supported: ["code"], code_challenge_methods_supported: ["S256"],
                });
                if (path === "/token") return NetworkResponse.json(
                    { error: "invalid_client", error_description: "fixture private detail" },
                    { status: 401 },
                );
                throw new Error("Unexpected issuer endpoint");
            });
            await withAuthenticatedTestApp(app => {
                registerScopedIdentityRoutes(app, {}, "home");
                registerOAuthCallbackRoute(app);
            }, async app => {
                const start = await app.inject({
                    method: "POST", url: `/v1/home/identity/connections/test/start${returnScheme}`,
                    headers: { "x-test-user-id": owner.id },
                    payload: { v: 1, connectionId: connection.id, expectedRevision: connection.revision },
                });
                expect(start.statusCode, start.body).toBe(200);
                const authorize = new URL(start.json().authorizeUrl);
                const query = new URLSearchParams({ state: authorize.searchParams.get("state")!, code: "fixture-code" });
                const callback = await app.inject({ method: "GET", url: `/v1/oauth/${provider.id}/callback?${query}` });
                expect(callback.statusCode).toBe(302);
                expect(issuerResponse).toHaveBeenCalledWith("/token");
                expect(issuerResponse).not.toHaveBeenCalledWith("/jwks");
                const destination = new URL(callback.headers.location as string);
                expect(destination.protocol).toBe(returnScheme ? "happier:" : "https:");
                expect(destination.pathname).toContain(`/sign-in-providers/connections/${connection.id}`);
                expect(Object.fromEntries(destination.searchParams)).toMatchObject({
                    purpose: "identity_connection_test", error: "oidc_client_authentication_failed",
                });
                expect(destination.href).not.toContain("fixture");
                expect(destination.searchParams.has("resultHandle")).toBe(false);
                expect((await db.teamIdentityConnection.findUniqueOrThrow({ where: { id: connection.id } })).lastSuccessfulTestAt)
                    .toBeNull();
            });
        },
    );

    it("returns an installed Team connection Test and settles it only for the initiating Account", async () => {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
            HAPPIER_WEBAPP_URL: "https://home.example.test/private",
            WORKOS_API_KEY: "sk_test",
            WORKOS_CLIENT_ID: "client_test",
        });
        const initiator = await db.account.create({ data: {} });
        const otherAdmin = await db.account.create({ data: {} });
        const team = await db.team.create({ data: { name: "Company" } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: initiator.id, role: "owner" },
            { teamId: team.id, accountId: otherAdmin.id, role: "owner" },
        ] });
        await db.homeGovernancePolicy.create({ data: {
            id: "home",
            teamProviderPolicy: { v: 1, allowedTeamProviderKinds: ["workos_sso"], teamJitAllowed: false, approvedGitHubEnterpriseOrigins: [] },
        } });
        const provider = await db.identityProviderInstance.create({ data: {
            ownerTeamId: team.id, kind: "workos_sso", displayName: "Company SSO", enabled: true,
            firstEnabledAt: new Date(), config: { v: 1, kind: "workos_sso" },
        } });
        const connection = await db.teamIdentityConnection.create({ data: {
            teamId: team.id, providerInstanceId: provider.id, enabled: true,
            externalReference: { v: 1, kind: "workos_sso", organizationId: "org_exact", connectionId: "conn_exact" },
            settings: { v: 1, kind: "workos_sso" },
        } });
        workosExchange.mockResolvedValue({
            accessToken: "ephemeral", profile: { id: "profile_exact", email: "person@example.test",
                organizationId: "org_exact", connectionId: "conn_exact" },
        });
        await withAuthenticatedTestApp(app => {
            registerTeamIdentityRoutes(app);
            registerOAuthCallbackRoute(app);
        }, async app => {
            const target = { v: 1, teamId: team.id, connectionId: connection.id };
            const browserTest = async (schemeQuery: string) => {
                const start = await app.inject({
                    method: "POST", url: `/v1/teams/identity/connections/test/start${schemeQuery}`,
                    headers: { "x-test-user-id": initiator.id },
                    payload: { ...target, expectedRevision: connection.revision },
                });
                expect(start.statusCode).toBe(200);
                const authorize = new URL(start.json().authorizeUrl);
                const query = new URLSearchParams({ state: authorize.searchParams.get("state")!, code: "code" });
                const callback = await app.inject({ method: "GET", url: `/v1/oauth/${provider.id}/callback?${query}` });
                expect(callback.statusCode).toBe(302);
                return new URL(callback.headers.location as string);
            };
            const finish = (actorAccountId: string, address: URL) => app.inject({
                method: "POST",
                url: "/v1/teams/identity/connections/test/consume",
                headers: { "x-test-user-id": actorAccountId },
                payload: { ...target, resultHandle: address.searchParams.get("resultHandle") },
            });

            const web = await browserTest("");
            expect(web.origin).toBe("https://home.example.test");
            expect(web.pathname).toContain("/private/settings/teams/");
            const refusedScheme = await browserTest("?desktopCallbackScheme=unregistered");
            expect(refusedScheme.origin).toBe(web.origin);

            const native = await browserTest("?desktopCallbackScheme=happier");
            expect.soft(native.protocol).toBe("happier:");
            expect.soft(native.pathname).toMatch(/^\/settings\/teams\//);
            expect(native.searchParams.get("purpose")).toBe("identity_connection_test");
            const refused = await finish(otherAdmin.id, native);
            expect(refused.json()).toMatchObject({ error: "identity_connection_test_invalid" });
            expect((await db.teamIdentityConnection.findUniqueOrThrow({ where: { id: connection.id } })).lastSuccessfulTestAt)
                .toBeNull();

            const retry = await browserTest("?desktopCallbackScheme=happier");
            expect((await finish(initiator.id, retry)).statusCode).toBe(200);
            expect((await db.teamIdentityConnection.findUniqueOrThrow({ where: { id: connection.id } })).lastSuccessfulTestAt)
                .toBeInstanceOf(Date);
        });
    });

    it.each(["home", "team"] as const)("refuses a %s WorkOS binding changed during the external exchange before writing a test result", async (scope) => {
        harness.resetEnv({ HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
            HAPPIER_WEBAPP_URL: "https://app.example.test", WORKOS_API_KEY: "sk_test", WORKOS_CLIENT_ID: "client_test" });
        const team = scope === "team" ? await db.team.create({ data: { name: "Company" } }) : null;
        const providerRow = await db.identityProviderInstance.create({ data: {
            ownerTeamId: team?.id ?? null, kind: "workos_sso", displayName: "Company SSO", enabled: true,
            firstEnabledAt: new Date(), config: { v: 1, kind: "workos_sso" },
        } });
        const connection = await db.teamIdentityConnection.create({ data: {
            teamId: team?.id ?? null, providerInstanceId: providerRow.id, enabled: true,
            externalReference: { v: 1, kind: "workos_sso", organizationId: "org_exact", connectionId: "conn_exact" },
            settings: { v: 1, kind: "workos_sso" },
        } });
        const runtime = (await resolveOAuthRuntimeById(process.env, providerRow.id,
            team ? { kind: "team", teamId: team.id } : { kind: "home" }, "identity_connection_test"))!;
        expect(runtime).not.toBeNull();
        const url = await createExternalAuthorizeUrl({ flow: "connect", providerId: providerRow.id,
            provider: runtime.provider, reference: runtime.reference, env: process.env, userId: "test-initiator",
            purpose: "identity_connection_test", connection: { id: connection.id, revision: connection.revision } });
        workosExchange.mockImplementationOnce(async () => {
            await db.teamIdentityConnection.update({ where: { id: connection.id }, data: { revision: { increment: 1 }, enabled: false } });
            return { accessToken: "ephemeral", profile: { id: "profile_exact", email: "person@example.test",
                organizationId: "org_exact", connectionId: "conn_exact" } };
        });
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        trackApp(app);
        registerOAuthCallbackRoute(app.withTypeProvider<ZodTypeProvider>());
        const response = await app.inject({ method: "GET", url:
            `/v1/oauth/${providerRow.id}/callback?state=${encodeURIComponent(new URL(url!).searchParams.get("state")!)}&code=code` });
        expect(new URL(response.headers.location as string).searchParams.get("error")).toBe("auth_provider_configuration_changed");
        expect(await db.repeatKey.count()).toBe(0);
        expect(await db.account.count()).toBe(0);
        expect(await db.accountIdentity.count()).toBe(0);
        expect(await db.teamMembership.count()).toBe(0);
    });

    it.each(["idp_exact", null])("binds WorkOS provisioned admission only by its exact IdP subject (%s)", async (idpId) => {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
            HAPPIER_WEBAPP_URL: "https://app.example.test",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_TEAMS__ENABLED: "1",
            WORKOS_API_KEY: "sk_test",
            WORKOS_CLIENT_ID: "client_test",
        });
        const team = await db.team.create({ data: { name: "Provisioned Team", admissionMode: "provisioned" } });
        const providerRow = await db.identityProviderInstance.create({ data: {
            ownerTeamId: team.id, kind: "workos_sso", displayName: "SSO", enabled: true,
            firstEnabledAt: new Date(), config: { v: 1, kind: "workos_sso" },
        } });
        const connection = await db.teamIdentityConnection.create({ data: {
            teamId: team.id, providerInstanceId: providerRow.id, enabled: true, firstEnabledAt: new Date(),
            externalReference: { v: 1, kind: "workos_sso", organizationId: "org_exact", connectionId: "conn_exact" },
            settings: { v: 1, kind: "workos_sso" },
        } });
        const source = await db.teamDirectorySource.create({ data: {
            teamId: team.id, kind: "workos_directory", state: "active", displayName: "Directory",
            externalSourceKey: "directory_exact", bindingConfig: { v: 1, kind: "workos_directory" },
            teamIdentityConnectionId: connection.id,
            activeReconcileRunId: null,
            lastSuccessAt: new Date("2026-09-07T10:01:00.000Z"),
            lastFullReconcileAt: new Date("2026-09-07T10:01:00.000Z"),
        } });
        const matchingPerson = await db.teamProvisionedIdentity.create({ data: {
            teamId: team.id, directorySourceId: source.id, externalUserId: "directory_user_exact",
            externalSubjectId: "idp_exact", state: "active", lastSeenReconcileRunId: "complete-run",
        } });
        // A Profile ID is a different namespace. Matching it must never select this person.
        await db.teamProvisionedIdentity.create({ data: {
            teamId: team.id, directorySourceId: source.id, externalUserId: "directory_user_other",
            externalSubjectId: "profile_exact", state: "active", lastSeenReconcileRunId: "complete-run",
        } });
        await expect(inTx((tx) => readDirectoryProvisionedIdentityCandidatesInTx(tx, {
            teamId: team.id,
            match: {
                kind: "workos_directory",
                teamIdentityConnectionId: connection.id,
                externalSubjectId: "idp_exact",
            },
        }))).resolves.toEqual([{ id: matchingPerson.id, directorySourceId: source.id, boundAccountId: null }]);
        workosExchange.mockResolvedValue({ accessToken: "ephemeral", profile: {
            id: "profile_exact", idpId, email: "person@example.test",
            organizationId: "org_exact", connectionId: "conn_exact",
        } });
        const resolved = await resolveOAuthRuntimeById(process.env, providerRow.id, { kind: "team", teamId: team.id });
        expect(resolved).not.toBeNull();
        const url = await createExternalAuthorizeUrl({
            flow: "auth", providerId: providerRow.id, provider: resolved!.provider, reference: resolved!.reference,
            env: process.env, purpose: "team_admission", connection: { id: connection.id, revision: connection.revision },
            publicKeyHex: "a".repeat(64), proofHash: null,
        });
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        trackApp(app);
        registerOAuthCallbackRoute(app.withTypeProvider<ZodTypeProvider>());
        const response = await app.inject({ method: "GET", url:
            `/v1/oauth/${providerRow.id}/callback?state=${encodeURIComponent(new URL(url!).searchParams.get("state")!)}&code=code`,
        });
        expect(response.statusCode).toBe(302);
        const redirect = new URL(response.headers.location as string);
        expect(redirect.searchParams.get("error")).toBeNull();
        const pending = await db.repeatKey.findUniqueOrThrow({ where: { key: redirect.searchParams.get("pending")! } });
        const value = JSON.parse(pending.value);
        expect(value.securityBinding.admission).toEqual(idpId ? {
            kind: "team_provisioned_identity", teamId: team.id, providerId: providerRow.id,
            connectionId: connection.id, connectionRevision: connection.revision,
            admissionMode: "provisioned", provisionedIdentityId: matchingPerson.id,
        } : null);

        // Without a key of their own yet, the person is offered the Account kinds this Team's
        // admission can create, or told that the Team does not admit them.
        const keylessUrl = await createExternalAuthorizeUrl({
            flow: "auth", providerId: providerRow.id, provider: resolved!.provider, reference: resolved!.reference,
            env: process.env, purpose: "team_admission", connection: { id: connection.id, revision: connection.revision },
            publicKeyHex: null, proofHash: "a".repeat(64),
        });
        const keylessResponse = await app.inject({ method: "GET", url:
            `/v1/oauth/${providerRow.id}/callback?state=${encodeURIComponent(new URL(keylessUrl!).searchParams.get("state")!)}&code=code`,
        });
        const answer = new URL(keylessResponse.headers.location as string).searchParams;
        expect({ error: answer.get("error"), modes: answer.get("provisioningModes"), pending: answer.has("pending") }).toEqual(idpId
            ? { error: null, modes: "plain,e2ee", pending: true }
            : { error: "team_authentication_required", modes: null, pending: false });
        expect(await db.account.count()).toBe(0);
        expect(await db.accountIdentity.count()).toBe(0);
        expect(await db.teamMembership.count()).toBe(0);
    });
    it.each([
        { subject: "idp_exact", admitted: true, cancel: false },
        { subject: "idp_someone_else", admitted: false, cancel: false },
        { subject: "idp_exact", admitted: true, cancel: true },
    ])("lets a signed-in existing Account join a provisioned Team through the offered connect ($subject, cancel=$cancel)", async ({ subject, admitted, cancel }) => {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
            HAPPIER_WEBAPP_URL: "https://app.example.test",
            HAPPIER_FEATURE_TEAMS__ENABLED: "1",
            WORKOS_API_KEY: "sk_test",
            WORKOS_CLIENT_ID: "client_test",
        });
        const team = await db.team.create({ data: { name: "Provisioned Team", admissionMode: "provisioned" } });
        const providerRow = await db.identityProviderInstance.create({ data: {
            ownerTeamId: team.id, kind: "workos_sso", displayName: "Company SSO", enabled: true,
            firstEnabledAt: new Date(), config: { v: 1, kind: "workos_sso" },
        } });
        const connection = await db.teamIdentityConnection.create({ data: {
            teamId: team.id, providerInstanceId: providerRow.id, enabled: true, firstEnabledAt: new Date(),
            externalReference: { v: 1, kind: "workos_sso", organizationId: "org_exact", connectionId: "conn_exact" },
            settings: { v: 1, kind: "workos_sso" },
        } });
        const source = await db.teamDirectorySource.create({ data: {
            teamId: team.id, kind: "workos_directory", state: "active", displayName: "Directory",
            externalSourceKey: "directory_exact", bindingConfig: { v: 1, kind: "workos_directory" },
            teamIdentityConnectionId: connection.id,
            activeReconcileRunId: null,
            lastSuccessAt: new Date("2026-09-07T10:01:00.000Z"),
            lastFullReconcileAt: new Date("2026-09-07T10:01:00.000Z"),
        } });
        const person = await db.teamProvisionedIdentity.create({ data: {
            teamId: team.id, directorySourceId: source.id, externalUserId: "directory_user_exact",
            externalSubjectId: "idp_exact", state: "active", lastSeenReconcileRunId: "complete-run",
        } });
        // An ordinary Home Account that signed in with another method before the Team existed.
        const account = await db.account.create({ data: { publicKey: "b".repeat(64), encryptionMode: "plain" } });

        if (cancel) await db.account.create({ data: { username: "person" } });

        const entry = await resolveAuthEntry(
            { v: 1, scope: { kind: "team", teamId: team.id } },
            { env: process.env, principal: { accountId: account.id } },
        );
        if (entry.state !== "admission_required") throw new Error(`expected admission, got ${JSON.stringify(entry)}`);
        expect(entry.actions).toContainEqual(expect.objectContaining({
            kind: "authenticate", methodId: providerRow.id, action: "connect", origin: "team",
        }));

        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        trackApp(app);
        await authenticateAs(app, account.id);
        const typed = app.withTypeProvider<ZodTypeProvider>() as any;
        connectConnectExternalRoutes(typed);
        registerOAuthCallbackRoute(typed);
        await app.ready();

        const scheme = cancel ? undefined : "happier";
        const start = await app.inject({ method: "GET", url: `/v1/connect/external/${providerRow.id}/params?${new URLSearchParams({
            purpose: "team_admission", origin: "team", teamId: team.id, connectionId: connection.id,
            ...(scheme ? { desktopCallbackScheme: scheme } : {}),
        }).toString()}` });
        expect(start.statusCode, start.body).toBe(200);
        expect(start.json()).not.toHaveProperty("desktopAttemptId");
        workosExchange.mockResolvedValue({ accessToken: "ephemeral", profile: {
            id: `profile_${subject}`, idpId: subject, email: "person@example.test",
            organizationId: "org_exact", connectionId: "conn_exact",
        } });
        const state = new URL(start.json().url).searchParams.get("state")!;
        const callback = await app.inject({ method: "GET", url:
            `/v1/oauth/${providerRow.id}/callback?state=${encodeURIComponent(state)}&code=code`,
        });
        expect(callback.statusCode).toBe(302);
        const address = new URL(callback.headers.location as string);
        expect(address.protocol).toBe(scheme ? "happier:" : "https:");
        if (scheme) {
            expect(address.hostname).toBe("oauth");
            expect(address.pathname).toBe(`/${providerRow.id}`);
        }
        const result = address.searchParams;
        const pending = result.get("pending");
        expect(pending).toBeTruthy();

        if (cancel) {
            expect(result.get("status")).toBe("username_required");
            const cancelUrl = (provider: string) => `/v1/connect/external/${provider}/pending/${pending}`;
            const ignored = await app.inject({ method: "DELETE", url: cancelUrl("another-provider") });
            expect.soft(ignored.statusCode, ignored.body).toBe(200);
            expect(await db.repeatKey.findUnique({ where: { key: pending! } })).not.toBeNull();

            const other = Fastify({ logger: false });
            other.setValidatorCompiler(validatorCompiler);
            other.setSerializerCompiler(serializerCompiler);
            trackApp(other);
            const otherAccount = await db.account.create({ data: { encryptionMode: "plain" } });
            await authenticateAs(other, otherAccount.id);
            connectConnectExternalRoutes(other.withTypeProvider<ZodTypeProvider>());
            const otherResponse = await other.inject({ method: "DELETE", url: cancelUrl(providerRow.id) });
            expect.soft(otherResponse.statusCode, otherResponse.body).toBe(200);
            expect(await db.repeatKey.findUnique({ where: { key: pending! } })).not.toBeNull();

            const canceled = await app.inject({ method: "DELETE", url: cancelUrl(providerRow.id) });
            expect.soft(canceled.statusCode, canceled.body).toBe(200);
            expect.soft(await db.repeatKey.count({ where: { key: pending! } })).toBe(0);
            expect(await db.accountIdentity.count()).toBe(0);
            expect(await db.teamMembership.count()).toBe(0);
            return;
        }

        const finalized = await app.inject({
            method: "POST",
            url: `/v1/connect/external/${providerRow.id}/finalize`,
            payload: { pending, username: "person" },
        });
        if (admitted) {
            expect(finalized.statusCode, finalized.body).toBe(200);
            await expect(db.teamMembership.findFirst({ where: { teamId: team.id, accountId: account.id } }))
                .resolves.toMatchObject({ status: "active" });
            await expect(db.teamProvisionedIdentity.findUniqueOrThrow({ where: { id: person.id } }))
                .resolves.toMatchObject({ boundAccountId: account.id });
            await expect(db.accountIdentity.count({ where: { accountId: account.id, provider: providerRow.id } }))
                .resolves.toBe(1);
            expect(await db.account.count()).toBe(1);
        } else {
            // Same mailbox, different immutable subject: no binding, no access, no partial link.
            expect(finalized.statusCode, finalized.body).toBe(403);
            expect(finalized.json()).toEqual({ error: "team_authentication_required" });
            await expect(db.teamMembership.count({ where: { teamId: team.id } })).resolves.toBe(0);
            await expect(db.teamProvisionedIdentity.findUniqueOrThrow({ where: { id: person.id } }))
                .resolves.toMatchObject({ boundAccountId: null });
            await expect(db.accountIdentity.count()).resolves.toBe(0);
        }
    });
});
