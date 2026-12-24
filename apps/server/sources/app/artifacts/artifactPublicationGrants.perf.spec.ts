import { afterEach, describe, expect, it, vi } from "vitest";
import { inTx, type Tx } from "@/storage/inTx";
import { createPrismaTransactionBoundary } from "@/app/api/testkit/txHarness";

let currentTx: Tx;

vi.mock("@/storage/db", async importOriginal => ({
    ...await importOriginal<typeof import("@/storage/db")>(),
    db: new Proxy({}, {
        get(_target, property) {
            if (property === "$transaction") return createPrismaTransactionBoundary(() => currentTx);
            return Reflect.get(currentTx, property);
        },
    }),
}));

vi.mock("@/storage/storageSql", () => ({
    storageSql: () => ({
        sql: { sql: () => "", join: () => "" },
        identifier: (name: string) => name,
    }),
}));

import {
    acquireArtifactPublicationLocksInTx,
    admitArtifactMutationInTx,
    applyArtifactPublicationGrantsInTx,
} from "./artifactAccessService";

describe("artifact publication grants performance contracts (W4-LOCAL-6)", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    it("batches principal-audience queries in acquireArtifactPublicationLocksInTx and avoids duplicate readAudience for account-only grants", async () => {
        vi.stubEnv("HAPPIER_DB_PROVIDER", "postgres");
        const tx = {
            __afterTxCallbacks: [],
            artifact: {
                findUnique: vi.fn().mockResolvedValue({
                    id: "art-1",
                    kind: "note",
                    accountId: "owner-1",
                    ownerTeamId: null,
                    sharedFolderId: null,
                    grants: [],
                }),
                findFirst: vi.fn().mockResolvedValue({ id: "art-1" }),
            },
            account: {
                findMany: vi.fn().mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) =>
                    where.id.in.map(id => ({ id, status: "active" }))),
            },
            team: {
                findMany: vi.fn().mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) =>
                    where.id.in.map(id => ({
                        id,
                        archivedAt: null,
                        memberships: [{ accountId: `member-${id}`, status: "active", account: { status: "active" } }],
                    }))),
            },
            teamGroup: {
                findMany: vi.fn().mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) =>
                    where.id.in.map(id => ({
                        id,
                        teamId: `team-for-${id}`,
                        archivedAt: null,
                        team: { archivedAt: null },
                        memberships: [{ teamMembership: { accountId: `gmember-${id}`, status: "active", account: { status: "active" } } }],
                    }))),
            },
            $queryRaw: vi.fn().mockResolvedValue([{ statement_timeout: "0" }]),
            $queryRawUnsafe: vi.fn().mockResolvedValue([{ id: "art-1" }]),
            $executeRaw: vi.fn().mockResolvedValue(1),
            $executeRawUnsafe: vi.fn().mockResolvedValue(1),
        } as unknown as Tx;
        currentTx = tx;

        // 1) Mixed team + group principals (4 teams + 4 groups = 8 principals):
        // Batched by kind: 1 call per phase (initial + post-lock + commit = 3), vs 3 * 4 = 12 unbatched per kind.
        await inTx(async innerTx => {
            await acquireArtifactPublicationLocksInTx(innerTx, "art-1", ["owner-1"], {
                publicationGrants: {
                    ownerAccountId: "owner-1",
                    principals: [
                        { kind: "team", teamId: "team-1" },
                        { kind: "team", teamId: "team-2" },
                        { kind: "team", teamId: "team-3" },
                        { kind: "team", teamId: "team-4" },
                        { kind: "group", teamId: "team-for-group-1", groupId: "group-1" },
                        { kind: "group", teamId: "team-for-group-2", groupId: "group-2" },
                        { kind: "group", teamId: "team-for-group-3", groupId: "group-3" },
                        { kind: "group", teamId: "team-for-group-4", groupId: "group-4" },
                    ],
                },
            });
        });
        expect(tx.team.findMany).toHaveBeenCalledTimes(3);
        expect(tx.teamGroup.findMany).toHaveBeenCalledTimes(3);

        // 2) Account-only principals (P = 4): single batched account.findMany before lock, zero re-reads after parent lock.
        (tx.account.findMany as ReturnType<typeof vi.fn>).mockClear();
        (tx.artifact.findUnique as ReturnType<typeof vi.fn>).mockClear();
        await inTx(async innerTx => {
            await acquireArtifactPublicationLocksInTx(innerTx, "art-1", ["owner-1"], {
                publicationGrants: {
                    ownerAccountId: "owner-1",
                    principals: [
                        { kind: "account", accountId: "acct-1" },
                        { kind: "account", accountId: "acct-2" },
                        { kind: "account", accountId: "acct-3" },
                        { kind: "account", accountId: "acct-4" },
                    ],
                },
            });
        });
        expect(tx.account.findMany).toHaveBeenCalledTimes(1);
        expect(tx.artifact.findUnique).toHaveBeenCalledTimes(1);
    });

    it("prefetches existing grants in one findMany and batches new inserts and changed deltas in applyArtifactPublicationGrantsInTx", async () => {
        const tx = {
            artifactGrant: {
                findMany: vi.fn().mockResolvedValue([
                    { principalKind: "account", accountId: "acct-unchanged", teamId: null, teamGroupId: null, accessLevel: "view", requiredByTeamPolicy: false },
                    { principalKind: "team", accountId: null, teamId: "team-unchanged", teamGroupId: null, accessLevel: "edit", requiredByTeamPolicy: true },
                    { principalKind: "group", accountId: null, teamId: null, teamGroupId: "group-upgrade", accessLevel: "view", requiredByTeamPolicy: false },
                ]),
                findUnique: vi.fn(),
                upsert: vi.fn().mockResolvedValue({}),
                createMany: vi.fn().mockResolvedValue({ count: 2 }),
                updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            },
        } as unknown as Tx;

        await applyArtifactPublicationGrantsInTx(tx, {
            artifactId: "art-1",
            actorAccountId: "owner-1",
            publicationGrants: [
                { principal: { kind: "account", accountId: "owner-1" }, accessLevel: "edit" },
                { principal: { kind: "account", accountId: "acct-unchanged" }, accessLevel: "view" },
                { principal: { kind: "team", teamId: "team-unchanged" }, accessLevel: "edit", requiredByTeamPolicy: true },
                { principal: { kind: "group", teamId: "team-1", groupId: "group-upgrade" }, accessLevel: "edit" },
                { principal: { kind: "account", accountId: "acct-new" }, accessLevel: "view" },
                { principal: { kind: "team", teamId: "team-new" }, accessLevel: "view", requiredByTeamPolicy: true },
            ],
        });

        expect(tx.artifactGrant.findUnique).toHaveBeenCalledTimes(0);
        expect(tx.artifactGrant.findMany).toHaveBeenCalledTimes(1);
        expect(tx.artifactGrant.upsert).toHaveBeenCalledTimes(0);
        expect(tx.artifactGrant.createMany).toHaveBeenCalledTimes(1);
        expect(tx.artifactGrant.createMany).toHaveBeenCalledWith({
            data: [
                {
                    artifactId: "art-1",
                    principalKind: "account",
                    accountId: "acct-new",
                    teamId: null,
                    teamGroupId: null,
                    accessLevel: "view",
                    createdByAccountId: "owner-1",
                    requiredByTeamPolicy: false,
                },
                {
                    artifactId: "art-1",
                    principalKind: "team",
                    accountId: null,
                    teamId: "team-new",
                    teamGroupId: null,
                    accessLevel: "view",
                    createdByAccountId: "owner-1",
                    requiredByTeamPolicy: true,
                },
            ],
        });
        expect(tx.artifactGrant.updateMany).toHaveBeenCalledTimes(1);
        expect(tx.artifactGrant.updateMany).toHaveBeenCalledWith({
            where: { artifactId: "art-1", principalKind: "group", teamGroupId: { in: ["group-upgrade"] } },
            data: { accessLevel: "edit", createdByAccountId: "owner-1" },
        });
    });

    it("holds O(1) write statements at K=2 and K=20 for inserts, updates, and zero replay writes", async () => {
        for (const k of [2, 20]) {
            const newGrants = Array.from({ length: k }, (_, index) => (
                index % 3 === 0
                    ? { principal: { kind: "account" as const, accountId: `acct-${index}` }, accessLevel: "view" as const }
                    : index % 3 === 1
                        ? { principal: { kind: "team" as const, teamId: `team-${index}` }, accessLevel: "view" as const }
                        : { principal: { kind: "group" as const, teamId: `team-${index}`, groupId: `group-${index}` }, accessLevel: "view" as const }
            ));

            // 1) K new inserts -> 1 findMany + 1 createMany, 0 upserts.
            const insertTx = {
                artifactGrant: {
                    findMany: vi.fn().mockResolvedValue([]),
                    upsert: vi.fn().mockResolvedValue({}),
                    createMany: vi.fn().mockResolvedValue({ count: k }),
                    updateMany: vi.fn().mockResolvedValue({ count: 0 }),
                },
            } as unknown as Tx;
            await applyArtifactPublicationGrantsInTx(insertTx, {
                artifactId: `art-k${k}`,
                actorAccountId: "owner-1",
                publicationGrants: newGrants,
            });
            expect(insertTx.artifactGrant.findMany).toHaveBeenCalledTimes(1);
            expect(insertTx.artifactGrant.createMany).toHaveBeenCalledTimes(1);
            expect(insertTx.artifactGrant.updateMany).toHaveBeenCalledTimes(0);
            expect(insertTx.artifactGrant.upsert).toHaveBeenCalledTimes(0);

            // 2) Replay of the same K grants -> 1 findMany + 0 writes.
            const storedRows = newGrants.map(grant => ({
                principalKind: grant.principal.kind,
                accountId: grant.principal.kind === "account" ? grant.principal.accountId : null,
                teamId: grant.principal.kind === "team" ? grant.principal.teamId : null,
                teamGroupId: grant.principal.kind === "group" ? grant.principal.groupId : null,
                accessLevel: grant.accessLevel,
                requiredByTeamPolicy: false,
            }));
            const replayTx = {
                artifactGrant: {
                    findMany: vi.fn().mockResolvedValue(storedRows),
                    upsert: vi.fn().mockResolvedValue({}),
                    createMany: vi.fn().mockResolvedValue({ count: 0 }),
                    updateMany: vi.fn().mockResolvedValue({ count: 0 }),
                },
            } as unknown as Tx;
            await applyArtifactPublicationGrantsInTx(replayTx, {
                artifactId: `art-k${k}`,
                actorAccountId: "owner-1",
                publicationGrants: newGrants,
            });
            expect(replayTx.artifactGrant.findMany).toHaveBeenCalledTimes(1);
            expect(replayTx.artifactGrant.createMany).toHaveBeenCalledTimes(0);
            expect(replayTx.artifactGrant.updateMany).toHaveBeenCalledTimes(0);
            expect(replayTx.artifactGrant.upsert).toHaveBeenCalledTimes(0);

            // 3) K account updates with same delta -> 1 findMany + 1 updateMany, 0 upserts.
            const accountRows = Array.from({ length: k }, (_, index) => ({
                principalKind: "account",
                accountId: `acct-${index}`,
                teamId: null,
                teamGroupId: null,
                accessLevel: "view",
                requiredByTeamPolicy: false,
            }));
            const updateTx = {
                artifactGrant: {
                    findMany: vi.fn().mockResolvedValue(accountRows),
                    upsert: vi.fn().mockResolvedValue({}),
                    createMany: vi.fn().mockResolvedValue({ count: 0 }),
                    updateMany: vi.fn().mockResolvedValue({ count: k }),
                },
            } as unknown as Tx;
            await applyArtifactPublicationGrantsInTx(updateTx, {
                artifactId: `art-k${k}`,
                actorAccountId: "owner-1",
                publicationGrants: Array.from({ length: k }, (_, index) => ({
                    principal: { kind: "account" as const, accountId: `acct-${index}` },
                    accessLevel: "edit" as const,
                })),
            });
            expect(updateTx.artifactGrant.findMany).toHaveBeenCalledTimes(1);
            expect(updateTx.artifactGrant.createMany).toHaveBeenCalledTimes(0);
            expect(updateTx.artifactGrant.updateMany).toHaveBeenCalledTimes(1);
            expect(updateTx.artifactGrant.upsert).toHaveBeenCalledTimes(0);
        }
    });

    it("chunks createMany and updateMany within the portable SQL bind budget", async () => {
        // 120 new rows at 10 binds/row exceeds 950 -> 2 chunks (95 + 25).
        const insertCount = 120;
        const insertTx = {
            artifactGrant: {
                findMany: vi.fn().mockResolvedValue([]),
                upsert: vi.fn().mockResolvedValue({}),
                createMany: vi.fn().mockImplementation(async ({ data }: { data: unknown[] }) => ({ count: data.length })),
                updateMany: vi.fn().mockResolvedValue({ count: 0 }),
            },
        } as unknown as Tx;
        await applyArtifactPublicationGrantsInTx(insertTx, {
            artifactId: "art-over-bind-insert",
            actorAccountId: "owner-1",
            publicationGrants: Array.from({ length: insertCount }, (_, index) => ({
                principal: { kind: "account" as const, accountId: `acct-${index}` },
                accessLevel: "view" as const,
            })),
        });
        expect(insertTx.artifactGrant.upsert).toHaveBeenCalledTimes(0);
        expect(insertTx.artifactGrant.createMany).toHaveBeenCalledTimes(2);
        const createChunkSizes = (insertTx.artifactGrant.createMany as ReturnType<typeof vi.fn>).mock.calls
            .map(([arg]: [{ data: unknown[] }]) => arg.data.length);
        expect(createChunkSizes).toEqual([95, 25]);

        // 1000 updated account rows at 1 bind/id + 5 fixed binds exceeds 950 -> 2 chunks (945 + 55).
        const updateCount = 1000;
        const updateTx = {
            artifactGrant: {
                findMany: vi.fn().mockResolvedValue(Array.from({ length: updateCount }, (_, index) => ({
                    principalKind: "account",
                    accountId: `acct-${index}`,
                    teamId: null,
                    teamGroupId: null,
                    accessLevel: "view",
                    requiredByTeamPolicy: false,
                }))),
                upsert: vi.fn().mockResolvedValue({}),
                createMany: vi.fn().mockResolvedValue({ count: 0 }),
                updateMany: vi.fn().mockImplementation(async ({ where }: { where: { accountId: { in: string[] } } }) => ({
                    count: where.accountId.in.length,
                })),
            },
        } as unknown as Tx;
        await applyArtifactPublicationGrantsInTx(updateTx, {
            artifactId: "art-over-bind-update",
            actorAccountId: "owner-1",
            publicationGrants: Array.from({ length: updateCount }, (_, index) => ({
                principal: { kind: "account" as const, accountId: `acct-${index}` },
                accessLevel: "edit" as const,
            })),
        });
        expect(updateTx.artifactGrant.upsert).toHaveBeenCalledTimes(0);
        expect(updateTx.artifactGrant.updateMany).toHaveBeenCalledTimes(2);
        const updateChunkSizes = (updateTx.artifactGrant.updateMany as ReturnType<typeof vi.fn>).mock.calls
            .map(([arg]: [{ where: { accountId: { in: string[] } } }]) => arg.where.accountId.in.length);
        expect(updateChunkSizes).toEqual([945, 55]);
    });

    it("folds repeated principals in order, preserves required bits and omitted vs false, and writes only changed field deltas", async () => {
        const tx = {
            artifactGrant: {
                findMany: vi.fn().mockResolvedValue([
                    { principalKind: "account", accountId: "acct-roundtrip", teamId: null, teamGroupId: null, accessLevel: "view", requiredByTeamPolicy: false },
                    { principalKind: "team", accountId: null, teamId: "team-req-keep-omitted", teamGroupId: null, accessLevel: "view", requiredByTeamPolicy: true },
                    { principalKind: "team", accountId: null, teamId: "team-req-keep-false", teamGroupId: null, accessLevel: "view", requiredByTeamPolicy: true },
                    { principalKind: "team", accountId: null, teamId: "team-req-only", teamGroupId: null, accessLevel: "view", requiredByTeamPolicy: false },
                ]),
                upsert: vi.fn().mockResolvedValue({}),
                createMany: vi.fn().mockResolvedValue({ count: 1 }),
                updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            },
        } as unknown as Tx;

        await applyArtifactPublicationGrantsInTx(tx, {
            artifactId: "art-fold",
            actorAccountId: "owner-1",
            publicationGrants: [
                // Repeated new principal: later accessLevel wins, monotonic requiredByTeamPolicy stays true.
                { principal: { kind: "team", teamId: "team-folded-new" }, accessLevel: "view", requiredByTeamPolicy: true },
                { principal: { kind: "team", teamId: "team-folded-new" }, accessLevel: "edit" },
                { principal: { kind: "team", teamId: "team-folded-new" }, accessLevel: "admin", requiredByTeamPolicy: false },
                // Repeated existing principal that folds back to existing state -> zero writes.
                { principal: { kind: "account", accountId: "acct-roundtrip" }, accessLevel: "edit" },
                { principal: { kind: "account", accountId: "acct-roundtrip" }, accessLevel: "view" },
                // Existing required=true with omitted or false -> never clears requiredByTeamPolicy.
                { principal: { kind: "team", teamId: "team-req-keep-omitted" }, accessLevel: "edit" },
                { principal: { kind: "team", teamId: "team-req-keep-false" }, accessLevel: "edit", requiredByTeamPolicy: false },
                // Existing required=false flipping to true with unchanged accessLevel -> delta omits accessLevel.
                { principal: { kind: "team", teamId: "team-req-only" }, accessLevel: "view", requiredByTeamPolicy: true },
            ],
        });

        expect(tx.artifactGrant.upsert).toHaveBeenCalledTimes(0);
        expect(tx.artifactGrant.createMany).toHaveBeenCalledTimes(1);
        expect(tx.artifactGrant.createMany).toHaveBeenCalledWith({
            data: [{
                artifactId: "art-fold",
                principalKind: "team",
                accountId: null,
                teamId: "team-folded-new",
                teamGroupId: null,
                accessLevel: "admin",
                createdByAccountId: "owner-1",
                requiredByTeamPolicy: true,
            }],
        });
        expect(tx.artifactGrant.updateMany).toHaveBeenCalledTimes(2);
        expect(tx.artifactGrant.updateMany).toHaveBeenCalledWith({
            where: { artifactId: "art-fold", principalKind: "team", teamId: { in: ["team-req-keep-omitted", "team-req-keep-false"] } },
            data: { accessLevel: "edit", createdByAccountId: "owner-1" },
        });
        expect(tx.artifactGrant.updateMany).toHaveBeenCalledWith({
            where: { artifactId: "art-fold", principalKind: "team", teamId: { in: ["team-req-only"] } },
            data: { requiredByTeamPolicy: true, createdByAccountId: "owner-1" },
        });
    });

    it("preserves late refusal without partial writes or swallowed errors", async () => {
        // 1) Guard refusal in admitArtifactMutationInTx returns null with zero grant reads/writes.
        const refusedTx = {
            artifactGrant: {
                findMany: vi.fn(),
                createMany: vi.fn(),
                updateMany: vi.fn(),
            },
        } as unknown as Tx;
        const admitted = await admitArtifactMutationInTx(refusedTx, {
            actorAccountId: "owner-1",
            artifactId: "art-refused",
        }, {
            admitInTx: async () => null,
        });
        expect(admitted).toBeNull();
        expect(refusedTx.artifactGrant.findMany).not.toHaveBeenCalled();
        expect(refusedTx.artifactGrant.createMany).not.toHaveBeenCalled();
        expect(refusedTx.artifactGrant.updateMany).not.toHaveBeenCalled();

        // 2) Late DB refusal during batched createMany propagates unchanged and aborts subsequent updates.
        const dbError = new Error("foreign_key_violation");
        const failingTx = {
            artifactGrant: {
                findMany: vi.fn().mockResolvedValue([
                    { principalKind: "account", accountId: "acct-existing", teamId: null, teamGroupId: null, accessLevel: "view", requiredByTeamPolicy: false },
                ]),
                upsert: vi.fn().mockRejectedValue(dbError),
                createMany: vi.fn().mockRejectedValue(dbError),
                updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            },
        } as unknown as Tx;
        await expect(applyArtifactPublicationGrantsInTx(failingTx, {
            artifactId: "art-fail",
            actorAccountId: "owner-1",
            publicationGrants: [
                { principal: { kind: "account", accountId: "acct-new" }, accessLevel: "view" },
                { principal: { kind: "account", accountId: "acct-existing" }, accessLevel: "edit" },
            ],
        })).rejects.toThrow(dbError);
        expect(failingTx.artifactGrant.upsert).toHaveBeenCalledTimes(0);
        expect(failingTx.artifactGrant.createMany).toHaveBeenCalledTimes(1);
        expect(failingTx.artifactGrant.updateMany).not.toHaveBeenCalled();
    });
});
