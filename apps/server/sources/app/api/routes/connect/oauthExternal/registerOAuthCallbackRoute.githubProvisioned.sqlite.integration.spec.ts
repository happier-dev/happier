import { AuthEntryProjectionV1Schema } from "@happier-dev/protocol/auth/entry";
import Fastify, { type FastifyRequest } from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { registerAuthEntryRoute } from "@/app/api/routes/auth/registerAuthEntryRoute";
import { auth } from "@/app/auth/auth";
import { createAccountSignInInTx } from "@/app/auth/accountSignIns";
import { createGitHubAppRegistrationConfigV1, encryptGitHubAppRegistrationSecretsV1 } from "@/app/integrations/github/githubManagedApp";
import { finalizeConfirmedTeamSeatRequestInTx } from "@/app/teams/memberships/membershipService";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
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

    async function addConnection(teamId: string, number: number) {
        const registrationId = `github-provisioned-${teamId}-${number}`;
        await db.gitHubAppRegistration.create({ data: {
            id: registrationId, ownerTeamId: teamId, githubHost: "https://github.com",
            githubAppId: BigInt(4000 + number), githubClientId: `client-${registrationId}`,
            config: createGitHubAppRegistrationConfigV1({ v: 1, privateKey: "private-key", clientSecret: "client-secret" }),
            encryptedSecrets: encryptGitHubAppRegistrationSecretsV1({
                registrationId, secrets: { v: 1, privateKey: "private-key", clientSecret: "client-secret" },
            }),
            state: "verified", lastVerifiedAt: new Date(),
        } });
        const installation = await db.gitHubAppInstallation.create({ data: {
            registrationId, githubInstallationId: BigInt(9000 + number), githubOrganizationId: 808n,
            githubOrganizationLogin: "acme", verifiedPermissions: { members: "read" },
            repositorySelection: "all", state: "verified", lastVerifiedAt: new Date(),
        } });
        const provider = await db.identityProviderInstance.create({ data: {
            ownerTeamId: teamId, kind: "github_app_identity", displayName: "Acme GitHub", enabled: true,
            firstEnabledAt: new Date(), config: { v: 1, kind: "github_app_identity" }, githubAppInstallationId: installation.id,
        } });
        const connection = await db.teamIdentityConnection.create({ data: {
            teamId, providerInstanceId: provider.id, enabled: true, firstEnabledAt: new Date(),
            externalReference: { v: 1, kind: "github_app_identity", installationId: installation.id },
            settings: { v: 1, kind: "github_app_identity", organizationLogin: "acme" },
        } });
        return { installation, provider, connection };
    }

    it.each([
        { signedInAs: 5150, directoryPerson: 5150, outcome: "member" },
        { signedInAs: 7170, directoryPerson: 7170, outcome: "seat request" },
        { signedInAs: 9190, directoryPerson: 9190, outcome: "confirmed seat Groups" },
        { signedInAs: 6160, directoryPerson: 5150, outcome: "refused" },
        { signedInAs: 8180, directoryPerson: 8180, outcome: "suspended" },
    ])("handles directory Connect for an existing Account ($outcome)", async ({ signedInAs, directoryPerson, outcome }) => {
        github.profile.mockReturnValue({ id: signedInAs, login: "octocat" });
        const team = await db.team.create({ data: {
            name: "GitHub Team", admissionMode: "provisioned",
            paidSeats: outcome === "member" || outcome === "suspended" ? 0 : 1,
        } });
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const { installation, provider, connection } = await addConnection(team.id, signedInAs);
        const source = await db.teamDirectorySource.create({ data: {
            teamId: team.id, kind: "github_organization", state: "active", displayName: "acme",
            externalSourceKey: `github:${team.id}`,
            bindingConfig: { v: 1, kind: "github_organization", githubOrganizationLogin: "acme" },
            githubAppInstallationId: installation.id,
            lastSuccessAt: new Date(), lastFullReconcileAt: new Date(),
        } });
        const person = await db.teamProvisionedIdentity.create({ data: {
            teamId: team.id, directorySourceId: source.id, externalUserId: String(directoryPerson),
            state: "active", lastSeenReconcileRunId: "complete-run",
        } });
        const binding = outcome === "confirmed seat Groups" ? await (async () => {
            const externalGroupId = "engineering";
            const group = await db.teamGroup.create({
                data: { teamId: team.id, name: storedPlainPrivateLabel("Engineering") },
            });
            await db.teamDirectoryGroup.create({
                data: { directorySourceId: source.id, externalGroupId, externalDisplayName: "Engineering", state: "active" },
            });
            await db.teamDirectoryGroupMember.create({
                data: { directorySourceId: source.id, externalGroupId, externalUserId: person.externalUserId },
            });
            return db.teamExternalGroupBinding.create({
                data: { teamId: team.id, teamGroupId: group.id, directorySourceId: source.id, externalGroupId, bindingMode: "native_target" },
            });
        })() : null;
        const account = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        if (outcome === "suspended") {
            await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: "member" } });
        }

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
        registerAuthEntryRoute(app.withTypeProvider<ZodTypeProvider>(), { isEmailDeliveryReady: () => false });
        await app.ready();

        const start = await app.inject({ method: "GET", url: `/v1/connect/external/${provider.id}/params?${new URLSearchParams({
            purpose: "team_admission", origin: "team", teamId: team.id, connectionId: connection.id,
        }).toString()}` });
        expect(start.statusCode, start.body).toBe(200);
        const state = new URL(start.json().url).searchParams.get("state")!;
        const callback = await app.inject({ method: "GET", url: `/v1/oauth/github-app/callback?state=${encodeURIComponent(state)}&code=code` });
        const pending = new URL(callback.headers.location as string).searchParams.get("pending");
        expect(pending).toBeTruthy();
        // A Team admin suspends the member while the company sign-in is open.
        if (outcome === "suspended") {
            await db.teamMembership.updateMany({ where: { teamId: team.id, accountId: account.id }, data: { status: "suspended" } });
        }
        const finalized = await app.inject({
            method: "POST", url: `/v1/connect/external/${provider.id}/finalize`, payload: { pending, username: `person-${signedInAs}` },
        });

        const membership = await db.teamMembership.findFirst({ where: { teamId: team.id, accountId: account.id } });
        const { boundAccountId } = await db.teamProvisionedIdentity.findUniqueOrThrow({ where: { id: person.id } });
        const seatRequests = await db.teamSeatRequest.findMany({ where: { teamId: team.id } });
        if (outcome === "refused" || outcome === "suspended") {
            expect(finalized.statusCode, finalized.statusCode >= 400 ? finalized.json().error : undefined).toBe(403);
            expect(finalized.json()).toEqual({ error: "team_authentication_required" });
            expect(membership?.status ?? null).toBe(outcome === "suspended" ? "suspended" : null);
            expect(boundAccountId).toBeNull();
            expect(seatRequests).toEqual([]);
            expect(await db.accountIdentity.count({ where: { accountId: account.id } })).toBe(0);
        } else {
            expect(finalized.statusCode, finalized.statusCode >= 400 ? finalized.json().error : undefined).toBe(200);
            expect(boundAccountId).toBe(account.id);
            if (binding) {
                expect(membership).toBeNull();
                expect(seatRequests).toEqual([expect.objectContaining({
                    accountId: account.id, provisionedIdentityId: person.id, requestedRole: "member", status: "pending_approval",
                })]);
                const requestId = seatRequests[0].id;
                const readContributions = () => db.teamGroupMembershipExternalContribution.findMany({
                    where: { externalGroupBindingId: binding.id },
                });
                expect(await readContributions()).toEqual([]);
                await db.teamSeatRequest.update({ where: { id: requestId }, data: { status: "pending_confirmation" } });
                const settle = () => inTx(tx => finalizeConfirmedTeamSeatRequestInTx(tx, {
                    requestId, teamId: team.id, accountId: account.id, requestedRole: "member",
                    confirmedPlan: { paidSeats: 1, planEndsAt: null },
                }));
                const first = await settle();
                expect(first.outcome).toBe("confirmed");
                const applied = await readContributions();
                expect(applied).toEqual([expect.objectContaining({
                    teamGroupId: binding.teamGroupId, teamMembershipId: first.membershipId, externalGroupBindingId: binding.id,
                })]);
                expect(await settle()).toEqual({ outcome: "already_confirmed", membershipId: first.membershipId });
                expect(await readContributions()).toEqual(applied);
            } else if (outcome === "seat request") {
                expect(membership).toBeNull();
                expect(seatRequests).toEqual([expect.objectContaining({
                    accountId: account.id, provisionedIdentityId: person.id, requestedRole: "member", status: "pending_approval",
                })]);
                const readEntry = async () => {
                    const response = await app.inject({
                        method: "POST", url: "/v1/auth/entry",
                        headers: { authorization: `Bearer ${finalized.json().token}` },
                        payload: { v: 1, scope: { kind: "team", teamId: team.id } },
                    });
                    expect(response.statusCode).toBe(200);
                    return AuthEntryProjectionV1Schema.parse(response.json());
                };
                expect(await readEntry()).toMatchObject({ state: "unavailable", reason: "seat_pending" });
                await db.teamSeatRequest.update({ where: { id: seatRequests[0].id }, data: { status: "pending_confirmation" } });
                expect(await readEntry()).toMatchObject({ state: "unavailable", reason: "seat_pending" });
                await db.teamSeatRequest.update({ where: { id: seatRequests[0].id }, data: { status: "cancelled" } });
                expect(await readEntry()).toMatchObject({
                    state: "admission_required",
                    actions: expect.arrayContaining([expect.objectContaining({ methodId: provider.id, action: "connect" })]),
                });
            } else {
                expect(membership).toMatchObject({ status: "active", role: "member" });
                expect(seatRequests).toEqual([]);
            }
        }
    });

    it("offers only the GitHub installation bound to the provisioned Team directory", async () => {
        const team = await db.team.create({ data: { name: "GitHub Team", admissionMode: "provisioned" } });
        const { installation, provider } = await addConnection(team.id, 100);
        await addConnection(team.id, 200);
        await db.teamDirectorySource.create({ data: {
            teamId: team.id, kind: "github_organization", state: "active", displayName: "acme",
            externalSourceKey: `github:${team.id}`,
            bindingConfig: { v: 1, kind: "github_organization", githubOrganizationLogin: "acme" },
            githubAppInstallationId: installation.id,
            lastSuccessAt: new Date(), lastFullReconcileAt: new Date(),
        } });
        const account = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const signInId = await inTx(tx => createAccountSignInInTx(tx, { accountId: account.id, kind: "account" }));
        const token = await auth.createToken(account.id, undefined, {
            kind: "account", authority: "present_user", signIn: { existing: signInId },
        });
        const app = trackApp(Fastify({ logger: false }));
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        registerAuthEntryRoute(app.withTypeProvider<ZodTypeProvider>(), { isEmailDeliveryReady: () => false });
        const entry = await app.inject({
            method: "POST", url: "/v1/auth/entry",
            headers: { authorization: `Bearer ${token}` },
            payload: { v: 1, scope: { kind: "team", teamId: team.id } },
        });
        expect(entry.statusCode, entry.body).toBe(200);
        const projection = AuthEntryProjectionV1Schema.parse(entry.json());
        expect(projection.state).toBe("admission_required");
        if (projection.state !== "admission_required") return;
        expect(projection.actions.flatMap(action => action.kind === "authenticate" ? [action.methodId] : []))
            .toEqual([provider.id]);
    });
});
