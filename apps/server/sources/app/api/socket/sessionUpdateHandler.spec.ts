import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSocket, getSocketHandler } from "../testkit/socketHarness";
import { createDbTransactionMock, inTxPostgresControlStatementMock } from '../testkit/dbMocks';

const createSessionMessage = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({ ok: false, error: "invalid-params" }));
const enqueuePendingMessage = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({ ok: false, error: "invalid-params" }));
const materializeNextPendingMessage = vi.fn(async (): Promise<unknown> => ({ ok: false, error: "internal" }));
const resolveAcceptedPendingDelivery = vi.fn(async (): Promise<unknown> => ({ ok: false, error: "internal" }));
const settlePendingInputAdmission = vi.fn(async (): Promise<unknown> => ({ ok: false, error: "internal" }));
const readSessionPendingState = vi.fn(async (): Promise<unknown> => ({ ok: true, pendingCount: 0, pendingVersion: 0 }));
const applySessionTurnMutation = vi.fn(async (): Promise<unknown> => ({ ok: false, error: "internal" }));
const clearSessionRuntimeActivityProjectionInTx = vi.fn(async () => ({
    didWrite: false,
    projection: {},
}));
const updateSessionMetadata = vi.fn(async (): Promise<unknown> => ({ ok: false, error: "internal" }));
const updateSessionMetadataEnvelopeTuple = vi.fn(async (): Promise<unknown> => ({ ok: false, error: "internal" }));
const updateSessionAgentState = vi.fn(async (): Promise<unknown> => ({ ok: false, error: "internal" }));
const updateSessionRuntimeActivityProjection = vi.fn(async (): Promise<unknown> => ({ ok: false, error: "internal" }));
const publishSnapshot = vi.fn(async (): Promise<unknown> => ({ status: "rejected", reason: "invalid-params" }));
const touchPublisher = vi.fn(async (): Promise<unknown> => ({ status: "unregistered" }));
const registerPublisher = vi.fn(async (): Promise<unknown> => ({ status: "rejected", reason: "unauthorized" }));
const closePublisher = vi.fn(async (): Promise<unknown> => ({ status: "superseded" }));
const publisherAuthority = {
    accountId: "user-1",
    machineId: "machine-1",
    sessionId: "s-1",
    committedFence: new Date(123),
};
const runAsCurrentPublisher = vi.fn(async (params: {
    operation: (authority: typeof publisherAuthority) => Promise<unknown>;
}) => await params.operation(publisherAuthority));
const markAccountChanged = vi.fn(async () => 101);
const sessionFindUnique = vi.fn();
const sessionUpdate = vi.fn();
const emitEphemeral = vi.fn();
const emitUpdate = vi.fn();
const activityCacheIsSessionValid = vi.fn(async () => true);
const activityCacheMarkSessionInactive = vi.fn();
const publishSessionTurnMutationUpdate = vi.fn(async () => {});
const buildPendingChangedUpdate = vi.fn();
const buildPendingResolvedMessageUpdate = vi.fn(() => ({
    id: "message-update-1",
    seq: 101,
    body: { t: "new-message" },
}));
const buildUpdateSessionUpdate = vi.fn(
    (_sessionId: string, seq: number, updateId: string, _metadata: unknown, _agentState: unknown, projection?: unknown) => ({
        id: updateId,
        seq,
        body: { t: "update-session", ...(projection && typeof projection === "object" ? projection : {}) },
    }),
);
const HOSTED_RECIPIENT_PROJECTION = {
    id: "s-1",
    accountId: "user-1",
    shares: [],
    teamGrants: [],
    groupGrants: [],
    currentStorageState: "hosted",
    acceptedThroughServerSeq: null,
    materializationPublicationId: null,
    materializedThroughSourceAt: null,
    publishedThroughServerSeq: null,
    seq: 0,
    lastViewedSessionSeq: null,
    latestReadyEventSeq: null,
    latestReadyEventAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    meaningfulActivityAt: null,
    lastActiveAt: new Date(0),
} as const;
vi.mock("@/app/session/sessionWriteService", () => ({
    createSessionMessage,
    updateSessionMetadata,
    updateSessionMetadataEnvelopeTuple,
    updateSessionAgentState,
    updateSessionRuntimeActivityProjection,
    applySessionTurnMutation,
    clearSessionRuntimeActivityProjectionInTx,
}));
vi.mock("@/app/presence/sessionCache", () => ({
    activityCache: {
        isSessionValid: activityCacheIsSessionValid,
        markSessionInactive: activityCacheMarkSessionInactive,
    },
}));
vi.mock("@/app/session/turns/publishSessionTurnMutationUpdate", async () => ({
    publishSessionTurnMutationUpdate,
    // The real per-Session post-commit order owner runs the substituted fan-out.
    publishSessionTurnMutationAfterCommit: async (params: { sessionId: string }) => {
        const { publishSessionAfterCommit } = await import("@/app/session/publishSessionAfterCommit");
        return publishSessionAfterCommit(params.sessionId, "Session turn mutation", () => (publishSessionTurnMutationUpdate as unknown as (value: unknown) => Promise<void>)(params));
    },
}));
vi.mock("@/app/session/pending/pendingMessageService", () => ({
    enqueuePendingMessage,
    materializeNextPendingMessage,
    materializeNextPendingMessageInTx: materializeNextPendingMessage,
    mapPendingMaterializationError: () => ({ ok: false, error: "internal" }),
    resolveAcceptedPendingDelivery,
    settlePendingInputAdmission,
    readSessionPendingState,
}));
vi.mock("@/storage/db", async () => {
    const { homeConfigSnapshotPostgresQueryMock } = await import('@/app/home/settings/homeConfigSnapshot.testkit');
    const tables = {
        ...inTxPostgresControlStatementMock,
        ...homeConfigSnapshotPostgresQueryMock,
        homeSettings: { findUnique: vi.fn(async () => null) },
        homeGovernancePolicy: { findUnique: vi.fn(async () => null) },
        session: {
            findUnique: sessionFindUnique,
            // No stored activation authorization in these publication fixtures.
            // Keep the real activation-publication reader beneath the socket path.
            findMany: vi.fn(async () => []),
            update: sessionUpdate,
        },
        // No queued Execution Run targets in these publication fixtures.
        sessionPendingMessage: { findMany: vi.fn(async () => []) },
    };
    return { db: createDbTransactionMock(() => tables).wrapDb(tables) };
});
// Substitute SQLite's separate persistent reader while keeping inReadSnapshot real.
vi.mock("@/storage/prisma", async importOriginal => {
    const { db } = await import("@/storage/db");
    return {
        ...await importOriginal<typeof import("@/storage/prisma")>(),
        withSqliteReadSnapshot: createDbTransactionMock(() => db).readSnapshot,
    };
});
vi.mock("@/app/events/eventRouter", () => ({
    eventRouter: {
        emitEphemeral,
        emitUpdate,
        announceSessionInputReplyChange: vi.fn(),
    },
    buildMessageUpdatedUpdate: vi.fn(),
    buildNewMessageUpdate: vi.fn(),
    buildPendingResolvedMessageUpdate,
    buildPendingChangedUpdate,
    buildSessionActivityEphemeral: vi.fn(),
    buildUpdateSessionUpdate,
}));


const markSessionProjectionRecipientsChanged = vi.fn(async () => [{ accountId: "user-1", cursor: 101 }]);
vi.mock("@/app/session/changeTracking/markSessionProjectionRecipientsChanged", () => ({
    markSessionProjectionRecipientsChanged,
}));
// Only the terminal Account-change write is recorded; the real transaction owner flushes its queue.
vi.mock("@/app/changes/markAccountChanged", async (importOriginal) => ({
    ...await importOriginal<typeof import("@/app/changes/markAccountChanged")>(),
    markAccountChanged,
}));
const scheduleTrackedSessionBadgeRefresh = vi.fn(async () => {});
vi.mock("@/app/activity/refreshAccountActivityBadgePushes", () => ({
    scheduleTrackedSessionBadgeRefresh,
}));
const logInfo = vi.fn();
const logDebug = vi.fn();
const logError = vi.fn();
vi.mock("@/utils/logging/log", () => ({ log: logInfo, debug: logDebug, error: logError }));

function createAuthenticatedSessionScopedSocket(sessionId = "s-1") {
    return createFakeSocket({
        data: {
            authAuthority: "present_user",
            clientType: "session-scoped",
            sessionScopedBinding: { sessionId, machineId: null, proof: "owner-session" },
        },
    });
}

function createAuthenticatedUserScopedSocket() {
    return createFakeSocket({ data: { authAuthority: "present_user" } });
}

