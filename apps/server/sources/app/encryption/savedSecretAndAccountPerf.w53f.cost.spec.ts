import { describe, expect, it, vi } from "vitest";
import {
    readSavedSecretAudienceRecipientAccountsInTx,
    readTeamResourceRecipientAccountsInTx,
    resolveSavedSecretAudienceAccountIdsInTx,
} from "./savedSecretRecipientEnvelopeCensus";
import { providerConnectionsHaveCrossAccountSecretResources } from "@/app/account/providers/connectionRows";
const mockSavedSecretFindFirst = vi.hoisted(() => vi.fn());
vi.mock("@/storage/db", () => ({ db: { savedSecretResource: { findFirst: mockSavedSecretFindFirst } } }));

function makeAccountRow(id: string) {
    return {
        id,
        name: `User ${id}`,
        firstName: null,
        lastName: null,
        username: `user_${id}`,
        avatar: null,
        publicKey: `pk-${id}`,
        encryptionMode: "plain" as const,
        contentPublicKey: null,
        contentPublicKeySig: null,
    };
}

describe("W53-F Server cost contracts (Saved Secrets, ConnectionRows)", () => {
    it("bounds both Team recipient projections by Team IDs, including a batch above the SQLite binding limit", async () => {
        const accountA = makeAccountRow("acct-a");
        const teamMembershipCalls: number[] = [];
        const accountTeamCalls: number[] = [];

        const tx = {
            teamMembership: {
                findMany: vi.fn(async (args: any) => {
                    const inList: string[] = args?.where?.teamId?.in ?? [];
                    teamMembershipCalls.push(inList.length);
                    return inList.slice(0, 1).map((teamId) => ({
                        teamId,
                        accountId: accountA.id,
                    }));
                }),
            },
            account: {
                findMany: vi.fn(async (args: any) => {
                    const teamIds: string[] = args.where.teamMemberships.some.teamId.in;
                    accountTeamCalls.push(teamIds.length);
                    return [accountA];
                }),
            },
        } as any;

        const small = await readTeamResourceRecipientAccountsInTx(tx, ["t-1", "t-2", "t-3"]);
        expect(small.accountsById.get("acct-a")?.id).toBe("acct-a");
        expect(small.memberIdsByTeam.get("t-1")).toEqual(["acct-a"]);
        expect(teamMembershipCalls).toEqual([3]);
        expect(accountTeamCalls).toEqual([3]);

        teamMembershipCalls.length = 0;
        accountTeamCalls.length = 0;
        const largeTeamIds = Array.from({ length: 1_200 }, (_, i) => `team-${i}`);
        const large = await readTeamResourceRecipientAccountsInTx(tx, largeTeamIds);
        expect(large.accountsById.size).toBe(1);
        expect(accountTeamCalls).toEqual(teamMembershipCalls);
        expect(Math.max(...teamMembershipCalls)).toBeLessThanOrEqual(950);
    });

    it("resolveSavedSecretAudienceAccountIdsInTx and readSavedSecretAudienceRecipientAccountsInTx chunk >1000 team/group IDs", async () => {
        const teamInSizes: number[] = [];
        const groupInSizes: number[] = [];
        const delay = () => new Promise((r) => setTimeout(r, 15));

        const tx = {
            teamMembership: {
                findMany: vi.fn(async (args: any) => {
                    teamInSizes.push((args?.where?.teamId?.in ?? []).length);
                    await delay();
                    return [{ teamId: "team-0", accountId: "acct-team" }];
                }),
            },
            teamGroupMembership: {
                findMany: vi.fn(async (args: any) => {
                    groupInSizes.push((args?.where?.teamGroupId?.in ?? []).length);
                    await delay();
                    return [{ teamMembership: { accountId: "acct-group" } }];
                }),
            },
            account: {
                findMany: vi.fn(async (args: any) => {
                    const tIn = args?.where?.teamMemberships?.some?.teamId?.in;
                    const gIn = args?.where?.teamMemberships?.some?.groupMemberships?.some?.teamGroupId?.in;
                    if (Array.isArray(tIn)) teamInSizes.push(tIn.length);
                    if (Array.isArray(gIn)) groupInSizes.push(gIn.length);
                    await delay();
                    if (Array.isArray(tIn)) return [makeAccountRow("acct-team")];
                    if (Array.isArray(gIn)) return [makeAccountRow("acct-group")];
                    return [makeAccountRow("acct-owner")];
                }),
            },
        } as any;

        const ids = await resolveSavedSecretAudienceAccountIdsInTx(tx, {
            ownerAccountId: "acct-owner",
            teamIds: Array.from({ length: 1_100 }, (_, i) => `team-${i}`),
            groupIds: Array.from({ length: 1_100 }, (_, i) => `group-${i}`),
        });
        expect(ids).toEqual(expect.arrayContaining(["acct-owner", "acct-team", "acct-group"]));
        expect(Math.max(...teamInSizes)).toBeLessThanOrEqual(950);
        expect(Math.max(...groupInSizes)).toBeLessThanOrEqual(950);

        // Now test readSavedSecretAudienceRecipientAccountsInTx
        teamInSizes.length = 0;
        groupInSizes.length = 0;
        const readRes = await readSavedSecretAudienceRecipientAccountsInTx(tx, {
            ownerAccountId: "acct-owner",
            teamIds: Array.from({ length: 1_100 }, (_, i) => `team-${i}`),
            groupIds: Array.from({ length: 1_100 }, (_, i) => `group-${i}`),
        });
        expect(readRes.recipientAccountIds).toEqual(expect.arrayContaining(["acct-owner", "acct-team", "acct-group"]));
        expect(Math.max(...teamInSizes)).toBeLessThanOrEqual(950);
        expect(Math.max(...groupInSizes)).toBeLessThanOrEqual(950);
    });

    it("chunks and deduplicates over 1000 prospective foreign Saved Secret resource IDs", async () => {
        const chunkSizes: number[] = [];
        mockSavedSecretFindFirst.mockImplementation(async (args: any) => {
            const inIds: string[] = args?.where?.id?.in ?? [];
            chunkSizes.push(inIds.length);
            return inIds.includes("res-1150") ? { id: "res-1150" } : null;
        });

        try {
            const resourceIds = [
                ...Array.from({ length: 1_200 }, (_, i) => `res-${i}`),
                ...Array.from({ length: 200 }, (_, i) => `res-${i}`),
            ];
            const hasCross = await providerConnectionsHaveCrossAccountSecretResources("acct-self", resourceIds);
            expect(hasCross).toBe(true);
            expect(Math.max(...chunkSizes)).toBeLessThanOrEqual(950);
            const totalQueried = chunkSizes.reduce((a, b) => a + b, 0);
            expect(totalQueried).toBe(1_200);
        } finally {
            mockSavedSecretFindFirst.mockReset();
        }
    });
});
