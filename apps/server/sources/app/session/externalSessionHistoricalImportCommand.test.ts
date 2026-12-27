import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeExternalSessionHistoricalImportBatchIdV1 } from "@happier-dev/protocol";
import type { readCurrentSessionScopedMachineAccessFactsInTx } from "@/app/api/socket/sessionScopedBinding";
import { createPortableTransactionFixture } from "@/app/api/testkit/dbMocks";
import type { Tx } from "@/storage/inTx";

const transaction = vi.hoisted(() => vi.fn());

// Prisma is the database boundary; the transaction and after-commit owners stay real.
vi.mock("@/storage/db", () => ({ db: { $transaction: transaction } }));

import { executeExternalSessionHistoricalImportCommand } from "./externalSessionHistoricalImportCommand";
import { deriveSessionSystemRecordAddressKeys } from "./systemRecords/sessionSystemRecordAddressKeys";

const claim = {
    sessionId: "session-race",
    operationId: "operation-race",
    operationClaimId: "claim-race",
} as const;
const command = {
    v: 1 as const,
    kind: "begin" as const,
    claim,
    expectedRevision: 0,
    expectedPriorStableStorage: { state: "machine_only" as const },
};
const limits = { maxItems: 200, maxSerializedBytes: 512 * 1024 } as const;
const session = {
    id: claim.sessionId,
    metadataVersion: 0,
    currentStorageState: "machine_only",
    seq: 0,
    acceptedThroughServerSeq: null,
    materializationPublicationId: null,
    materializedThroughSourceAt: null,
    publishedThroughServerSeq: null,
    pendingVersion: 0,
    pendingCount: 0,
    pendingBlockedCount: 0,
    active: false,
    thinking: false,
} as const;
const addressKeys = deriveSessionSystemRecordAddressKeys({
    ownerKind: "host",
    pluginId: null,
    namespace: "external_sessions",
    localId: `historical-import:${claim.operationId}`,
});

function storedWinner() {
    const now = new Date("2026-08-05T00:00:00.000Z");
    return {
        id: "record-winner",
        accountId: "account-race",
        sessionId: claim.sessionId,
        namespace: "external_sessions",
        kind: "historical_import",
        localId: `historical-import:${claim.operationId}`,
        content: {
            v: 1,
            machineId: "machine-race",
            claim,
            revision: 0,
            priorStorageState: "machine_only",
            acceptedThroughServerSeq: null,
            insertedSequenceSpans: [],
            state: "importing",
            admission: null,
        },
        ownerKind: "host",
        pluginId: null,
        namespaceAddressKey: addressKeys.namespaceAddressKey,
        recordAddressKey: addressKeys.recordAddressKey,
        version: 1,
        createdAt: now,
        updatedAt: now,
    };
}

function createTx(params: Readonly<{ findResults: readonly unknown[] }>) {
    const sessionSystemRecordFindFirst = vi.fn();
    for (const result of params.findResults) {
        sessionSystemRecordFindFirst.mockResolvedValueOnce(result);
    }
    const sessionSystemRecordCreate = vi.fn().mockRejectedValue(
        Object.assign(new Error("duplicate historical job"), { code: "P2002" }),
    );
    const tx = {
        session: { findFirst: vi.fn().mockResolvedValue(session) },
        sessionSystemRecord: {
            findFirst: sessionSystemRecordFindFirst,
            create: sessionSystemRecordCreate,
            update: vi.fn(),
        },
    } as unknown as Tx;
    return { tx, sessionSystemRecordCreate };
}

/** SQLite reads through the delegates and fences an Account with one row write. */
function withDatabaseTables(tx: Tx): Tx {
    const portable: object = { $queryRawUnsafe: undefined, $executeRawUnsafe: async () => 1 };
    return createPortableTransactionFixture({ ...portable, ...tx }) as unknown as Tx;
}

