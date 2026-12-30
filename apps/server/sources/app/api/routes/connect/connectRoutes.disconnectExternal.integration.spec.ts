import { PASSWORD_ENVELOPE_WRITER_PROFILE_V1 } from "@happier-dev/protocol/auth/accountPasswordCredential";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { githubConnect } from "@/app/auth/providers/github/githubConnect";
import { registerMtlsAuthRoutes } from "@/app/auth/providers/mtls/registerMtlsAuthRoutes";
import { setHomeSettings } from "@/app/home/settings/homeSettings";
import { Context } from "@/context";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createApiServer } from "../../apiServer";
import type { Fastify } from "../../types";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { enableAuthentication } from "../../utils/enableAuthentication";
import { enableErrorHandlers } from "../../utils/enableErrorHandlers";
import { enableSchemaValidation } from "../../utils/enableSchemaValidation";
import { connectConnectExternalRoutes } from "./connectRoutes.connectExternal";

describe("external identity disconnect route", () => {
    let harness: LightSqliteHarness;

    beforeEach(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-external-identity-disconnect-",
            initAuth: true,
            initEncrypt: true,
            initFiles: false,
        });
    }, 120_000);

    afterEach(async () => await harness.close());

    it("returns the current lifecycle denial when disconnecting the last login method", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",
            HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_PROVIDERS: "github",
            GITHUB_CLIENT_ID: "id",
            GITHUB_CLIENT_SECRET: "secret",
            GITHUB_REDIRECT_URL: "https://home.example.test/v1/oauth/github/callback",
        });
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "github",
                providerUserId: "github-subject",
                providerLogin: "octocat",
                profile: {},
            },
        });

        await withAuthenticatedTestApp(connectConnectExternalRoutes, async (app) => {
            const response = await app.inject({
                method: "DELETE",
                url: "/v1/connect/external/github",
                headers: { "x-test-user-id": account.id },
            });
            expect(response.statusCode).toBe(409);
            expect(response.json()).toEqual({
                error: "identity-management-denied",
                reason: "last_login_method",
            });
        });
        await expect(db.accountIdentity.count({ where: { accountId: account.id } })).resolves.toBe(1);
    });

    it("keeps a certificate that is the last login method under the live Home settings and disconnects it once another method is usable", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: undefined,
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_PROVIDERS: "github",
            GITHUB_CLIENT_ID: "id",
            GITHUB_CLIENT_SECRET: "secret",
            GITHUB_REDIRECT_URL: "https://home.example.test/v1/oauth/github/callback",
        });
        const owner = await db.account.create({ data: { publicKey: "home-owner-key", homeRole: "owner" } });
        expect(await setHomeSettings({
            actorAccountId: owner.id,
            write: { expectedRevision: 0, values: { HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: true } },
        })).toMatchObject({ status: "applied" });
        const app = createApiServer().withTypeProvider<ZodTypeProvider>() as unknown as Fastify;
        try {
            enableSchemaValidation(app);
            enableErrorHandlers(app);
            enableAuthentication(app);
            registerMtlsAuthRoutes(app);
            connectConnectExternalRoutes(app);
            await app.ready();

            const subject = "certificate-user@example.test";
            const login = await app.inject({
                method: "POST",
                url: "/v1/auth/mtls",
                headers: { "x-happier-client-cert-email": subject },
                remoteAddress: "127.0.0.1",
                payload: { provisionPlain: true },
            });
            expect(login.statusCode, login.body).toBe(200);
            const certificate = await db.accountIdentity.findFirstOrThrow({
                where: { provider: "mtls", providerUserId: subject },
                select: { id: true, accountId: true },
            });
            const disconnect = () => app.inject({
                method: "DELETE", url: "/v1/connect/external/mtls",
                headers: { authorization: `Bearer ${login.json<{ token: string }>().token}` },
            });
            const refused = await disconnect();
            expect(refused.statusCode, refused.body).toBe(409);
            expect(refused.json()).toMatchObject({ reason: "last_login_method" });
            await expect(db.accountIdentity.count({ where: { id: certificate.id } })).resolves.toBe(1);

            await githubConnect(Context.create(certificate.accountId), { id: 12345, login: "octocat" }, "synthetic-github-token");
            const allowed = await disconnect();
            expect(allowed.statusCode, allowed.body).toBe(200);
            await expect(db.accountIdentity.findMany({
                where: { accountId: certificate.accountId }, select: { provider: true },
            })).resolves.toEqual([{ provider: "github" }]);
        } finally {
            await app.close();
        }
    });

    it("disconnects an existing identity whose deployment runtime was removed", async () => {
        harness.resetEnv({ HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1" });
        const account = await db.account.create({ data: { publicKey: "account-key" } });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "removed-provider",
                providerUserId: "removed-subject",
                providerLogin: "alice",
                profile: {},
            },
        });

        await withAuthenticatedTestApp(connectConnectExternalRoutes, async (app) => {
            const response = await app.inject({
                method: "DELETE",
                url: "/v1/connect/external/removed-provider",
                headers: { "x-test-user-id": account.id },
            });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toEqual({ success: true });
        });
        await expect(db.accountIdentity.count({ where: { accountId: account.id } })).resolves.toBe(0);
    });

    it("does not route a native email identity through the external-provider fallback", async () => {
        harness.resetEnv({ HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: "true" });
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "email",
                providerUserId: "alice@example.test",
                providerLogin: "alice@example.test",
                profile: {},
            },
        });
        await db.accountPasswordCredential.create({
            data: {
                accountId: account.id,
                credential: { v: 1, kind: "password_verifier", kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash: "test-only-hash" } },
            },
        });

        await withAuthenticatedTestApp(connectConnectExternalRoutes, async (app) => {
            const response = await app.inject({
                method: "DELETE",
                url: "/v1/connect/external/email",
                headers: { "x-test-user-id": account.id },
            });
            expect(response.statusCode).toBe(404);
            expect(response.json()).toEqual({ error: "unsupported-provider" });
        });
        await expect(db.accountIdentity.count({ where: { accountId: account.id } })).resolves.toBe(1);
    });

    it("allows unlink when the Team's sole connection is already authoritatively disabled", async () => {
        harness.resetEnv({ HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1" });
        const account = await db.account.create({ data: { publicKey: "account-key" } });
        const team = await db.team.create({ data: { id: "team-required", name: "Required Team" } });
        await db.teamMembership.create({
            data: { id: "membership-required", teamId: team.id, accountId: account.id, role: "member" },
        });
        const provider = await db.identityProviderInstance.create({
            data: {
                id: "disabled-provider",
                ownerTeamId: team.id,
                kind: "oidc",
                displayName: "Disabled Provider",
                enabled: false,
                config: {
                    v: 1,
                    kind: "oidc",
                    issuer: "https://id.example.test",
                    clientId: "happier",
                    clientAuthenticationMethod: "client_secret_post",
                    scopes: "openid profile email",
                    httpTimeoutSeconds: 30,
                    claims: { login: "preferred_username", email: "email", groups: "groups" },
                    allow: { usersAllowlist: [], emailDomains: [], groupsAny: [], groupsAll: [] },
                    fetchUserInfo: true,
                    storeRefreshToken: false,
                    ui: { buttonColor: null, iconHint: null },
                },
            },
        });
        const connection = await db.teamIdentityConnection.create({
            data: {
                id: "connection-required",
                teamId: team.id,
                providerInstanceId: provider.id,
                enabled: true,
                externalReference: { v: 1, kind: "oidc" },
                settings: {
                    v: 1,
                    kind: "oidc",
                    allowedUsers: [],
                    allowedEmailDomains: [],
                    groupsAny: [],
                    groupsAll: [],
                },
            },
        });
        await db.team.update({
            where: { id: team.id },
            data: {
                authenticationPolicy: {
                    v: 1,
                    mode: "restricted",
                    accepted: [{ kind: "team_connection", connectionId: connection.id }],
                },
            },
        });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: provider.id,
                providerUserId: "disabled-subject",
                providerLogin: "alice",
                profile: {},
            },
        });

        await withAuthenticatedTestApp(connectConnectExternalRoutes, async (app) => {
            const response = await app.inject({
                method: "DELETE",
                url: `/v1/connect/external/${provider.id}`,
                headers: { "x-test-user-id": account.id },
            });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toEqual({ success: true });
        });
        await expect(db.accountIdentity.count({ where: { accountId: account.id } })).resolves.toBe(0);
    });

    it("fails unlink closed when an active Team policy is unreadable", async () => {
        harness.resetEnv({ HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1" });
        const account = await db.account.create({ data: { publicKey: "account-key" } });
        const team = await db.team.create({
            data: {
                id: "team-unreadable-policy",
                name: "Unreadable Team",
                authenticationPolicy: { v: 1, mode: "restricted", accepted: [] },
            },
        });
        await db.teamMembership.create({
            data: { id: "membership-unreadable", teamId: team.id, accountId: account.id, role: "member" },
        });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "removed-provider",
                providerUserId: "removed-subject",
                providerLogin: "alice",
                profile: {},
            },
        });

        await withAuthenticatedTestApp(connectConnectExternalRoutes, async (app) => {
            const response = await app.inject({
                method: "DELETE",
                url: "/v1/connect/external/removed-provider",
                headers: { "x-test-user-id": account.id },
            });
            expect(response.statusCode).toBe(409);
            expect(response.json()).toEqual({
                error: "identity-management-denied",
                reason: "management_unavailable",
            });
        });
        await expect(db.accountIdentity.count({ where: { accountId: account.id } })).resolves.toBe(1);
    });
});
