import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
    CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1,
    ConnectedServiceAuthGroupPolicyV1Schema,
} from "@happier-dev/protocol";
import { PROVIDER_BROKER_OPEN_HTTP_PATH_V1 } from "@happier-dev/protocol/providers/brokerRouteGrantV1";

import { homeDomainActionPathForMethod } from "@/app/api/routes/actions/homeDomainActionRoute";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import {
    createLegacyCredentialFixtureIdentity,
    createLegacyGroupFixtureIdentity,
    createLegacyGroupMemberFixtureIdentity,
} from "@/app/api/routes/connect/testkit/qualifiedConnectedAccountFixtureIdentity";

import { registerTeamCredentialProviderBrokerRoutes } from "./providerBrokerRoutes";
import { registerTeamCredentialResourceRoutes } from "./registerTeamCredentialResourceRoutes";
import { listTeamCredentialSourceCandidatesInTx } from "./resourceSourceCandidates";

const SERVICE_ID = "openai-codex" as const;
const TEST_AUTHENTICATION = {
    authenticationAuthority: "present_user",
    authenticationEvidence: [],
} as const;

async function createPool(params: Readonly<{
    accountId: string;
    groupId: string;
    displayName: string | null;
    memberProfileIds: readonly Readonly<{
        profileId: string;
        enabled: boolean;
        directExportSupported?: boolean;
    }>[];
}>) {
    const group = await db.connectedServiceAuthGroup.create({
        data: {
            accountId: params.accountId,
            vendor: SERVICE_ID,
            groupId: params.groupId,
            ...createLegacyGroupFixtureIdentity({ serviceId: SERVICE_ID, groupId: params.groupId }),
            displayName: params.displayName,
            policyJson: JSON.stringify(ConnectedServiceAuthGroupPolicyV1Schema.parse({})),
        },
    });
    for (const member of params.memberProfileIds) {
        const credential = await db.serviceAccountToken.create({
            data: {
                accountId: params.accountId,
                vendor: SERVICE_ID,
                profileId: member.profileId,
                // The identity helper owns the authentication mode too; naming
                // one here would let a fixture claim a mode the service does
                // not have.
                ...createLegacyCredentialFixtureIdentity({ serviceId: SERVICE_ID, profileId: member.profileId }),
                token: Buffer.from("encrypted"),
                metadata: member.directExportSupported === undefined
                    ? undefined
                    : {
                        v: 4,
                        storage: "stored_envelope_v1",
                        credentialRevision: `csr_source_candidate_revision_${member.profileId}`,
                        contributionContractVersion: "artifact-test-1",
                        ...(member.directExportSupported
                            ? { directExportContract: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 }
                            : {}),
                        values: { scopes: [] },
                    },
            },
        });
        await db.connectedServiceAuthGroupMember.create({
            data: {
                groupDbId: group.id,
                accountId: params.accountId,
                vendor: SERVICE_ID,
                groupId: params.groupId,
                profileId: member.profileId,
                enabled: member.enabled,
                ...createLegacyGroupMemberFixtureIdentity({
                    serviceId: SERVICE_ID,
                    profileId: member.profileId,
                    groupId: params.groupId,
                    credentialId: credential.id,
                }),
            },
        });
    }
    return group;
}

