import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createGitHubAppRegistrationConfigV1, encryptGitHubAppRegistrationSecretsV1 } from "@/app/integrations/github/githubManagedApp";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { removeDirectorySourceForActor } from "./directorySourceAdministration";
import { runEnterpriseIdentitySyncWorkerPass } from "./runtime/worker";

const github = vi.hoisted(() => ({ request: vi.fn() }));

// GitHub's installation client is the external boundary. Page parsing, staging,
// reconciliation, membership and Group changes, and removal remain real.
vi.mock("@/app/integrations/github/githubAppInstallationClient", async (importOriginal) => ({
    ...await importOriginal<typeof import("@/app/integrations/github/githubAppInstallationClient")>(),
    readGitHubAppInstallationEvidence: async () => ({
        githubAppId: 4242n,
        githubInstallationId: 909n,
        githubOrganizationId: 808n,
        githubOrganizationLogin: "acme",
        suspended: false,
        permissions: { members: "read" },
        events: [],
        repositorySelection: "all",
    }),
    createPurposeNarrowedGitHubInstallationOctokit: async () => ({
        octokit: { request: github.request },
        close: async () => undefined,
    }),
}));

describe("GitHub organization directory composed SQLite journey", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-github-directory-composed-",
            initAuth: false,
            initEncrypt: true,
            env: { HAPPIER_FEATURE_TEAMS__ENABLED: "1" },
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

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("withholds a partial read, admits a complete one, and takes back only what it gave", async () => {
        const account = async () => await db.account.create({ data: { publicKey: crypto.randomUUID() } });
        const [owner, provisioned, invited] = [await account(), await account(), await account()];
        const team = await db.team.create({ data: { name: "GitHub directory" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: invited.id, role: "member" } });
        const registrationId = `github-directory-${team.id}`;
        const registration = await db.gitHubAppRegistration.create({
            data: {
                id: registrationId,
                ownerTeamId: team.id,
                githubHost: "https://github.com",
                githubAppId: 4242n,
                githubClientId: `client-${team.id}`,
                config: createGitHubAppRegistrationConfigV1({ v: 1, privateKey: "test-directory-key" }),
                encryptedSecrets: encryptGitHubAppRegistrationSecretsV1({
                    registrationId, secrets: { v: 1, privateKey: "test-directory-key" },
                }),
                state: "verified",
                createdByAccountId: owner.id,
            },
        });
        const installation = await db.gitHubAppInstallation.create({
            data: {
                registrationId: registration.id,
                githubInstallationId: 909n,
                githubOrganizationId: 808n,
                githubOrganizationLogin: "acme",
                verifiedPermissions: { members: "read" },
                repositorySelection: "all",
                state: "verified",
            },
        });
        const source = await db.teamDirectorySource.create({
            data: {
                teamId: team.id,
                kind: "github_organization",
                state: "initializing",
                displayName: "acme",
                externalSourceKey: `github-composed:${team.id}`,
                bindingConfig: { v: 1, kind: "github_organization", githubOrganizationLogin: "acme" },
                githubAppInstallationId: installation.id,
                manualSyncRequestedAt: new Date("2026-09-05T10:00:00.000Z"),
            },
        });
        for (const [externalUserId, person] of [["5150", provisioned], ["6160", invited]] as const) {
            await db.teamProvisionedIdentity.create({
                data: { directorySourceId: source.id, teamId: team.id, externalUserId, state: "active", boundAccountId: person.id },
            });
        }
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel("Engineering") } });
        await db.teamExternalGroupBinding.create({
            data: {
                teamId: team.id, teamGroupId: group.id, directorySourceId: source.id,
                externalGroupId: "77", bindingMode: "native_target",
            },
        });
        const membership = async (accountId: string) => await db.teamMembership.findFirst({
            where: { teamId: team.id, accountId, status: "active" },
        });
        const groupMembers = async () => (await db.teamGroupMembership.findMany({
            where: { teamGroupId: group.id }, select: { teamMembership: { select: { accountId: true } } },
        })).map((row) => row.teamMembership.accountId).sort();

        const lastErrorCode = async () => (await db.teamDirectorySource.findUniqueOrThrow({
            where: { id: source.id }, select: { lastErrorCode: true },
        })).lastErrorCode;

        const people = [{ id: 5150, login: "octocat" }, { id: 6160, login: "hubot" }];
        let secondPageAvailable = false;
        github.request.mockImplementation(async (route: string, parameters: { page: number }) => {
            if (route === "GET /orgs/{org}/teams") return { data: [{ id: 77, name: "Engineering" }], headers: {} };
            if (route !== "GET /orgs/{org}/members") return { data: people, headers: {} };
            if (parameters.page === 1) return { data: [people[0]], headers: { link: "<https://api.github.com/next>; rel=\"next\"" } };
            if (!secondPageAvailable) throw Object.assign(new Error("provider unavailable"), { status: 503 });
            return { data: [people[1]], headers: {} };
        });

        expect(await runEnterpriseIdentitySyncWorkerPass()).toEqual({ status: "failed", sourceId: source.id });
        expect(await lastErrorCode()).toBe("directory_sync_unavailable");
        expect(github.request).toHaveBeenCalledWith("GET /orgs/{org}/members", expect.objectContaining({ page: 2 }));
        expect(await membership(provisioned.id)).toBeNull();
        expect(await groupMembers()).toEqual([]);

        secondPageAvailable = true;
        await db.teamDirectorySource.update({
            where: { id: source.id }, data: { manualSyncRequestedAt: new Date(), retryNotBefore: null },
        });
        const completed = await runEnterpriseIdentitySyncWorkerPass();
        expect(await lastErrorCode()).toBeNull();
        expect(completed).toEqual({ status: "completed", sourceId: source.id });
        expect(await membership(provisioned.id)).toMatchObject({ role: "member" });
        expect(await groupMembers()).toEqual([provisioned.id, invited.id].sort());

        expect(await removeDirectorySourceForActor({
            teamId: team.id, sourceId: source.id, actorAccountId: owner.id,
        })).toMatchObject({ ok: true, value: { status: "removed" } });
        expect(await membership(provisioned.id)).toBeNull();
        expect(await membership(invited.id)).toMatchObject({ role: "member" });
        expect(await groupMembers()).toEqual([]);
    });
});
