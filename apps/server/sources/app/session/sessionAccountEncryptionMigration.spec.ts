import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAccountCursorRawQueryTransactionModel } from "@/app/api/testkit/txHarness";
import { inTxPostgresControlStatementMock } from "@/app/api/testkit/dbMocks";
import type { Tx } from "@/storage/inTx";

let migrationTx: Tx;
vi.mock("@/storage/db", async () => {
    const { createDbTransactionMock } = await import("@/app/api/testkit/dbMocks");
    return { db: createDbTransactionMock(() => migrationTx).wrapDb({}) };
});

const sessionWriteService =
    await import("./sessionWriteService");
const { inTx } = await import("@/storage/inTx");

async function migrateSessionAccountEncryption(
    params: Parameters<typeof sessionWriteService.migrateSessionAccountEncryptionInTx>[0],
) {
    migrationTx = params.tx;
    return inTx(tx => sessionWriteService.migrateSessionAccountEncryptionInTx({ ...params, tx }));
}

function createTx(params: Readonly<{
    rows: readonly Readonly<{
        id: string;
        accountId: string;
        metadata: string;
        metadataVersion: number;
        metadataLayoutVersion: number;
        ownerMetadata: string | null;
        agentState: string | null;
        agentStateVersion: number;
        archivedAt: Date | null;
    }>[];
    updateCounts?: readonly number[];
}>): Tx {
    let updateIndex = 0;
    let cursor = 10;
    const account = {
        update: vi.fn(async () => ({ seq: ++cursor })),
    };
    const accountChange = { upsert: vi.fn(async () => ({})) };
    // Only the persistent SQL transport is substituted; the real transaction
    // owner flushes publication and resolves the committed migration receipt.
    return {
        ...inTxPostgresControlStatementMock,
        $queryRawUnsafe: createAccountCursorRawQueryTransactionModel({ account, accountChange }),
        session: {
            findMany: vi.fn(async () => params.rows),
            updateMany: vi.fn(async () => ({
                count: params.updateCounts?.[updateIndex++] ?? 1,
            })),
        },
        account,
        accountChange,
    } as unknown as Tx;
}

const encryptedSource = {
    t: "encrypted",
    c:
        "oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==",
} as const;
const plainTarget = {
    t: "plain",
    v: { v: 1 },
} as const;

