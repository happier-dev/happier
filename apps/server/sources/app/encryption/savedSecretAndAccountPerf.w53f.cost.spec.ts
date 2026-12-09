import { describe, expect, it, vi } from "vitest";
import {
    readSavedSecretAudienceRecipientAccountsInTx,
    readTeamResourceRecipientAccountsInTx,
    resolveSavedSecretAudienceAccountIdsInTx,
} from "./savedSecretRecipientEnvelopeCensus";
import { providerConnectionsHaveCrossAccountSecretReferences } from "@/app/account/providers/connectionRows";
import { formatSharedSavedSecretRefV1 } from "@happier-dev/protocol/account/settings/savedSecretReferenceV1";
import { buildAccountConnectedServicesProjection } from "@/app/api/routes/account/connectedServicesProjection";
import { migrateNewSessionDraftsForAccountModeInTx } from "@/app/account/sessionDrafts/sessionDraftService";
import { sessionDraftPhysicalKey } from "@/app/account/sessionDrafts/sessionDraftPhysicalKey";
const mockSavedSecretFindFirst = vi.hoisted(() => vi.fn());
vi.mock("@/storage/db", () => ({ db: { savedSecretResource: { findFirst: mockSavedSecretFindFirst } } }));
import * as kvMutateMod from "@/app/kv/kvMutate";
import * as markChangedMod from "@/app/changes/markAccountChanged";
import * as inTxMod from "@/storage/inTx";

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

