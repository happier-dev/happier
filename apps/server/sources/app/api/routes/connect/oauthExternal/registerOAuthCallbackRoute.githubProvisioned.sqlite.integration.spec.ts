import Fastify, { type FastifyRequest } from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@/app/auth/auth";
import { createAccountSignInInTx } from "@/app/auth/accountSignIns";
import { createGitHubAppRegistrationConfigV1, encryptGitHubAppRegistrationSecretsV1 } from "@/app/integrations/github/githubManagedApp";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createAppCloseTracker } from "../../../testkit/appLifecycle";
import { connectConnectExternalRoutes } from "../connectRoutes.connectExternal";
import { registerOAuthCallbackRoute } from "./registerOAuthCallbackRoute";

const github = vi.hoisted(() => ({ profile: vi.fn() }));

// GitHub's answers are the external boundary; the start, callback, pending record,
// provisioned match, binding and admission remain real.
vi.mock("@/app/net/outboundIdentityFetch", async (importOriginal) => ({
    ...await importOriginal<typeof import("@/app/net/outboundIdentityFetch")>(),
    createOutboundIdentityFetch: () => ({
        fetch: async (url: URL) => Response.json(
            url.pathname === "/login/oauth/access_token" ? { access_token: "ephemeral", token_type: "bearer" } : github.profile(),
        ),
        close: async () => undefined,
    }),
}));
vi.mock("@/app/integrations/github/githubAppInstallationClient", async (importOriginal) => ({
    ...await importOriginal<typeof import("@/app/integrations/github/githubAppInstallationClient")>(),
    verifyGitHubOrganizationMember: async () => ({ status: "active" }),
}));

const { trackApp, closeTrackedApps } = createAppCloseTracker();

describe("GitHub provisioned Team connect", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-github-provisioned-connect-",
            initAuth: true,
            initEncrypt: true,
            env: {
                HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
                HAPPIER_WEBAPP_URL: "https://app.example.test",
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
            },
        });
        await db.homeGovernancePolicy.create({
            data: {
                id: "home",
                teamProviderPolicy: {
                    v: 1,
                    allowedTeamProviderKinds: ["github_app_identity"],
                    teamJitAllowed: false,
                    approvedGitHubEnterpriseOrigins: [],
                },
            },
        });
    }, 120_000);
    afterEach(async () => await closeTrackedApps());
    afterAll(async () => await harness.close());

    it.each([
        { signedInAs: 5150, admitted: true },
        { signedInAs: 6160, admitted: false },
    ])("admits an existing Account only as the organisation's exact person ($signedInAs)", async ({ signedInAs, admitted }) => {
        github.profile.mockReturnValue({ id: signedInAs, login: "octocat" });
        const team = await db.team.create({ data: { name: "GitHub Team", admissionMode: "provisioned" } });
        const registrationId = `github-provisioned-${team.id}`;
        await db.gitHubAppRegistration.create({ data: {
            id: registrationId, ownerTeamId: team.id, githubHost: "https://github.com",
            githubAppId: BigInt(4000 + signedInAs), githubClientId: `client-${team.id}`,
            config: createGitHubAppRegistrationConfigV1({ v: 1, privateKey: "private-key", clientSecret: "client-secret" }),
            encryptedSecrets: encryptGitHubAppRegistrationSecretsV1({
                registrationId, secrets: { v: 1, privateKey: "private-key", clientSecret: "client-secret" },
            }),
            state: "verified", lastVerifiedAt: new Date(),
        } });
        const installation = await db.gitHubAppInstallation.create({ data: {
            registrationId, githubInstallationId: BigInt(9000 + signedInAs), githubOrganizationId: 808n,
            githubOrganizationLogin: "acme", verifiedPermissions: { members: "read" },
            repositorySelection: "all", state: "verified", lastVerifiedAt: new Date(),
        } });
        const provider = await db.identityProviderInstance.create({ data: {
            ownerTeamId: team.id, kind: "github_app_identity", displayName: "Acme GitHub", enabled: true,
            firstEnabledAt: new Date(), config: { v: 1, kind: "github_app_identity" }, githubAppInstallationId: installation.id,
        } });
        const connection = await db.teamIdentityConnection.create({ data: {
            teamId: team.id, providerInstanceId: provider.id, enabled: true, firstEnabledAt: new Date(),
            externalReference: { v: 1, kind: "github_app_identity", installationId: installation.id },
            settings: { v: 1, kind: "github_app_identity", organizationLogin: "acme" },
        } });
        const source = await db.teamDirectorySource.create({ data: {
            teamId: team.id, kind: "github_organization", state: "active", displayName: "acme",
            externalSourceKey: `github:${team.id}`,
            bindingConfig: { v: 1, kind: "github_organization", githubOrganizationLogin: "acme" },
            githubAppInstallationId: installation.id,
            lastSuccessAt: new Date(), lastFullReconcileAt: new Date(),
        } });
        const person = await db.teamProvisionedIdentity.create({ data: {
            teamId: team.id, directorySourceId: source.id, externalUserId: "5150",
            state: "active", lastSeenReconcileRunId: "complete-run",
        } });
        const account = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });

        const app = trackApp(Fastify({ logger: false }));
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const signInId = await inTx(tx => createAccountSignInInTx(tx, { accountId: account.id, kind: "account" }));
        const credential = await auth.verifyToken(await auth.createToken(account.id, undefined, {
            kind: "account", authority: "present_user", signIn: { existing: signInId },
        }));
        if (credential?.authority !== "present_user" || !credential.signIn) throw new Error("Missing current sign-in for fixture");
        app.decorate("authenticate", async (request: FastifyRequest) => {
            request.userId = credential.userId;
            request.authTokenKind = credential.authTokenKind;
            request.authAuthority = "present_user";
            request.authSignInId = signInId;
            request.authTokenEpoch = credential.tokenEpoch;
        });
        const typed = app.withTypeProvider<ZodTypeProvider>() as any;
        connectConnectExternalRoutes(typed);
        registerOAuthCallbackRoute(typed);
        await app.ready();

        const start = await app.inject({ method: "GET", url: `/v1/connect/external/${provider.id}/params?${new URLSearchParams({
            purpose: "team_admission", origin: "team", teamId: team.id, connectionId: connection.id,
        }).toString()}` });
        expect(start.statusCode, start.body).toBe(200);
        const state = new URL(start.json().url).searchParams.get("state")!;
        const callback = await app.inject({ method: "GET", url: `/v1/oauth/github-app/callback?state=${encodeURIComponent(state)}&code=code` });
        const pending = new URL(callback.headers.location as string).searchParams.get("pending");
        expect(pending, callback.headers.location as string).toBeTruthy();
        const finalized = await app.inject({
            method: "POST", url: `/v1/connect/external/${provider.id}/finalize`, payload: { pending, username: `person-${signedInAs}` },
        });

        const membership = await db.teamMembership.findFirst({ where: { teamId: team.id, accountId: account.id } });
        const { boundAccountId } = await db.teamProvisionedIdentity.findUniqueOrThrow({ where: { id: person.id } });
        if (admitted) {
            expect(finalized.statusCode, finalized.body).toBe(200);
            expect(membership).toMatchObject({ status: "active", role: "member" });
            expect(boundAccountId).toBe(account.id);
        } else {
            expect(finalized.statusCode, finalized.body).toBe(403);
            expect(finalized.json()).toEqual({ error: "team_authentication_required" });
            expect(membership).toBeNull();
            expect(boundAccountId).toBeNull();
            expect(await db.accountIdentity.count({ where: { accountId: account.id } })).toBe(0);
        }
    });
});
