import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { AccountProfileResponseSchema, ConnectedServiceAuthGroupPolicyV1Schema } from "@happier-dev/protocol";
import { buildItemSharesKvKeyV1 } from "@happier-dev/protocol/teams/itemShareRecordV1";

import { db } from "@/storage/db";
import { auth } from "@/app/auth/auth";
import { registerSupporterRoutes } from "@/app/billing/registerSupporterRoutes";
import { createAccountTokenForTests } from "@/testkit/lightSqliteHarness";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { createEnrolledE2eeFixtureAccount, createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { sealEnrolledRecipientKey } from "@/app/deployments/deploymentAccountRecipient.testkit";
import { createDiscussion } from "@/app/discussions/mutations";
import { getDiscussion } from "@/app/discussions/queries";
import { commitDiscussionRecipientKeyEnvelopes, setDiscussionGrant } from "@/app/discussions/accessService";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { randomBytes } from "node:crypto";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { connectConnectExternalRoutes } from "../connect/connectRoutes.connectExternal";
import { accountRoutes } from "./accountRoutes";
import {
    createLegacyCredentialFixtureIdentity,
    createLegacyGroupFixtureIdentity,
    createLegacyGroupMemberFixtureIdentity,
} from "../connect/testkit/qualifiedConnectedAccountFixtureIdentity";
import {
    mutateQualifiedConnectedServiceCredential,
} from "../connect/qualifiedConnectedAccounts/credentialRepository";
import {
    createQualifiedConnectedAccountGroup,
} from "../connect/qualifiedConnectedAccounts/groupRepository";
import {
    resolveLegacyServiceAccountTokenIdentityFields,
} from "../connect/qualifiedConnectedAccounts/identity";

describe("Account profile (integration)", () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: "happier-account-profile-",
            initAuth: false,
            env: { HAPPIER_SQL_TELEMETRY: "1" },
        });
        await auth.init();
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    afterEach(async () => {
        harness.resetEnv();
        vi.unstubAllGlobals();
        await harness.resetDbTables([
            () => db.teamIdentityConnection.deleteMany(),
            () => db.identityProviderInstance.deleteMany(),
            () => db.team.deleteMany(),
            () => db.homeGovernancePolicy.deleteMany(),
            () => db.accountIdentity.deleteMany(),
            () => db.repeatKey.deleteMany(),
            () => db.session.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("requires new display consent after a revoked Supporter grant is restored", async () => {
        process.env.HAPPIER_FEATURE_SUPPORTER__ENABLED = "1";
        const account = await db.account.create({ data: { publicKey: "profile-ring-restoration", encryptionMode: "plain" } });
        const token = await createAccountTokenForTests(account.id, { kind: "account", authority: "present_user" });
        const headers = { authorization: `Bearer ${token}` };
        await withAuthenticatedTestApp((app) => {
            accountRoutes(app);
            registerSupporterRoutes(app, { billingConfigured: false });
        }, async (app) => {
            const writeGrant = async (revokedAt: number | null) => {
                const response = await app.inject({
                    method: "PUT", url: "/v1/account/supporter", headers,
                    payload: {
                        code: "03dfc1c426ae4d3e988c63622099efd7",
                        facts: { number: 7, kind: "supporter_once", grantedAt: 1, recurringActive: false, revokedAt },
                    },
                });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({ record: { revokedAt } });
            };
            const consent = async () => {
                const response = await app.inject({
                    method: "PUT", url: "/v1/account/supporter/ring", headers, payload: { visible: true },
                });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({ visible: true });
            };
            const visible = async () => {
                const response = await app.inject({ method: "GET", url: "/v1/account/profile", headers });
                expect(response.statusCode, response.body).toBe(200);
                return AccountProfileResponseSchema.parse(response.json()).supporterRingVisible;
            };
            try {
                await writeGrant(null);
                await consent();
                expect(await visible()).toBe(true);
                await writeGrant(2);
                expect(await visible()).not.toBe(true);
                await writeGrant(null);
                expect(await visible()).not.toBe(true);
                await consent();
                expect(await visible()).toBe(true);
            } finally {
                await db.supporterRecord.deleteMany({ where: { accountId: account.id } });
            }
        }, { authentication: "real" });
    });

    it("GET /v1/account/profile returns linkedProviders derived from AccountIdentity", async () => {
        await withAuthenticatedTestApp(
            (app) => accountRoutes(app as any),
            async (app) => {
                const account = await db.account.create({
                    data: { publicKey: "pk-profile-gh" },
                    select: { id: true },
                });

                const githubProfile = { id: 123, login: "octocat", avatar_url: "x", name: "Octo Cat" };
                await db.accountIdentity.create({
                    data: {
                        accountId: account.id,
                        provider: "github",
                        providerUserId: "123",
                        providerLogin: "octocat",
                        profile: githubProfile as any,
                    },
                });

                const res = await app.inject({
                    method: "GET",
                    url: "/v1/account/profile",
                    headers: { "x-test-user-id": account.id },
                });

                expect(res.statusCode).toBe(200);
                const body = res.json() as any;
                expect(body.github).toBeUndefined();
                expect(body.linkedProviders).toEqual([
                    {
                        id: "github",
                        login: "octocat",
                        displayName: "Octo Cat",
                        avatarUrl: "x",
                        profileUrl: "https://github.com/octocat",
                        showOnProfile: true,
                    },
                ]);
            },
        );
    });

    it("says the last provider cannot be disconnected while the certificate link does not fit the identity field", async () => {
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
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
            HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
            HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
        });
        const account = await db.account.create({ data: {
            publicKey: null, encryptionMode: "plain",
            AccountIdentity: { create: [
                { provider: "github", providerUserId: "github-old-link", providerLogin: "octocat", profile: {} },
                { provider: "mtls", providerUserId: "old-link@directory.example.test", profile: {
                    email: "old-link@example.test", upn: "old-link@directory.example.test", subject: null, fingerprint: null, issuer: null,
                } },
            ] },
        } });
        const token = await createAccountTokenForTests(account.id, { kind: "account", authority: "present_user" });
        const headers = { authorization: `Bearer ${token}` };
        await withAuthenticatedTestApp((app) => {
            accountRoutes(app);
            connectConnectExternalRoutes(app);
        }, async (app) => {
            const github = async () => {
                const response = await app.inject({ method: "GET", url: "/v1/account/profile", headers });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.body).not.toContain("old-link@");
                return AccountProfileResponseSchema.parse(response.json()).linkedIdentityManagementV1
                    ?.find(({ providerId }) => providerId === "github");
            };
            const disconnect = () => app.inject({ method: "DELETE", url: "/v1/connect/external/github", headers });

            expect(await github()).toMatchObject({ canDisconnect: false, disconnectReason: "last_login_method" });
            const refused = await disconnect();
            expect(refused.statusCode, refused.body).toBe(409);
            expect(refused.json()).toEqual({ error: "identity-management-denied", reason: "last_login_method" });

            await db.accountIdentity.update({
                where: { accountId_provider: { accountId: account.id, provider: "mtls" } },
                data: { providerUserId: "old-link@example.test" },
            });
            expect(await github()).toMatchObject({ canDisconnect: true, disconnectReason: null });
            const disconnected = await disconnect();
            expect(disconnected.statusCode, disconnected.body).toBe(200);
        }, { authentication: "real" });
    });

    it("keeps profile SQL count flat across 1 and 50 Teams without identity connections", async () => {
        const account = await db.account.create({ data: { publicKey: "pk-profile-team-count" } });
        await db.accountIdentity.create({ data: {
            accountId: account.id, provider: "github", providerUserId: "team-count-subject", profile: {},
        } });
        const teamIds = Array.from({ length: 50 }, (_, index) => `profile-team-count-${index}`);
        await db.team.createMany({ data: teamIds.map((id) => ({ id, name: id })) });
        const addMemberships = (ids: readonly string[]) => db.teamMembership.createMany({
            data: ids.map((teamId) => ({ teamId, accountId: account.id, role: "member" })),
        });
        await addMemberships(teamIds.slice(0, 1));

        await withAuthenticatedTestApp((app) => accountRoutes(app), async (app) => {
            const readProfile = () => app.inject({
                method: "GET", url: "/v1/account/profile", headers: { "x-test-user-id": account.id },
            });
            expect((await readProfile()).statusCode).toBe(200); // Warm SQLite before collecting SQL.
            const measure = async () => {
                const { result, summary } = await captureSqlTelemetry(readProfile);
                expect(result.statusCode).toBe(200);
                const profile = AccountProfileResponseSchema.parse(result.json());
                expect(profile.linkedIdentityManagementV1).toEqual([
                    expect.objectContaining({ providerId: "github", requiredByTeams: [] }),
                ]);
                return summary?.sqlCount ?? 0;
            };
            const oneTeam = await measure();
            await addMemberships(teamIds.slice(1));
            const fiftyTeams = await measure();

            expect(oneTeam).toBeGreaterThan(0);
            expect(fiftyTeams).toBe(oneTeam);
        });
    });

    it("attributes each populated identity connection to its own Team in the profile", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
        });
        await db.homeGovernancePolicy.create({ data: {
            id: "home",
            teamProviderPolicy: { v: 1, allowedTeamProviderKinds: ["oidc"], teamJitAllowed: false, approvedGitHubEnterpriseOrigins: [] },
        } });
        const account = await db.account.create({ data: { publicKey: "pk-profile-team-connections" } });
        const teams = [{ id: "profile-team-a", name: "Team A" }, { id: "profile-team-b", name: "Team B" }];
        for (const team of [...teams].reverse()) {
            const providerId = `${team.id}-oidc`;
            const connectionId = `${team.id}-connection`;
            await db.team.create({ data: {
                ...team,
                authenticationPolicy: { v: 1, mode: "restricted", accepted: [{ kind: "team_connection", connectionId }] },
            } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: "member" } });
            await db.identityProviderInstance.create({ data: {
                id: providerId, ownerTeamId: team.id, kind: "oidc", displayName: `${team.name} OIDC`, enabled: true,
                config: {
                    v: 1, kind: "oidc", issuer: `https://${team.id}.example.test`, clientId: "happier",
                    clientAuthenticationMethod: "client_secret_post", scopes: "openid profile email", httpTimeoutSeconds: 30,
                    claims: { login: "preferred_username", email: "email", groups: "groups" },
                    allow: { usersAllowlist: [], emailDomains: [], groupsAny: [], groupsAll: [] },
                    fetchUserInfo: true, storeRefreshToken: false, ui: { buttonColor: null, iconHint: null },
                },
            } });
            await db.teamIdentityConnection.create({ data: {
                id: connectionId, teamId: team.id, providerInstanceId: providerId, enabled: true,
                externalReference: { v: 1, kind: "oidc" },
                settings: { v: 1, kind: "oidc", allowedUsers: [], allowedEmailDomains: [], groupsAny: [], groupsAll: [] },
            } });
            await db.accountIdentity.create({ data: { accountId: account.id, provider: providerId, providerUserId: "subject", profile: {} } });
        }

        await withAuthenticatedTestApp((app) => accountRoutes(app), async (app) => {
            const response = await app.inject({ url: "/v1/account/profile", headers: { "x-test-user-id": account.id } });
            expect(response.statusCode).toBe(200);
            const profile = AccountProfileResponseSchema.parse(response.json());
            expect(profile.linkedIdentityManagementV1).toEqual(teams.map((team) => expect.objectContaining({
                providerId: `${team.id}-oidc`,
                managedBy: { kind: "team", team },
                requiredByTeams: [team],
                canDisconnect: false,
                disconnectReason: "required_by_team",
            })));
        });
    });

    it("rules out keyed Artifact and Task repair when their owner stores Plain content", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const reader = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" } });
        const artifact = await db.artifact.create({ data: {
            id: crypto.randomUUID(), accountId: owner.id, header: Buffer.from('{}'), body: Buffer.from('{}'),
            dataEncryptionKey: Buffer.alloc(0),
        } });
        const task = await db.userKVStore.create({ data: { accountId: owner.id, key: 'todo.test', value: Buffer.from('{}') } });
        await db.artifactGrant.create({ data: {
            principalKind: 'account', artifactId: artifact.id, accountId: reader.id, accessLevel: 'view', createdByAccountId: owner.id,
        } });
        await db.taskGrant.create({ data: {
            principalKind: 'account', taskId: task.id, accountId: reader.id, accessLevel: 'view', createdByAccountId: owner.id,
        } });
        await withAuthenticatedTestApp((app) => accountRoutes(app), async (app) => {
            const response = await app.inject({ url: '/v1/account/profile?includeRepairCandidates=1',
                headers: { 'x-test-user-id': owner.id } });
            expect(response.statusCode).toBe(200);
            expect(response.json().repairCandidates).toMatchObject({ artifacts: false, tasks: false, sessionMetadataUpgrades: false });
        });
    });

    it("rules out Team label repair when effective memberships have only legacy plain labels", async () => {
        const owner = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" } });
        const team = await db.team.create({ data: { name: "Plain legacy labels" } });
        await db.teamMembership.create({ data: { accountId: owner.id, teamId: team.id, role: "owner" } });
        await db.teamGroup.create({ data: { teamId: team.id, name: "Legacy Group" } });
        await db.machinePool.create({ data: { id: crypto.randomUUID(), accountId: owner.id, teamId: team.id, name: "Legacy Pool" } });
        await withAuthenticatedTestApp((app) => accountRoutes(app), async (app) => {
            const response = await app.inject({ url: '/v1/account/profile?includeRepairCandidates=1',
                headers: { 'x-test-user-id': owner.id } });
            expect(response.statusCode).toBe(200);
            expect(response.json().repairCandidates.teamLabels).toBe(false);
        });
    });

    it("publishes repair candidates only when requested, including encrypted custody with zero Teams", async () => {
        const account = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" } });
        await withAuthenticatedTestApp((app) => accountRoutes(app), async (app) => {
            const headers = { "x-test-user-id": account.id };
            const profile = await app.inject({ method: "GET", url: "/v1/account/profile", headers });
            expect(profile.json().repairCandidates).toBeUndefined();
            const query = { method: "GET" as const, url: "/v1/account/profile?includeRepairCandidates=1", headers };
            const empty = await app.inject(query);
            expect(empty.statusCode).toBe(200);
            const candidates = { artifacts: false, tasks: false, savedSecrets: false, machinePresets: false, teamLabels: false,
                sessionMetadataUpgrades: false, collections: false };
            expect(empty.json().repairCandidates).toEqual(candidates);
            const legacy = await db.session.create({ data: {
                accountId: account.id, tag: crypto.randomUUID(), metadata: 'legacy', metadataLayoutVersion: 0,
            } });
            const privateOnly = await app.inject(query);
            expect(privateOnly.json().repairCandidates).toEqual(candidates);
            await db.publicSessionShare.create({ data: {
                sessionId: legacy.id, createdByUserId: account.id, tokenHash: Buffer.alloc(32, 0x3e),
            } });
            await db.savedSecretResource.create({ data: { ownerAccountId: account.id, displayName: "Retained secret",
                kind: "token", encryptionMode: "e2ee", storedContent: "opaque-fixture" } });
            const populated = await app.inject(query);
            expect(populated.statusCode).toBe(200);
            expect(populated.json().repairCandidates).toEqual({ ...candidates, savedSecrets: true, sessionMetadataUpgrades: true });
        });
    });

    it("hints at direct Discussion grants with a published recipient key and a missing envelope", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "e2ee" } });
        const inviter = await db.account.create({ data: { encryptionMode: "e2ee" } });
        const recipient = await db.account.create({ data: { encryptionMode: "e2ee" } });
        const discussion = await db.discussion.create({ data: {
            ownerAccountId: owner.id, createdByAccountId: owner.id, encryptionMode: "e2ee",
            creationLocalId: crypto.randomUUID(), creationEqualityEvidenceV1: { kind: "e2eeTag", tag: "A".repeat(43) },
            titleContent: { t: "encrypted", c: "fixture-title" }, dataEncryptionKey: Buffer.from("fixture-key"), lastMessageAt: new Date(),
            grants: { create: { principalKind: "account", accountId: recipient.id, createdByAccountId: inviter.id, accessLevel: "view" } },
        } });
        await withAuthenticatedTestApp((app) => accountRoutes(app), async (app) => {
            const hint = async (accountId: string) => {
                const response = await app.inject({ url: "/v1/account/profile?includeRepairCandidates=1",
                    headers: { "x-test-user-id": accountId } });
                expect(response.statusCode).toBe(200);
                return AccountProfileResponseSchema.parse(response.json()).repairCandidates?.discussions;
            };
            expect.soft(await hint(owner.id)).toBeUndefined();
            await db.account.update({ where: { id: recipient.id }, data: createSignedAccountContentBinding() });
            expect.soft(await hint(owner.id)).toBe(true);
            expect.soft(await hint(inviter.id)).toBe(true);
            expect.soft(await hint(recipient.id)).toBeUndefined();

            await db.userKVStore.create({ data: {
                accountId: owner.id, key: buildItemSharesKvKeyV1("discussion"), value: Buffer.from("fixture-share-record"),
            } });
            await db.discussionKeyEnvelope.create({ data: {
                discussionId: discussion.id, recipientAccountId: recipient.id, encryptedDataKey: Buffer.from("fixture-envelope"),
                recipientContentPublicKeyFingerprint: "previous-fingerprint",
            } });
            expect.soft(await hint(owner.id)).toBeUndefined();
            expect.soft(await hint(inviter.id)).toBeUndefined();
        });
    });

    it.each(["team", "group"] as const)("hints at a late encrypted Discussion recipient from a %s grant until delivery", async (kind) => {
        const owner = await createEnrolledE2eeFixtureAccount();
        const recipient = await createEnrolledE2eeFixtureAccount();
        const team = await db.team.create({ data: { name: "Late Discussion recipient" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "admin", status: "active" } });
        const group = kind === "group" ? await db.teamGroup.create({ data: { teamId: team.id, name: "Reviewers" } }) : null;
        const authentication = createPresentUserSessionAccessAuthentication();
        const dataKey = randomBytes(32);
        const ownerEnvelope = await sealEnrolledRecipientKey(owner.id, dataKey, "discussion");
        const created = await createDiscussion({ actorAccountId: owner.id, authentication, request: {
            creationLocalId: crypto.randomUUID(), titleContent: { t: "encrypted", c: "opaque-title" },
            creationEqualityEvidenceV1: { kind: "e2eeTag", tag: "A".repeat(43) },
            dataEncryptionKey: ownerEnvelope.encryptedDataKey,
            expectedOwnerContentPublicKeyFingerprint: ownerEnvelope.recipientContentPublicKeyFingerprint,
            firstMessage: { localId: crypto.randomUUID(), content: { t: "encrypted", c: "opaque-message" },
                requestEqualityEvidenceV1: { kind: "e2eeTag", tag: "B".repeat(43) }, mentionedAccountIds: [] },
        } });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        const principal = group ? { kind: "group" as const, teamId: team.id, groupId: group.id } : { kind: "team" as const, teamId: team.id };
        expect(await setDiscussionGrant({ actorAccountId: owner.id, discussionId, authentication,
            request: { principal, accessLevel: "edit" } })).toMatchObject({ ok: true, value: { changed: true } });

        await withAuthenticatedTestApp((app) => accountRoutes(app), async (app) => {
            const hint = async (accountId: string) => {
                const response = await app.inject({ url: "/v1/account/profile?includeRepairCandidates=1",
                    headers: { "x-test-user-id": accountId } });
                expect(response.statusCode).toBe(200);
                return AccountProfileResponseSchema.parse(response.json()).repairCandidates?.discussions;
            };
            expect(await hint(owner.id)).toBeUndefined();

            const membership = await db.teamMembership.create({ data: {
                teamId: team.id, accountId: recipient.id, role: "member", status: "active",
            } });
            if (group) {
                expect(await hint(owner.id)).toBeUndefined();
                await db.teamGroupMembership.create({ data: {
                    teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id, nativeContribution: true,
                } });
            }
            expect(await getDiscussion({ actorAccountId: owner.id, discussionId, authentication })).toMatchObject({
                ok: true, value: { discussion: { recipientKeyPreparationRequired: true } },
            });
            expect.soft(await hint(owner.id)).toBe(true);
            expect(await hint(recipient.id)).toBeUndefined();

            const recipientEnvelope = await sealEnrolledRecipientKey(recipient.id, dataKey, "discussion");
            expect(await commitDiscussionRecipientKeyEnvelopes({ actorAccountId: owner.id, discussionId, authentication,
                request: { expectedDataEncryptionKey: ownerEnvelope.encryptedDataKey, recipientKeyEnvelopes: [recipientEnvelope] },
            })).toMatchObject({ ok: true, value: { appliedRecipientAccountIds: [recipient.id] } });
            expect(await hint(owner.id)).toBeUndefined();
            expect(await getDiscussion({ actorAccountId: recipient.id, discussionId, authentication })).toMatchObject({
                ok: true, value: { discussion: { keyReadiness: true, dataEncryptionKey: recipientEnvelope.encryptedDataKey } },
            });
        });
    });

    it("projects a stored 0.2 Antigravity profile and revision through qualified V4 without scalar peer leakage", async () => {
        const account = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" },
            select: { id: true },
        });
        // The predecessor row retains its scalar identity and sealed v2 metadata.
        // Only the existing storage-ingress owner supplies the required qualified columns.
        const predecessor = {
            vendor: "antigravity",
            profileId: "work",
            token: Buffer.from("sealed-antigravity-credential", "utf8"),
            metadata: {
                v: 2, format: "account_scoped_v1", kind: "oauth",
                credentialRevision: "csr_1123456789ABCDEFGHJKMNPQRS",
                providerEmail: "selected@example.com",
            },
        };
        const identity = resolveLegacyServiceAccountTokenIdentityFields({
            serviceId: predecessor.vendor,
            profileId: predecessor.profileId,
            credentialKind: "oauth",
        });
        expect(identity).toMatchObject({
            servicePluginId: "happier.agent.antigravity",
            serviceLocalId: "antigravity-account",
            connectedAccountId: "work",
            authenticationModeId: "oauth-personal",
        });
        const stored = await db.serviceAccountToken.create({
            data: { accountId: account.id, ...predecessor, ...identity },
        });
        await withAuthenticatedTestApp((app) => accountRoutes(app), async (app) => {
            const response = await app.inject({
                method: "GET", url: "/v1/account/profile",
                headers: { "x-test-user-id": account.id },
            });
            expect(response.statusCode).toBe(200);
            const body = response.json();
            expect(body.connectedAccountsV4).toEqual([
                expect.objectContaining({
                    ref: { service: { pluginId: "happier.agent.antigravity", localId: "antigravity-account" }, accountId: "work" },
                    status: "connected", authenticationModeId: "oauth-personal",
                    revisionSemantics: "revisioned",
                    credentialRevision: predecessor.metadata.credentialRevision,
                    providerIdentity: expect.objectContaining({ email: "selected@example.com" }),
                }),
            ]);
            expect(body.connectedServicesV2).toEqual([]);
            expect(body.connectedServiceCredentialRevisionsV1).toEqual([]);
            const after = await db.serviceAccountToken.findUniqueOrThrow({ where: { id: stored.id } });
            expect(after.vendor).toBe(predecessor.vendor);
            expect(after.profileId).toBe(predecessor.profileId);
            expect(after.metadata).toEqual(predecessor.metadata);
            expect(Buffer.from(after.token)).toEqual(predecessor.token);

            const currentRef = {
                service: { pluginId: "happier.agent.antigravity", localId: "antigravity-account" },
                accountId: "fresh",
            };
            const created = await mutateQualifiedConnectedServiceCredential({
                accountId: account.id, ref: currentRef,
                expectedCredentialRevision: null,
                authenticationModeId: "oauth-personal",
                content: { t: "encrypted", c: "c2VhbGVkLW5ldy1hbnRpZ3Jhdml0eQ==" },
                metadata: { scopes: [], providerIdentity: { email: "fresh@example.com" } },
            });
            expect(created.status).toBe("written");
            if (created.status !== "written") throw new Error("Qualified Antigravity credential was not written");
            const currentResponse = await app.inject({
                method: "GET", url: "/v1/account/profile",
                headers: { "x-test-user-id": account.id },
            });
            expect(currentResponse.statusCode).toBe(200);
            const currentBody = currentResponse.json();
            expect(currentBody.connectedAccountsV4).toHaveLength(2);
            expect(currentBody.connectedAccountsV4).toEqual(expect.arrayContaining([
                expect.objectContaining({
                    ref: currentRef, authenticationModeId: "oauth-personal", status: "connected",
                    credentialRevision: created.credentialRevision,
                    providerIdentity: expect.objectContaining({ email: "fresh@example.com" }),
                }),
            ]));
            expect(currentBody.connectedServicesV2).toEqual([]);
            expect(currentBody.connectedServiceCredentialRevisionsV1).toEqual([]);
        });
    });

    it("projects historical Gemini OAuth as needs_reauth without changing its legacy kind", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_CREDENTIALS_AT_REST:
                "none",
        });
        await withAuthenticatedTestApp(
            (app) => accountRoutes(app as any),
            async (app) => {
                const account = await db.account.create({
                    data: {
                        publicKey: null,
                        encryptionMode: "plain",
                    },
                    select: { id: true },
                });
                const legacy =
                    resolveLegacyServiceAccountTokenIdentityFields({
                        serviceId: "gemini",
                        profileId: "old-oauth",
                        credentialKind: "oauth",
                    });
                await expect(
                    mutateQualifiedConnectedServiceCredential({
                        accountId: account.id,
                        ref: {
                            service: {
                                pluginId: legacy.servicePluginId,
                                localId: legacy.serviceLocalId,
                            },
                            accountId: legacy.connectedAccountId,
                        },
                        expectedCredentialRevision: null,
                        authenticationModeId:
                            legacy.authenticationModeId,
                        content: {
                            t: "plain",
                            v: { oauth: "historical" },
                        },
                        metadata: { scopes: [] },
                        legacyIdentity: {
                            serviceId: "gemini",
                            profileId: "old-oauth",
                        },
                    }),
                ).resolves.toMatchObject({ status: "written" });

                const response = await app.inject({
                    method: "GET",
                    url: "/v1/account/profile",
                    headers: { "x-test-user-id": account.id },
                });
                expect(response.statusCode).toBe(200);
                const body = response.json() as any;
                expect(body.connectedServicesV2).toEqual(
                    expect.arrayContaining([
                        expect.objectContaining({
                            serviceId: "gemini",
                            profiles: expect.arrayContaining([
                                expect.objectContaining({
                                    profileId: "old-oauth",
                                    kind: "oauth",
                                    status: "needs_reauth",
                                }),
                            ]),
                        }),
                    ]),
                );
                expect(body.connectedAccountsV4).toEqual([
                    expect.objectContaining({
                        authenticationModeId: null,
                        status: "needs_reauth",
                    }),
                ]);
                expect(JSON.stringify(body)).not.toContain(
                    "legacy-oauth-unsupported",
                );
            },
        );
    });

    it("GET /v1/account/profile includes connectedServicesV2 with per-profile status", async () => {
        await withAuthenticatedTestApp(
            (app) => accountRoutes(app as any),
            async (app) => {
                const account = await db.account.create({
                    data: { publicKey: "pk-profile-csv2" },
                    select: { id: true },
                });

                // Legacy token (v1) stored under the same service id but without v2 metadata.
                await db.serviceAccountToken.create({
                    data: {
                        accountId: account.id,
                        vendor: "anthropic",
                        profileId: "default",
                        ...createLegacyCredentialFixtureIdentity({
                            serviceId: "anthropic",
                            profileId: "default",
                        }),
                        token: Buffer.from("legacy", "utf8"),
                        metadata: null,
                    },
                });

                // Sealed v2 record (ciphertext bytes + v2 metadata only; server never decrypts).
                const workCredential = await db.serviceAccountToken.create({
                    data: {
                        accountId: account.id,
                        vendor: "openai-codex",
                        profileId: "work",
                        ...createLegacyCredentialFixtureIdentity({
                            serviceId: "openai-codex",
                            profileId: "work",
                            credentialKind: "oauth",
                        }),
                        token: Buffer.from("c2VhbGVk", "utf8"),
                        metadata: {
                            v: 2,
                            format: "account_scoped_v1",
                            kind: "oauth",
                            credentialRevision: "csr_1123456789ABCDEFGHJKMNPQRS",
                            providerEmail: "user@example.com",
                            health: {
                                v: 1,
                                status: "needs_reauth",
                                reconnectRequired: true,
                                lastRefreshFailureKind: "invalid_grant",
                                lastRefreshFailureAt: 2,
                            },
                        } as any,
                        expiresAt: new Date(Date.now() + 3600_000),
                    },
                });
                await db.serviceAccountToken.create({
                    data: {
                        accountId: account.id,
                        vendor: "openai-codex",
                        profileId: "legacy-v2-no-revision",
                        ...createLegacyCredentialFixtureIdentity({
                            serviceId: "openai-codex",
                            profileId: "legacy-v2-no-revision",
                            credentialKind: "oauth",
                        }),
                        token: Buffer.from("c2VhbGVk", "utf8"),
                        metadata: {
                            v: 2,
                            format: "account_scoped_v1",
                            kind: "oauth",
                        },
                    },
                });
                const group = await db.connectedServiceAuthGroup.create({
                    data: {
                        accountId: account.id,
                        vendor: "openai-codex",
                        groupId: "codex-main",
                        ...createLegacyGroupFixtureIdentity({
                            serviceId: "openai-codex",
                            groupId: "codex-main",
                        }),
                        displayName: "Codex Main",
                        activeProfileId: "work",
                        activeConnectedAccountId: "work",
                        generation: 3,
                        policyJson: JSON.stringify(ConnectedServiceAuthGroupPolicyV1Schema.parse({})),
                    },
                });
                await db.connectedServiceAuthGroupMember.create({
                    data: {
                        groupDbId: group.id,
                        accountId: account.id,
                        vendor: "openai-codex",
                        groupId: "codex-main",
                        profileId: "work",
                        ...createLegacyGroupMemberFixtureIdentity({
                            serviceId: "openai-codex",
                            profileId: "work",
                            groupId: "codex-main",
                            credentialId: workCredential.id,
                            credentialKind: "oauth",
                        }),
                        priority: 10,
                    },
                });

                // Plain/v3 credential rows are also account-level connected services.
                await db.serviceAccountToken.create({
                    data: {
                        accountId: account.id,
                        vendor: "github",
                        profileId: "personal",
                        ...createLegacyCredentialFixtureIdentity({
                            serviceId: "github",
                            profileId: "personal",
                            credentialKind: "token",
                        }),
                        token: Buffer.from("{}", "utf8"),
                        metadata: {
                            v: 3,
                            storage: "plain_json_v1",
                            kind: "oauth",
                            providerEmail: "plain@example.com",
                            providerAccountId: "github-plain-account",
                        } as any,
                    },
                });

                // Legacy token (v1) stored under the same service id but without v2 metadata.
                await db.serviceAccountToken.create({
                    data: {
                        accountId: account.id,
                        vendor: "openai",
                        profileId: "default",
                        ...createLegacyCredentialFixtureIdentity({
                            serviceId: "openai",
                            profileId: "default",
                        }),
                        token: Buffer.from("legacy-openai", "utf8"),
                        metadata: null,
                    },
                });

                const res = await app.inject({
                    method: "GET",
                    url: "/v1/account/profile",
                    headers: { "x-test-user-id": account.id },
                });

                expect(res.statusCode).toBe(200);
                const body = res.json() as any;
                expect(Array.isArray(body.connectedServicesV2)).toBe(true);
                expect(body.connectedServiceCredentialRevisionsV1).toEqual([{
                    serviceId: "openai-codex",
                    profileId: "work",
                    credentialRevision: "csr_1123456789ABCDEFGHJKMNPQRS",
                }]);
                expect(body.connectedServicesV2).toEqual(expect.arrayContaining([
                    expect.objectContaining({
                        serviceId: "openai-codex",
                        profiles: expect.arrayContaining([
                            expect.objectContaining({
                                profileId: "work",
                                status: "needs_reauth",
                                providerEmail: "user@example.com",
                                health: expect.objectContaining({
                                    status: "needs_reauth",
                                    reconnectRequired: true,
                                    lastRefreshFailureKind: "invalid_grant",
                                }),
                            }),
                        ]),
                        groups: [
                            {
                                groupId: "codex-main",
                                displayName: "Codex Main",
                                activeProfileId: "work",
                                generation: 3,
                                memberProfileIds: ["work"],
                            },
                        ],
                    }),
                    expect.objectContaining({
                        serviceId: "github",
                        profiles: [
                            expect.objectContaining({
                                profileId: "personal",
                                status: "connected",
                                kind: "token",
                                providerEmail: "plain@example.com",
                                providerAccountId: "github-plain-account",
                            }),
                        ],
                    }),
                    expect.objectContaining({
                        serviceId: "openai",
                        profiles: [
                            expect.objectContaining({
                                profileId: "default",
                                status: "needs_reauth",
                            }),
                        ],
                    }),
                    expect.objectContaining({
                        serviceId: "anthropic",
                        profiles: [
                            expect.objectContaining({
                                profileId: "default",
                                status: "needs_reauth",
                            }),
                        ],
                    }),
                ]));
            },
        );
    });

    it("GET /v1/account/profile clears impossible auth-group activeProfileId values from the synced projection", async () => {
        await withAuthenticatedTestApp(
            (app) => accountRoutes(app as any),
            async (app) => {
                const account = await db.account.create({
                    data: { publicKey: "pk-profile-disabled-active" },
                    select: { id: true },
                });

                const workCredential = await db.serviceAccountToken.create({
                    data: {
                        accountId: account.id,
                        vendor: "openai-codex",
                        profileId: "work",
                        ...createLegacyCredentialFixtureIdentity({
                            serviceId: "openai-codex",
                            profileId: "work",
                            credentialKind: "oauth",
                        }),
                        token: Buffer.from("work", "utf8"),
                        metadata: { v: 2, format: "account_scoped_v1", kind: "oauth" } as any,
                    },
                });
                const disabledCredential = await db.serviceAccountToken.create({
                    data: {
                        accountId: account.id,
                        vendor: "openai-codex",
                        profileId: "disabled-backup",
                        ...createLegacyCredentialFixtureIdentity({
                            serviceId: "openai-codex",
                            profileId: "disabled-backup",
                            credentialKind: "oauth",
                        }),
                        token: Buffer.from("backup", "utf8"),
                        metadata: { v: 2, format: "account_scoped_v1", kind: "oauth" } as any,
                    },
                });

                const group = await db.connectedServiceAuthGroup.create({
                    data: {
                        accountId: account.id,
                        vendor: "openai-codex",
                        groupId: "codex-main",
                        ...createLegacyGroupFixtureIdentity({
                            serviceId: "openai-codex",
                            groupId: "codex-main",
                        }),
                        activeProfileId: "disabled-backup",
                        generation: 4,
                        policyJson: JSON.stringify(ConnectedServiceAuthGroupPolicyV1Schema.parse({})),
                    },
                });
                await db.connectedServiceAuthGroupMember.create({
                    data: {
                        groupDbId: group.id,
                        accountId: account.id,
                        vendor: "openai-codex",
                        groupId: "codex-main",
                        profileId: "work",
                        ...createLegacyGroupMemberFixtureIdentity({
                            serviceId: "openai-codex",
                            profileId: "work",
                            groupId: "codex-main",
                            credentialId: workCredential.id,
                            credentialKind: "oauth",
                        }),
                        priority: 10,
                    },
                });
                await db.connectedServiceAuthGroupMember.create({
                    data: {
                        groupDbId: group.id,
                        accountId: account.id,
                        vendor: "openai-codex",
                        groupId: "codex-main",
                        profileId: "disabled-backup",
                        ...createLegacyGroupMemberFixtureIdentity({
                            serviceId: "openai-codex",
                            profileId: "disabled-backup",
                            groupId: "codex-main",
                            credentialId: disabledCredential.id,
                            credentialKind: "oauth",
                        }),
                        priority: 20,
                        enabled: false,
                    },
                });

                const res = await app.inject({
                    method: "GET",
                    url: "/v1/account/profile",
                    headers: { "x-test-user-id": account.id },
                });

                expect(res.statusCode).toBe(200);
                const body = res.json() as any;
                expect(body.connectedServicesV2).toEqual(expect.arrayContaining([
                    expect.objectContaining({
                        serviceId: "openai-codex",
                        groups: [
                            {
                                groupId: "codex-main",
                                displayName: null,
                                activeProfileId: null,
                                generation: 4,
                                memberProfileIds: ["work"],
                            },
                        ],
                    }),
                ]));
            },
        );
    });

    it("projects legacy account fields from the canonical qualified identity", async () => {
        await withAuthenticatedTestApp(
            (app) => accountRoutes(app as any),
            async (app) => {
                const account = await db.account.create({
                    data: { publicKey: "pk-profile-canonical-identity" },
                    select: { id: true },
                });
                const qualifiedIdentity =
                    resolveLegacyServiceAccountTokenIdentityFields({
                        serviceId: "anthropic",
                        profileId: "default",
                    });
                await db.serviceAccountToken.create({
                    data: {
                        accountId: account.id,
                        vendor: "openai",
                        profileId: "default",
                        ...qualifiedIdentity,
                        token: Buffer.from("legacy-anthropic", "utf8"),
                        metadata: null,
                    },
                });

                const response = await app.inject({
                    method: "GET",
                    url: "/v1/account/profile",
                    headers: { "x-test-user-id": account.id },
                });

                expect(response.statusCode).toBe(200);
                expect(response.json()).toMatchObject({
                    connectedServices: ["anthropic"],
                    connectedServicesV2: [{
                        serviceId: "anthropic",
                        profiles: [
                            expect.objectContaining({
                                profileId: "default",
                            }),
                        ],
                        groups: [],
                    }],
                    connectedAccountsV4: [
                        expect.objectContaining({
                            ref: {
                                service: {
                                    pluginId:
                                        qualifiedIdentity.servicePluginId,
                                    localId:
                                        qualifiedIdentity.serviceLocalId,
                                },
                                accountId: "default",
                            },
                        }),
                    ],
                });
            },
        );
    });

    it("GET /v1/account/profile keeps Connected Accounts projected when the retired master env is off", async () => {
        harness.resetEnv({ HAPPIER_FEATURE_CONNECTED_SERVICES__ENABLED: "0" });

        await withAuthenticatedTestApp(
            (app) => accountRoutes(app as any),
            async (app) => {
                const account = await db.account.create({
                    data: { publicKey: "pk-profile-csv2-disabled" },
                    select: { id: true },
                });

                await db.serviceAccountToken.create({
                    data: {
                        accountId: account.id,
                        vendor: "openai",
                        profileId: "default",
                        ...createLegacyCredentialFixtureIdentity({
                            serviceId: "openai",
                            profileId: "default",
                        }),
                        token: Buffer.from("legacy-openai", "utf8"),
                        metadata: null,
                    },
                });

                await db.serviceAccountToken.create({
                    data: {
                        accountId: account.id,
                        vendor: "openai-codex",
                        profileId: "work",
                        ...createLegacyCredentialFixtureIdentity({
                            serviceId: "openai-codex",
                            profileId: "work",
                            credentialKind: "oauth",
                        }),
                        token: Buffer.from("c2VhbGVk", "utf8"),
                        metadata: { v: 2, format: "account_scoped_v1", kind: "oauth" } as any,
                    },
                });

                const res = await app.inject({
                    method: "GET",
                    url: "/v1/account/profile",
                    headers: { "x-test-user-id": account.id },
                });

                expect(res.statusCode).toBe(200);
                const body = res.json() as any;
                expect(body.connectedServices).toEqual(expect.arrayContaining(["openai"]));
                expect(body.connectedServicesV2).toEqual(expect.arrayContaining([
                    expect.objectContaining({
                        serviceId: "openai",
                        profiles: expect.arrayContaining([
                            expect.objectContaining({ profileId: "default" }),
                        ]),
                    }),
                    expect.objectContaining({
                        serviceId: "openai-codex",
                        profiles: expect.arrayContaining([
                            expect.objectContaining({ profileId: "work" }),
                        ]),
                    }),
                ]));
            },
        );
    });

    it.each([true, false])("GET /v1/account/profile derives active group truth from V4 with legacy projection enabled=%s", async (legacyGroupsEnabled) => {
        harness.resetEnv({
            HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_GROUPS__ENABLED: legacyGroupsEnabled ? "1" : "0",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_CREDENTIALS_AT_REST:
                "none",
        });

        await withAuthenticatedTestApp(
            (app) => accountRoutes(app as any),
            async (app) => {
                const account = await db.account.create({
                    data: {
                        publicKey: null,
                        encryptionMode: "plain",
                    },
                    select: { id: true },
                });
                const identity =
                    resolveLegacyServiceAccountTokenIdentityFields({
                        serviceId: "openai-codex",
                        profileId: "work",
                        credentialKind: "oauth",
                    });
                const service = {
                    pluginId: identity.servicePluginId,
                    localId: identity.serviceLocalId,
                };
                const credential =
                    await mutateQualifiedConnectedServiceCredential({
                        accountId: account.id,
                        ref: {
                            service,
                            accountId: identity.connectedAccountId,
                        },
                        expectedCredentialRevision: null,
                        authenticationModeId:
                            identity.authenticationModeId,
                        content: {
                            t: "plain",
                            v: { accessToken: "credential" },
                        },
                        metadata: { scopes: [] },
                    });
                expect(credential.status).toBe("written");
                const group =
                    await createQualifiedConnectedAccountGroup({
                        accountId: account.id,
                        service,
                        group: {
                            groupId: "codex-main",
                            displayName: "Codex Main",
                        },
                        initialMembers: [{
                            connectedAccountId:
                                identity.connectedAccountId,
                        }],
                        activeConnectedAccountId:
                            identity.connectedAccountId,
                    });
                expect(group.status).toBe("written");

                // Retained qualified groups can have no legacy shadow. The V4
                // active account, also consumed by spawn, remains authoritative.
                await db.connectedServiceAuthGroup.updateMany({
                    where: { accountId: account.id, groupId: "codex-main" },
                    data: { activeProfileId: null },
                });

                const response = await app.inject({
                    method: "GET",
                    url: "/v1/account/profile",
                    headers: { "x-test-user-id": account.id },
                });

                expect(response.statusCode).toBe(200);
                const body = AccountProfileResponseSchema.parse(response.json());
                expect(body.connectedServicesV2).toEqual([
                    expect.objectContaining({
                        serviceId: "openai-codex",
                        groups: legacyGroupsEnabled ? [expect.objectContaining({
                            groupId: "codex-main",
                            activeProfileId: identity.connectedAccountId,
                            generation: body.connectedAccountGroupsV4[0]?.generation,
                            memberProfileIds: [identity.connectedAccountId],
                        })] : [],
                    }),
                ]);
                expect(body.connectedAccountGroupsV4).toEqual([
                    expect.objectContaining({
                        ref: {
                            service,
                            groupId: "codex-main",
                        },
                        activeConnectedAccountId:
                            identity.connectedAccountId,
                        members: [
                            expect.objectContaining({
                                connectedAccountId:
                                    identity.connectedAccountId,
                            }),
                        ],
                    }),
                ]);
            },
        );
    });
});