describe("Team credential source candidates", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "team-credential-sources-",
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
                HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: "1",
            },
        });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    async function createPersonalShare() {
        const [custodian, recipient, unrelated] = await Promise.all(
            Array.from({ length: 3 }, () => db.account.create({ data: { encryptionMode: "plain" } })),
        );
        const pool = await createPool({
            accountId: custodian.id,
            groupId: "personal-pool",
            displayName: "Personal pool",
            memberProfileIds: [{ profileId: "member", enabled: true, directExportSupported: true }],
        });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: null,
            custodianAccountId: custodian.id,
            displayName: "Shared source",
            quotaVisible: false,
            disclosureCeiling: "brokered_only",
            sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify({
                v: 1,
                kind: "connected_pool",
                target: { kind: "group", service: { pluginId: pool.servicePluginId, localId: pool.serviceLocalId }, groupId: pool.groupId },
                poolIncarnation: pool.id,
            }),
            accountGrants: { create: { accountId: recipient.id, deliveryMode: "brokered" } },
        } });
        return { custodian, recipient, unrelated, resource };
    }

    it("lists a personal share's own sources without exposing them to the recipient or another Account", async () => {
        const { custodian, recipient, unrelated, resource } = await createPersonalShare();
        await withAuthenticatedTestApp(registerTeamCredentialResourceRoutes, async app => {
            const responses = await Promise.all([custodian, recipient, unrelated].map(account => app.inject({
                method: "POST",
                url: homeDomainActionPathForMethod("teams.credentials.sources.list", "POST"),
                headers: { "x-test-user-id": account.id },
                payload: { teamId: null },
            })));
            expect(responses.map(response => response.statusCode)).toEqual([200, 200, 200]);
            const [offered, received, outside] = responses.map(response => response.json());
            expect(offered.candidates).toContainEqual(expect.objectContaining({ label: "Personal pool", offeredByResourceId: resource.id }));
            expect(offered.unencryptedMembers).toEqual([]);
            expect(received.candidates).toEqual([]);
            expect(outside.candidates).toEqual([]);
        });
    });

    it("keeps a personal share's quota visibility behind its recipient grant", async () => {
        const { custodian, recipient, unrelated, resource } = await createPersonalShare();
        await withAuthenticatedTestApp(registerTeamCredentialProviderBrokerRoutes, async app => {
            const responses = await Promise.all([custodian, recipient, unrelated].map(account => app.inject({
                method: "POST",
                url: PROVIDER_BROKER_OPEN_HTTP_PATH_V1,
                headers: { "x-test-user-id": account.id },
                payload: { v: 4, resourceId: resource.id, consumer: { kind: "quota_read" } },
            })));
            expect(responses.map(response => response.statusCode)).toEqual([200, 200, 200]);
            expect(responses.map(response => response.json())).toEqual([
                { ok: false, reasonCode: "access_removed" },
                { ok: false, reasonCode: "quota_hidden" },
                { ok: false, reasonCode: "access_removed" },
            ]);
        });
    });

    it("refuses a Team resource Test for a personal share without disclosing the share", async () => {
        const { custodian, recipient, unrelated, resource } = await createPersonalShare();
        await withAuthenticatedTestApp(registerTeamCredentialResourceRoutes, async app => {
            const responses = await Promise.all([custodian, recipient, unrelated].map(account => app.inject({
                method: "POST",
                url: homeDomainActionPathForMethod("teams.credentials.test", "POST"),
                headers: { "x-test-user-id": account.id },
                payload: { teamId: null, resourceId: resource.id },
            })));
            expect(responses.map(response => response.statusCode)).toEqual([404, 404, 404]);
            expect(responses.map(response => response.json().error)).toEqual(Array(3).fill("not_found_or_not_visible"));
        });
    });

    it("pins each offerable Pool to its persisted lifetime and names the resource already using it", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain", name: "Ada" } });
        const team = await db.team.create({ data: { name: "Sources team" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "admin" } });

        const offered = await createPool({
            accountId: owner.id,
            groupId: "already-shared",
            displayName: "Shared pool",
            memberProfileIds: [{ profileId: "a", enabled: true, directExportSupported: true }],
        });
        const free = await createPool({
            accountId: owner.id,
            groupId: "free-pool",
            displayName: null,
            // A member the owner switched off is capacity they withdrew, so it
            // must not be counted as one the Team could select from.
            memberProfileIds: [
                { profileId: "b", enabled: true, directExportSupported: true },
                { profileId: "c", enabled: true, directExportSupported: false },
                { profileId: "d", enabled: false },
            ],
        });

        const resource = await db.teamCredentialResource.create({
            data: {
                id: "resource-already-shared",
                teamId: team.id,
                custodianAccountId: owner.id,
                displayName: "Shared",
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "personal_allowed",
                sourceBindingJson: JSON.stringify({
                    v: 1,
                    kind: "connected_pool",
                    target: {
                        kind: "group",
                        service: { pluginId: offered.servicePluginId, localId: offered.serviceLocalId },
                        groupId: offered.groupId,
                    },
                    poolIncarnation: offered.id,
                }),
            },
        });

        const result = await inTx(tx => listTeamCredentialSourceCandidatesInTx(tx, {
            actorAccountId: owner.id,
            teamId: team.id,
            authentication: TEST_AUTHENTICATION,
        }));
        if (!result.ok) throw new Error(`expected candidates, got ${result.error}`);

        const byGroupId = new Map(result.candidates.map((candidate) => [
            candidate.source.kind === "connected_pool" ? candidate.source.target.groupId : "",
            candidate,
        ]));

        // The pin is the persisted incarnation, not the logical group id: it is
        // what makes deleting and recreating a Pool a different source rather
        // than a silent retarget of the Team's resource.
        expect(byGroupId.get("free-pool")).toMatchObject({
            source: { kind: "connected_pool", poolIncarnation: free.id },
            label: "free-pool",
            memberCount: 2,
            directExportSupport: "mixed",
            offeredByResourceId: null,
        });
        expect(byGroupId.get("already-shared")).toMatchObject({
            label: "Shared pool",
            memberCount: 1,
            directExportSupport: "supported",
            offeredByResourceId: resource.id,
        });
        // Provider connections are composed from the custodian client's
        // canonical local Provider registry because Home cannot read encrypted
        // Account Settings. Publishing support here lets that client-owned
        // candidate join this answer without pretending Home enumerated it.
        expect(result.supportedKinds).toEqual(["connected_account", "connected_pool", "provider_connection"]);
    });

    it("offers a Connected Account with its canonical presentation and immutable credential lifetime", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain", name: "Ada" } });
        const team = await db.team.create({ data: { name: "Connected source team" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "admin" } });
        const identity = createLegacyCredentialFixtureIdentity({ serviceId: SERVICE_ID, profileId: "primary" });
        const credential = await db.serviceAccountToken.create({
            data: {
                accountId: owner.id,
                vendor: SERVICE_ID,
                profileId: "primary",
                ...identity,
                token: Buffer.from("encrypted"),
                metadata: {
                    v: 4,
                    storage: "stored_envelope_v1",
                    credentialRevision: "csr_connected_source_candidate",
                    directExportContract: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1,
                    contributionContractVersion: "artifact-test-1",
                    values: {
                        displayName: "Work account",
                        scopes: [],
                    },
                    health: {
                        v: 1,
                        status: "connected",
                        reconnectRequired: false,
                    },
                },
            },
        });

        const result = await inTx(tx => listTeamCredentialSourceCandidatesInTx(tx, {
            actorAccountId: owner.id,
            teamId: team.id,
            authentication: TEST_AUTHENTICATION,
        }));
        if (!result.ok) throw new Error(`expected candidates, got ${result.error}`);

        expect(result.candidates).toContainEqual(expect.objectContaining({
            source: {
                v: 1,
                kind: "connected_account",
                target: {
                    kind: "account",
                        account: {
                            service: {
                                pluginId: identity.servicePluginId,
                                localId: identity.serviceLocalId,
                        },
                        accountId: "primary",
                    },
                },
                credentialIncarnation: credential.id,
            },
            label: "Work account",
            memberCount: null,
            directExportSupport: "supported",
            offeredByResourceId: null,
        }));
    });

    it("names the active members with a Plain Account to an encrypted sharer only", async () => {
        const [encrypted, plain, suspended] = await Promise.all([
            db.account.create({ data: { encryptionMode: "e2ee", username: "encrypted-sharer" } }),
            db.account.create({ data: { encryptionMode: "plain", username: "plain-member" } }),
            db.account.create({ data: { encryptionMode: "plain", username: "suspended-member" } }),
        ]);
        const team = await db.team.create({ data: { name: "Mixed team" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: encrypted.id, role: "member" } });
        const member = await db.teamMembership.create({ data: { teamId: team.id, accountId: plain.id, role: "member" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: suspended.id, role: "member", status: "suspended" } });
        const list = (actorAccountId: string) => inTx(tx => listTeamCredentialSourceCandidatesInTx(tx, {
            actorAccountId, teamId: team.id, authentication: TEST_AUTHENTICATION }));
        await expect(list(encrypted.id)).resolves.toMatchObject({ ok: true,
            unencryptedMembers: [{ teamMembershipId: member.id, displayName: "plain-member" }] });
        await expect(list(plain.id)).resolves.toMatchObject({ ok: true, unencryptedMembers: [] });
    });

    it("refuses a viewer this Team does not let offer their own credential", async () => {
        const guest = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "Guarded team" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: guest.id, role: "guest" } });
        await createPool({
            accountId: guest.id,
            groupId: "guest-pool",
            displayName: "Guest pool",
            memberProfileIds: [{ profileId: "g", enabled: true }],
        });

        // Owning a source is not permission to offer it: the Team's own decision
        // is, and a refusal must not leak the sources it would have listed.
        await expect(inTx(tx => listTeamCredentialSourceCandidatesInTx(tx, {
            actorAccountId: guest.id,
            teamId: team.id,
            authentication: TEST_AUTHENTICATION,
        }))).resolves.toEqual({ ok: false, error: "forbidden" });
    });

    it("offers every Pool of an Account that keeps 501", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "Many pools" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "admin" } });
        await db.connectedServiceAuthGroup.createMany({ data: Array.from({ length: 501 }, (_, index) => ({
            accountId: owner.id, vendor: SERVICE_ID, groupId: `pool-${index}`,
            ...createLegacyGroupFixtureIdentity({ serviceId: SERVICE_ID, groupId: `pool-${index}` }),
            policyJson: JSON.stringify(ConnectedServiceAuthGroupPolicyV1Schema.parse({})),
        })) });

        const result = await inTx(tx => listTeamCredentialSourceCandidatesInTx(tx, {
            actorAccountId: owner.id, teamId: team.id, authentication: TEST_AUTHENTICATION,
        }));
        expect(result.ok && result.candidates).toHaveLength(501);
    }, 60_000);

    it("does not offer another Account's Pools", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const other = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "Two owners team" } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: "admin" },
            { teamId: team.id, accountId: other.id, role: "admin" },
        ] });
        await createPool({
            accountId: other.id,
            groupId: "other-pool",
            displayName: "Not yours",
            memberProfileIds: [{ profileId: "x", enabled: true }],
        });

        const result = await inTx(tx => listTeamCredentialSourceCandidatesInTx(tx, {
            actorAccountId: owner.id,
            teamId: team.id,
            authentication: TEST_AUTHENTICATION,
        }));

        // Being a Team manager administers other people's resources; it never
        // makes their credentials yours to offer.
        expect(result).toMatchObject({ ok: true, candidates: [] });
    });
});
