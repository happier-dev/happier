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

import {
    acquireArtifactPublicationLocksInTx,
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

    it("prefetches existing grants in one findMany and skips unchanged grants in applyArtifactPublicationGrantsInTx", async () => {
        const tx = {
            artifactGrant: {
                findMany: vi.fn().mockResolvedValue([
                    { principalKind: "account", accountId: "acct-unchanged", teamId: null, teamGroupId: null, accessLevel: "view", requiredByTeamPolicy: false },
                    { principalKind: "team", accountId: null, teamId: "team-unchanged", teamGroupId: null, accessLevel: "edit", requiredByTeamPolicy: true },
                    { principalKind: "group", accountId: null, teamId: null, teamGroupId: "group-upgrade", accessLevel: "view", requiredByTeamPolicy: false },
                ]),
                findUnique: vi.fn(),
                upsert: vi.fn().mockResolvedValue({}),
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
        expect(tx.artifactGrant.upsert).toHaveBeenCalledTimes(3);
    });
});
