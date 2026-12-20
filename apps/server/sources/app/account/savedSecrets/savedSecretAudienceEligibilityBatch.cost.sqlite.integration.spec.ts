import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { createSavedSecretWriteRecipient } from "@/testkit/savedSecretWriteRecipient";
import { resolveTeamActorContextsInTx } from "@/app/teams/actorContext";
import { resolveShareSubjectsInTx } from "@/app/teams/shareEligibility";

import {
    createSavedSecretResourceInTx,
    setSavedSecretResourceGrantsInTx,
} from "./savedSecretResourceService";

async function captureQueries<T>(fn: () => Promise<T>): Promise<{ result: T; queries: string[] }> {
    const queries: string[] = [];
    const stop = observeSqliteRequests({
        before: (request) => {
            queries.push(`${request.model ?? "raw"}.${request.action}`);
        },
    });
    try {
        const result = await fn();
        return { result, queries };
    } finally {
        stop();
    }
}

describe("Saved Secret audience eligibility single-owner batching & envelope write cost (SQLite integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-saved-secret-elig-batch-",
            initAuth: false,
            initEncrypt: true,
        });
    }, 480_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    beforeEach(() => {
        harness.resetEnv({ HAPPIER_FEATURE_TEAMS__ENABLED: "1" });
    });

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.savedSecretResourceKeyEnvelope.deleteMany(),
            () => db.savedSecretGroupGrant.deleteMany(),
            () => db.savedSecretTeamGrant.deleteMany(),
            () => db.savedSecretAccountGrant.deleteMany(),
            () => db.savedSecretResource.deleteMany(),
            () => db.teamGroupMembership.deleteMany(),
            () => db.teamGroup.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.userRelationship.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function seedTeamsAndGroups(ownerId: string, count: number) {
        const teamIds: string[] = [];
        const groupIds: string[] = [];
        for (let i = 0; i < count; i++) {
            const team = await db.team.create({
                data: { name: `Secret Team ${String(i).padStart(2, "0")}` },
                select: { id: true },
            });
            const membership = await db.teamMembership.create({
                data: { teamId: team.id, accountId: ownerId, role: "owner", status: "active" },
                select: { id: true },
            });
            const group = await db.teamGroup.create({
                data: { teamId: team.id, name: storedPlainPrivateLabel(`Group ${i}`) },
                select: { id: true },
            });
            await db.teamGroupMembership.create({
                data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id },
            });
            teamIds.push(team.id);
            groupIds.push(group.id);
        }
        return { teamIds, groupIds };
    }

    it("keeps create & grant-set audience eligibility O(1) across 2 vs 12 Teams and Groups without duplicate TeamActorContext lookups", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const friends = await Promise.all(
            Array.from({ length: 4 }, () => db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } })),
        );
        await db.userRelationship.createMany({
            data: friends.map((friend) => ({ fromUserId: owner.id, toUserId: friend.id, status: "friend" as const })),
        });
        const { teamIds, groupIds } = await seedTeamsAndGroups(owner.id, 12);

        const createSmall = await captureQueries(() =>
            inTx((tx) => createSavedSecretResourceInTx(tx, {
                accountId: owner.id,
                resourceId: "secret_small_audience",
                displayName: "Small shared secret",
                kind: "token",
                encryptionMode: "plain",
                storedContent: { t: "plain", v: { v: 1, name: "Small shared secret", kind: "token", value: "v1" } },
                accountGrants: friends.slice(0, 2).map((f) => f.id),
                teamGrants: teamIds.slice(0, 2),
                groupGrants: groupIds.slice(0, 2),
            })),
        );
        expect(createSmall.result).toEqual({ ok: true, value: { resourceId: "secret_small_audience", revision: 1 } });

        const createLarge = await captureQueries(() =>
            inTx((tx) => createSavedSecretResourceInTx(tx, {
                accountId: owner.id,
                resourceId: "secret_large_audience",
                displayName: "Large shared secret",
                kind: "token",
                encryptionMode: "plain",
                storedContent: { t: "plain", v: { v: 1, name: "Large shared secret", kind: "token", value: "v2" } },
                accountGrants: friends.map((f) => f.id),
                teamGrants: teamIds,
                groupGrants: groupIds,
            })),
        );
        expect(createLarge.result).toEqual({ ok: true, value: { resourceId: "secret_large_audience", revision: 1 } });

        console.info(`[w15-saved-secrets] create small=${createSmall.queries.length} large=${createLarge.queries.length} delta=${createLarge.queries.length - createSmall.queries.length}`);
        // O(1) SQL across 2 -> 12 teams & groups (before: +100+ queries from 3 N+1 loops + redundant count checks).
        expect(createLarge.queries.length - createSmall.queries.length).toBeLessThanOrEqual(3);
        expect(createLarge.queries.length).toBeLessThanOrEqual(40);

        const setSmall = await captureQueries(() =>
            inTx((tx) => setSavedSecretResourceGrantsInTx(tx, {
                accountId: owner.id,
                resourceId: "secret_small_audience",
                expectedRevision: 1,
                accountGrants: friends.slice(0, 1).map((f) => f.id),
                teamGrants: teamIds.slice(0, 2),
                groupGrants: groupIds.slice(0, 2),
            })),
        );
        expect(setSmall.result).toEqual({ ok: true, value: { resourceId: "secret_small_audience", revision: 2 } });

        const setLarge = await captureQueries(() =>
            inTx((tx) => setSavedSecretResourceGrantsInTx(tx, {
                accountId: owner.id,
                resourceId: "secret_small_audience",
                expectedRevision: 2,
                accountGrants: friends.map((f) => f.id),
                teamGrants: teamIds,
                groupGrants: groupIds,
            })),
        );
        expect(setLarge.result).toEqual({ ok: true, value: { resourceId: "secret_small_audience", revision: 3 } });

        console.info(`[w15-saved-secrets] setGrants small=${setSmall.queries.length} large=${setLarge.queries.length} delta=${setLarge.queries.length - setSmall.queries.length}`);
        // O(1) SQL on grant replacement too.
        expect(setLarge.queries.length - setSmall.queries.length).toBeLessThanOrEqual(3);
        expect(setLarge.queries.length).toBeLessThanOrEqual(45);

        // Verify persisted grant sets match exactly.
        await expect(db.savedSecretTeamGrant.count({ where: { resourceId: "secret_large_audience" } })).resolves.toBe(12);
        await expect(db.savedSecretGroupGrant.count({ where: { resourceId: "secret_large_audience" } })).resolves.toBe(12);
        await expect(db.savedSecretAccountGrant.count({ where: { resourceId: "secret_large_audience" } })).resolves.toBe(4);
    });

    it("preserves refusal parity for guests, archived teams/groups, and reuses actorContexts in resolveShareSubjectsInTx", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const guest = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const stranger = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });

        const team = await db.team.create({ data: { name: "Parity Team" }, select: { id: true } });
        const archivedTeam = await db.team.create({ data: { name: "Archived Team", archivedAt: new Date() }, select: { id: true } });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: owner.id, role: "owner", status: "active" },
                { teamId: team.id, accountId: guest.id, role: "guest", status: "active" },
                { teamId: archivedTeam.id, accountId: owner.id, role: "owner", status: "active" },
            ],
        });
        const archivedGroup = await db.teamGroup.create({
            data: { teamId: team.id, name: storedPlainPrivateLabel("Archived Group"), archivedAt: new Date() },
            select: { id: true },
        });

        const basePayload = {
            displayName: "Parity secret",
            kind: "token" as const,
            encryptionMode: "plain" as const,
            storedContent: { t: "plain" as const, v: { v: 1 as const, name: "Parity secret", kind: "token" as const, value: "v" } },
        };

        // Guest lacks offerOwnCredential -> forbidden
        await expect(inTx((tx) => createSavedSecretResourceInTx(tx, {
            ...basePayload, accountId: guest.id, resourceId: "secret_guest_refused", teamGrants: [team.id],
        }))).resolves.toEqual({ ok: false, error: "forbidden" });

        // Archived team -> forbidden
        await expect(inTx((tx) => createSavedSecretResourceInTx(tx, {
            ...basePayload, accountId: owner.id, resourceId: "secret_archived_team", teamGrants: [archivedTeam.id],
        }))).resolves.toEqual({ ok: false, error: "forbidden" });

        // Archived group -> forbidden
        await expect(inTx((tx) => createSavedSecretResourceInTx(tx, {
            ...basePayload, accountId: owner.id, resourceId: "secret_archived_group", groupGrants: [archivedGroup.id],
        }))).resolves.toEqual({ ok: false, error: "forbidden" });

        // Non-friend / non-teammate account -> forbidden
        await expect(inTx((tx) => createSavedSecretResourceInTx(tx, {
            ...basePayload, accountId: owner.id, resourceId: "secret_stranger", accountGrants: [stranger.id],
        }))).resolves.toEqual({ ok: false, error: "forbidden" });

        // resolveShareSubjectsInTx reusing already-loaded actorContexts produces identical verdicts with 0 extra Team/TeamMembership reads.
        const inner = await inTx(async (tx) => {
            const actorContexts = await resolveTeamActorContextsInTx(tx, {
                actorAccountId: owner.id,
                teamIds: [team.id, archivedTeam.id],
            });
            return captureQueries(() =>
                resolveShareSubjectsInTx(tx, {
                    actorAccountId: owner.id,
                    resourceOwnerAccountId: owner.id,
                    subjects: [
                        { kind: "team", teamId: team.id },
                        { kind: "team", teamId: archivedTeam.id },
                    ],
                    hasExistingGrant: false,
                    actorContexts,
                }),
            );
        });
        expect(inner.result.map((entry) => entry.eligibility.ok)).toEqual([true, false]);
        expect(inner.queries).toHaveLength(0);
    });

    it("batches E2EE recipient key envelope writes on setSavedSecretResourceGrantsInTx instead of N sequential upserts", async () => {
        const owner = await createSavedSecretWriteRecipient(1);
        const recipients = await Promise.all(
            Array.from({ length: 24 }, (_, idx) => createSavedSecretWriteRecipient(100 + idx)),
        );
        await db.userRelationship.createMany({
            data: recipients.map((r) => ({ fromUserId: owner.id, toUserId: r.id, status: "friend" as const })),
        });
        const ownerEnvelope = await owner.seal();
        const recipientEnvelopes = await Promise.all(recipients.map((r) => r.seal()));

        const created = await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "secret_e2ee_batch_envelopes",
            displayName: "E2EE secret",
            kind: "token",
            encryptionMode: "e2ee",
            storedContent: { t: "encrypted", c: Buffer.alloc(64, 9).toString("base64") },
            accountGrants: [],
            keyEnvelopes: [ownerEnvelope],
        }));
        expect(created).toEqual({ ok: true, value: { resourceId: "secret_e2ee_batch_envelopes", revision: 1 } });

        const smallSet = await captureQueries(() =>
            inTx((tx) => setSavedSecretResourceGrantsInTx(tx, {
                accountId: owner.id,
                resourceId: "secret_e2ee_batch_envelopes",
                expectedRevision: 1,
                accountGrants: recipients.slice(0, 3).map((r) => r.id),
                teamGrants: [],
                groupGrants: [],
                keyEnvelopes: [ownerEnvelope, ...recipientEnvelopes.slice(0, 3)],
            })),
        );
        expect(smallSet.result).toEqual({ ok: true, value: { resourceId: "secret_e2ee_batch_envelopes", revision: 2 } });

        const largeSet = await captureQueries(() =>
            inTx((tx) => setSavedSecretResourceGrantsInTx(tx, {
                accountId: owner.id,
                resourceId: "secret_e2ee_batch_envelopes",
                expectedRevision: 2,
                accountGrants: recipients.map((r) => r.id),
                teamGrants: [],
                groupGrants: [],
                keyEnvelopes: [ownerEnvelope, ...recipientEnvelopes],
            })),
        );
        expect(largeSet.result).toEqual({ ok: true, value: { resourceId: "secret_e2ee_batch_envelopes", revision: 3 } });

        console.info(`[w15-saved-secrets] e2eeEnvelopes small=${smallSet.queries.length} large=${largeSet.queries.length} delta=${largeSet.queries.length - smallSet.queries.length}`);
        // Adding 21 more E2EE envelopes must stay O(1) batched (createMany + skip unchanged) instead of +21 UPSERTs.
        expect(largeSet.queries.length - smallSet.queries.length).toBeLessThanOrEqual(2);
        await expect(db.savedSecretResourceKeyEnvelope.count({
            where: { resourceId: "secret_e2ee_batch_envelopes" },
        })).resolves.toBe(25);
    });
});
