import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/storage/db";
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import {
    applySessionAccessMembershipImpactsInTx,
    captureSessionAccessMembershipImpactsInTx,
    readCollectiveSessionGrantIdsForAccountInTx,
} from "./sessionAccessMembershipImpact";
import { resolveAccessTransitionProjectionSessionIdsInTx } from "./sessionAccessTransitionEffects";
import { listTeamsForActorInTx } from "@/app/teams/queries";
import {
    listTeamMembersForActorInTx,
    setTeamMemberRoleForActorInTx,
} from "@/app/teams/memberships/memberAdministration";

function createCountingTx(tx: Tx) {
    const counts: Record<string, number> = {};
    const proxy = new Proxy(tx, {
        get(target, prop, receiver) {
            const value = Reflect.get(target, prop, receiver);
            if (typeof prop !== "string" || prop.startsWith("$") || prop.startsWith("_") || typeof value !== "object" || value === null) {
                return value;
            }
            return new Proxy(value, {
                get(modelTarget, method, modelReceiver) {
                    const fn = Reflect.get(modelTarget, method, modelReceiver);
                    if (typeof method !== "string" || typeof fn !== "function") return fn;
                    return (...args: unknown[]) => {
                        const key = `${prop}.${method}`;
                        counts[key] = (counts[key] ?? 0) + 1;
                        return fn.apply(modelTarget, args);
                    };
                },
            });
        },
    });
    return {
        tx: proxy,
        counts,
        total: () => Object.values(counts).reduce((sum, count) => sum + count, 0),
        reset: () => { for (const key of Object.keys(counts)) delete counts[key]; },
    };
}