describe("external Session historical import create-race settlement", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
        vi.stubEnv("HAPPIER_DB_PROVIDER", "sqlite");
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it("refuses to begin importing while the committed Session is active", async () => {
        const { tx, sessionSystemRecordCreate } = createTx({ findResults: [null] });
        vi.mocked(tx.session.findFirst).mockResolvedValueOnce({ ...session, active: true } as never);
        transaction.mockImplementation(async (run: (tx: Tx) => Promise<unknown>) => run(withDatabaseTables(tx)));
        expect(await executeExternalSessionHistoricalImportCommand({
            actorUserId: "account-race", transportMachineId: "machine-race", command, limits,
        })).toMatchObject({ kind: "error", errorCode: "session_active" });
        expect(sessionSystemRecordCreate).not.toHaveBeenCalled();
    });

    it("rejects source timestamps beyond the JavaScript Date ceiling before a transaction", async () => {
        const localId = "history:invalid-source-timestamp";
        const invalidTimestampMs = 8_640_000_000_000_001;
        transaction.mockReset();

        for (const item of [
            {
                localId,
                sidechainId: null,
                messageRole: "agent" as const,
                content: { t: "plain" as const, v: { text: "historical" } },
                sourceCreatedAtMs: invalidTimestampMs,
            },
            {
                localId,
                sidechainId: null,
                messageRole: "agent" as const,
                content: { t: "plain" as const, v: { text: "historical" } },
                sourceUpdatedAtMs: invalidTimestampMs,
            },
        ]) {
            await expect(executeExternalSessionHistoricalImportCommand({
                actorUserId: "account-race",
                transportMachineId: "machine-race",
                command: {
                    v: 1,
                    kind: "batch",
                    claim,
                    expectedRevision: 0,
                    batchId: makeExternalSessionHistoricalImportBatchIdV1([localId]),
                    items: [item],
                },
                limits,
            })).resolves.toMatchObject({
                kind: "error",
                errorCode: "invalid_state",
            });
            expect(transaction).not.toHaveBeenCalled();
        }
    });

    it("retries the whole transaction once and adopts the exact winning job", async () => {
        const first = createTx({ findResults: [null, null] });
        const second = createTx({ findResults: [storedWinner()] });
        transaction
            .mockImplementationOnce(async (operation: (tx: Tx) => Promise<unknown>) => await operation(withDatabaseTables(first.tx)))
            .mockImplementationOnce(async (operation: (tx: Tx) => Promise<unknown>) => await operation(withDatabaseTables(second.tx)));

        await expect(executeExternalSessionHistoricalImportCommand({
            actorUserId: "account-race",
            transportMachineId: "machine-race",
            command,
            limits,
        })).resolves.toMatchObject({
            kind: "ready",
            claim,
            revision: 0,
        });
        expect(transaction).toHaveBeenCalledTimes(2);
        expect(first.sessionSystemRecordCreate).toHaveBeenCalledTimes(1);
        expect(second.sessionSystemRecordCreate).not.toHaveBeenCalled();
    });

    it("bounds a second create race to two complete transaction attempts", async () => {
        const first = createTx({ findResults: [null, null] });
        const second = createTx({ findResults: [null, null] });
        transaction
            .mockImplementationOnce(async (operation: (tx: Tx) => Promise<unknown>) => await operation(withDatabaseTables(first.tx)))
            .mockImplementationOnce(async (operation: (tx: Tx) => Promise<unknown>) => await operation(withDatabaseTables(second.tx)));

        await expect(executeExternalSessionHistoricalImportCommand({
            actorUserId: "account-race",
            transportMachineId: "machine-race",
            command,
            limits,
        })).rejects.toThrow("Historical import job creation raced another command.");
        expect(transaction).toHaveBeenCalledTimes(2);
        expect(first.sessionSystemRecordCreate).toHaveBeenCalledTimes(1);
        expect(second.sessionSystemRecordCreate).toHaveBeenCalledTimes(1);
    });

    it("returns a typed conflict when the batch storage transition loses its expected-state fence", async () => {
        const storedMessage = {
            id: "message-race",
            localId: "history:race",
            sidechainId: null,
            messageRole: "agent",
            content: {
                t: "plain",
                v: { role: "agent", content: { type: "text", text: "historical" } },
            },
            seq: 1,
            createdAt: new Date("2026-08-05T00:00:00.000Z"),
            updatedAt: new Date("2026-08-05T00:00:00.000Z"),
            sourceCreatedAt: null,
            sourceUpdatedAt: null,
            transcriptObservationProvenance: {
                kind: "non_dependent",
                source: "history",
            },
            deliveryResolution: null,
            inputAdmissionReceipt: null,
            requestEqualityEvidenceV1: null,
        };
        const winner = storedWinner();
        const updateMany = vi.fn().mockResolvedValue({ count: 0 });
        const tx = {
            session: {
                findFirst: vi.fn().mockResolvedValue(session),
                findUnique: vi.fn().mockResolvedValue({
                    encryptionMode: "plain",
                    currentStorageState: "machine_only",
                }),
                update: vi.fn().mockResolvedValue({ seq: 1 }),
                updateMany,
            },
            sessionMessage: {
                findMany: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([storedMessage]),
                createMany: vi.fn().mockResolvedValue({ count: 1 }),
            },
            sessionSystemRecord: {
                findFirst: vi.fn().mockResolvedValue(winner),
                update: vi.fn(),
            },
        } as unknown as Tx;
        transaction.mockImplementationOnce(async (operation: (transaction: Tx) => Promise<unknown>) => (
            await operation(withDatabaseTables(tx))
        ));

        await expect(executeExternalSessionHistoricalImportCommand({
            actorUserId: "account-race",
            transportMachineId: "machine-race",
            command: {
                v: 1,
                kind: "batch",
                claim,
                expectedRevision: 0,
                batchId: makeExternalSessionHistoricalImportBatchIdV1(["history:race"]),
                items: [{
                    localId: "history:race",
                    sidechainId: null,
                    messageRole: "agent",
                    content: {
                        t: "plain",
                        v: { role: "agent", content: { type: "text", text: "historical" } },
                    },
                }],
            },
            limits,
        })).resolves.toMatchObject({
            kind: "error",
            errorCode: "storage_mode_conflict",
            message: "Historical import storage authority changed during transition.",
        });
        expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                currentStorageState: "machine_only",
                acceptedThroughServerSeq: null,
            }),
        }));
    });

    it("refuses to overwrite a present-but-unparseable historical import job", async () => {
        // A durable job row that this server cannot interpret is PRESENT authority, not
        // absent authority. Reading it as `null` let `begin` mint a fresh job and
        // `writeJobInTx` UPDATE the same row, destroying the only record of which
        // messages an in-flight import already inserted.
        const winner = storedWinner();
        const update = vi.fn();
        const tx = {
            session: { findFirst: vi.fn().mockResolvedValue(session) },
            sessionSystemRecord: {
                findFirst: vi.fn().mockResolvedValue({
                    ...winner,
                    content: { ...winner.content, state: "not-a-known-state" },
                }),
                create: vi.fn(),
                update,
            },
        } as unknown as Tx;
        transaction.mockImplementationOnce(async (operation: (transaction: Tx) => Promise<unknown>) => (
            await operation(withDatabaseTables(tx))
        ));

        await expect(executeExternalSessionHistoricalImportCommand({
            actorUserId: "account-race",
            transportMachineId: "machine-race",
            command,
            limits,
        })).resolves.toMatchObject({
            kind: "error",
            errorCode: "upgrade_required",
        });
        expect(update).not.toHaveBeenCalled();
        expect(tx.sessionSystemRecord.create).not.toHaveBeenCalled();
    });

    it("refuses to overwrite a present-but-unparseable external-linked takeover admission", async () => {
        const admissionCommand = {
            v: 1 as const,
            kind: "admit_persisted_takeover" as const,
            mode: "external_linked" as const,
            claim,
            expectedRevision: 4,
            attemptId: "attempt-external-linked",
            publisherPrecondition: {
                machineId: "machine-race",
                committedFenceMs: 1_700_000_000_000,
                publisherGeneration: '1',
            },
            expectedSessionMetadataVersion: 0,
            expectedSessionSeq: 0,
            expectedPriorStableStorage: { state: "machine_only" as const },
        };
        const update = vi.fn();
        const committedFence = new Date(admissionCommand.publisherPrecondition.committedFenceMs);
        const admissionAddressKeys = deriveSessionSystemRecordAddressKeys({
            ownerKind: "host",
            pluginId: null,
            namespace: "external_sessions",
            localId: `takeover-admission:${claim.operationId}`,
        });
        const sessionUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
        const tx = {
            // The publisher-authority fence runs BEFORE the durable admission read, so the
            // fixture has to let it pass; otherwise the case never reaches the parser gate
            // it exists to prove.
            accessKey: {
                findUnique: vi.fn().mockResolvedValue({
                    machine: {
                        id: "machine-race",
                        kind: "persistent",
                        accessClass: "full",
                        accountId: "account-race",
                        account: {
                            id: "account-race",
                            name: null,
                            firstName: null,
                            lastName: null,
                            username: null,
                            avatar: null,
                            supporterRing: false,
                            encryptionMode: "e2ee",
                            status: "active",
                        },
                        managedResource: null,
                        metadata: "encrypted-metadata",
                        metadataVersion: 0,
                        daemonState: null,
                        daemonStateVersion: 0,
                        dataEncryptionKey: null,
                        installationId: "installation-race",
                        active: true,
                        lastActiveAt: committedFence,
                        revokedAt: null,
                        replacedByMachineId: null,
                        operationProtocolCapabilities: null,
                        operationProtocolCapabilitiesRevision: null,
                        grants: [],
                    },
                    session: { accountId: "account-race", originKind: "none", originRunId: null },
                } satisfies NonNullable<Awaited<ReturnType<typeof readCurrentSessionScopedMachineAccessFactsInTx>>>),
            },
            session: {
                findFirst: vi.fn().mockResolvedValue({
                    ...session,
                    active: true,
                    thinking: false,
                }),
                findUnique: vi.fn().mockResolvedValue({
                    accountId: "account-race",
                    active: true,
                    archivedAt: null,
                    lastActiveAt: committedFence,
                    updatedAt: new Date("2026-08-05T00:00:00.000Z"),
                    publisherGeneration: 1n,
                    publisherGenerationLastActiveAt: committedFence,
                }),
                updateMany: sessionUpdateMany,
            },
            sessionSystemRecord: {
                findFirst: vi.fn().mockResolvedValue({
                    ...storedWinner(),
                    kind: "takeover_admission",
                    localId: `takeover-admission:${claim.operationId}`,
                    namespaceAddressKey: admissionAddressKeys.namespaceAddressKey,
                    recordAddressKey: admissionAddressKeys.recordAddressKey,
                    // A field this server does not know about: the strict admission parser
                    // rejects it, which previously read as "no admission recorded".
                    content: { v: 1, machineId: "machine-race", unknownFutureField: true },
                }),
                create: vi.fn(),
                update,
            },
            machineSessionPublisher: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
        } as unknown as Tx;
        transaction.mockImplementationOnce(async (operation: (transaction: Tx) => Promise<unknown>) => (
            await operation(withDatabaseTables(tx))
        ));

        await expect(executeExternalSessionHistoricalImportCommand({
            actorUserId: "account-race",
            transportMachineId: "machine-race",
            command: admissionCommand,
            limits,
        })).resolves.toMatchObject({
            kind: "error",
            errorCode: "upgrade_required",
        });
        expect(tx.sessionSystemRecord.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                accountId: "account-race",
                sessionId: claim.sessionId,
                recordAddressKey: admissionAddressKeys.recordAddressKey,
            },
        }));
        expect(update).not.toHaveBeenCalled();
        expect(tx.sessionSystemRecord.create).not.toHaveBeenCalled();
    });

    it("maps a canonical writer storage-mode rejection onto the storage_mode_conflict wire code", async () => {
        // A plain historical item under a required-e2ee storage policy is refused by the
        // canonical transcript writer with `storage-mode-conflict`. On the wire that is a
        // storage-mode conflict, not a generic invalid state: the importer re-inspects
        // storage authority for the former and treats the latter as terminal.
        vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "required_e2ee");
        const winner = storedWinner();
        const tx = {
            session: {
                findFirst: vi.fn().mockResolvedValue(session),
                findUnique: vi.fn().mockResolvedValue({
                    encryptionMode: "plain",
                    currentStorageState: "machine_only",
                }),
                updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            },
            sessionMessage: {
                findMany: vi.fn().mockResolvedValue([]),
                createMany: vi.fn(),
            },
            sessionSystemRecord: {
                findFirst: vi.fn().mockResolvedValue(winner),
                update: vi.fn(),
            },
        } as unknown as Tx;
        transaction.mockImplementationOnce(async (operation: (transaction: Tx) => Promise<unknown>) => (
            await operation(withDatabaseTables(tx))
        ));

        await expect(executeExternalSessionHistoricalImportCommand({
            actorUserId: "account-race",
            transportMachineId: "machine-race",
            command: {
                v: 1,
                kind: "batch",
                claim,
                expectedRevision: 0,
                batchId: makeExternalSessionHistoricalImportBatchIdV1(["history:plain"]),
                items: [{
                    localId: "history:plain",
                    sidechainId: null,
                    messageRole: "agent",
                    content: {
                        t: "plain",
                        v: { role: "agent", content: { type: "text", text: "historical" } },
                    },
                }],
            },
            limits,
        })).resolves.toMatchObject({
            kind: "error",
            errorCode: "storage_mode_conflict",
        });
        expect(tx.sessionMessage.createMany).not.toHaveBeenCalled();
    });

    it("returns a typed conflict when the discard storage transition loses its expected-state fence", async () => {
        const winner = storedWinner();
        const storedJob = {
            ...winner,
            content: {
                ...winner.content,
                acceptedThroughServerSeq: 1,
                insertedMessageIds: ["message-race"],
                insertedSequenceSpans: null,
            },
        };
        const updateMany = vi.fn().mockResolvedValue({ count: 0 });
        const tx = {
            session: {
                findFirst: vi.fn().mockResolvedValue({
                    ...session,
                    currentStorageState: "server_partial",
                    acceptedThroughServerSeq: 1,
                }),
                updateMany,
            },
            sessionMessage: {
                deleteMany: vi.fn().mockResolvedValueOnce({ count: 1 }),
            },
            messageReaction: { deleteMany: async () => ({ count: 0 }) },
            sessionSystemRecord: {
                findFirst: vi.fn().mockResolvedValue(storedJob),
                update: vi.fn(),
            },
        } as unknown as Tx;
        transaction.mockImplementationOnce(async (operation: (transaction: Tx) => Promise<unknown>) => (
            await operation(withDatabaseTables(tx))
        ));

        await expect(executeExternalSessionHistoricalImportCommand({
            actorUserId: "account-race",
            transportMachineId: "machine-race",
            command: {
                v: 1,
                kind: "discard",
                claim,
                expectedRevision: 0,
            },
            limits,
        })).resolves.toMatchObject({
            kind: "error",
            errorCode: "storage_mode_conflict",
        });
        expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                currentStorageState: "server_partial",
                acceptedThroughServerSeq: 1,
            }),
        }));
    });
});
