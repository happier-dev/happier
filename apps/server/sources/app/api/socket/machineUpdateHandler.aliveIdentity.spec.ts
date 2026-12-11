import { beforeEach, describe, expect, it, vi } from "vitest";
import {
    MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1,
    MACHINE_SESSION_TERMINAL_FINALIZE_EVENT_V1,
    ExternalSessionTranscriptInvalidationV1Schema,
} from "@happier-dev/protocol";

import { createFakeSocket as createTransportSocket, getSocketHandler } from "../testkit/socketHarness";

// This suite starts after the transport has authenticated Account u1.
const createFakeSocket = (overrides: Parameters<typeof createTransportSocket>[0] = {}) => createTransportSocket({
    ...overrides,
    data: { userId: "u1", authTokenKind: "account", authAuthority: "present_user", tokenEpoch: 0, ...overrides.data },
});

const log = vi.fn();
const emitEphemeral = vi.fn();
const buildMachineActivityEphemeral = vi.fn((machineId: string, active: boolean, activeAt: number) => ({
    type: "machine-activity",
    id: machineId,
    active,
    activeAt,
}));

vi.mock("@/app/events/eventRouter", () => ({
    eventRouter: { emitEphemeral },
    buildMachineActivityEphemeral,
    buildUpdateMachineUpdate: vi.fn(),
}));

vi.mock("@/app/monitoring/metrics/index", () => ({
    machineAliveEventsCounter: { inc: vi.fn() },
    websocketEventsCounter: { inc: vi.fn() },
}));

const recordMachineAlive = vi.fn(async (): Promise<{
    recipientAccountIds: string[];
    wasOffline: boolean;
    lastActiveAt: Date;
} | undefined> => undefined);
vi.mock("@/app/presence/presenceRecorder", () => ({ recordMachineAlive }));

const captureMachineSessionTerminal = vi.fn();
const finalizeMachineSessionTerminal = vi.fn();
const publishSessionPublisherClose = vi.fn(async () => {});
vi.mock("@/app/presence/publishSessionPublisherClose", () => ({ publishSessionPublisherClose }));

const machineFindFirst = vi.fn(async (): Promise<{ revokedAt: Date | null; replacedByMachineId: string | null }> => ({
    revokedAt: null,
    replacedByMachineId: null,
}));
const plainAccount = { encryptionMode: 'plain', status: 'active', tokenEpoch: 0, accountScopedWriteV2At: null };
const accountFindUnique = vi.fn(async () => plainAccount);
vi.mock("@/storage/db", () => ({
    db: {
        account: { findUnique: accountFindUnique },
        machine: {
            findFirst: machineFindFirst,
        },
    },
}));

vi.mock("@/storage/inTx", async importOriginal => ({
    ...await importOriginal<typeof import("@/storage/inTx")>(),
    afterTx: vi.fn((_tx: unknown, fn: () => void) => fn()),
    inTx: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({
        account: { findUnique: accountFindUnique },
        machine: { findFirst: machineFindFirst, updateMany: vi.fn() },
        $queryRawUnsafe: vi.fn(async () => [{ id: 'u1' }]),
        $executeRawUnsafe: vi.fn(async () => 1),
    })),
}));

vi.mock("@/app/changes/markAccountChanged", () => ({ markAccountChanged: vi.fn() }));
vi.mock("@/utils/keys/randomKeyNaked", () => ({ randomKeyNaked: vi.fn(() => "upd") }));
vi.mock("@/utils/logging/log", () => ({ log }));

const executeExternalSessionHistoricalImportCommand = vi.fn(async (
    params: Readonly<{
        limits: Readonly<{ maxItems: number; maxSerializedBytes: number }>;
    }>,
) => ({
    v: 1,
    kind: "ready",
    claim: {
        sessionId: "s1",
        operationId: "op1",
        operationClaimId: "claim1",
    },
    revision: 0,
    historicalImportJobId: "job1",
    limits: params.limits,
}));
vi.mock("@/app/session/externalSessionHistoricalImportCommand", () => ({
    executeExternalSessionHistoricalImportCommand,
}));