describe("Server Teams & Session-Access SQL cost contracts (W26-L, real SQLite)", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w26l-server-cost-",
            initAuth: false,
        });
    }, 180_000);
    afterAll(async () => { if (harness) await harness.close(); });

    it("batches readCollectiveSessionGrantIdsForAccountInTx to O(1) SQL queries across 12 Teams and Groups", async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const member = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const expectedSessionIds = new Set<string>();

        for (let i = 0; i < 12; i += 1) {
            const team = await db.team.create({ data: { name: `Batch Team ${i}` } });
            const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: "member" } });
            const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel(`Group ${i}`) } });
            await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id } });
            const s1 = await db.session.create({
                data: {
                    accountId: owner.id, tag: crypto.randomUUID(), metadata: "{}", encryptionMode: "plain", currentStorageState: "hosted",
                    grants: { create: [{ principalKind: "team", teamId: team.id, accessLevel: "view", effectiveAt: new Date() }] },
                },
            });
            const s2 = await db.session.create({
                data: {
                    accountId: owner.id, tag: crypto.randomUUID(), metadata: "{}", encryptionMode: "plain", currentStorageState: "hosted",
                    grants: { create: [{ principalKind: "group", teamGroupId: group.id, accessLevel: "view", effectiveAt: new Date() }] },
                },
            });
            expectedSessionIds.add(s1.id);
            expectedSessionIds.add(s2.id);
        }

        const { sessionIds, counts } = await inReadSnapshot(async rawTx => {
            const counter = createCountingTx(rawTx);
            const ids = await readCollectiveSessionGrantIdsForAccountInTx(counter.tx, member.id);
            return { sessionIds: ids, counts: { ...counter.counts } };
        });

        expect(new Set(sessionIds)).toEqual(expectedSessionIds);
        // Batched: 1 teamMembership + 1 teamGroupMembership + 1 team sessionGrant + 1 group validation + 1 group sessionGrant (<= 6 total vs ~38 unbatched).
        expect(counts["sessionGrant.findMany"] ?? 0).toBeLessThanOrEqual(2);
        expect(counts["teamGroup.findMany"] ?? 0).toBeLessThanOrEqual(1);
    });

    it("skips per-session transition locks and follow-edge queries for unchanged Sessions during membership updates", async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const member = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "Unchanged Sessions Team" } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: "member" } });

        const sessionIds: string[] = [];
        for (let i = 0; i < 15; i += 1) {
            const session = await db.session.create({
                data: {
                    accountId: owner.id, tag: crypto.randomUUID(), metadata: "{}", encryptionMode: "plain", currentStorageState: "hosted",
                    grants: { create: [{ principalKind: "team", teamId: team.id, accessLevel: "view", effectiveAt: new Date() }] },
                },
            });
            sessionIds.push(session.id);
        }

        // Verify resolveAccessTransitionProjectionSessionIdsInTx issues only 1 sessionFollowEdge query (merged manager+all).
        const projectionCounts = await inReadSnapshot(async rawTx => {
            const counter = createCountingTx(rawTx);
            await resolveAccessTransitionProjectionSessionIdsInTx(counter.tx, sessionIds);
            return { ...counter.counts };
        });
        expect(projectionCounts["sessionFollowEdge.findMany"]).toBe(1);

        // Promoting member -> admin leaves effective access on all 15 Team-granted Sessions identical (still "view").
        const applyCounts = await inTx(async rawTx => {
            const counter = createCountingTx(rawTx);
            const impacts = await captureSessionAccessMembershipImpactsInTx(counter.tx, {
                accountIds: [member.id],
                changes: [{ kind: "teamRole", teamId: team.id }],
            });
            await rawTx.teamMembership.update({ where: { id: membership.id }, data: { role: "admin" } });
            counter.reset();
            await applySessionAccessMembershipImpactsInTx(counter.tx, { impacts: impacts.values() });
            return { ...counter.counts };
        });

        // 0 unchanged Sessions should acquire transition cursor locks or query sessionFollowEdge during apply.
        expect(applyCounts["sessionFollowEdge.findMany"] ?? 0).toBe(0);
    });

    it("short-circuits empty Team directory reads without wasted groupBy or policy queries", async () => {
        const loneAccount = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });

        const { result, counts, total } = await inReadSnapshot(async rawTx => {
            const counter = createCountingTx(rawTx);
            const res = await listTeamsForActorInTx(counter.tx, {
                actorAccountId: loneAccount.id,
                v: 1,
                scope: "member",
                archived: "active",
            });
            return { result: res, counts: { ...counter.counts }, total: counter.total() };
        });

        expect(result).toEqual({ ok: true, page: { items: [], nextCursor: null } });
        expect(counts["teamMembership.groupBy"] ?? 0).toBe(0);
        expect(total).toBeLessThanOrEqual(2);
    });

    it("eliminates duplicate owner-count, post-mutation context, and non-manager transfer-target SQL reads in memberAdministration", async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const memberA = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const memberB = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "Member Cost Team" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: memberA.id, role: "member" } });
        const membershipB = await db.teamMembership.create({ data: { teamId: team.id, accountId: memberB.id, role: "member" } });

        // 1) Ordinary member listing roster must not query teamProvisionedIdentity for management transfer targets.
        const memberListCounts = await inReadSnapshot(async rawTx => {
            const counter = createCountingTx(rawTx);
            const res = await listTeamMembersForActorInTx(counter.tx, {
                teamId: team.id,
                actorAccountId: memberA.id,
                filter: "all",
            });
            expect(res.ok).toBe(true);
            return { ...counter.counts };
        });
        expect(memberListCounts["teamProvisionedIdentity.findMany"] ?? 0).toBe(0);

        // 2) Role change (member -> admin) must not repeat countActiveTeamOwnersInTx or re-read actor context/target row.
        const roleChangeCounts = await inTx(async rawTx => {
            const counter = createCountingTx(rawTx);
            const res = await setTeamMemberRoleForActorInTx(counter.tx, {
                teamId: team.id,
                actorAccountId: owner.id,
                membershipId: membershipB.id,
                role: "admin",
            });
            expect(res).toMatchObject({ ok: true, value: { id: membershipB.id, role: "admin" } });
            return { ...counter.counts };
        });
        // One active-owner count inside initial resolveTeamActorContextInTx + one inside resolveTeamViewableAccountIdsInTx (publishTeamChangedInTx) = <= 2 (not 4+).
        expect(roleChangeCounts["teamMembership.count"] ?? 0).toBeLessThanOrEqual(2);
        // Only 1 read of the target row + 1 actor membership read (no post-mutation re-reads of team/account/membership/target).
        expect(roleChangeCounts["teamMembership.findUnique"] ?? 0).toBeLessThanOrEqual(2);
    });
});
