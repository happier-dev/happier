import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { resolveEffectiveSessionAccess } from "@/app/session/access/sessionAccess";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { db, getDbProviderFromEnv, initDbMysql, initDbPostgres, shutdownDbClient } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";

import { commitActiveWorkosProjectionEvent } from "../directory/directoryProjectionRepository";
import { prepareIdentityConnectionGroupRefresh } from "../memberships/identityConnectionGroupRefresh";

describe("Group membership continuity across external bindings", () => {
    let connected = false;

    beforeAll(async () => {
        const provider = getDbProviderFromEnv(process.env, "postgres");
        if (provider !== "postgres" && provider !== "mysql") throw new Error("Run with a PostgreSQL or MySQL DB-contract container");
        const testUrl = provider === "postgres"
            ? process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            : process.env.HAPPIER_TEST_MYSQL_DATABASE_URL;
        if (!process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID || !testUrl || process.env.DATABASE_URL !== testUrl) {
            throw new Error("Run with a disposable DB-contract container");
        }
        vi.stubEnv("HAPPIER_FEATURE_TEAMS__ENABLED", "1");
        vi.stubEnv("HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED", "1");
        vi.stubEnv("WORKOS_API_KEY", "sk_test_contribution");
        vi.stubEnv("WORKOS_CLIENT_ID", "client_contribution");
        if (provider === "mysql") await initDbMysql();
        else initDbPostgres();
        connected = true;
        await db.$connect();
        const teamProviderPolicy = {
            v: 1, allowedTeamProviderKinds: ["workos_sso"], teamJitAllowed: false, approvedGitHubEnterpriseOrigins: [],
        };
        await db.homeGovernancePolicy.upsert({
            where: { id: "home" }, create: { id: "home", teamProviderPolicy }, update: { teamProviderPolicy },
        });
    }, 180_000);

    afterAll(async () => {
        if (connected) await shutdownDbClient();
        vi.unstubAllEnvs();
    });

    it.each(["directory", "sign-in"] as const)("%s retains history and broker access across binding transfers", async (sourceKind) => {
        const historyStart = new Date("2020-01-01T00:00:00Z");
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const person = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({
            data: { name: randomUUID(), defaultSessionHistoryAccess: "from_membership" },
        });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const member = await db.teamMembership.create({
            data: { teamId: team.id, accountId: person.id, role: "member", sessionAccessStartsAt: historyStart },
        });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel("Engineering") } });
        const provider = await db.identityProviderInstance.create({
            data: { ownerTeamId: team.id, kind: "workos_sso", enabled: true, displayName: "Company", config: { v: 1, kind: "workos_sso" } },
        });
        const connection = await db.teamIdentityConnection.create({
            data: {
                teamId: team.id, providerInstanceId: provider.id,
                externalReference: { v: 1, kind: "workos_sso", organizationId: "org_contributions", connectionId: null },
                settings: { v: 1, kind: "workos_sso" },
            },
        });
        const directory = sourceKind === "directory" ? await db.teamDirectorySource.create({
            data: {
                teamId: team.id, kind: "workos_directory", displayName: "Directory", externalSourceKey: randomUUID(),
                teamIdentityConnectionId: connection.id, state: "active", eventCursor: "before",
                bindingConfig: { v: 1, kind: "workos_directory", workosDirectoryId: "directory_contributions" },
            },
        }) : null;
        const externalGroups = ["engineering-primary", "engineering-secondary"] as const;
        const [primary] = externalGroups;
        if (directory) {
            await db.teamProvisionedIdentity.create({
                data: { teamId: team.id, directorySourceId: directory.id, externalUserId: "person", state: "active", boundAccountId: person.id },
            });
            await db.teamDirectoryGroup.createMany({
                data: externalGroups.map(externalGroupId => ({
                    directorySourceId: directory.id, externalGroupId, externalDisplayName: externalGroupId, state: "active",
                })),
            });
            await db.teamDirectoryGroupMember.create({
                data: { directorySourceId: directory.id, externalGroupId: primary, externalUserId: "person" },
            });
        }
        const bindingIds = new Map<string, string>();
        for (const externalGroupId of externalGroups) {
            const binding = await db.teamExternalGroupBinding.create({
                data: {
                    id: `${team.id}-${externalGroupId}`,
                    teamId: team.id, teamGroupId: group.id, externalGroupId, bindingMode: "native_target",
                    ...(directory ? { directorySourceId: directory.id } : { teamIdentityConnectionId: connection.id }),
                },
            });
            bindingIds.set(externalGroupId, binding.id);
        }
        const pair = { teamGroupId: group.id, teamMembershipId: member.id };
        await db.teamGroupMembership.create({
            data: { ...pair, teamId: team.id, nativeContribution: false, sessionAccessStartsAt: historyStart },
        });
        await db.teamGroupMembershipExternalContribution.create({
            data: { ...pair, externalGroupBindingId: bindingIds.get(primary)! },
        });
        const session = await db.session.create({
            data: {
                accountId: owner.id, tag: randomUUID(), encryptionMode: "plain",
                metadata: JSON.stringify({ t: "plain", v: {} }), createdAt: new Date("2020-02-01T00:00:00Z"),
            },
        });
        await db.sessionGrant.create({
            data: { sessionId: session.id, principalKind: "group", teamGroupId: group.id, accessLevel: "view", effectiveAt: session.createdAt },
        });
        const resource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id, custodianAccountId: owner.id, displayName: storedPlainPrivateLabel("Brokered Credential"),
                sourceBindingJson: JSON.stringify({
                    v: 1, kind: "provider_connection", connectionId: randomUUID(),
                    connectionSecurityFingerprint: randomUUID(), credentialSlotId: "apiKey",
                }),
                disclosureCeiling: "brokered_only", sessionUsePolicy: "personal_allowed", enabled: true, revision: 1,
            },
        });
        await db.teamCredentialGroupGrant.create({
            data: { resourceId: resource.id, teamGroupId: group.id, deliveryMode: "brokered" },
        });

        let eventCursor = "before";
        async function observe(externalGroupId?: string) {
            if (directory) {
                const eventId = randomUUID();
                expect(await commitActiveWorkosProjectionEvent({
                    sourceId: directory.id, expectedPosition: { eventCursor }, eventId,
                    replaceGroupMembers: externalGroups.map(externalGroupId => ({ externalGroupId })),
                    groupMembers: externalGroupId ? [{ externalGroupId, externalUserId: "person" }] : [],
                })).toEqual({ applied: true });
                eventCursor = eventId;
                return;
            }
            const refresh = await prepareIdentityConnectionGroupRefresh({
                accountId: person.id, teamId: team.id, connectionId: connection.id,
                observeActiveExternalGroupIds: async () => new Set(externalGroupId ? [externalGroupId] : []),
            });
            expect(refresh).not.toBeNull();
            await inTx(async tx => {
                await refresh!.acquireAdmissionInTx(tx, { intent: "exclusive" });
                await refresh!.applyInTx(tx);
            });
        }
        const authentication = createPresentUserSessionAccessAuthentication({ env: {}, authenticationEvidence: [] });
        const access = () => resolveEffectiveSessionAccess(db, { accountId: person.id, sessionId: session.id, authentication });
        const revision = async () => (await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } })).revision;
        const membership = () => db.teamGroupMembership.findUnique({
            where: { teamGroupId_teamMembershipId: pair },
            select: { sessionAccessStartsAt: true, externalContributions: { select: { externalGroupBindingId: true } } },
        });

        expect(await access()).not.toBeNull();
        for (const externalGroupId of [externalGroups[1], primary]) {
            await observe(externalGroupId);
            expect.soft(await membership()).toEqual({
                sessionAccessStartsAt: historyStart,
                externalContributions: [{ externalGroupBindingId: bindingIds.get(externalGroupId) }],
            });
            expect.soft(await access()).not.toBeNull();
            expect.soft(await revision()).toBe(1);
        }

        const beforeDeparture = await revision();
        await observe();
        expect(await membership()).toBeNull();
        expect(await access()).toBeNull();
        expect(await revision()).toBe(beforeDeparture + 1);
        await observe(primary);
        expect((await membership())?.sessionAccessStartsAt?.getTime()).toBeGreaterThan(historyStart.getTime());
        expect(await access()).toBeNull();
        expect(await revision()).toBe(beforeDeparture + 1);
    });
});