describe("W53-F Server cost contracts (Saved Secrets, ConnectionRows, SessionDrafts, ConnectedServicesProjection)", () => {
    it("readTeamResourceRecipientAccountsInTx reads team membership + accounts in 1 query and chunks >1000 teamIds (P2029-safe)", async () => {
        const accountA = makeAccountRow("acct-a");
        const teamMembershipCalls: number[] = [];
        let accountFindManyCalls = 0;

        const tx = {
            teamMembership: {
                findMany: vi.fn(async (args: any) => {
                    const inList: string[] = args?.where?.teamId?.in ?? [];
                    teamMembershipCalls.push(inList.length);
                    return inList.slice(0, 1).map((teamId) => ({
                        teamId,
                        accountId: accountA.id,
                        account: accountA,
                    }));
                }),
            },
            account: {
                findMany: vi.fn(async (args: any) => {
                    accountFindManyCalls += 1;
                    // Also capture unchunked teamId IN if legacy path calls account.findMany
                    const nestedIn = args?.where?.teamMemberships?.some?.teamId?.in;
                    if (Array.isArray(nestedIn)) {
                        teamMembershipCalls.push(nestedIn.length);
                    }
                    return [accountA];
                }),
            },
        } as any;

        const small = await readTeamResourceRecipientAccountsInTx(tx, ["t-1", "t-2", "t-3"]);
        expect(small.accountsById.get("acct-a")?.id).toBe("acct-a");
        expect(small.memberIdsByTeam.get("t-1")).toEqual(["acct-a"]);
        // Cost contract: 1 teamMembership query, 0 separate account.findMany join queries.
        expect(tx.teamMembership.findMany).toHaveBeenCalledTimes(1);
        expect(accountFindManyCalls).toBe(0);

        // Large batch (> 999 SQLite bind limit) must chunk every IN clause <= 900.
        teamMembershipCalls.length = 0;
        const largeTeamIds = Array.from({ length: 1_200 }, (_, i) => `team-${i}`);
        const large = await readTeamResourceRecipientAccountsInTx(tx, largeTeamIds);
        expect(large.accountsById.size).toBe(1);
        expect(Math.max(...teamMembershipCalls)).toBeLessThanOrEqual(950);
        expect(accountFindManyCalls).toBe(0);
    });

    it("resolveSavedSecretAudienceAccountIdsInTx and readSavedSecretAudienceRecipientAccountsInTx chunk >1000 team/group IDs and run team + group queries concurrently", async () => {
        let inFlight = 0;
        let peakInFlight = 0;
        const teamInSizes: number[] = [];
        const groupInSizes: number[] = [];
        const delay = () => new Promise((r) => setTimeout(r, 15));

        const tx = {
            teamMembership: {
                findMany: vi.fn(async (args: any) => {
                    inFlight += 1;
                    peakInFlight = Math.max(peakInFlight, inFlight);
                    teamInSizes.push((args?.where?.teamId?.in ?? []).length);
                    await delay();
                    inFlight -= 1;
                    return [{ teamId: "team-0", accountId: "acct-team" }];
                }),
            },
            teamGroupMembership: {
                findMany: vi.fn(async (args: any) => {
                    inFlight += 1;
                    peakInFlight = Math.max(peakInFlight, inFlight);
                    groupInSizes.push((args?.where?.teamGroupId?.in ?? []).length);
                    await delay();
                    inFlight -= 1;
                    return [{ teamMembership: { accountId: "acct-group" } }];
                }),
            },
            account: {
                findMany: vi.fn(async (args: any) => {
                    inFlight += 1;
                    peakInFlight = Math.max(peakInFlight, inFlight);
                    const tIn = args?.where?.teamMemberships?.some?.teamId?.in;
                    const gIn = args?.where?.teamMemberships?.some?.groupMemberships?.some?.teamGroupId?.in;
                    if (Array.isArray(tIn)) teamInSizes.push(tIn.length);
                    if (Array.isArray(gIn)) groupInSizes.push(gIn.length);
                    await delay();
                    inFlight -= 1;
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
        expect(peakInFlight).toBeGreaterThanOrEqual(2);

        // Now test readSavedSecretAudienceRecipientAccountsInTx
        peakInFlight = 0;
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
        expect(peakInFlight).toBeGreaterThanOrEqual(2);
    });

    it("providerConnectionsHaveCrossAccountSecretReferences chunks & deduplicates >1000 shared secret references (P2029-safe)", async () => {
        const chunkSizes: number[] = [];
        mockSavedSecretFindFirst.mockImplementation(async (args: any) => {
            const inIds: string[] = args?.where?.id?.in ?? [];
            chunkSizes.push(inIds.length);
            return inIds.includes("res-1150") ? { id: "res-1150" } : null;
        });

        try {
            const refs = [
                ...Array.from({ length: 1_200 }, (_, i) => formatSharedSavedSecretRefV1(`res-${i}`)),
                ...Array.from({ length: 200 }, (_, i) => formatSharedSavedSecretRefV1(`res-${i}`)), // duplicates
            ];
            const hasCross = await providerConnectionsHaveCrossAccountSecretReferences("acct-self", refs);
            expect(hasCross).toBe(true);
            expect(Math.max(...chunkSizes)).toBeLessThanOrEqual(950);
            const totalQueried = chunkSizes.reduce((a, b) => a + b, 0);
            expect(totalQueried).toBe(1_200);
        } finally {
            mockSavedSecretFindFirst.mockReset();
        }
    });

    it("migrateNewSessionDraftsForAccountModeInTx chunks post-CAS userKVStore.findMany when migrating >1000 drafts (P2029-safe)", async () => {
        const count = 1_050;
        const rows = Array.from({ length: count }, (_, i) => {
            const idx = String(i).padStart(4, "0");
            return {
                key: sessionDraftPhysicalKey({ kind: "newSession", draftId: `draft-${idx}` })!,
                value: Buffer.from(JSON.stringify({ t: "encrypted", c: "old" })),
                version: 1,
                createdAt: new Date(1_700_000_000_000 + i),
                updatedAt: new Date(1_700_000_000_000 + i),
            };
        });
        const directive = {
            v: 2 as const,
            items: rows.map((_, i) => {
                const idx = String(i).padStart(4, "0");
                return {
                    address: { kind: "newSession" as const, draftId: `draft-${idx}` },
                    expectedRevision: 1,
                    content: { t: "encrypted" as const, c: `new-${idx}` },
                };
            }),
        };

        const inChunkSizes: number[] = [];
        const rowByKey = new Map(rows.map((r) => [r.key, { ...r, version: 2 }]));
        const kvSpy = vi.spyOn(kvMutateMod, "applyUserKvMutationsInTx").mockResolvedValue({ success: true } as any);
        const markSpy = vi.spyOn(markChangedMod, "markAccountChanged").mockResolvedValue({ resolveCursor: () => 1 } as any);
        const afterTxSpy = vi.spyOn(inTxMod, "afterTx").mockImplementation(() => {});

        const tx = {
            userKVStore: {
                findMany: vi.fn(async (args: any) => {
                    if (args?.where?.key?.in) {
                        const keys: string[] = args.where.key.in;
                        inChunkSizes.push(keys.length);
                        return keys.map((k) => rowByKey.get(k)!).filter(Boolean).sort((a, b) => a.key.localeCompare(b.key));
                    }
                    return rows;
                }),
            },
        } as any;

        try {
            const result = await migrateNewSessionDraftsForAccountModeInTx(tx, {
                accountId: "acct-1",
                toMode: "e2ee",
                directive,
            });
            expect(result.status).toBe("applied");
            if (result.status === "applied") {
                expect(result.records).toHaveLength(count);
                expect(result.records[0]!.address).toEqual({ kind: "newSession", draftId: "draft-0000" });
                expect(result.records[count - 1]!.address).toEqual({ kind: "newSession", draftId: `draft-${String(count - 1).padStart(4, "0")}` });
            }
            expect(inChunkSizes.length).toBeGreaterThanOrEqual(2);
            expect(Math.max(...inChunkSizes)).toBeLessThanOrEqual(950);
        } finally {
            kvSpy.mockRestore();
            markSpy.mockRestore();
            afterTxSpy.mockRestore();
        }
    });

    it("buildAccountConnectedServicesProjection fetches accounts and groups concurrently", async () => {
        let inFlight = 0;
        let peakInFlight = 0;
        let releaseFirst!: () => void;
        const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
        const fallbackTimer = setTimeout(() => releaseFirst(), 250);

        let queryRawCall = 0;
        const tx = {
            $queryRaw: vi.fn(async () => {
                queryRawCall += 1;
                if (queryRawCall === 1) return [{ hasTokens: true, hasGroups: true }];
                inFlight += 1;
                peakInFlight = Math.max(peakInFlight, inFlight);
                await firstGate;
                inFlight -= 1;
                return [];
            }),
            serviceAccountToken: {
                findMany: vi.fn(async () => []),
            },
            connectedServiceAuthGroup: {
                findMany: vi.fn(async () => {
                    inFlight += 1;
                    peakInFlight = Math.max(peakInFlight, inFlight);
                    releaseFirst();
                    inFlight -= 1;
                    return [];
                }),
            },
        } as any;

        try {
            const projection = await buildAccountConnectedServicesProjection({
                tx,
                accountId: "acct-1",
                includeGroups: true,
                env: { HAPPIER_DB_PROVIDER: "sqlite" },
            });
            expect(projection.connectedAccountsV4).toEqual([]);
            expect(projection.connectedAccountGroupsV4).toEqual([]);
            expect(peakInFlight).toBeGreaterThanOrEqual(2);
        } finally {
            clearTimeout(fallbackTimer);
            releaseFirst();
        }
    });
});