describe("sessionUpdateHandler", () => {
    let registerSessionUpdateHandler: (userId: string, socket: any, connection: any, publisher?: any) => void;

    const trustedPublisher = {
        presence: { publishSnapshot, extendPublisher: () => null, touchPublisher, registerPublisher, closePublisher, runAsCurrentPublisher },
        binding: { accountId: "user-1", machineId: "machine-1", sessionId: "s-1" },
    };

    beforeAll(async () => {
        ({ sessionUpdateHandler: registerSessionUpdateHandler } = await import("./sessionUpdateHandler"));
    }, 300_000);

    beforeEach(() => {
        createSessionMessage.mockClear();
        enqueuePendingMessage.mockReset();
        enqueuePendingMessage.mockResolvedValue({ ok: false, error: "invalid-params" });
        materializeNextPendingMessage.mockReset();
        materializeNextPendingMessage.mockResolvedValue({ ok: false, error: "internal" });
        resolveAcceptedPendingDelivery.mockReset();
        resolveAcceptedPendingDelivery.mockResolvedValue({ ok: false, error: "internal" });
        settlePendingInputAdmission.mockReset();
        settlePendingInputAdmission.mockResolvedValue({ ok: false, error: "internal" });
        readSessionPendingState.mockReset();
        readSessionPendingState.mockResolvedValue({ ok: true, pendingCount: 0, pendingVersion: 0 });
        applySessionTurnMutation.mockClear();
        clearSessionRuntimeActivityProjectionInTx.mockReset();
        clearSessionRuntimeActivityProjectionInTx.mockResolvedValue({ didWrite: false, projection: {} });
        updateSessionMetadata.mockClear();
        updateSessionAgentState.mockClear();
        updateSessionRuntimeActivityProjection.mockClear();
        publishSnapshot.mockReset();
        publishSnapshot.mockResolvedValue({ status: "rejected", reason: "invalid-params" });
        touchPublisher.mockReset();
        touchPublisher.mockResolvedValue({ status: "unregistered" });
        registerPublisher.mockReset();
        registerPublisher.mockResolvedValue({ status: "rejected", reason: "unauthorized" });
        closePublisher.mockReset();
        closePublisher.mockResolvedValue({ status: "superseded" });
        sessionFindUnique.mockReset();
        sessionFindUnique.mockResolvedValue(HOSTED_RECIPIENT_PROJECTION);
        sessionUpdate.mockReset();
        emitEphemeral.mockClear();
        emitUpdate.mockClear();
        activityCacheIsSessionValid.mockClear();
        activityCacheMarkSessionInactive.mockClear();
        buildUpdateSessionUpdate.mockClear();
        buildPendingChangedUpdate.mockClear();
        buildPendingResolvedMessageUpdate.mockClear();
        publishSessionTurnMutationUpdate.mockClear();
        markSessionProjectionRecipientsChanged.mockReset();
        markSessionProjectionRecipientsChanged.mockResolvedValue([{ accountId: "user-1", cursor: 101 }]);
        markAccountChanged.mockReset();
        markAccountChanged.mockResolvedValue(101);
        scheduleTrackedSessionBadgeRefresh.mockClear();
        logInfo.mockClear();
        logDebug.mockClear();
        logError.mockClear();
        delete process.env.HAPPIER_SOCKET_MESSAGE_DIAGNOSTIC_LOGS;
        delete process.env.HAPPY_SOCKET_MESSAGE_DIAGNOSTIC_LOGS;
    });

    it("settles provider acceptance only through the exact current machine-bound publisher socket", async () => {
        resolveAcceptedPendingDelivery.mockResolvedValueOnce({
            ok: true,
            didResolve: true,
            pendingCount: 0,
            pendingBlockedCount: 0,
            pendingVersion: 9,
            recipientCursors: [],
            recipientCursorsPending: [],
            recipientCursorsMessage: [],
            badgeAttentionChanged: false,
            message: {
                id: "message-1",
                seq: 43,
                localId: "pending-1",
                messageRole: "user",
                content: { t: "plain", v: { role: "user", content: { type: "text", text: "accepted" } } },
                createdAt: new Date(1_000),
                updatedAt: new Date(1_000),
            },
        });
        const socket = createFakeSocket();
        const authority = {
            accountId: "user-1",
            machineId: "machine-1",
            sessionId: "s-1",
            committedFence: new Date(1_000),
        };
        const runAsCurrentPublisher = vi.fn(async (params: { operation: (value: typeof authority) => Promise<unknown> }) =>
            await params.operation(authority));
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
            {
                presence: {
                    runAsCurrentPublisher,
                    runAsCurrentPublisherInTx: async (params: { operation: (value: typeof authority, tx: unknown) => Promise<unknown> }) =>
                        await params.operation(authority, {}),
                },
                binding: { accountId: "user-1", machineId: "machine-1", sessionId: "s-1" },
            } as any,
        );
        const callback = vi.fn();

        await getSocketHandler(socket, "pending-delivery-accepted-v1")({
            v: 1,
            sessionId: "s-1",
            localId: "pending-1",
        }, callback);

        expect(resolveAcceptedPendingDelivery).toHaveBeenCalledWith({
            actorUserId: "user-1",
            sessionId: "s-1",
            localId: "pending-1",
            publisherAuthority: authority,
            diagnosticCorrelationId: expect.stringMatching(/^accepted-settlement:[A-Za-z0-9_-]+$/u),
        });
        expect(callback).toHaveBeenCalledWith(expect.objectContaining({
            ok: true,
            didResolve: true,
            pendingVersion: 9,
            message: expect.objectContaining({ localId: "pending-1" }),
        }));
    });

    it("waits for credential-qualified accepted-message publication before acknowledging settlement", async () => {
        resolveAcceptedPendingDelivery.mockResolvedValueOnce({
            ok: true,
            didResolve: true,
            didWrite: true,
            pendingCount: 0,
            pendingBlockedCount: 0,
            pendingVersion: 9,
            recipientCursors: [],
            recipientCursorsPending: [],
            recipientCursorsMessage: [{ accountId: "user-2", cursor: 101 }],
            badgeAttentionChanged: false,
            message: {
                id: "message-1",
                seq: 43,
                localId: "pending-1",
                messageRole: "user",
                content: { t: "plain", v: { role: "user", content: { type: "text", text: "accepted" } } },
                createdAt: new Date(1_000),
                updatedAt: new Date(1_000),
            },
        });
        let releasePublication!: () => void;
        const publication = new Promise<void>((resolve) => {
            releasePublication = resolve;
        });
        emitUpdate.mockReturnValueOnce(publication);
        const socket = createFakeSocket();
        const authority = {
            accountId: "user-1",
            machineId: "machine-1",
            sessionId: "s-1",
            committedFence: new Date(1_000),
        };
        const runAsCurrentPublisher = vi.fn(async (params: { operation: (value: typeof authority) => Promise<unknown> }) =>
            await params.operation(authority));
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
            {
                presence: { runAsCurrentPublisher },
                binding: { accountId: "user-1", machineId: "machine-1", sessionId: "s-1" },
            } as any,
        );
        const callback = vi.fn();

        const operation = getSocketHandler(socket, "pending-delivery-accepted-v1")({
            v: 1,
            sessionId: "s-1",
            localId: "pending-1",
        }, callback);
        await vi.waitFor(() => expect(emitUpdate).toHaveBeenCalled());
        expect(callback).not.toHaveBeenCalled();

        releasePublication();
        await operation;
        expect(callback).toHaveBeenCalledWith(expect.objectContaining({ ok: true, didResolve: true }));
    });

    it("settles protected input authority only through the exact current target publisher", async () => {
        settlePendingInputAdmission.mockResolvedValueOnce({
            ok: true,
            result: { status: "accepted", localId: "pending-1" },
            pendingCount: 0,
            pendingBlockedCount: 0,
            pendingVersion: 9,
            recipientCursors: [],
            recipientCursorsPending: [],
            recipientCursorsMessage: [],
            badgeAttentionChanged: false,
            message: {
                id: "message-1",
                seq: 43,
                localId: "pending-1",
                messageRole: "user",
                content: { t: "plain", v: { role: "user", content: { type: "text", text: "accepted" } } },
                createdAt: new Date(1_000),
                updatedAt: new Date(1_000),
            },
        });
        const socket = createFakeSocket();
        const authority = {
            accountId: "user-1",
            machineId: "machine-1",
            sessionId: "s-1",
            committedFence: new Date(1_000),
        };
        const runAsCurrentPublisher = vi.fn(async (params: { operation: (value: typeof authority) => Promise<unknown> }) =>
            await params.operation(authority));
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
            {
                presence: { runAsCurrentPublisher },
                binding: { accountId: "user-1", machineId: "machine-1", sessionId: "s-1" },
            } as any,
        );
        const callback = vi.fn();
        const decision = {
            kind: "admit" as const,
            finalContent: { t: "plain" as const, v: { role: "user", content: { type: "text", text: "accepted" } } },
        };

        await getSocketHandler(socket, "session-pending-admission-settlement-v1")({
            v: 1,
            sessionId: "s-1",
            localId: "pending-1",
            decision,
        }, callback);

        expect(settlePendingInputAdmission).toHaveBeenCalledWith({
            actorUserId: "user-1",
            sessionId: "s-1",
            localId: "pending-1",
            publisherAuthority: authority,
            decision,
        });
        expect(callback).toHaveBeenCalledWith({
            v: 1,
            result: { status: "accepted", localId: "pending-1" },
        });
    });

    it("rejects protected input settlement from a stale target publisher before service disclosure", async () => {
        const socket = createFakeSocket();
        const runAsCurrentPublisher = vi.fn(async () => null);
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
            {
                presence: { runAsCurrentPublisher },
                binding: { accountId: "user-1", machineId: "machine-1", sessionId: "s-1" },
            } as any,
        );
        const callback = vi.fn();

        await getSocketHandler(socket, "session-pending-admission-settlement-v1")({
            v: 1,
            sessionId: "s-1",
            localId: "pending-1",
            decision: { kind: "reject", code: "session_input_permission_ceiling_rejected" },
        }, callback);

        expect(settlePendingInputAdmission).not.toHaveBeenCalled();
        expect(callback).toHaveBeenCalledWith({
            v: 1,
            result: { status: "rejected", code: "session_input_unauthorized" },
        });
    });

    it("checks current publisher authority only from the authenticated bound session socket", async () => {
        const socket = createFakeSocket();
        const readCurrentPublisherPrecondition = vi.fn(async () => null);
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            {
                connectionType: "session-scoped",
                socket: socket as any,
                userId: "user-1",
                sessionId: "s-1",
            } as any,
            {
                presence: {
                    runAsCurrentPublisher: vi.fn(),
                    readCurrentPublisherPrecondition,
                },
                binding: {
                    accountId: "user-1",
                    machineId: "machine-1",
                    sessionId: "s-1",
                },
            } as any,
        );
        const callback = vi.fn();

        await getSocketHandler(
            socket,
            "session-publisher-authority-check",
        )({ sessionId: "s-1" }, callback);

        expect(readCurrentPublisherPrecondition).toHaveBeenCalledWith({
            socket,
        });
        expect(callback).toHaveBeenCalledWith({
            status: "superseded",
            sessionId: "s-1",
        });
    });

    it("forwards only typed transaction-unavailable settlement retry fields", async () => {
        resolveAcceptedPendingDelivery.mockResolvedValueOnce({
            ok: false,
            error: "transaction-unavailable",
            retryAfterMs: 1_000,
            correlationId: "accepted-settlement-1",
        });
        const socket = createFakeSocket();
        const authority = {
            accountId: "user-1",
            machineId: "machine-1",
            sessionId: "s-1",
            committedFence: new Date(1_000),
        };
        const runAsCurrentPublisher = vi.fn(async (params: { operation: (value: typeof authority) => Promise<unknown> }) =>
            await params.operation(authority));
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
            {
                presence: { runAsCurrentPublisher },
                binding: { accountId: "user-1", machineId: "machine-1", sessionId: "s-1" },
            } as any,
        );
        const callback = vi.fn();

        await getSocketHandler(socket, "pending-delivery-accepted-v1")({
            v: 1,
            sessionId: "s-1",
            localId: "pending-1",
        }, callback);

        expect(resolveAcceptedPendingDelivery).toHaveBeenCalledWith(expect.objectContaining({
            diagnosticCorrelationId: expect.stringMatching(/^[A-Za-z0-9_.:-]{1,160}$/u),
        }));
        expect(callback).toHaveBeenCalledWith({
            ok: false,
            error: "transaction-unavailable",
            retryAfterMs: 1_000,
            correlationId: "accepted-settlement-1",
        });
    });

    it("contains unexpected provider acceptance errors with one internal ACK and an observable error log", async () => {
        const unexpectedError = new Error("unexpected settlement failure");
        resolveAcceptedPendingDelivery.mockRejectedValueOnce(unexpectedError);
        const socket = createFakeSocket();
        const authority = {
            accountId: "user-1",
            machineId: "machine-1",
            sessionId: "s-1",
            committedFence: new Date(1_000),
        };
        const runAsCurrentPublisher = vi.fn(async (params: { operation: (value: typeof authority) => Promise<unknown> }) =>
            await params.operation(authority));
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
            {
                presence: { runAsCurrentPublisher },
                binding: { accountId: "user-1", machineId: "machine-1", sessionId: "s-1" },
            } as any,
        );
        const callback = vi.fn();

        await expect(getSocketHandler(socket, "pending-delivery-accepted-v1")({
            v: 1,
            sessionId: "s-1",
            localId: "pending-1",
        }, callback)).resolves.toBeUndefined();

        expect(callback).toHaveBeenCalledTimes(1);
        expect(callback).toHaveBeenCalledWith({ ok: false, error: "internal" });
        expect(logError).toHaveBeenCalledWith(
            {
                module: "websocket",
                event: "pending-delivery-accepted-v1",
                err: unexpectedError,
            },
            "Error settling accepted pending delivery",
        );
    });

    it("rejects provider acceptance from a stale or replaced publisher socket", async () => {
        const socket = createFakeSocket();
        const runAsCurrentPublisher = vi.fn(async () => null);
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
            {
                presence: { runAsCurrentPublisher },
                binding: { accountId: "user-1", machineId: "machine-1", sessionId: "s-1" },
            } as any,
        );
        const callback = vi.fn();

        await getSocketHandler(socket, "pending-delivery-accepted-v1")({
            v: 1,
            sessionId: "s-1",
            localId: "pending-1",
        }, callback);

        expect(callback).toHaveBeenCalledWith({ ok: false, error: "forbidden" });
        expect(resolveAcceptedPendingDelivery).not.toHaveBeenCalled();
    });

    it("keeps the legacy metadata socket layout-zero-only and never delegates a tuple mutation", async () => {
        const socket = createFakeSocket();
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            {
                connectionType: "session-scoped",
                socket: socket as any,
                userId: "user-1",
                sessionId: "s-1",
            } as any,
        );
        const callback = vi.fn();

        await getSocketHandler(socket, "update-metadata")(
            {
                sid: "s-1",
                mode: "owner",
                metadataLayoutVersion: 1,
                sharedMetadata: {
                    ciphertext: "shared",
                    expectedVersion: 1,
                },
                ownerMetadata: {
                    ciphertext:
                        "oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==",
                },
                agentState: {
                    ciphertext: "private-state",
                    expectedVersion: 2,
                },
            },
            callback,
        );

        expect(callback).toHaveBeenCalledWith({
            result: "metadata_privacy_upgrade_required",
        });
        expect(updateSessionMetadataEnvelopeTuple).not.toHaveBeenCalled();
        expect(updateSessionMetadata).not.toHaveBeenCalled();
        expect(emitUpdate).not.toHaveBeenCalled();
    });

    it.each([
        {
            event: "update-metadata",
            payload: {
                sid: "s-1",
                metadata: "legacy-shared-editor-metadata",
                expectedVersion: 5,
            },
            write: updateSessionMetadata,
            writeResult: {
                ok: false,
                error: "metadata_privacy_upgrade_required",
            },
        },
        {
            event: "update-state",
            payload: {
                sid: "s-1",
                agentState: "legacy-shared-editor-state",
                expectedVersion: 8,
            },
            write: updateSessionAgentState,
            writeResult: {
                ok: false,
                error: "metadata_privacy_upgrade_required",
            },
        },
    ])("fails legacy $event writes before participant publication", async ({
        event,
        payload,
        write,
        writeResult,
    }) => {
        write.mockResolvedValueOnce(writeResult);
        const socket = createAuthenticatedSessionScopedSocket();
        registerSessionUpdateHandler(
            "editor",
            socket as any,
            {
                connectionType: "session-scoped",
                socket: socket as any,
                userId: "editor",
                sessionId: "s-1",
            } as any,
        );
        const callback = vi.fn();

        await getSocketHandler(socket, event)(payload, callback);

        expect(write).toHaveBeenCalledWith(expect.objectContaining({
            actorUserId: "editor",
            sessionId: "s-1",
            expectedVersion: payload.expectedVersion,
        }));
        expect(buildUpdateSessionUpdate).not.toHaveBeenCalled();
        expect(emitUpdate).not.toHaveBeenCalled();
        expect(callback).toHaveBeenCalledWith({
            result: "metadata_privacy_upgrade_required",
        });
    });

    it("publishes a successful released layout-zero metadata update only to its owner", async () => {
        updateSessionMetadata.mockResolvedValueOnce({
            ok: true,
            version: 6,
            metadata: "legacy-whole-bag",
            recipientCursors: [
                { accountId: "owner", cursor: 10 },
                { accountId: "shared-recipient", cursor: 11 },
            ],
            badgeAttentionChanged: false,
        });
        const socket = createAuthenticatedSessionScopedSocket();
        registerSessionUpdateHandler(
            "owner",
            socket as any,
            {
                connectionType: "session-scoped",
                socket: socket as any,
                userId: "owner",
                sessionId: "s-1",
            } as any,
        );
        const callback = vi.fn();

        await getSocketHandler(socket, "update-metadata")({
            sid: "s-1",
            metadata: "legacy-whole-bag",
            expectedVersion: 5,
        }, callback);

        expect(buildUpdateSessionUpdate).toHaveBeenCalledTimes(1);
        expect(buildUpdateSessionUpdate.mock.calls[0]?.[1]).toBe(10);
        expect(emitUpdate).toHaveBeenCalledTimes(1);
        expect(emitUpdate).toHaveBeenCalledWith(
            expect.objectContaining({ userId: "owner" }),
        );
        expect(callback).toHaveBeenCalledWith({
            result: "success",
            version: 6,
            metadata: "legacy-whole-bag",
        });
    });

    it("rejects session-scoped payloads whose target session does not match the socket binding", async () => {
        const socket = createFakeSocket({
            data: {
                clientType: "session-scoped",
                sessionScopedBinding: {
                    sessionId: "s-expected",
                    machineId: null,
                    proof: "owner-session",
                },
            },
        });

        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-expected" } as any,
        );

        const metadataCallback = vi.fn();
        await getSocketHandler(socket, "update-metadata")(
            { sid: "s-other", metadata: "encrypted-metadata", expectedVersion: 1 },
            metadataCallback,
        );

        const stateCallback = vi.fn();
        await getSocketHandler(socket, "update-state")(
            { sid: "s-other", agentState: "encrypted-state", expectedVersion: 1 },
            stateCallback,
        );

        const messageCallback = vi.fn();
        await getSocketHandler(socket, "message")(
            {
                sid: "s-other",
                message: "encrypted-message",
                localId: "local-1",
                sentFrom: "web",
                permissionMode: "default",
            },
            messageCallback,
        );

        await getSocketHandler(socket, "session-alive")({ sid: "s-other", time: Date.now() });

        expect(metadataCallback).toHaveBeenCalledWith({ result: "forbidden" });
        expect(stateCallback).toHaveBeenCalledWith({ result: "forbidden" });
        expect(messageCallback).toHaveBeenCalledWith({ ok: false, error: "forbidden" });
        expect(updateSessionMetadata).not.toHaveBeenCalled();
        expect(updateSessionAgentState).not.toHaveBeenCalled();
        expect(createSessionMessage).not.toHaveBeenCalled();
        expect(activityCacheIsSessionValid).not.toHaveBeenCalled();
    });


    it("accepts the next session-alive heartbeat after a touch failure", async () => {
        const observedAt = Date.now();
        const socket = createFakeSocket();
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
            trustedPublisher,
        );
        const alive = getSocketHandler(socket, "session-alive");
        let rejectFirstTouch!: (error: Error) => void;
        const firstTouch = new Promise<never>((_resolve, reject) => {
            rejectFirstTouch = reject;
        });
        touchPublisher
            .mockReturnValueOnce(firstTouch)
            .mockResolvedValue({ status: "rejected", reason: "unauthorized" });
        const payload = { sid: "s-1", time: observedAt, thinking: true };

        const firstAttempt = alive(payload);
        await Promise.resolve();
        await Promise.resolve();
        const overlap = alive({ ...payload, time: observedAt + 1 });
        const touchCallsDuringFailure = touchPublisher.mock.calls.length;
        rejectFirstTouch(new Error("touch failed"));
        await Promise.all([firstAttempt, overlap]);

        await alive({ ...payload, time: observedAt + 2 });
        expect(touchCallsDuringFailure).toBe(1);
        expect(touchPublisher).toHaveBeenCalledTimes(2);
    });

    it("backs off repeated session-alive persistence failures instead of retrying every heartbeat", async () => {
        const observedAt = Date.parse("2026-07-22T09:00:00.000Z");
        const now = vi.spyOn(Date, "now").mockReturnValue(observedAt);
        const socket = createFakeSocket();
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
            trustedPublisher,
        );
        touchPublisher.mockResolvedValue({ status: "rejected", reason: "unauthorized" });
        const alive = getSocketHandler(socket, "session-alive");

        try {
            await alive({ sid: "s-1", time: observedAt, thinking: true });
            expect(touchPublisher).toHaveBeenCalledTimes(1);

            // First failure must still retry on the very next heartbeat.
            now.mockReturnValue(observedAt + 2_000);
            await alive({ sid: "s-1", time: observedAt + 2_000, thinking: true });
            expect(touchPublisher).toHaveBeenCalledTimes(2);

            // The second consecutive failure arms a backoff, so the next heartbeat is not an attempt.
            now.mockReturnValue(observedAt + 3_000);
            await alive({ sid: "s-1", time: observedAt + 3_000, thinking: true });
            expect(touchPublisher).toHaveBeenCalledTimes(2);

            now.mockReturnValue(observedAt + 4_001);
            await alive({ sid: "s-1", time: observedAt + 4_001, thinking: true });
            expect(touchPublisher).toHaveBeenCalledTimes(3);
        } finally {
            now.mockRestore();
        }
    });

    it("returns to the ordinary persistence interval once a session-alive attempt succeeds", async () => {
        const observedAt = Date.parse("2026-07-22T10:00:00.000Z");
        const now = vi.spyOn(Date, "now").mockReturnValue(observedAt);
        const socket = createFakeSocket();
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
            trustedPublisher,
        );
        touchPublisher.mockResolvedValue({ status: "rejected", reason: "unauthorized" });
        const alive = getSocketHandler(socket, "session-alive");

        try {
            await alive({ sid: "s-1", time: observedAt, thinking: true });
            now.mockReturnValue(observedAt + 2_000);
            await alive({ sid: "s-1", time: observedAt + 2_000, thinking: true });
            expect(touchPublisher).toHaveBeenCalledTimes(2);

            touchPublisher.mockResolvedValue({
                status: "touched",
                committedFence: new Date(observedAt + 4_001),
                activeAt: new Date(observedAt + 4_001),
                recipientCursors: [],
                badgeAttentionChanged: false,
            });
            now.mockReturnValue(observedAt + 4_001);
            await alive({ sid: "s-1", time: observedAt + 4_001, thinking: true });
            expect(touchPublisher).toHaveBeenCalledTimes(3);

            // A success re-arms the full persistence interval, not the failure backoff.
            now.mockReturnValue(observedAt + 20_000);
            await alive({ sid: "s-1", time: observedAt + 20_000, thinking: true });
            expect(touchPublisher).toHaveBeenCalledTimes(3);

            now.mockReturnValue(observedAt + 64_002);
            await alive({ sid: "s-1", time: observedAt + 64_002, thinking: true });
            expect(touchPublisher).toHaveBeenCalledTimes(4);
        } finally {
            now.mockRestore();
        }
    });

    it("coalesces successful heartbeats while the committed presence fence is fresh", async () => {
        const observedAt = Date.parse("2026-07-22T08:00:00.000Z");
        const now = vi.spyOn(Date, "now").mockReturnValue(observedAt);
        const socket = createFakeSocket();
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
            trustedPublisher,
        );
        touchPublisher.mockResolvedValue({
            status: "touched",
            committedFence: new Date(observedAt),
            activeAt: new Date(observedAt),
            recipientCursors: [],
            badgeAttentionChanged: false,
        });
        const alive = getSocketHandler(socket, "session-alive");

        try {
            await alive({
                sid: "s-1",
                time: observedAt,
                latestTurnStatus: "completed",
                latestTurnStatusObservedAt: observedAt,
            });
            now.mockReturnValue(observedAt + 1_000);
            await alive({
                sid: "s-1",
                time: observedAt + 1_000,
                latestTurnStatus: "completed",
                latestTurnStatusObservedAt: observedAt,
            });

            expect(touchPublisher).toHaveBeenCalledTimes(1);

            now.mockReturnValue(observedAt + 60_000);
            await alive({
                sid: "s-1",
                time: observedAt + 60_000,
                latestTurnStatus: "completed",
                latestTurnStatusObservedAt: observedAt,
            });
            expect(touchPublisher).toHaveBeenCalledTimes(2);
        } finally {
            now.mockRestore();
        }
    });

    it("refreshes participant badges once after a registration changes reachability contribution", async () => {
        const observedAt = Date.now();
        const socket = createFakeSocket();
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
            trustedPublisher,
        );
        touchPublisher.mockResolvedValueOnce({ status: "unregistered" });
        registerPublisher.mockResolvedValueOnce({
            status: "registered",
            committedFence: new Date(observedAt),
            activeAt: new Date(observedAt),
            activity: { status: "unchanged", projection: {} },
            recipientCursors: [
                { accountId: "user-1", cursor: 101 },
                { accountId: "user-2", cursor: 102 },
            ],
            badgeAttentionChanged: true,
        });

        await getSocketHandler(socket, "session-alive")({ sid: "s-1", time: observedAt });

        expect(scheduleTrackedSessionBadgeRefresh).toHaveBeenCalledTimes(1);
        expect(scheduleTrackedSessionBadgeRefresh).toHaveBeenCalledWith({
            badgeAttentionChanged: true,
            sessionId: "s-1",
        });
    });

    it("does not register system-record writes as a session socket mutation", () => {
        const socket = createFakeSocket();
        const connection = { connectionType: "session-scoped", socket, userId: "user-1", sessionId: "s-1" } as any;

        registerSessionUpdateHandler("user-1", socket as any, connection);

        expect(socket.handlers.has("upsert-system-record")).toBe(false);
    });

    it.each([
        ["user-scoped", { connectionType: "user-scoped", userId: "user-1" }],
        ["machine-scoped", { connectionType: "machine-scoped", userId: "user-1", machineId: "machine-1" }],
        ["owner-session without a machine binding", { connectionType: "session-scoped", userId: "user-1", sessionId: "s-1" }],
    ])("requires the Session transport and a publisher binding for Activity and alive from %s sockets", async (_label, connectionShape) => {
        const socket = createFakeSocket();
        registerSessionUpdateHandler("user-1", socket as any, { ...connectionShape, socket } as any);

        if (connectionShape.connectionType !== "session-scoped") {
            expect(socket.handlers.has("session-runtime-activity-snapshot")).toBe(false);
            expect(socket.handlers.has("session-alive")).toBe(false);
            return;
        }
        const callback = vi.fn();
        await getSocketHandler(socket, "session-runtime-activity-snapshot")({
            sessionId: "s-1",
            mutationId: "runtime-activity-snapshot:s-1",
            snapshot: { state: "active", activeCount: 1 },
        }, callback);
        await getSocketHandler(socket, "session-alive")({ sid: "s-1", time: Date.now(), thinking: true });

        expect(callback).toHaveBeenCalledWith({
            status: "rejected",
            reason: "invalid_request",
        });
        expect(publishSnapshot).not.toHaveBeenCalled();
        expect(touchPublisher).not.toHaveBeenCalled();
    });

    it("writes runtime activity projection through a dedicated socket mutation without forwarding diagnostics", async () => {
        publishSnapshot.mockResolvedValue({
            status: "applied",
            projection: {
                runtimeActivityState: "active",
                runtimeActivityActiveCount: 1,
                runtimeActivityObservedAt: 1_000,
                runtimeActivityRevision: 2,
            },
            recipientCursors: [
                { accountId: "user-1", cursor: 10 },
                { accountId: "user-2", cursor: 11 },
            ],
        });
        const socket = createFakeSocket();
        const connection = { connectionType: "session-scoped", socket, userId: "user-1", sessionId: "s-1" } as any;

        registerSessionUpdateHandler("user-1", socket as any, connection, trustedPublisher);

        const callback = vi.fn();
        await getSocketHandler(socket, "session-runtime-activity-snapshot")({
            sessionId: "s-1",
            mutationId: "runtime-activity-snapshot:s-1",
            snapshot: { state: "active", activeCount: 1 },
        }, callback);

        expect(publishSnapshot).toHaveBeenCalledWith({
            socket,
            binding: trustedPublisher.binding,
            completeSnapshot: {
                state: "active",
                activeCount: 1,
            },
        });
        expect(buildUpdateSessionUpdate).toHaveBeenNthCalledWith(1, "s-1", 10, expect.any(String), undefined, undefined, {
            runtimeActivityState: "active",
            runtimeActivityActiveCount: 1,
            runtimeActivityObservedAt: 1_000,
            runtimeActivityRevision: 2,
        });
        expect(buildUpdateSessionUpdate).toHaveBeenNthCalledWith(2, "s-1", 11, expect.any(String), undefined, undefined, {
            runtimeActivityState: "active",
            runtimeActivityActiveCount: 1,
            runtimeActivityObservedAt: 1_000,
            runtimeActivityRevision: 2,
        });
        expect(callback).toHaveBeenCalledWith({
            status: "applied",
            sessionId: "s-1",
            mutationId: "runtime-activity-snapshot:s-1",
            projection: {
                state: "active",
                activeCount: 1,
                observedAt: 1_000,
                revision: 2,
            },
        });
        expect(updateSessionMetadata).not.toHaveBeenCalled();
        expect(updateSessionAgentState).not.toHaveBeenCalled();
        expect(buildPendingChangedUpdate).not.toHaveBeenCalled();
    });

    it("publishes one existing Pending reconcile wake after an active-or-unknown to idle commit", async () => {
        publishSnapshot.mockResolvedValueOnce({
            status: "applied",
            becameIdle: true,
            projection: {
                runtimeActivityState: "idle",
                runtimeActivityActiveCount: 0,
                runtimeActivityObservedAt: 2_000,
                runtimeActivityRevision: 3,
            },
            recipientCursors: [{ accountId: "user-1", cursor: 12 }],
        });
        readSessionPendingState.mockResolvedValueOnce({
            ok: true,
            pendingCount: 2,
            pendingBlockedCount: 0,
            pendingVersion: 8,
        });
        const socket = createAuthenticatedSessionScopedSocket("s-idle");
        const connection = { connectionType: "session-scoped", socket, userId: "user-1", sessionId: "s-idle" } as any;
        registerSessionUpdateHandler("user-1", socket as any, connection, {
            ...trustedPublisher,
            binding: { ...trustedPublisher.binding, sessionId: "s-idle" },
        });

        const callback = vi.fn();
        await getSocketHandler(socket, "session-runtime-activity-snapshot")({
            sessionId: "s-idle",
            mutationId: "runtime-activity-snapshot:s-idle",
            snapshot: { state: "idle", activeCount: 0 },
        }, callback);

        expect(publishSnapshot).toHaveBeenCalledTimes(1);
        expect(callback).toHaveBeenCalledWith(expect.objectContaining({
            status: "applied",
            sessionId: "s-idle",
            mutationId: "runtime-activity-snapshot:s-idle",
        }));
        expect(readSessionPendingState).toHaveBeenCalledWith(expect.objectContaining({
            actorUserId: "user-1",
            sessionId: "s-idle",
        }));
        expect(buildPendingChangedUpdate).toHaveBeenCalledWith({
            sessionId: "s-idle",
            pendingCount: 2,
            pendingBlockedCount: 0,
            pendingVersion: 8,
            changedByAccountId: "user-1",
            pendingActivationAuthorization: null,
            pendingActivationFailureDetails: null,
            pendingFromOthersCount: 0,
        }, 12, expect.any(String));
        expect(emitUpdate).toHaveBeenCalledTimes(2);
    });

    it("rejects runtime activity updates from mismatched session-scoped sockets", async () => {
        const socket = createAuthenticatedSessionScopedSocket();
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-expected" } as any,
        );

        const callback = vi.fn();
        await getSocketHandler(socket, "session-runtime-activity-snapshot")({
            sessionId: "s-other",
            mutationId: "runtime-activity-snapshot:s-other",
            snapshot: { state: "active", activeCount: 1 },
        }, callback);

        expect(callback).toHaveBeenCalledWith({
            status: "rejected",
            reason: "invalid_request",
        });
        expect(updateSessionRuntimeActivityProjection).not.toHaveBeenCalled();
    });

    it("acks invalid runtime activity payloads without touching session state", async () => {
        const socket = createAuthenticatedSessionScopedSocket();
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
            trustedPublisher,
        );
        const callback = vi.fn();
        await getSocketHandler(socket, "session-runtime-activity-snapshot")({
            mutationId: "runtime-activity-snapshot:s-1",
            snapshot: { state: "active", activeCount: 1 },
        }, callback);

        expect(callback).toHaveBeenCalledWith({
            status: "rejected",
            reason: "invalid_request",
        });
        expect(updateSessionRuntimeActivityProjection).not.toHaveBeenCalled();
    });

    it.each([undefined, "rich_sender"] as const)(
      "publishes a successful released layout-zero Agent-state update with sender availability %s only to its owner",
      async (ownerActivityDelivery) => {
        updateSessionAgentState.mockResolvedValueOnce({
            ok: true,
            version: 2,
            agentState: "encrypted-state",
            recipientCursors: [
                { accountId: "user-1", cursor: 10 },
                { accountId: "shared-recipient", cursor: 11 },
            ],
            badgeAttentionChanged: false,
        });
        const socket = createAuthenticatedSessionScopedSocket();

        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
            trustedPublisher,
        );
        const handler = getSocketHandler(socket, "update-state");
        const callback = vi.fn();
        await handler({
            sid: "s-1",
            agentState: "encrypted-state",
            expectedVersion: 1,
            activitySummaryV1: {
                ...(ownerActivityDelivery ? { ownerActivityDelivery } : {}),
                pendingPermissionRequestCount: 1,
                pendingUserActionRequestCount: 1,
                pendingRequestNewestCreatedAt: 123,
                newUserActionRequiredOccurrences: [{
                    requestId: "request-1",
                    sourceTurnId: "turn-1",
                    requestKind: "user_action",
                    occurredAt: 123,
                }],
            },
            runtimeIssueSummaryV1: {
                latestTurnStatus: "failed",
                lastRuntimeIssue: {
                    v: 1,
                    scope: "primary_session",
                    status: "failed",
                    code: "agent_status_error",
                    source: "agent_status_error",
                    occurredAt: 200,
                    provider: "acp",
                    sanitizedPreview: "Provider reported an error",
                },
            },
        }, callback);

        expect(updateSessionAgentState).toHaveBeenCalledWith(expect.objectContaining({
            actorUserId: "user-1",
            sessionId: "s-1",
            expectedVersion: 1,
            agentStateCiphertext: "encrypted-state",
            pendingPermissionRequestCount: 1,
            pendingUserActionRequestCount: 1,
            pendingRequestNewestCreatedAt: 123,
            userActionRequiredOccurrences: [{
                requestId: "request-1",
                sourceTurnId: "turn-1",
                requestKind: "user_action",
                occurredAt: 123,
            }],
            ...(ownerActivityDelivery ? { runtimeComposition: {
                publisherAuthority,
                ownerActivityDelivery,
                ownerActivityDeliveryWasReported: true,
            } } : {}),
        }));
        expect(buildUpdateSessionUpdate).toHaveBeenCalledTimes(1);
        expect(buildUpdateSessionUpdate.mock.calls[0]?.[1]).toBe(10);
        expect(emitUpdate).toHaveBeenCalledTimes(1);
        expect(emitUpdate).toHaveBeenCalledWith(
            expect.objectContaining({ userId: "user-1" }),
        );
        expect(callback).toHaveBeenCalledWith({
            result: "success",
            version: 2,
            agentState: "encrypted-state",
        });
      },
    );

    it("does not crash on invalid message payloads and acks with invalid-params when callback is provided", async () => {
        const socket = createAuthenticatedSessionScopedSocket();

        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            // minimal connection object for logging
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
        );

        const handler = getSocketHandler(socket, "message");

        const callback = vi.fn();
        await handler({ sid: "s-1" }, callback); // missing message

        expect(callback).toHaveBeenCalledWith(
            expect.objectContaining({
                ok: false,
                error: "invalid-params",
            }),
        );
    });

    it("does not crash on invalid message payloads when callback is missing (old clients)", async () => {
        const socket = createAuthenticatedSessionScopedSocket();

        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
        );

        const handler = getSocketHandler(socket, "message");

        await expect(handler({ sid: "s-1" })).resolves.toBeUndefined();
    });

    it("rejects legacy transcript messages from a superseded machine-bound publisher", async () => {
        const socket = createAuthenticatedSessionScopedSocket();
        const runAsCurrentPublisher = vi.fn(async () => null);
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
            {
                presence: { runAsCurrentPublisher },
                binding: { accountId: "user-1", machineId: "machine-1", sessionId: "s-1" },
            } as any,
        );

        const callback = vi.fn();
        await getSocketHandler(socket, "message")({
            sid: "s-1",
            message: { t: "plain", v: { type: "agent", text: "stale" } },
        }, callback);

        expect(callback).toHaveBeenCalledWith({ ok: false, error: "forbidden" });
        expect(createSessionMessage).not.toHaveBeenCalled();
    });

    it("rejects a reserved Agent-transition divider localId on the generic socket ingress", async () => {
        const socket = createFakeSocket();
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
        );

        const handler = getSocketHandler(socket, "message");
        const callback = vi.fn();
        await handler({
            sid: "s-1",
            message: { t: "plain", v: { type: "user", text: "hi" } },
            localId: "agent-transition:submitted-1",
        }, callback);

        expect(callback).toHaveBeenCalledWith(
            expect.objectContaining({ ok: false, error: "invalid-params" }),
        );
        // Only the owner-only transition service may reach the message owner with
        // a reserved divider localId.
        expect(createSessionMessage).not.toHaveBeenCalled();
    });

    it("keeps role-less predecessor socket payloads on the transcript mutation path", async () => {
        const socket = createFakeSocket();
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
        );

        const handler = getSocketHandler(socket, "message");
        await handler({
            sid: "s-1",
            message: { t: "plain", v: { type: "user", text: "hi" } },
            localId: "socket-user-1",
        }, vi.fn());

        expect(createSessionMessage).toHaveBeenCalledWith(expect.objectContaining({
            actorUserId: "user-1",
            sessionId: "s-1",
            content: { t: "plain", v: { type: "user", text: "hi" } },
            localId: "socket-user-1",
            messageRole: undefined,
            sidechainId: null,
        }));
        expect(enqueuePendingMessage).not.toHaveBeenCalled();
    });

    it("does not emit per-message socket diagnostics by default", async () => {
        const socket = createFakeSocket();

        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
        );

        const handler = getSocketHandler(socket, "message");
        await handler({ sid: "s-1", message: { t: "plain", v: { type: "user", text: "hi" } } }, vi.fn());

        expect(logDebug).not.toHaveBeenCalledWith(
            expect.objectContaining({ module: "websocket" }),
            expect.stringContaining("Received message from socket"),
        );
    });

    it("rejects the exact released UI v0.2.0 direct-user vector with the bare upgrade acknowledgement", async () => {
        const socket = createFakeSocket();

        registerSessionUpdateHandler(
            "user-1",
            socket,
            { connectionType: "session-scoped", socket, userId: "user-1", sessionId: "s-1" },
        );

        const handler = getSocketHandler(socket, "message");
        const callback = vi.fn();
        await handler({
            sid: "s-1",
            message: "encrypted-payload",
            localId: "local-user-1",
            sentFrom: "web",
            permissionMode: "default",
        }, callback);

        expect(createSessionMessage).not.toHaveBeenCalled();
        expect(callback).toHaveBeenCalledWith({
            ok: false,
            error: "client-upgrade-required",
        });
    });

    it("keeps a padded sentFrom value on the ordinary transcript mutation path", async () => {
        const socket = createFakeSocket();

        registerSessionUpdateHandler(
            "user-1",
            socket,
            { connectionType: "session-scoped", socket, userId: "user-1", sessionId: "s-1" },
        );

        const callback = vi.fn();
        await getSocketHandler(socket, "message")({
            sid: "s-1",
            message: "encrypted-payload",
            localId: "local-user-1",
            sentFrom: " web ",
            permissionMode: "default",
        }, callback);

        expect(createSessionMessage).toHaveBeenCalledOnce();
        expect(callback).toHaveBeenCalledWith({ ok: false, error: "invalid-params" });
    });

    it("rejects a whitespace-only sid as invalid params rather than as the released UI vector", async () => {
        const socket = createFakeSocket();

        registerSessionUpdateHandler(
            "user-1",
            socket,
            { connectionType: "user-scoped", socket, userId: "user-1" } as any,
        );

        const callback = vi.fn();
        await getSocketHandler(socket, "message")({
            sid: "   ",
            message: "encrypted-payload",
            localId: "local-user-1",
            sentFrom: "web",
            permissionMode: "default",
        }, callback);

        expect(createSessionMessage).not.toHaveBeenCalled();
        expect(callback).toHaveBeenCalledWith({ ok: false, error: "invalid-params" });
    });

    it.each([
        ["an explicit user role", "user"],
        ["an explicitly undefined role", undefined],
    ])("keeps released-looking payloads with %s on the normal transcript path", async (_label, messageRole) => {
        const socket = createFakeSocket();

        registerSessionUpdateHandler(
            "user-1",
            socket,
            { connectionType: "session-scoped", socket, userId: "user-1", sessionId: "s-1" },
        );

        const handler = getSocketHandler(socket, "message");
        const callback = vi.fn();
        await handler({
            sid: "s-1",
            message: "encrypted-payload",
            localId: "local-user-1",
            sentFrom: "web",
            permissionMode: "default",
            messageRole,
        }, callback);

        expect(createSessionMessage).toHaveBeenCalledOnce();
        expect(callback).toHaveBeenCalledWith({ ok: false, error: "invalid-params" });
    });

    it.each(["", "   "])("keeps released-looking payloads with blank localId %j on the normal transcript path", async (localId) => {
        const socket = createFakeSocket();

        registerSessionUpdateHandler(
            "user-1",
            socket,
            { connectionType: "session-scoped", socket, userId: "user-1", sessionId: "s-1" },
        );

        const handler = getSocketHandler(socket, "message");
        const callback = vi.fn();
        await handler({
            sid: "s-1",
            message: "encrypted-payload",
            localId,
            sentFrom: "web",
            permissionMode: "default",
        }, callback);

        expect(createSessionMessage).toHaveBeenCalledWith(expect.objectContaining({ localId }));
        expect(callback).toHaveBeenCalledWith({ ok: false, error: "invalid-params" });
    });

    it("does not crash when plain message envelopes contain unserializable payloads", async () => {
        const socket = createAuthenticatedSessionScopedSocket();

        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
        );

        const circular: any = { kind: "circular" };
        circular.self = circular;

        const handler = getSocketHandler(socket, "message");
        const callback = vi.fn();
        await handler({ sid: "s-1", message: { t: "plain", v: circular } }, callback);

        expect(createSessionMessage).toHaveBeenCalledWith(expect.objectContaining({
            actorUserId: "user-1",
            sessionId: "s-1",
            content: { t: "plain", v: circular },
            localId: null,
            inputAdmission: "transcriptOnly",
            messageRole: undefined,
            sidechainId: null,
        }));
        expect(callback).toHaveBeenCalledWith(expect.objectContaining({ ok: false, error: "invalid-params" }));
    });

    it("writes the inbound message trace through debug logging instead of info logging when diagnostics are enabled", async () => {
        process.env.HAPPIER_SOCKET_MESSAGE_DIAGNOSTIC_LOGS = "1";
        const socket = createAuthenticatedSessionScopedSocket();

        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
        );

        const handler = getSocketHandler(socket, "message");
        const callback = vi.fn();
        await handler({ sid: "s-1", message: "enc", localId: "l-1" }, callback);

        expect(logDebug).toHaveBeenCalledWith(
            { module: "websocket" },
            expect.stringContaining("Received message from socket"),
        );
        expect(logInfo).not.toHaveBeenCalledWith(
            { module: "websocket" },
            expect.stringContaining("Received message from socket"),
        );
    });

    it("retains the transaction class when Follow observation exhausts its request deadline", async () => {
        const { TransactionDeadlineExceededError } = await import('@/storage/inTx');
        const socket = createAuthenticatedSessionScopedSocket();
        const transactionClass = "session-follow-observe-pending";
        const runAsCurrentPublisherInTx = vi.fn(async () => {
            throw new TransactionDeadlineExceededError(null, transactionClass);
        });

        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
            {
                presence: { runAsCurrentPublisherInTx },
                binding: { accountId: "user-1", machineId: "machine-1", sessionId: "s-1" },
            } as any,
        );
        const callback = vi.fn();

        await getSocketHandler(socket, "session-follow-observe-pending-v1")({
            v: 1,
            sessionId: "s-1",
        }, callback);

        expect(logInfo).toHaveBeenCalledWith(
            expect.objectContaining({
                module: "websocket",
                level: "warn",
                transactionClass,
            }),
            expect.stringContaining("Session Follow observation failed"),
        );
        expect(callback).toHaveBeenCalledWith({ ok: false, v: 1, error: "internal" });
    });

    it("does not hold the per-socket message lock on slow badge refresh work", async () => {
        let resolveFirstRefresh: (() => void) | undefined;
        const firstRefresh = new Promise<void>((resolve) => {
            resolveFirstRefresh = () => resolve();
        });
        scheduleTrackedSessionBadgeRefresh
            .mockImplementationOnce(() => firstRefresh)
            .mockResolvedValueOnce(undefined);
        createSessionMessage
            .mockResolvedValueOnce({
                ok: true,
                didWrite: true,
                didUpdate: false,
                badgeAttentionChanged: true,
                message: {
                    id: "m-1",
                    seq: 1,
                    localId: "l-1",
                    sidechainId: null,
                    content: { t: "encrypted", c: "enc-1" },
                    createdAt: new Date(1),
                    updatedAt: new Date(1),
                },
                recipientCursors: [{ accountId: "user-1", cursor: 1 }],
            })
            .mockResolvedValueOnce({
                ok: true,
                didWrite: true,
                didUpdate: false,
                badgeAttentionChanged: true,
                message: {
                    id: "m-2",
                    seq: 2,
                    localId: "l-2",
                    sidechainId: null,
                    content: { t: "encrypted", c: "enc-2" },
                    createdAt: new Date(2),
                    updatedAt: new Date(2),
                },
                recipientCursors: [{ accountId: "user-1", cursor: 2 }],
            });

        const socket = createFakeSocket();

        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
        );

        const handler = getSocketHandler(socket, "message");

        const firstCallback = vi.fn();
        const secondCallback = vi.fn();
        const firstPromise = Promise.resolve(handler({ sid: "s-1", message: "enc-1", localId: "l-1" }, firstCallback));
        await Promise.resolve();
        const secondPromise = Promise.resolve(handler({ sid: "s-1", message: "enc-2", localId: "l-2" }, secondCallback));
        await new Promise((resolve) => setTimeout(resolve, 0));
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(createSessionMessage).toHaveBeenCalledTimes(2);
        expect(firstCallback).toHaveBeenCalledWith(expect.objectContaining({ ok: true, id: "m-1", seq: 1, localId: "l-1" }));
        expect(secondCallback).toHaveBeenCalledWith(expect.objectContaining({ ok: true, id: "m-2", seq: 2, localId: "l-2" }));

        if (!resolveFirstRefresh) {
            throw new Error("expected first refresh resolver");
        }
        resolveFirstRefresh();
        await Promise.all([firstPromise, secondPromise]);
    });

    it("ignores public ready hints after creating a message from a socket", async () => {
        const createdAt = new Date(1_000);
        createSessionMessage.mockResolvedValueOnce({
            ok: true,
            didWrite: true,
            didUpdate: false,
            badgeAttentionChanged: true,
            message: {
                id: "m-ready",
                seq: 7,
                localId: "ready-local",
                sidechainId: null,
                content: { t: "encrypted", c: "enc" },
                createdAt,
                updatedAt: createdAt,
            },
            recipientCursors: [{ accountId: "user-1", cursor: 10 }],
        });
        const socket = createFakeSocket();

        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
        );

        const handler = getSocketHandler(socket, "message");
        await handler({
            sid: "s-1",
            message: "enc",
            localId: "ready-local",
            messageRole: "event",
            sessionEventType: "ready",
            echoToSender: false,
        }, vi.fn());

        expect(createSessionMessage).toHaveBeenCalledWith(expect.objectContaining({
            actorUserId: "user-1",
            sessionId: "s-1",
            content: { t: "encrypted", c: "enc" },
            localId: "ready-local",
            messageRole: "event",
            trustedSessionEventType: "ready",
        }));
        expect(buildUpdateSessionUpdate).not.toHaveBeenCalled();
        expect(emitUpdate).toHaveBeenCalledWith(expect.objectContaining({
            userId: "user-1",
            skipSenderConnection: expect.anything(),
        }));
    });

    it("does not forward public unread suppression hints from socket message writes", async () => {
        createSessionMessage.mockResolvedValueOnce({
            ok: true,
            didWrite: false,
            didUpdate: false,
            badgeAttentionChanged: false,
            message: {
                id: "m-1",
                seq: 1,
                localId: "local-user-1",
                sidechainId: null,
                content: { t: "encrypted", c: "enc" },
                createdAt: new Date(1),
                updatedAt: new Date(1),
            },
            recipientCursors: [],
        });
        const socket = createAuthenticatedSessionScopedSocket();

        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
        );

        const handler = getSocketHandler(socket, "message");
        await handler({
            sid: "s-1",
            message: "enc",
            localId: "local-user-1",
            attentionImpact: {
                affectsUnread: false,
                affectsMeaningfulActivity: false,
            },
            affectsUnread: false,
        }, vi.fn());

        expect(createSessionMessage).toHaveBeenCalledWith(expect.objectContaining({
            actorUserId: "user-1",
            sessionId: "s-1",
            content: { t: "encrypted", c: "enc" },
            localId: "local-user-1",
            inputAdmission: "transcriptOnly",
            messageRole: undefined,
            sidechainId: null,
        }));
    });

    it("applies session turn socket mutations and fans out updates", async () => {
        applySessionTurnMutation.mockResolvedValueOnce({
            ok: true,
            didApply: true,
            receipt: {
                v: 1,
                sessionId: "s-1",
                mutationId: "mutation-1",
                turnId: "turn-1",
                action: "complete",
                decision: "applied",
                observedAt: 123,
                appliedAt: 124,
            },
            latestTurnId: "turn-1",
            latestTurnStatus: "completed",
            latestTurnStatusObservedAt: 123,
            lastRuntimeIssue: null,
            recipientCursors: [
                { accountId: "user-1", cursor: 10 },
                { accountId: "user-2", cursor: 11 },
            ],
            badgeAttentionChanged: false,
        });
        const socket = createAuthenticatedSessionScopedSocket();

        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
        );

        const handler = getSocketHandler(socket, "session-turn-mutation");
        const callback = vi.fn();
        await handler({
            v: 1,
            sessionId: "s-1",
            mutationId: "mutation-1",
            turnId: "turn-1",
            action: "complete",
            provider: "codex",
            agentTurnId: "provider-turn-1",
            observedAt: 123,
        }, callback);

        expect(applySessionTurnMutation).toHaveBeenCalledWith(expect.objectContaining({
            actorUserId: "user-1",
            mutation: {
                v: 1,
                sessionId: "s-1",
                mutationId: "mutation-1",
                turnId: "turn-1",
                action: "complete",
                agentId: "codex",
                agentTurnId: "provider-turn-1",
                observedAt: 123,
            },
            authentication: expect.objectContaining({ authority: "present_user" }),
        }));
        expect(publishSessionTurnMutationUpdate).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: "s-1",
            actorUserId: "user-1",
            connection: expect.objectContaining({ connectionType: "session-scoped", sessionId: "s-1" }),
        }));
        expect(callback).toHaveBeenCalledWith({
            result: "success",
            applied: true,
            receipt: {
                v: 1,
                sessionId: "s-1",
                mutationId: "mutation-1",
                turnId: "turn-1",
                action: "complete",
                decision: "applied",
                observedAt: 123,
                appliedAt: 124,
            },
        });
    });

    it("acknowledges a committed turn mutation before its fan-out, which stays in commit order", async () => {
        const applied = (mutationId: string) => ({
            ok: true, didApply: true,
            receipt: { v: 1, sessionId: "s-1", mutationId, turnId: "turn-1", action: "complete", decision: "applied", observedAt: 123, appliedAt: 124 },
            latestTurnId: "turn-1", latestTurnStatus: "completed", latestTurnStatusObservedAt: 123, lastRuntimeIssue: null,
            recipientCursors: [{ accountId: "user-1", cursor: 10 }], badgeAttentionChanged: false,
        });
        applySessionTurnMutation.mockResolvedValueOnce(applied("mutation-1")).mockResolvedValueOnce(applied("mutation-2"));
        const order: string[] = [];
        let releaseFirstPublication!: () => void;
        publishSessionTurnMutationUpdate
            .mockImplementationOnce(async () => {
                order.push("publish-1:start");
                await new Promise<void>(resolve => { releaseFirstPublication = resolve; });
                order.push("publish-1:end");
            })
            .mockImplementationOnce(async () => { order.push("publish-2"); });
        const socket = createAuthenticatedSessionScopedSocket();
        registerSessionUpdateHandler("user-1", socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any);
        const handler = getSocketHandler(socket, "session-turn-mutation");
        const mutation = (mutationId: string) => ({ v: 1, sessionId: "s-1", mutationId, turnId: "turn-1", action: "complete",
            provider: "codex", agentTurnId: "provider-turn-1", observedAt: 123 });
        const firstAck = vi.fn();
        const first = handler(mutation("mutation-1"), firstAck);

        // The ack follows the commit; it does not wait for client fan-out or badge work.
        await vi.waitFor(() => expect(firstAck).toHaveBeenCalledWith(expect.objectContaining({ result: "success", applied: true })));
        expect(order).toEqual(["publish-1:start"]);
        const secondAck = vi.fn();
        const second = handler(mutation("mutation-2"), secondAck);
        await vi.waitFor(() => expect(secondAck).toHaveBeenCalledWith(expect.objectContaining({ result: "success" })));
        // A later commit's fan-out still waits for the earlier one.
        expect(order).toEqual(["publish-1:start"]);
        releaseFirstPublication();
        await Promise.all([first, second]);
        expect(order).toEqual(["publish-1:start", "publish-1:end", "publish-2"]);
    });

    it.each([
        [undefined, "rich_sender"],
        ["rich_sender", "rich_sender"],
        ["home_required", "home_required"],
    ] as const)("carries publisher owner-delivery declaration %s into turn settlement as %s", async (
        reportedOwnerActivityDelivery,
        expectedOwnerActivityDelivery,
    ) => {
        updateSessionAgentState.mockResolvedValueOnce({
            ok: true,
            version: 2,
            agentState: "encrypted-state",
            recipientCursors: [{ accountId: "user-1", cursor: 10 }],
            badgeAttentionChanged: false,
        });
        applySessionTurnMutation.mockResolvedValueOnce({
            ok: true,
            didApply: true,
            receipt: {
                v: 1,
                sessionId: "s-1",
                mutationId: "mutation-failed",
                turnId: "turn-1",
                action: "fail",
                decision: "applied",
                observedAt: 124,
                appliedAt: 125,
            },
            latestTurnId: "turn-1",
            latestTurnStatus: "failed",
            latestTurnStatusObservedAt: 124,
            lastRuntimeIssue: null,
            recipientCursors: [{ accountId: "user-1", cursor: 11 }],
            badgeAttentionChanged: false,
        });
        const socket = createAuthenticatedSessionScopedSocket();
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
            trustedPublisher,
        );

        await getSocketHandler(socket, "update-state")({
            sid: "s-1",
            agentState: "encrypted-state",
            expectedVersion: 1,
            activitySummaryV1: {
                ...(reportedOwnerActivityDelivery
                    ? { ownerActivityDelivery: reportedOwnerActivityDelivery }
                    : {}),
            },
        }, vi.fn());
        await getSocketHandler(socket, "session-turn-mutation")({
            v: 1,
            sessionId: "s-1",
            mutationId: "mutation-failed",
            turnId: "turn-1",
            action: "fail",
            observedAt: 124,
            issue: {
                v: 1,
                scope: "primary_session",
                status: "failed",
                code: "agent_status_error",
                source: "agent_status_error",
                occurredAt: 124,
                provider: "codex",
                sanitizedPreview: "Provider reported an error",
            },
        }, vi.fn());

        expect(applySessionTurnMutation).toHaveBeenLastCalledWith(expect.objectContaining({
            runtimeComposition: {
                publisherAuthority,
                ownerActivityDelivery: expectedOwnerActivityDelivery,
                ...(reportedOwnerActivityDelivery ? { ownerActivityDeliveryWasReported: true } : {}),
            },
        }));
    });

    it("does not skip the user-scoped socket that reports a session turn mutation", async () => {
        applySessionTurnMutation.mockResolvedValueOnce({
            ok: true,
            didApply: true,
            receipt: {
                v: 1,
                sessionId: "s-1",
                mutationId: "mutation-1",
                turnId: "turn-1",
                action: "begin",
                decision: "applied",
                observedAt: 123,
                appliedAt: 124,
            },
            latestTurnId: "turn-1",
            latestTurnStatus: "in_progress",
            latestTurnStatusObservedAt: 123,
            lastRuntimeIssue: null,
            recipientCursors: [{ accountId: "user-1", cursor: 10 }],
            badgeAttentionChanged: false,
        });
        const socket = createAuthenticatedUserScopedSocket();
        const connection = { connectionType: "user-scoped", socket: socket as any, userId: "user-1" } as any;

        registerSessionUpdateHandler("user-1", socket as any, connection);

        const handler = getSocketHandler(socket, "session-turn-mutation");
        const callback = vi.fn();
        await handler({
            v: 1,
            sessionId: "s-1",
            mutationId: "mutation-1",
            turnId: "turn-1",
            action: "begin",
            provider: "codex",
            agentTurnId: "provider-turn-1",
            observedAt: 123,
        }, callback);

        expect(publishSessionTurnMutationUpdate).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: "s-1",
            actorUserId: "user-1",
            connection,
        }));
        expect(callback).toHaveBeenCalledWith(expect.objectContaining({ result: "success", applied: true }));
    });

    it("fails closed before materialization when pending-materialize-next omits provider mode", async () => {
        const previousThrottle = process.env.HAPPIER_SOCKET_PENDING_MATERIALIZE_NOOP_THROTTLE_MS;
        process.env.HAPPIER_SOCKET_PENDING_MATERIALIZE_NOOP_THROTTLE_MS = "1000";
        const nowSpy = vi.spyOn(Date, "now").mockReturnValue(10_000);
        materializeNextPendingMessage.mockResolvedValue({
            ok: true,
            didMaterialize: false,
            pendingCount: 0,
            pendingVersion: 3,
        });
        const socket = createFakeSocket();
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
        );

        try {
            const handler = getSocketHandler(socket, "pending-materialize-next");
            const firstCallback = vi.fn();
            const secondCallback = vi.fn();

            await handler({ sid: "s-1" }, firstCallback);
            await handler({ sid: "s-1" }, secondCallback);

            expect(materializeNextPendingMessage).not.toHaveBeenCalled();
            expect(firstCallback).toHaveBeenCalledWith({ ok: false, error: "forbidden" });
            expect(secondCallback).toHaveBeenCalledWith({ ok: false, error: "forbidden" });
        } finally {
            nowSpy.mockRestore();
            if (typeof previousThrottle === "string") {
                process.env.HAPPIER_SOCKET_PENDING_MATERIALIZE_NOOP_THROTTLE_MS = previousThrottle;
            } else {
                delete process.env.HAPPIER_SOCKET_PENDING_MATERIALIZE_NOOP_THROTTLE_MS;
            }
        }
    });

    it("emits pending-changed when pending-materialize-next blocks stale provider delivery without writing a message", async () => {
        materializeNextPendingMessage.mockResolvedValueOnce({
            ok: true,
            didMaterialize: false,
            pendingCount: 1,
            pendingBlockedCount: 1,
            pendingVersion: 8,
            pendingStateChanged: true,
            recipientCursorsPending: [{ accountId: "user-1", cursor: 30 }],
            badgeAttentionChanged: false,
            deliveryState: { mode: "provider", unresolved: false },
        });
        const socket = createFakeSocket();
        const authority = {
            accountId: "user-1",
            machineId: "machine-stale-provider",
            sessionId: "s-stale-provider",
            committedFence: new Date(0),
        };
        const runAsCurrentPublisher = vi.fn(async (params: {
            operation: (value: typeof authority) => Promise<unknown>;
        }) => await params.operation(authority));
        const runAsCurrentPublisherInTx = vi.fn(async (params: {
            operation: (value: typeof authority, tx: unknown) => Promise<unknown>;
        }) => await params.operation(authority, {}));
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-stale-provider" } as any,
            {
                presence: { runAsCurrentPublisher, runAsCurrentPublisherInTx },
                binding: {
                    accountId: "user-1",
                    machineId: "machine-stale-provider",
                    sessionId: "s-stale-provider",
                },
            } as any,
        );

        const handler = getSocketHandler(socket, "pending-materialize-next");
        const callback = vi.fn();
        await handler({
            sid: "s-stale-provider",
            deliveryState: "provider",
            deliveryTiming: "after_foreground_ready",
            foregroundState: "ready",
        }, callback);

        expect(runAsCurrentPublisherInTx).toHaveBeenCalledTimes(1);
        expect(callback).toHaveBeenCalledWith({
            ok: true,
            didMaterialize: false,
            pendingCount: 1,
            pendingBlockedCount: 1,
            pendingVersion: 8,
            deliveryState: { mode: "provider", unresolved: false },
        });
        expect(buildPendingChangedUpdate).toHaveBeenCalledWith(
            expect.objectContaining({
                sessionId: "s-stale-provider",
                pendingCount: 1,
                pendingBlockedCount: 1,
                pendingVersion: 8,
                changedByAccountId: "user-1",
            }),
            30,
            expect.any(String),
        );
        expect(emitUpdate).toHaveBeenCalledTimes(1);
    });

    it("keeps pending materialization admitted while the socket mutation queue is held beyond nine seconds", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000);
        try {
            let releaseMessage!: () => void;
            createSessionMessage.mockImplementationOnce(async () => await new Promise((resolve) => {
                releaseMessage = () => resolve({ ok: false, error: "invalid-params" });
            }));
            const socket = createFakeSocket();
            const authority = {
                accountId: "user-1",
                machineId: "machine-budget",
                sessionId: "s-budget",
                committedFence: new Date(0),
            };
            const runAsCurrentPublisher = vi.fn(async (params: { operation: (value: typeof authority) => Promise<unknown> }) =>
                await params.operation(authority));
            registerSessionUpdateHandler(
                "user-1",
                socket as any,
                { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-budget" } as any,
                {
                    presence: {
                        runAsCurrentPublisher,
                        runAsCurrentPublisherInTx: async (params: { operation: (value: typeof authority, tx: unknown) => Promise<unknown> }) =>
                            await params.operation(authority, {}),
                    },
                    binding: { accountId: "user-1", machineId: "machine-budget", sessionId: "s-budget" },
                } as any,
            );

            const heldMessage = getSocketHandler(socket, "message")({
                sid: "s-budget",
                message: { t: "plain", v: { role: "user", content: { type: "text", text: "held" } } },
            }, vi.fn());
            await vi.advanceTimersByTimeAsync(0);

            const callback = vi.fn();
            const materialization = getSocketHandler(socket, "pending-materialize-next")({
                sid: "s-budget",
                deliveryState: "provider",
                deliveryTiming: "after_foreground_ready",
                foregroundState: "ready",
            }, callback);
            await vi.advanceTimersByTimeAsync(9_500);

            expect(callback).not.toHaveBeenCalled();
            expect(materializeNextPendingMessage).not.toHaveBeenCalled();

            materializeNextPendingMessage.mockResolvedValueOnce({ ok: false, error: "invalid-params" });
            releaseMessage();
            await vi.runAllTimersAsync();
            await Promise.all([heldMessage, materialization]);
            expect(materializeNextPendingMessage).toHaveBeenCalled();
            expect(callback).toHaveBeenCalledWith({ ok: false, error: "invalid-params" });
        } finally {
            vi.useRealTimers();
        }
    });

    it("defers missing Activity-revision classification to the canonical provider materializer", async () => {
        materializeNextPendingMessage.mockResolvedValueOnce({ ok: false, error: "invalid-params" });
        const authority = {
            accountId: "user-1",
            machineId: "machine-provider-idle",
            sessionId: "s-provider-idle",
            committedFence: new Date(0),
        };
        const runAsCurrentPublisher = vi.fn(async (params: {
            operation: (value: typeof authority) => Promise<unknown>;
        }) => await params.operation(authority));
        const runAsCurrentPublisherInTx = vi.fn(async (params: {
            operation: (value: typeof authority, tx: unknown) => Promise<unknown>;
        }) => await params.operation(authority, {}));
        const socket = createFakeSocket();
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-provider-idle" } as any,
            {
                presence: {
                    runAsCurrentPublisher,
                    runAsCurrentPublisherInTx,
                },
                binding: {
                    accountId: "user-1",
                    machineId: "machine-provider-idle",
                    sessionId: "s-provider-idle",
                },
            } as any,
        );

        const handler = getSocketHandler(socket, "pending-materialize-next");
        const callback = vi.fn();
        await handler({
            sid: "s-provider-idle",
            deliveryState: "provider",
            deliveryTiming: "after_runtime_idle",
            foregroundState: "ready",
        }, callback);

        expect(runAsCurrentPublisherInTx).toHaveBeenCalledTimes(1);
        expect(materializeNextPendingMessage).toHaveBeenCalledWith({
            actorUserId: "user-1",
            sessionId: "s-provider-idle",
            targetExecutionRunId: null,
            expectedSidechainId: null,
            deliveryState: "provider",
            deliveryTiming: "after_runtime_idle",
            foregroundState: "ready",
            tx: {},
            publisherAuthority: {
                accountId: "user-1",
                machineId: "machine-provider-idle",
                sessionId: "s-provider-idle",
                committedFence: new Date(0),
            },
        });
        expect(callback).toHaveBeenCalledWith({ ok: false, error: "invalid-params" });
    });

    it.each([null, "", "after_lunch"])(
        "rejects present malformed pending delivery timing %j instead of treating it as legacy omission",
        async (deliveryTiming) => {
            const socket = createFakeSocket();
            registerSessionUpdateHandler(
                "user-1",
                socket as any,
                { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-malformed-timing" } as any,
            );
            const handler = getSocketHandler(socket, "pending-materialize-next");
            const callback = vi.fn();

            await handler({ sid: "s-malformed-timing", deliveryState: "provider", deliveryTiming }, callback);

            expect(callback).toHaveBeenCalledWith({ ok: false, error: "invalid-params" });
            expect(materializeNextPendingMessage).not.toHaveBeenCalled();
        },
    );

    it("rejects omitted pending delivery timing on the current provider-materialization contract", async () => {
        const socket = createFakeSocket();
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-missing-timing" } as any,
        );
        const handler = getSocketHandler(socket, "pending-materialize-next");
        const callback = vi.fn();

        await handler({ sid: "s-missing-timing", deliveryState: "provider" }, callback);

        expect(callback).toHaveBeenCalledWith({ ok: false, error: "invalid-params" });
        expect(materializeNextPendingMessage).not.toHaveBeenCalled();
    });

    it("rejects omitted pending foreground state on the current provider-materialization contract", async () => {
        const socket = createFakeSocket();
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-missing-foreground" } as any,
        );
        const handler = getSocketHandler(socket, "pending-materialize-next");
        const callback = vi.fn();

        await handler({
            sid: "s-missing-foreground",
            deliveryState: "provider",
            deliveryTiming: "after_foreground_ready",
        }, callback);

        expect(callback).toHaveBeenCalledWith({ ok: false, error: "invalid-params" });
        expect(materializeNextPendingMessage).not.toHaveBeenCalled();
    });

    it.each([null, "", "direct"])(
        "rejects present malformed pending delivery state %j instead of treating it as legacy omission",
        async (deliveryState) => {
            const socket = createFakeSocket();
            registerSessionUpdateHandler(
                "user-1",
                socket as any,
                { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-malformed-state" } as any,
            );
            const handler = getSocketHandler(socket, "pending-materialize-next");
            const callback = vi.fn();

            await handler({ sid: "s-malformed-state", deliveryState }, callback);

            expect(callback).toHaveBeenCalledWith({ ok: false, error: "invalid-params" });
            expect(materializeNextPendingMessage).not.toHaveBeenCalled();
        },
    );

    it.each([null, "", "foreground_unknown"])(
        "rejects present malformed pending foreground state %j instead of treating it as ready",
        async (foregroundState) => {
            const socket = createFakeSocket();
            registerSessionUpdateHandler(
                "user-1",
                socket as any,
                { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-malformed-foreground" } as any,
            );
            const handler = getSocketHandler(socket, "pending-materialize-next");
            const callback = vi.fn();

            await handler({
                sid: "s-malformed-foreground",
                deliveryState: "provider",
                deliveryTiming: "after_foreground_ready",
                foregroundState,
            }, callback);

            expect(callback).toHaveBeenCalledWith({ ok: false, error: "invalid-params" });
            expect(materializeNextPendingMessage).not.toHaveBeenCalled();
        },
    );

    it("reduces legacy session-end to the exact publisher close and fans out observer-loss Activity", async () => {
        const now = Date.now();
        const socket = createFakeSocket();
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
            trustedPublisher,
        );
        closePublisher.mockResolvedValueOnce({
            status: "closed",
            activeAt: new Date(now),
            recipientCursors: [{ accountId: "user-1", cursor: 101 }],
            badgeAttentionChanged: true,
            projection: {
                runtimeActivityState: "unknown",
                runtimeActivityActiveCount: 0,
                runtimeActivityObservedAt: now + 1,
                runtimeActivityRevision: 12,
            },
            turnProjection: {
                latestTurnId: "turn-1",
                latestTurnStatus: "cancelled",
                latestTurnStatusObservedAt: now + 2,
                lastRuntimeIssue: null,
            },
        });

        const callback = vi.fn();
        const handler = getSocketHandler(socket, "session-end");
        await handler({ sid: "s-1", time: now }, callback);

        expect(applySessionTurnMutation).not.toHaveBeenCalled();
        expect(clearSessionRuntimeActivityProjectionInTx).not.toHaveBeenCalled();
        expect(sessionUpdate).not.toHaveBeenCalled();
        expect(buildUpdateSessionUpdate).toHaveBeenCalledWith("s-1", 101, expect.any(String), undefined, undefined, {
            active: false,
            activeAt: now,
            runtimeActivityState: "unknown",
            runtimeActivityActiveCount: 0,
            runtimeActivityObservedAt: now + 1,
            runtimeActivityRevision: 12,
            latestTurnId: "turn-1",
            latestTurnStatus: "cancelled",
            latestTurnStatusObservedAt: now + 2,
            lastRuntimeIssue: null,
        });
        expect(scheduleTrackedSessionBadgeRefresh).toHaveBeenCalledTimes(1);
        expect(scheduleTrackedSessionBadgeRefresh).toHaveBeenCalledWith({
            badgeAttentionChanged: true,
            sessionId: "s-1",
        });
        expect(callback).toHaveBeenCalledWith({
            ok: true,
            applied: true,
            active: false,
            activeAt: now,
            projection: { active: false, activeAt: now },
        });
    });

    it("confirms a committed close replay without duplicate cursors, fanout, or badge refresh", async () => {
        const now = Date.now();
        const socket = createFakeSocket();
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-1" } as any,
            trustedPublisher,
        );
        closePublisher
            .mockResolvedValueOnce({
                status: "closed",
                activeAt: new Date(now),
                recipientCursors: [{ accountId: "user-1", cursor: 101 }],
                badgeAttentionChanged: true,
            })
            .mockResolvedValueOnce({ status: "closed_replay", activeAt: new Date(now) });

        const handler = getSocketHandler(socket, "session-end");
        const firstCallback = vi.fn();
        const replayCallback = vi.fn();
        await handler({ sid: "s-1", time: now }, firstCallback);
        await handler({ sid: "s-1", time: now }, replayCallback);

        expect(emitUpdate).toHaveBeenCalledTimes(1);
        expect(scheduleTrackedSessionBadgeRefresh).toHaveBeenCalledTimes(1);
        expect(firstCallback).toHaveBeenCalledWith(expect.objectContaining({ ok: true, applied: true, active: false, activeAt: now }));
        expect(replayCallback).toHaveBeenCalledWith({
            ok: true,
            applied: false,
            active: false,
            activeAt: now,
            projection: { active: false, activeAt: now },
        });
    });

    it("leaves released user-scoped session-end to the compatibility owner", async () => {
        const socket = createFakeSocket();
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "user-scoped", socket: socket as any, userId: "user-1" } as any,
        );

        expect(socket.handlers.has("session-end")).toBe(false);
        expect(closePublisher).not.toHaveBeenCalled();
        expect(sessionUpdate).not.toHaveBeenCalled();
    });

    it("rejects legacy session-end from a mismatched session-scoped socket", async () => {
        const socket = createFakeSocket();
        registerSessionUpdateHandler(
            "user-1",
            socket as any,
            { connectionType: "session-scoped", socket: socket as any, userId: "user-1", sessionId: "s-expected" } as any,
        );

        const callback = vi.fn();
        const handler = getSocketHandler(socket, "session-end");
        await handler({ sid: "s-other", time: 200 }, callback);

        expect(callback).toHaveBeenCalledWith({ ok: false, error: "forbidden" });
        expect(sessionUpdate).not.toHaveBeenCalled();
    });

});
