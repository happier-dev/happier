import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AccountProfileSchema } from "@happier-dev/protocol/account/profile";
import { buildQualifiedPluginContributionKey } from "@happier-dev/protocol/plugins/contribution-identity";
import { QualifiedConnectedAccountGroupResponseV4Schema } from "@happier-dev/protocol/connect/qualified-connected-account-projections";

import { BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID } from "@happier-dev/protocol/connect/generatedBuiltInLegacyConnectedAccountCompatibility";

import { registerAccountProfileRoute } from "@/app/api/routes/account/registerAccountProfileRoute";
import { registerTeamRoutes } from "@/app/teams/registerTeamRoutes";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { ConnectedServiceAuthGroupGenerationConsumer } from "../../../../../../../cli/src/daemon/connectedServices/accountGroups/generation/ConnectedServiceAuthGroupGenerationConsumer";
import { parseConnectedServiceProjectionSnapshot } from "../../../../../../../cli/src/daemon/connectedServices/accountGroups/generation/connectedServiceProjectionSnapshot";
import { reconcileConnectedServiceAuthGroupGenerationForRuntimeTarget } from "../../../../../../../cli/src/daemon/connectedServices/accountGroups/generation/reconcileConnectedServiceAuthGroupGenerations";

import { mutateQualifiedConnectedServiceCredential } from "./credentialRepository";
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from "./registerQualifiedConnectedAccountCredentialRoutesV4";