describe("migrateSessionAccountEncryptionInTx", () => {
    beforeEach(() => vi.stubEnv("HAPPIER_DB_PROVIDER", "postgres"));
    afterEach(() => vi.unstubAllEnvs());

    it("atomically rewrites a complete owner inventory beyond the former 500-Session ceiling", async () => {
        const rows = Array.from({ length: 501 }, (_, index) => ({
            id: `session-${index}`,
            accountId: "account-1",
            metadata: "shared",
            metadataVersion: index,
            metadataLayoutVersion: 1,
            ownerMetadata: JSON.stringify(encryptedSource),
            agentState: null,
            agentStateVersion: index,
            archivedAt: null,
        }));
        const tx = createTx({ rows });

        const result = await migrateSessionAccountEncryption({
            tx,
            accountId: "account-1",
            fromMode: "e2ee",
            toMode: "plain",
            directive: {
                action: "migrate",
                items: rows.map((row) => ({
                    sessionId: row.id,
                    expectedMetadataLayoutVersion: 1,
                    expectedMetadataVersion: row.metadataVersion,
                    expectedAgentStateVersion: row.agentStateVersion,
                    expectedOwnerMetadata: encryptedSource,
                    ownerMetadata: plainTarget,
                })),
            },
        });

        expect(result.status).toBe("applied");
        expect(tx.session.updateMany).toHaveBeenCalledTimes(501);
        expect(tx.accountChange.upsert).toHaveBeenCalledTimes(501);
    });

    it("rewrites active and archived encrypted owner values through the Session tuple CAS", async () => {
        const rows = [
            {
                id: "active-session",
                accountId: "account-1",
                metadata: "shared-active",
                metadataVersion: 4,
                metadataLayoutVersion: 1,
                ownerMetadata: JSON.stringify(encryptedSource),
                agentState: "agent-active",
                agentStateVersion: 7,
                archivedAt: null,
            },
            {
                id: "archived-session",
                accountId: "account-1",
                metadata: "shared-archived",
                metadataVersion: 5,
                metadataLayoutVersion: 1,
                ownerMetadata: JSON.stringify(encryptedSource),
                agentState: null,
                agentStateVersion: 8,
                archivedAt: new Date(1_700_000_000_000),
            },
        ] as const;
        const tx = createTx({ rows });

        const result =
            await migrateSessionAccountEncryption({
                    tx,
                    accountId: "account-1",
                    fromMode: "e2ee",
                    toMode: "plain",
                    directive: {
                        action: "migrate",
                        items: rows.map((row) => ({
                            sessionId: row.id,
                            expectedMetadataLayoutVersion: 1 as const,
                            expectedMetadataVersion:
                                row.metadataVersion,
                            expectedAgentStateVersion:
                                row.agentStateVersion,
                            expectedOwnerMetadata:
                                encryptedSource,
                            ownerMetadata: plainTarget,
                        })),
                    },
                });

        expect(tx.session.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                accountId: "account-1",
                OR: [
                    {
                        metadataLayoutVersion: {
                            not: 0,
                        },
                    },
                    { ownerMetadata: { not: null } },
                ],
            },
            orderBy: { id: "asc" },
        }));
        expect(tx.session.updateMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
            where: expect.objectContaining({
                accountId: "account-1",
                id: "active-session",
                metadataLayoutVersion: 1,
                ownerMetadata: JSON.stringify(encryptedSource),
                displayProjectionV1: undefined,
            }),
            data: expect.objectContaining({
                ownerMetadata: JSON.stringify(plainTarget),
            }),
        }));
        expect(tx.session.updateMany).toHaveBeenNthCalledWith(2, expect.objectContaining({
            where: expect.objectContaining({
                accountId: "account-1",
                id: "archived-session",
                metadataLayoutVersion: 1,
                ownerMetadata: JSON.stringify(encryptedSource),
                displayProjectionV1: undefined,
            }),
            data: expect.objectContaining({
                ownerMetadata: JSON.stringify(plainTarget),
            }),
        }));
        expect(tx.accountChange.upsert)
            .toHaveBeenCalledTimes(2);
        expect(result).toEqual({
            status: "applied",
            sessions: [
                {
                    session: expect.objectContaining({
                        id: rows[0].id,
                        ownerMetadata:
                            JSON.stringify(plainTarget),
                    }),
                    ownerCursor: 11,
                },
                {
                    session: expect.objectContaining({
                        id: rows[1].id,
                        ownerMetadata:
                            JSON.stringify(plainTarget),
                    }),
                    ownerCursor: 12,
                },
            ],
        });
    });

    it("rejects incomplete, duplicate, stale, or target-mode-mismatched inventories before mutation", async () => {
        const row = {
            id: "session-1",
            accountId: "account-1",
            metadata: "shared",
            metadataVersion: 4,
            metadataLayoutVersion: 1,
            ownerMetadata: JSON.stringify(encryptedSource),
            agentState: "agent",
            agentStateVersion: 7,
            archivedAt: null,
        } as const;
        const baseItem = {
            sessionId: row.id,
            expectedMetadataLayoutVersion: 1 as const,
            expectedMetadataVersion: row.metadataVersion,
            expectedAgentStateVersion: row.agentStateVersion,
            expectedOwnerMetadata: encryptedSource,
            ownerMetadata: plainTarget,
        };

        for (const items of [
            [],
            [baseItem, baseItem],
            [{ ...baseItem, expectedOwnerMetadata: { ...encryptedSource, c: encryptedSource.c.replace("WVR7", "XVR7") } }],
            [{
                ...baseItem,
                ownerMetadata: {
                    t: "encrypted",
                    c: "wrong-target-mode",
                } as const,
            }],
        ]) {
            const tx = createTx({ rows: [row] });
            const result =
                await migrateSessionAccountEncryption({
                        tx,
                        accountId: "account-1",
                        fromMode: "e2ee",
                        toMode: "plain",
                        directive: {
                            action: "migrate",
                            items,
                        },
                    });

            expect(result).toEqual({
                status:
                    items.length === 1
                    && items[0]?.ownerMetadata.t
                        === "encrypted"
                        ? "invalid_content"
                        : "migration_incomplete",
            });
            expect(tx.session.updateMany).not.toHaveBeenCalled();
        }
    });

    it("fails closed on malformed or future Session layouts and assert-empty sees archived rows", async () => {
        const malformedRows = [
            {
                id: "future-session",
                accountId: "account-1",
                metadata: "shared",
                metadataVersion: 1,
                metadataLayoutVersion: 2,
                ownerMetadata: null,
                agentState: null,
                agentStateVersion: 2,
                archivedAt: null,
            },
        ] as const;
        const malformedTx = createTx({ rows: malformedRows });

        await expect(
            migrateSessionAccountEncryption({
                tx: malformedTx,
                accountId: "account-1",
                fromMode: "e2ee",
                toMode: "plain",
                directive: { action: "assert_empty" },
            }),
        ).resolves.toEqual({ status: "not_empty" });
        expect(malformedTx.session.updateMany).not.toHaveBeenCalled();

        const archivedTx = createTx({
            rows: [{
                id: "archived-session",
                accountId: "account-1",
                metadata: "shared",
                metadataVersion: 1,
                metadataLayoutVersion: 1,
                ownerMetadata: JSON.stringify(encryptedSource),
                agentState: null,
                agentStateVersion: 2,
                archivedAt: new Date(1_700_000_000_000),
            }],
        });
        await expect(
            migrateSessionAccountEncryption({
                tx: archivedTx,
                accountId: "account-1",
                fromMode: "e2ee",
                toMode: "plain",
                directive: { action: "assert_empty" },
            }),
        ).resolves.toEqual({ status: "not_empty" });
    });

    it("throws a typed conflict when the exact Session tuple CAS loses", async () => {
        const row = {
            id: "session-1",
            accountId: "account-1",
            metadata: "shared",
            metadataVersion: 4,
            metadataLayoutVersion: 1,
            ownerMetadata: JSON.stringify(encryptedSource),
            agentState: "agent",
            agentStateVersion: 7,
            archivedAt: null,
        } as const;
        const tx = createTx({ rows: [row], updateCounts: [0] });

        await expect(
            migrateSessionAccountEncryption({
                tx,
                accountId: "account-1",
                fromMode: "e2ee",
                toMode: "plain",
                directive: {
                    action: "migrate",
                    items: [{
                        sessionId: row.id,
                        expectedMetadataLayoutVersion: 1,
                        expectedMetadataVersion:
                            row.metadataVersion,
                        expectedAgentStateVersion:
                            row.agentStateVersion,
                        expectedOwnerMetadata:
                            encryptedSource,
                        ownerMetadata: plainTarget,
                    }],
                },
            }),
        ).rejects.toMatchObject({
            name:
                "SessionAccountEncryptionMigrationConflictError",
        });
        expect(tx.accountChange.upsert)
            .not.toHaveBeenCalled();
    });

    it("matches exact post-state read-only and rejects stale target bytes without writes or events", async () => {
        const targetRow = {
            id: "session-1",
            accountId: "account-1",
            metadata: "shared",
            metadataVersion: 4,
            metadataLayoutVersion: 1,
            ownerMetadata: JSON.stringify(plainTarget),
            agentState: "agent",
            agentStateVersion: 7,
            archivedAt: null,
        } as const;
        const directive = {
            action: "migrate",
            items: [{
                sessionId: targetRow.id,
                expectedMetadataLayoutVersion: 1,
                expectedMetadataVersion:
                    targetRow.metadataVersion,
                expectedAgentStateVersion:
                    targetRow.agentStateVersion,
                expectedOwnerMetadata:
                    encryptedSource,
                ownerMetadata: plainTarget,
            }],
        } as const;
        const matchingTx = createTx({ rows: [targetRow] });

        await expect(
            sessionWriteService
                .matchSessionAccountEncryptionMigrationPostStateInTx({
                    tx: matchingTx,
                    accountId: "account-1",
                    toMode: "plain",
                    directive,
                }),
        ).resolves.toEqual({ status: "matched" });
        expect(matchingTx.session.updateMany)
            .not.toHaveBeenCalled();
        expect(matchingTx.accountChange.upsert)
            .not.toHaveBeenCalled();

        // The canonical stored reader drops additive fields, but preserves
        // known owner content for the exact post-state comparison.
        const additiveTx = createTx({
            rows: [{
                ...targetRow,
                ownerMetadata: JSON.stringify({ t: "plain", v: { v: 1, futureField: true } }),
            }],
        });
        await expect(sessionWriteService.matchSessionAccountEncryptionMigrationPostStateInTx({
            tx: additiveTx, accountId: "account-1", toMode: "plain", directive,
        })).resolves.toEqual({ status: "matched" });
        expect(additiveTx.session.updateMany).not.toHaveBeenCalled();
        expect(additiveTx.accountChange.upsert).not.toHaveBeenCalled();

        const staleTx = createTx({
            rows: [{
                ...targetRow,
                ownerMetadata: JSON.stringify({
                    t: "plain",
                    v: { v: 1, workspace: { path: "/different-workspace" } },
                }),
            }],
        });
        await expect(
            sessionWriteService
                .matchSessionAccountEncryptionMigrationPostStateInTx({
                    tx: staleTx,
                    accountId: "account-1",
                    toMode: "plain",
                    directive,
                }),
        ).resolves.toEqual({ status: "mismatch" });
        expect(staleTx.session.updateMany)
            .not.toHaveBeenCalled();
        expect(staleTx.accountChange.upsert)
            .not.toHaveBeenCalled();
    });
});
