import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { encryptGitHubAppRegistrationSecretsV1 } from "@/app/integrations/github/githubManagedApp";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";

import { describeLinkedIds } from "./identityProviderCatalog";

let harness: LightSqliteHarness;

beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: "happier-provider-catalog-w30d-",
        initAuth: false,
        initEncrypt: true,
        initFiles: false,
    });
});

afterAll(async () => await harness.close());

afterEach(async () => {
    await db.identityProviderInstance.deleteMany({});
    await db.gitHubAppInstallation.deleteMany({});
    await db.gitHubAppRegistration.deleteMany({});
    await db.team.deleteMany({});
});

describe("describeLinkedIds batched managed GitHub presentation cost contract (W30-D)", () => {
    it("resolves 16 managed GitHub identity provider presentations in 1 batched GitHubAppInstallation query instead of 16 N+1 findUnique queries", async () => {
        const team = await db.team.create({ data: { name: "Batched GHES Team" } });
        const providerIds: string[] = [];
        const expectedHostByProviderId = new Map<string, string>();

        for (let index = 0; index < 16; index += 1) {
            const registrationId = `w30d-gh-reg-${index}`;
            const githubHost = index % 2 === 0
                ? `https://ghes-${index}.example.test`
                : "https://github.enterprise.shared.test";
            await db.gitHubAppRegistration.create({
                data: {
                    id: registrationId,
                    ownerTeamId: team.id,
                    githubHost,
                    githubAppId: BigInt(10_000 + index),
                    githubClientId: `Iv1.w30d-${index}`,
                    config: {
                        v: 1,
                        secretHealth: {
                            clientSecretConfigured: true,
                            privateKeyConfigured: true,
                            webhookSecretConfigured: false,
                        },
                    },
                    encryptedSecrets: encryptGitHubAppRegistrationSecretsV1({
                        registrationId,
                        secrets: { v: 1, clientSecret: "secret", privateKey: "key" },
                    }),
                    state: "verified",
                    lastVerifiedAt: new Date(),
                },
            });
            const installation = await db.gitHubAppInstallation.create({
                data: {
                    registrationId,
                    githubInstallationId: BigInt(20_000 + index),
                    githubOrganizationId: BigInt(30_000 + index),
                    githubOrganizationLogin: `Org${index}`,
                    repositorySelection: "all",
                    state: "verified",
                    verifiedPermissions: { members: "read" },
                    lastVerifiedAt: new Date(),
                },
            });
            const provider = await db.identityProviderInstance.create({
                data: {
                    ownerTeamId: team.id,
                    kind: "github_app_identity",
                    displayName: `Managed GHES ${index}`,
                    enabled: false,
                    config: { v: 1, kind: "github_app_identity" },
                    githubAppInstallationId: installation.id,
                },
            });
            providerIds.push(provider.id);
            expectedHostByProviderId.set(provider.id, githubHost);
        }

        const installationQueries: Array<{ action: string }> = [];
        const stop = observeSqliteRequests({
            before: (request) => {
                if (request.model === "GitHubAppInstallation") {
                    installationQueries.push({ action: request.action });
                }
            },
        });
        let presentations: Awaited<ReturnType<typeof describeLinkedIds>>;
        try {
            presentations = await describeLinkedIds({
                env: { HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test" },
                providerIds,
            });
        } finally {
            stop();
        }

        // Cost contract: 16 managed GitHub providers must execute at most 1 batched findMany (0 N+1 findUnique).
        expect(installationQueries.length).toBeLessThanOrEqual(1);
        expect(installationQueries.filter((query) => query.action === "findUnique")).toHaveLength(0);

        // Functional parity: every single linked provider gets its exact host URL and badge.
        for (const providerId of providerIds) {
            const expectedHost = expectedHostByProviderId.get(providerId)!;
            const entry = presentations.get(providerId);
            expect(entry).toBeDefined();
            expect(entry?.extractLinkedProvider?.({
                profile: { id: 1, login: "octocat", name: "Octo", avatar_url: "https://img.example/a.png" },
                providerLogin: "octocat",
            })).toEqual({
                displayName: "Octo",
                avatarUrl: "https://img.example/a.png",
                profileUrl: `${expectedHost}/octocat`,
            });
            expect(entry?.extractProfileBadge?.({
                profile: { id: 1, login: "octocat", name: "Octo", avatar_url: "https://img.example/a.png" },
                providerLogin: "octocat",
            })).toEqual({
                label: "@octocat",
                url: `${expectedHost}/octocat`,
            });
        }
    });
});