const defaultMachineUpdateHandlerOptions = {
    operationSocketBatchLimits: {
        ok: true as const,
        limits: { maxItems: 200, maxSerializedBytes: 524_288 },
    },
    sessionPublisherPresence: {
        captureMachineSessionTerminal,
        finalizeMachineSessionTerminal,
    },
};

// Load the real handler during collection, outside each socket event's test lifetime.
await import("./machineUpdateHandler");

describe("machineUpdateHandler authenticated machine identity binding", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        // Call clearing does not discard unconsumed per-test database results.
        machineFindFirst.mockReset();
        machineFindFirst.mockResolvedValue({ revokedAt: null, replacedByMachineId: null });
        accountFindUnique.mockReset();
        accountFindUnique.mockResolvedValue(plainAccount);
    });

    it('acknowledges terminal operation content only after Home admits and fans it out', async () => {
        const { machineUpdateHandler } = await import('./machineUpdateHandler');
        const socket = createFakeSocket({ data: { clientType: 'machine-scoped', machineId: 'm1' } });
        machineUpdateHandler('u1', socket as unknown as import('socket.io').Socket, defaultMachineUpdateHandlerOptions);
        const snapshot = { version: 1, operationId: 'setup', revision: 3, actionId: 'machines.setup.apply',
            state: 'succeeded', scope: { accountId: 'u1', machineId: 'm1' }, title: 'Apply setup',
            createdAt: 1, startedAt: 2, settledAt: 3, cancellation: 'supported', result: { membershipApplied: true } };
        const payload = { type: 'action-operation-updated', machineId: 'm1', content: { t: 'plain', v: snapshot } };
        const order: string[] = [];
        emitEphemeral.mockImplementationOnce(() => { order.push('fanout'); });
        const acknowledge = vi.fn((accepted: boolean) => { order.push(accepted ? 'ack' : 'refused'); });
        await getSocketHandler(socket, 'action-operation-updated')(payload, acknowledge);
        expect(emitEphemeral).toHaveBeenCalledWith({ userId: 'u1', payload, recipientFilter: { type: 'user-scoped-only' } });
        expect(acknowledge).toHaveBeenCalledWith(true);
        expect(order).toEqual(['fanout', 'ack']);
    });

    it.each(['foreign-machine', 'foreign-account', 'disconnected', 'fanout-failed'] as const)(
        'does not positively acknowledge an unforwarded terminal snapshot (%s)', async refusal => {
            const { machineUpdateHandler } = await import('./machineUpdateHandler');
            const socket = createFakeSocket({ data: { clientType: 'machine-scoped', machineId: 'm1' } });
            machineUpdateHandler('u1', socket as unknown as import('socket.io').Socket, defaultMachineUpdateHandlerOptions);
            const snapshot = { version: 1, operationId: 'setup', revision: 3, actionId: 'machines.setup.apply',
                state: 'succeeded', scope: { accountId: refusal === 'foreign-account' ? 'other' : 'u1', machineId: 'm1' },
                title: 'Apply setup', createdAt: 1, startedAt: 2, settledAt: 3, cancellation: 'supported' };
            const payload = { type: 'action-operation-updated', machineId: refusal === 'foreign-machine' ? 'other' : 'm1',
                content: { t: 'plain', v: snapshot } };
            if (refusal === 'disconnected') socket.connected = false;
            if (refusal === 'fanout-failed') emitEphemeral.mockImplementationOnce(() => { throw new Error('Transport failed'); });
            const acknowledge = vi.fn();
            await getSocketHandler(socket, 'action-operation-updated')(payload, acknowledge);
            expect(acknowledge).toHaveBeenCalledWith(false);
        },
    );

    it("ignores machine-alive events from user-scoped sockets", async () => {
        const { machineUpdateHandler } = await import("./machineUpdateHandler");

        const socket = createFakeSocket({ data: { clientType: "user-scoped" } });
        machineUpdateHandler("u1", socket as any, defaultMachineUpdateHandlerOptions);

        await getSocketHandler(socket, "machine-alive")({ machineId: "m1", time: Date.now() });

        expect(recordMachineAlive).not.toHaveBeenCalled();
        expect(emitEphemeral).not.toHaveBeenCalled();
    });

    it("ignores machine-alive events whose payload machine differs from the authenticated socket machine", async () => {
        const { machineUpdateHandler } = await import("./machineUpdateHandler");

        const socket = createFakeSocket({
            data: {
                clientType: "machine-scoped",
                machineId: "m1",
            },
        });
        machineUpdateHandler("u1", socket as any, defaultMachineUpdateHandlerOptions);

        await getSocketHandler(socket, "machine-alive")({ machineId: "m2", time: Date.now() });

        expect(recordMachineAlive).not.toHaveBeenCalled();
        expect(emitEphemeral).not.toHaveBeenCalled();
    });

    it("captures and finalizes only the authenticated machine session terminal authority", async () => {
        const { machineUpdateHandler } = await import("./machineUpdateHandler");
        const committedFence = new Date(1_234);
        captureMachineSessionTerminal.mockResolvedValueOnce({
            status: "captured",
            target: {
                binding: { accountId: "u1", machineId: "m1", sessionId: "s1" },
                authority: { kind: "generation", publisherGeneration: 7n },
            },
        });
        finalizeMachineSessionTerminal.mockResolvedValueOnce({
            status: "closed",
            activeAt: committedFence,
            recipientCursors: [],
            badgeAttentionChanged: false,
        });
        const socket = createFakeSocket({
            data: {
                clientType: "machine-scoped",
                machineId: "m1",
            },
        });
        machineUpdateHandler("u1", socket as any, defaultMachineUpdateHandlerOptions as any);

        const captureCallback = vi.fn();
        await getSocketHandler(socket, MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1)({
            v: 1,
            sessionId: "s1",
        }, captureCallback);
        expect(captureMachineSessionTerminal).toHaveBeenCalledWith({
            binding: { accountId: "u1", machineId: "m1", sessionId: "s1" },
        });
        expect(captureCallback).toHaveBeenCalledWith({
            v: 1,
            status: "captured",
            sessionId: "s1",
            authority: { kind: "generation", publisherGeneration: "7" },
        });

        const finalizeCallback = vi.fn();
        await getSocketHandler(socket, MACHINE_SESSION_TERMINAL_FINALIZE_EVENT_V1)({
            v: 1,
            sessionId: "s1",
            authority: { kind: "generation", publisherGeneration: "7" },
        }, finalizeCallback);
        expect(finalizeMachineSessionTerminal).toHaveBeenCalledWith({
            target: {
                binding: { accountId: "u1", machineId: "m1", sessionId: "s1" },
                authority: { kind: "generation", publisherGeneration: 7n },
            },
        });
        expect(publishSessionPublisherClose).toHaveBeenCalledWith({
            sessionId: "s1",
            publisherAccountId: "u1",
            closed: expect.objectContaining({ status: "closed" }),
        });
        expect(finalizeCallback).toHaveBeenCalledWith({
            v: 1,
            status: "closed",
            sessionId: "s1",
        });
    });

    it("round trips legacy heartbeat authority for pre-generation publishers", async () => {
        const { machineUpdateHandler } = await import("./machineUpdateHandler");
        const committedFence = new Date(1_234);
        captureMachineSessionTerminal.mockResolvedValueOnce({
            status: "captured",
            target: {
                binding: { accountId: "u1", machineId: "m1", sessionId: "s1" },
                authority: { kind: "legacy-heartbeat", committedFence },
            },
        });
        finalizeMachineSessionTerminal.mockResolvedValueOnce({ status: "already_inactive" });
        const socket = createFakeSocket({
            data: { clientType: "machine-scoped", machineId: "m1" },
        });
        machineUpdateHandler("u1", socket as any, defaultMachineUpdateHandlerOptions as any);

        const captureCallback = vi.fn();
        await getSocketHandler(socket, MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1)({
            v: 1,
            sessionId: "s1",
        }, captureCallback);
        expect(captureCallback).toHaveBeenCalledWith({
            v: 1,
            status: "captured",
            sessionId: "s1",
            authority: { kind: "legacy-heartbeat", committedFenceMs: 1_234 },
        });

        const finalizeCallback = vi.fn();
        await getSocketHandler(socket, MACHINE_SESSION_TERMINAL_FINALIZE_EVENT_V1)({
            v: 1,
            sessionId: "s1",
            authority: { kind: "legacy-heartbeat", committedFenceMs: 1_234 },
        }, finalizeCallback);
        expect(finalizeMachineSessionTerminal).toHaveBeenCalledWith({
            target: {
                binding: { accountId: "u1", machineId: "m1", sessionId: "s1" },
                authority: { kind: "legacy-heartbeat", committedFence },
            },
        });
        expect(finalizeCallback).toHaveBeenCalledWith({
            v: 1,
            status: "already_inactive",
            sessionId: "s1",
        });
    });

    it("makes a replayed machine terminal finalize a no-op", async () => {
        const { machineUpdateHandler } = await import("./machineUpdateHandler");
        finalizeMachineSessionTerminal.mockResolvedValueOnce({ status: "already_inactive" });
        const socket = createFakeSocket({
            data: {
                clientType: "machine-scoped",
                machineId: "m1",
            },
        });
        machineUpdateHandler("u1", socket as any, defaultMachineUpdateHandlerOptions as any);

        const callback = vi.fn();
        await getSocketHandler(socket, MACHINE_SESSION_TERMINAL_FINALIZE_EVENT_V1)({
            v: 1,
            sessionId: "s1",
            authority: { kind: "generation", publisherGeneration: "7" },
        }, callback);

        expect(publishSessionPublisherClose).not.toHaveBeenCalled();
        expect(callback).toHaveBeenCalledWith({
            v: 1,
            status: "already_inactive",
            sessionId: "s1",
        });
    });

    it.each([
        {
            name: "revoked",
            data: { clientType: "machine-scoped", machineId: "m1" },
            machine: { revokedAt: new Date(1), replacedByMachineId: null },
        },
        {
            name: "replaced",
            data: { clientType: "machine-scoped", machineId: "m1" },
            machine: { revokedAt: null, replacedByMachineId: "m2" },
        },
    ])("rejects machine terminal capture from $name sockets but delegates finalize retry to the canonical owner", async ({
        data,
        machine,
    }) => {
        const { machineUpdateHandler } = await import("./machineUpdateHandler");
        machineFindFirst.mockResolvedValue(machine);
        finalizeMachineSessionTerminal.mockResolvedValueOnce({ status: "already_inactive" });
        const socket = createFakeSocket({ data });
        machineUpdateHandler("u1", socket as any, defaultMachineUpdateHandlerOptions);

        const captureCallback = vi.fn();
        await getSocketHandler(socket, MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1)(
            { v: 1, sessionId: "s1" },
            captureCallback,
        );
        const finalizeCallback = vi.fn();
        await getSocketHandler(socket, MACHINE_SESSION_TERMINAL_FINALIZE_EVENT_V1)(
            {
                v: 1,
                sessionId: "s1",
                authority: { kind: "generation", publisherGeneration: "7" },
            },
            finalizeCallback,
        );

        expect(captureMachineSessionTerminal).not.toHaveBeenCalled();
        expect(finalizeMachineSessionTerminal).toHaveBeenCalledWith({
            target: {
                binding: { accountId: "u1", machineId: "m1", sessionId: "s1" },
                authority: { kind: "generation", publisherGeneration: 7n },
            },
        });
        expect(captureCallback).toHaveBeenCalledWith(expect.objectContaining({
            status: "rejected",
            reason: "wrong_machine_socket",
        }));
        expect(finalizeCallback).toHaveBeenCalledWith(expect.objectContaining({
            status: "already_inactive",
        }));
    }, 30_000);

    it("rejects terminal capture and finalize from a non-machine socket", async () => {
        const { machineUpdateHandler } = await import("./machineUpdateHandler");
        const socket = createFakeSocket({ data: { clientType: "user-scoped" } });
        machineUpdateHandler("u1", socket as any, defaultMachineUpdateHandlerOptions);

        const captureCallback = vi.fn();
        await getSocketHandler(socket, MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1)(
            { v: 1, sessionId: "s1" },
            captureCallback,
        );
        const finalizeCallback = vi.fn();
        await getSocketHandler(socket, MACHINE_SESSION_TERMINAL_FINALIZE_EVENT_V1)(
            { v: 1, sessionId: "s1", authority: { kind: "generation", publisherGeneration: "7" } },
            finalizeCallback,
        );

        expect(captureMachineSessionTerminal).not.toHaveBeenCalled();
        expect(finalizeMachineSessionTerminal).not.toHaveBeenCalled();
        expect(captureCallback).toHaveBeenCalledWith(expect.objectContaining({ reason: "wrong_machine_socket" }));
        expect(finalizeCallback).toHaveBeenCalledWith(expect.objectContaining({ reason: "wrong_machine_socket" }));
    });

    it("keeps machine-alive failures structural in logs", async () => {
        const { machineUpdateHandler } = await import("./machineUpdateHandler");
        const sentinel = "/var/private/machine.db TOKEN_SECRET transcript-secret";
        recordMachineAlive.mockRejectedValueOnce(new Error(sentinel));
        const socket = createFakeSocket({
            data: {
                clientType: "machine-scoped",
                machineId: "m1",
            },
        });
        machineUpdateHandler("u1", socket as any, defaultMachineUpdateHandlerOptions);

        await getSocketHandler(socket, "machine-alive")({ time: Date.now() });

        expect(log).toHaveBeenCalledWith(
            {
                module: "websocket",
                level: "error",
                event: "machine-alive",
                errorCode: "internal_error",
            },
            "Machine alive handling failed.",
        );
        expect(JSON.stringify(log.mock.calls)).not.toContain(sentinel);
    });

    it('records the Home observation time only when admitted presence becomes online', async () => {
        const { machineUpdateHandler } = await import('./machineUpdateHandler');
        const socket = createFakeSocket({ data: { clientType: 'machine-scoped', machineId: 'm1' } });
        machineUpdateHandler('u1', socket as unknown as import('socket.io').Socket, defaultMachineUpdateHandlerOptions);
        recordMachineAlive
            .mockResolvedValueOnce({ recipientAccountIds: ['u1'], wasOffline: true, lastActiveAt: new Date(1) })
            .mockResolvedValueOnce({ recipientAccountIds: [], wasOffline: false, lastActiveAt: new Date() });
        const alive = getSocketHandler(socket, 'machine-alive');
        await alive({ time: 1 });
        await alive({ time: 1 });
        const observations = log.mock.calls.map(([fields]) => fields).filter(fields => fields?.event === 'machine.presence.online');
        expect(observations).toEqual([expect.objectContaining({ machineId: 'm1', observedAt: expect.any(Number) })]);
        expect(observations[0].observedAt).toBeGreaterThan(1);
    });

    it("rejects metadata updates from session-scoped sockets", async () => {
        const { machineUpdateHandler } = await import("./machineUpdateHandler");

        const socket = createFakeSocket({ data: { clientType: "session-scoped", sessionId: "s1" } });
        machineUpdateHandler("u1", socket as any, defaultMachineUpdateHandlerOptions);

        const callback = vi.fn();
        await getSocketHandler(socket, "machine-update-metadata")(
            { machineId: "m1", metadata: "new-meta", expectedVersion: 1 },
            callback,
        );

        expect(callback).toHaveBeenCalledWith(expect.objectContaining({ result: "error" }));
    });

    it("rejects daemon state updates from replaced machine sockets", async () => {
        const { machineUpdateHandler } = await import("./machineUpdateHandler");
        machineFindFirst.mockResolvedValueOnce({ revokedAt: null, replacedByMachineId: "m2" });

        const socket = createFakeSocket({
            data: {
                clientType: "machine-scoped",
                machineId: "m1",
            },
        });
        machineUpdateHandler("u1", socket as any, defaultMachineUpdateHandlerOptions);

        const callback = vi.fn();
        await getSocketHandler(socket, "machine-update-state")(
            { machineId: "m1", daemonState: "new-state", expectedVersion: 1 },
            callback,
        );

        expect(callback).toHaveBeenCalledWith(expect.objectContaining({ result: "error" }));
    });

    it("binds historical import commands to the authenticated machine socket", async () => {
        const { machineUpdateHandler } = await import("./machineUpdateHandler");
        const socket = createFakeSocket({
            data: {
                clientType: "machine-scoped",
                machineId: "m1",
            },
        });
        machineUpdateHandler("u1", socket as any, {
            operationSocketBatchLimits: {
                ok: true,
                limits: { maxItems: 200, maxSerializedBytes: 484_464 },
            },
        });
        const callback = vi.fn();
        const command = {
            v: 1,
            kind: "begin",
            claim: {
                sessionId: "s1",
                operationId: "op1",
                operationClaimId: "claim1",
            },
            expectedRevision: 0,
            expectedPriorStableStorage: { state: "machine_only" },
        };

        await getSocketHandler(socket, "externalSessions.operation.v1")(command, callback);

        expect(executeExternalSessionHistoricalImportCommand).toHaveBeenCalledWith({
            actorUserId: "u1",
            transportMachineId: "m1",
            command,
            limits: { maxItems: 200, maxSerializedBytes: 484_464 },
        });
        expect(callback).toHaveBeenCalledWith(expect.objectContaining({
            kind: "ready",
            limits: { maxItems: 200, maxSerializedBytes: 484_464 },
        }));
    }, 60_000);

    it.each([
        new Error("/var/private/external-session.db TOKEN_SECRET transcript-secret"),
        {
            message: "provider-secret-message",
            cause: { path: "/Users/alice/private/session.jsonl" },
            request: { token: "TOKEN_SECRET" },
            source: { transcript: "transcript-secret" },
            link: { claim: "claim-secret" },
        },
    ])("keeps historical-import failures structural in logs and outward diagnostics", async (failure) => {
        const { machineUpdateHandler } = await import("./machineUpdateHandler");
        executeExternalSessionHistoricalImportCommand.mockRejectedValueOnce(failure);
        const socket = createFakeSocket({
            data: {
                clientType: "machine-scoped",
                machineId: "m1",
            },
        });
        machineUpdateHandler("u1", socket as any, defaultMachineUpdateHandlerOptions);
        const callback = vi.fn();

        await getSocketHandler(socket, "externalSessions.operation.v1")({
            v: 1,
            kind: "begin",
            claim: {
                sessionId: "s1",
                operationId: "op1",
                operationClaimId: "claim-secret",
            },
            expectedRevision: 0,
            expectedPriorStableStorage: { state: "machine_only" },
        }, callback);

        expect(log).toHaveBeenCalledWith(
            {
                module: "websocket",
                level: "error",
                event: "externalSessions.operation.v1",
                errorCode: "internal_error",
            },
            "External Session historical import command failed.",
        );
        expect(callback).toHaveBeenCalledWith({
            v: 1,
            kind: "error",
            errorCode: "internal_error",
            message: "Historical import command failed.",
        });
        const outward = JSON.stringify({ logs: log.mock.calls, responses: callback.mock.calls });
        expect(outward).not.toContain("/var/private");
        expect(outward).not.toContain("/Users/alice");
        expect(outward).not.toContain("TOKEN_SECRET");
        expect(outward).not.toContain("provider-secret-message");
        expect(outward).not.toContain("transcript-secret");
        expect(outward).not.toContain("claim-secret");
    });

    it("keeps transcript-invalidation failures structural in logs", async () => {
        const { machineUpdateHandler } = await import("./machineUpdateHandler");
        const sentinel = "/Users/alice/private/session.jsonl TOKEN_SECRET transcript-secret";
        machineFindFirst.mockRejectedValueOnce(new Error(sentinel));
        const socket = createFakeSocket({
            data: {
                clientType: "machine-scoped",
                machineId: "m1",
            },
        });
        machineUpdateHandler("u1", socket as any, defaultMachineUpdateHandlerOptions);

        await getSocketHandler(socket, "external-session-transcript-invalidated")(ExternalSessionTranscriptInvalidationV1Schema.parse({
            v: 1,
            type: "external-session-transcript-invalidated",
            binding: {
                v: 1,
                machineId: "m1",
                sessionId: "s1",
                link: {
                    generation: "link-generation-1",
                    remoteSessionId: "remote-session-1",
                },
                source: {
                    qualifiedIdentity: {
                        v: 1,
                        agent: {
                            pluginId: "happier.codex",
                            localId: "codex",
                        },
                        source: {
                            kind: "codexHome",
                            contractVersion: 1,
                        },
                    },
                    generation: "source-generation-1",
                },
                sourceCustody: { kind: "development", registeredRootId: "source-root-1" },
                cursorIdentity: `external_session_cursor_binding_v1:${"a".repeat(64)}`,
            },
        }));

        expect(log).toHaveBeenCalledWith(
            {
                module: "websocket",
                level: "error",
                event: "external-session-transcript-invalidated",
                errorCode: "internal_error",
            },
            "External Session transcript invalidation handling failed.",
        );
        expect(JSON.stringify(log.mock.calls)).not.toContain(sentinel);
    });

    it("rejects historical import before command execution when live socket capacity is insufficient", async () => {
        const { machineUpdateHandler } = await import("./machineUpdateHandler");
        const socket = createFakeSocket({
            data: {
                clientType: "machine-scoped",
                machineId: "m1",
            },
        });
        machineUpdateHandler("u1", socket as any, {
            operationSocketBatchLimits: {
                ok: false,
                errorCode: "socket_capacity_insufficient",
            },
        });
        const callback = vi.fn();

        await getSocketHandler(socket, "externalSessions.operation.v1")({
            v: 1,
            kind: "begin",
            claim: {
                sessionId: "s1",
                operationId: "op1",
                operationClaimId: "claim1",
            },
            expectedRevision: 0,
            expectedPriorStableStorage: { state: "machine_only" },
        }, callback);

        expect(executeExternalSessionHistoricalImportCommand).not.toHaveBeenCalled();
        expect(callback).toHaveBeenCalledWith(expect.objectContaining({
            v: 1,
            kind: "error",
            errorCode: "socket_capacity_insufficient",
        }));
    });

    it("rejects historical import commands from a replaced authenticated machine", async () => {
        const { machineUpdateHandler } = await import("./machineUpdateHandler");
        machineFindFirst.mockResolvedValueOnce({ revokedAt: null, replacedByMachineId: "m2" });
        const socket = createFakeSocket({
            data: {
                clientType: "machine-scoped",
                machineId: "m1",
            },
        });
        machineUpdateHandler("u1", socket as any, defaultMachineUpdateHandlerOptions);
        const callback = vi.fn();

        await getSocketHandler(socket, "externalSessions.operation.v1")({
            v: 1,
            kind: "begin",
            claim: {
                sessionId: "s1",
                operationId: "op1",
                operationClaimId: "claim1",
            },
            expectedRevision: 0,
            expectedPriorStableStorage: { state: "machine_only" },
        }, callback);

        expect(executeExternalSessionHistoricalImportCommand).not.toHaveBeenCalled();
        expect(callback).toHaveBeenCalledWith({
            v: 1,
            kind: "error",
            errorCode: "wrong_machine_socket",
            message: "Historical import requires a current machine socket.",
        });
    }, 60_000);
});