describe("V4 Connected Account pool shared membership", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-v4-group-team-share-",
            initEncrypt: true,
            env: { HAPPIER_FEATURE_TEAMS__ENABLED: "1", HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: "1", HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_GROUPS__ENABLED: "1" },
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    it("reopens a pool with a granted brokered member and refuses a same-Team Account without the grant", async () => {
        const service = BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID["openai-codex"].service;
        const actor = await db.account.create({ data: { encryptionMode: "plain" } });
        const custodian = await db.account.create({ data: { encryptionMode: "plain" } });
        const outsider = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "Pool source Team" } });
        const actorMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: actor.id, role: "member" },
        });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: custodian.id, role: "owner" },
            { teamId: team.id, accountId: outsider.id, role: "member" },
        ] });
        let ownedRevision: string | null = null;
        for (const [ownerId, accountId] of [[actor.id, "owned-account"], [custodian.id, "upstream-account"]] as const) {
            const written = await mutateQualifiedConnectedServiceCredential({
                accountId: ownerId, ref: { service, accountId },
                authenticationModeId: "oauth", expectedCredentialRevision: null,
                content: { t: "plain", v: { accessToken: "synthetic-token" } },
                metadata: { displayName: "Connected account", scopes: [] },
            });
            expect(written.status).toBe("written");
            if (ownerId === actor.id && written.status === "written") ownedRevision = written.credentialRevision;
        }
        const upstream = await db.serviceAccountToken.findFirstOrThrow({ where: { accountId: custodian.id } });
        const broker = await db.machine.create({ data: {
            id: "shared-pool-broker", accountId: custodian.id, metadata: "{}", kind: "persistent", active: true,
        } });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: "Shared subscription",
            disclosureCeiling: "brokered_only",
            sessionUsePolicy: "personal_allowed",
            brokerMachineId: broker.id,
            sourceBindingJson: JSON.stringify({
                v: 1, kind: "connected_account",
                target: { kind: "account", account: { service, accountId: "upstream-account" } },
                credentialIncarnation: upstream.id,
            }),
            memberGrants: { create: { teamMembershipId: actorMembership.id, deliveryMode: "brokered" } },
        } });
        const teamCredential = { teamId: team.id, resourceId: resource.id };

        await withAuthenticatedTestApp(app => {
            registerQualifiedConnectedAccountCredentialRoutesV4(app);
            registerTeamRoutes(app);
            registerAccountProfileRoute(app);
        }, async app => {
            const catalog = async (accountId: string) => {
                const response = await app.inject({
                    method: "POST", url: "/v1/teams/credential-resources/entitled/list",
                    headers: { "x-test-user-id": accountId }, payload: { teamId: team.id },
                });
                expect(response.statusCode, response.body).toBe(200);
                return response.json().resources;
            };
            expect(await catalog(actor.id)).toContainEqual(expect.objectContaining({
                id: resource.id, poolMemberEligible: true,
                sourcePresentation: { kind: "connected_service", service },
            }));
            expect(await catalog(outsider.id)).toEqual([]);
            const createPool = async (accountId: string, groupId: string, poolService: Readonly<{ pluginId: string; localId: string }> = service) => {
                const response = await app.inject({
                    method: "POST", url: "/v4/connect/qualified/groups",
                    headers: { "x-test-user-id": accountId },
                    payload: { service: poolService, group: { groupId } },
                });
                expect(response.statusCode).toBe(200);
                return QualifiedConnectedAccountGroupResponseV4Schema.parse(response.json()).group;
            };
            const add = (accountId: string, pool: Awaited<ReturnType<typeof createPool>>, source: object) =>
                app.inject({
                    method: "POST", url: "/v4/connect/qualified/group/members",
                    headers: { "x-test-user-id": accountId },
                    payload: { group: pool.ref, expectedGeneration: pool.generation, expectedIncarnation: pool.incarnation, ...source },
                });

            const pool = await createPool(actor.id, "granted");
            const owned = await add(actor.id, pool, { connectedAccountId: "owned-account", priority: 1 });
            expect(owned.statusCode).toBe(200);
            const ownedPool = QualifiedConnectedAccountGroupResponseV4Schema.parse(owned.json()).group;
            expect(ownedPool.members).toMatchObject([{ connectedAccountId: "owned-account" }]);
            // A new pool works at once: its first usable member is in use without a further step.
            expect(ownedPool).toMatchObject({ activeConnectedAccountId: "owned-account",
                state: { activeSince: { accountId: "owned-account", atMs: expect.any(Number) } } });

            const assertPoolRemainsAvailable = async (group: typeof ownedPool) => {
                const response = await app.inject({
                    method: "GET", url: "/v1/account/profile",
                    headers: { "x-test-user-id": actor.id },
                });
                expect(response.statusCode, response.body).toBe(200);
                const snapshot = parseConnectedServiceProjectionSnapshot(AccountProfileSchema.parse(response.json()));
                const serviceId = buildQualifiedPluginContributionKey(group.ref.service);
                const unavailable: string[] = [];
                const consumer = new ConnectedServiceAuthGroupGenerationConsumer({
                    enforceGroupUnavailable: async ({ groupId }) => { unavailable.push(groupId); },
                    applyCommittedGeneration: async () => { throw new Error("The runtime already uses this account"); },
                    clearAdoptedGeneration: async () => {},
                    resolveGenerationApplicationScope: async () => ({ status: "supported", scope: "request_time_auth", ownerId: "test-runtime" }),
                    verifySharedGenerationApplication: async () => null,
                });
                await reconcileConnectedServiceAuthGroupGenerationForRuntimeTarget({
                    target: {
                        sessionId: "test-session",
                        connectedServicesBindingsRaw: {
                            v: 2, bindingsByServiceId: { [serviceId]: { source: "connected", selection: "group", groupId: group.ref.groupId } },
                        },
                        connectedServiceMaterializationIdentityV1: { id: "test-materialization" },
                        activeBindings: group.activeConnectedAccountId === null ? [] : [
                            { serviceId, groupId: group.ref.groupId, profileId: group.activeConnectedAccountId, generation: group.generation },
                        ],
                    },
                    consumer,
                    projectsService: snapshot.projectsService,
                    listCurrentGroups: async id => snapshot.groups.filter(candidate => candidate.serviceId === id),
                    resolveCredentialRevision: snapshot.resolveCredentialRevision,
                    resolveCredentialPresence: snapshot.resolveCredentialPresence,
                    executionAuthority: "runtime_recovery",
                });
                expect(unavailable).toEqual([]);
            };
            await assertPoolRemainsAvailable(ownedPool);

            const added = await add(actor.id, ownedPool, { teamCredential });
            expect(added.statusCode, added.body).toBe(200);
            const mixed = QualifiedConnectedAccountGroupResponseV4Schema.parse(added.json()).group;
            expect(mixed.members).toMatchObject([
                { connectedAccountId: "owned-account" },
                { teamCredential, memberKey: expect.any(String) },
            ]);
            expect(mixed.activeConnectedAccountId).toBe("owned-account");
            expect(mixed.state.activeSince).toEqual(ownedPool.state.activeSince);
            const reopened = await app.inject({
                method: "GET",
                url: "/v4/connect/qualified/group?group=" + encodeURIComponent(JSON.stringify(pool.ref)),
                headers: { "x-test-user-id": actor.id },
            });
            expect(reopened.statusCode, reopened.body).toBe(200);
            expect(QualifiedConnectedAccountGroupResponseV4Schema.parse(reopened.json()).group).toEqual(mixed);
            expect(reopened.body).not.toContain("upstream-account");

            const borrowedOnly = await add(actor.id, await createPool(actor.id, "borrowed-first"), { teamCredential });
            expect(borrowedOnly.statusCode, borrowedOnly.body).toBe(200);
            const borrowedPool = QualifiedConnectedAccountGroupResponseV4Schema.parse(borrowedOnly.json()).group;
            const borrowedFirst = borrowedPool.members[0];
            if (!borrowedFirst || !("memberKey" in borrowedFirst)) throw new Error("Missing shared pool member");
            expect(borrowedPool.activeTeamCredentialMemberKey).toBe(borrowedFirst.memberKey);

            // A member that is off is never put in use; turning it on settles a pool that has none.
            const offPool = await add(actor.id, await createPool(actor.id, "starts-off"), { connectedAccountId: "owned-account", enabled: false });
            expect(offPool.statusCode, offPool.body).toBe(200);
            const off = QualifiedConnectedAccountGroupResponseV4Schema.parse(offPool.json()).group;
            expect(off.activeConnectedAccountId).toBeNull();
            // The order never puts a member in use that is still off.
            const orderedPool = await add(actor.id, off, { teamCredential, priority: 1, enabled: false });
            expect(orderedPool.statusCode, orderedPool.body).toBe(200);
            const turnedOn = await app.inject({
                method: "PATCH", url: "/v4/connect/qualified/group/member", headers: { "x-test-user-id": actor.id },
                payload: { group: off.ref, expectedGeneration: off.generation + 1, expectedIncarnation: off.incarnation,
                    connectedAccountId: "owned-account", enabled: true },
            });
            expect(turnedOn.statusCode, turnedOn.body).toBe(200);
            expect(QualifiedConnectedAccountGroupResponseV4Schema.parse(turnedOn.json()).group.activeConnectedAccountId).toBe("owned-account");

            const outsiderPool = await createPool(outsider.id, "no-grant");
            const denied = await add(outsider.id, outsiderPool, { teamCredential });
            expect(denied.statusCode).toBe(409);
            expect(denied.json()).toEqual({ error: "connect_group_member_not_found" });

            const sourcePool = await createPool(custodian.id, "source-pool");
            const lentPool = await db.teamCredentialResource.create({ data: {
                teamId: team.id,
                custodianAccountId: custodian.id,
                displayName: "Shared pool",
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "personal_allowed",
                brokerMachineId: broker.id,
                sourceBindingJson: JSON.stringify({ v: 1, kind: "connected_pool",
                    target: { kind: "group", service, groupId: sourcePool.ref.groupId }, poolIncarnation: sourcePool.incarnation }),
                memberGrants: { create: { teamMembershipId: actorMembership.id, deliveryMode: "brokered" } },
            } });
            const lentPoolRef = { teamId: team.id, resourceId: lentPool.id };
            const nestedPool = await add(actor.id, await createPool(actor.id, "cannot-nest-pools"), { teamCredential: lentPoolRef });
            expect(nestedPool.statusCode, nestedPool.body).toBe(409);
            expect(nestedPool.json()).toEqual({ error: "connect_group_member_account_required" });
            const hiddenPool = await add(outsider.id, outsiderPool, { teamCredential: lentPoolRef });
            expect(hiddenPool.json()).toEqual(denied.json());

            const wrongServicePool = await createPool(actor.id, "wrong-service", { ...service, localId: "another-service" });
            const wrongService = await add(actor.id, wrongServicePool, { teamCredential });
            expect(wrongService.statusCode).toBe(409);
            expect(wrongService.json()).toEqual(denied.json());

            const wrongTeamPool = await createPool(actor.id, "wrong-team");
            const wrongTeam = await add(actor.id, wrongTeamPool, {
                teamCredential: { ...teamCredential, teamId: "another-team" },
            });
            expect(wrongTeam.statusCode).toBe(409);
            expect(wrongTeam.json()).toEqual(denied.json());

            const legacy = await app.inject({
                method: "GET", url: "/v1/account/profile", headers: { "x-test-user-id": actor.id },
            });
            expect(legacy.statusCode, legacy.body).toBe(200);
            expect(legacy.json().connectedServicesV2).toContainEqual(expect.objectContaining({
                serviceId: "openai-codex", groups: expect.not.arrayContaining([expect.objectContaining({ groupId: mixed.ref.groupId })]),
            }));
            expect(legacy.json().connectedAccountGroupsV4).toContainEqual(expect.objectContaining({ ref: mixed.ref }));
            await assertPoolRemainsAvailable(mixed);

            const poolForDelete = await createPool(actor.id, "owned-deletion");
            const deletionOwned = await add(actor.id, poolForDelete, { connectedAccountId: "owned-account", priority: 1 });
            expect(deletionOwned.statusCode, deletionOwned.body).toBe(200);
            const deletionMixed = await add(actor.id, QualifiedConnectedAccountGroupResponseV4Schema.parse(deletionOwned.json()).group, { teamCredential });
            expect(deletionMixed.statusCode, deletionMixed.body).toBe(200);
            const deletionGroup = QualifiedConnectedAccountGroupResponseV4Schema.parse(deletionMixed.json()).group;
            const selectOwnedForDeletion = await app.inject({
                method: "POST", url: "/v4/connect/qualified/group/active-account",
                headers: { "x-test-user-id": actor.id }, payload: {
                    group: deletionGroup.ref, expectedGeneration: deletionGroup.generation,
                    expectedIncarnation: deletionGroup.incarnation, expectedRuntimeStateRevision: deletionGroup.runtimeStateRevision,
                    connectedAccountId: "owned-account",
                },
            });
            expect(selectOwnedForDeletion.statusCode, selectOwnedForDeletion.body).toBe(200);
            expect(QualifiedConnectedAccountGroupResponseV4Schema.parse(selectOwnedForDeletion.json()).group.activeConnectedAccountId).toBe("owned-account");

            const borrowed = mixed.members.find(member => "teamCredential" in member);
            if (!borrowed) throw new Error("Missing shared pool member");
            const headers = { "x-test-user-id": actor.id };
            const mutationFor = (group: typeof mixed) => ({
                group: group.ref, expectedGeneration: group.generation, expectedIncarnation: group.incarnation,
                expectedRuntimeStateRevision: group.runtimeStateRevision, memberKey: borrowed.memberKey,
            });
            const switched = await app.inject({
                method: "POST", url: "/v4/connect/qualified/group/active-account",
                headers, payload: mutationFor(mixed),
            });
            expect(switched.statusCode, switched.body).toBe(200);
            const selected = QualifiedConnectedAccountGroupResponseV4Schema.parse(switched.json()).group;
            expect(selected).toMatchObject({
                activeConnectedAccountId: null,
                activeTeamCredentialMemberKey: borrowed.memberKey,
                state: { activeSince: { memberKey: borrowed.memberKey, atMs: expect.any(Number) } },
            });

            await assertPoolRemainsAvailable(selected);

            // Revocation is handled at use. An Account must still be able to
            // manage and remove a member after its upstream grant is gone.
            await db.teamCredentialMemberGrant.deleteMany({ where: { resourceId: resource.id } });
            const patched = await app.inject({
                method: "PATCH", url: "/v4/connect/qualified/group/member",
                headers, payload: { ...mutationFor(selected), priority: 2 },
            });
            expect(patched.statusCode, patched.body).toBe(200);
            const reprioritized = QualifiedConnectedAccountGroupResponseV4Schema.parse(patched.json()).group;
            expect(reprioritized.members).toContainEqual(expect.objectContaining({ memberKey: borrowed.memberKey, priority: 2 }));

            const removed = await app.inject({
                method: "DELETE", headers,
                url: "/v4/connect/qualified/group/member?mutation=" + encodeURIComponent(JSON.stringify(mutationFor(reprioritized))),
            });
            expect(removed.statusCode, removed.body).toBe(200);
            const fallback = QualifiedConnectedAccountGroupResponseV4Schema.parse(removed.json()).group;
            expect(fallback).toMatchObject({
                activeConnectedAccountId: "owned-account",
                state: { activeSince: { accountId: "owned-account", atMs: expect.any(Number) } },
                members: [{ connectedAccountId: "owned-account" }],
            });
            expect(fallback).not.toHaveProperty("activeTeamCredentialMemberKey");

            expect(ownedRevision).toBeTruthy();
            const deleted = await app.inject({
                method: "DELETE", headers,
                url: "/v4/connect/qualified/credential?" + new URLSearchParams({
                    ref: JSON.stringify({ service, accountId: "owned-account" }),
                    expectedCredentialRevision: ownedRevision ?? "", cleanupGroupReferences: "true",
                }),
            });
            expect(deleted.statusCode, deleted.body).toBe(200);
            const afterDelete = await app.inject({
                method: "GET", headers,
                url: "/v4/connect/qualified/group?group=" + encodeURIComponent(JSON.stringify(poolForDelete.ref)),
            });
            expect(afterDelete.statusCode, afterDelete.body).toBe(200);
            const projected = QualifiedConnectedAccountGroupResponseV4Schema.parse(afterDelete.json()).group;
            const survivingBorrowed = projected.members[0];
            expect(survivingBorrowed).toMatchObject({ teamCredential, memberKey: expect.any(String) });
            expect(projected).toMatchObject({ activeConnectedAccountId: null,
                activeTeamCredentialMemberKey: survivingBorrowed && "memberKey" in survivingBorrowed ? survivingBorrowed.memberKey : null });

            // The Team ends the share while it is in use: the pool goes on with the next member that is on.
            const spare = await mutateQualifiedConnectedServiceCredential({ accountId: actor.id, ref: { service, accountId: "spare-account" },
                authenticationModeId: "oauth", expectedCredentialRevision: null,
                content: { t: "plain", v: { accessToken: "synthetic-token" } }, metadata: { displayName: "Connected account", scopes: [] } });
            if (spare.status !== "written") throw new Error("Missing the spare account");
            await db.teamCredentialMemberGrant.create({ data: { resourceId: resource.id, teamMembershipId: actorMembership.id, deliveryMode: "brokered" } });
            const sharedFirst = await add(actor.id, await createPool(actor.id, "share-ends"), { teamCredential });
            expect(sharedFirst.statusCode, sharedFirst.body).toBe(200);
            const withSpare = await add(actor.id, QualifiedConnectedAccountGroupResponseV4Schema.parse(sharedFirst.json()).group, { connectedAccountId: "spare-account" });
            expect(withSpare.statusCode, withSpare.body).toBe(200);
            const inUse = QualifiedConnectedAccountGroupResponseV4Schema.parse(withSpare.json()).group;
            expect(inUse.activeTeamCredentialMemberKey).toEqual(expect.any(String));
            await db.teamCredentialResource.delete({ where: { id: resource.id } });
            const readPool = async (ref: typeof pool.ref) => {
                const read = await app.inject({ method: "GET", headers,
                    url: "/v4/connect/qualified/group?group=" + encodeURIComponent(JSON.stringify(ref)) });
                expect(read.statusCode, read.body).toBe(200);
                return QualifiedConnectedAccountGroupResponseV4Schema.parse(read.json()).group;
            };
            const empty = await readPool(poolForDelete.ref);
            expect(empty).toMatchObject({ activeConnectedAccountId: null, members: [] });
            expect(empty).not.toHaveProperty("activeTeamCredentialMemberKey");
            const moved = await readPool(inUse.ref);
            expect(moved).toMatchObject({ activeConnectedAccountId: "spare-account", members: [{ connectedAccountId: "spare-account" }] });
            expect(moved).not.toHaveProperty("activeTeamCredentialMemberKey");
            // A Machine that moves the pool on names the member the pool shows as the one it used.
            const movedOn = await app.inject({ method: "POST", url: "/v4/connect/qualified/group/active-account", headers, payload: {
                group: moved.ref, expectedGeneration: moved.generation, expectedIncarnation: moved.incarnation, connectedAccountId: "spare-account",
                expectedSource: { connectedAccountId: "spare-account", credentialRevision: spare.credentialRevision, configurationRevision: null },
            } });
            expect(movedOn.statusCode, movedOn.body).toBe(200);
        });
    });
});
