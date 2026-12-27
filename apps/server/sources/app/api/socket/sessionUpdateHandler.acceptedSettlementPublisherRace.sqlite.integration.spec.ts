import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { eventRouter } from "@/app/events/eventRouter";
import { createSessionPublisherPresence } from "@/app/presence/sessionPublisherPresence";
import {
    enqueuePendingMessage,
    materializeNextPendingMessageForCurrentPublisher,
} from "@/app/session/pending/pendingMessageService";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createFakeSocket, getSocketHandler } from "../testkit/socketHarness";
import { authorizeSessionRelayPublish } from "./sessionRelayAuthCache";

import { sessionUpdateHandler } from "./sessionUpdateHandler";

describe("accepted Pending settlement publisher replacement race on SQLite", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-accepted-settlement-publisher-race-",
            // These cases exhaust transaction acquisition by holding the pool's only connection.
            env: { HAPPIER_SQLITE_CONNECTION_LIMIT: "1" },
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    });
    beforeEach(() => harness.resetEnv());
    afterAll(async () => await harness.close());

    it.each(["heartbeat", "replacement"] as const)(
        "keeps transcript publication tied to the publisher registration across a %s",
        async (interleaving) => {
            const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` } });
            const session = await db.session.create({
                data: { tag: `session-${randomUUID()}`, accountId: owner.id, metadata: "{}" },
            });
            const machineId = `machine-${randomUUID()}`;
            await db.machine.create({ data: { id: machineId, accountId: owner.id, metadata: "{}" } });
            await db.accessKey.create({
                data: { accountId: owner.id, machineId, sessionId: session.id, data: "encrypted" },
            });

            const binding = { accountId: owner.id, machineId, sessionId: session.id };
            const socket = createFakeSocket({
                data: {
                    clientType: "session-scoped",
                    sessionScopedBinding: { sessionId: session.id, machineId, proof: "machine-access-key" },
                },
            });
            const presence = createSessionPublisherPresence();
            const completeActivitySnapshot = { state: "idle", activeCount: 0 } as const;
            await expect(presence.registerPublisher({ socket, binding, completeActivitySnapshot }))
                .resolves.toMatchObject({ status: "registered" });
            const connection = {
                connectionType: "session-scoped",
                socket: socket as unknown as Parameters<typeof sessionUpdateHandler>[1],
                userId: owner.id,
                sessionId: session.id,
            } as const;
            sessionUpdateHandler(owner.id, connection.socket, connection, {
                binding,
                presence: {
                    async resolveCurrentPublisher(params) {
                        const current = await presence.resolveCurrentPublisher(params);
                        expect(current.status).toBe("current");
                        if (interleaving === "heartbeat") {
                            await expect(presence.touchPublisher({ socket })).resolves.toMatchObject({ status: "touched" });
                        } else {
                            await expect(presence.registerPublisher({ socket: createFakeSocket(), binding, completeActivitySnapshot }))
                                .resolves.toMatchObject({ status: "registered" });
                        }
                        return current;
                    },
                },
            });
            const localId = `output-${randomUUID()}`;
            const acknowledge = vi.fn();
            const observe = getSocketHandler(socket, "transcript-observation-v1");
            const observation = {
                v: 1,
                sessionId: session.id,
                localId,
                messageRole: "agent",
                content: "ciphertext",
                createdAt: 1234,
                updatedAt: 1567,
                provenance: { kind: "non_dependent", source: "history" },
            };
            await observe(observation, acknowledge);

            if (interleaving === "heartbeat") {
                expect(acknowledge).toHaveBeenCalledWith(expect.objectContaining({ ok: true, localId }));
                const where = { sessionId_localId: { sessionId: session.id, localId } };
                const stored = await db.sessionMessage.findUniqueOrThrow({ where });
                acknowledge.mockClear();
                await observe({ ...observation, content: "older-ciphertext", updatedAt: 1234 }, acknowledge);
                expect(acknowledge).toHaveBeenCalledWith(expect.objectContaining({
                    ok: true, id: stored.id, seq: stored.seq, localId, didWrite: false,
                }));
                await expect(db.sessionMessage.findUnique({ where })).resolves.toEqual(stored);
            } else {
                expect(acknowledge).toHaveBeenCalledWith({ ok: false, error: "forbidden" });
                await expect(db.sessionMessage.count({ where: { sessionId: session.id, localId } })).resolves.toBe(0);
            }
        },
    );

    it.each([
        { v: 1 },
        { v: 2, outcome: "handed_off" },
    ])("fails closed for settlement $v when a successor commits before the settlement CAS", async (settlement) => {
        const owner = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}` },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                tag: `session-${randomUUID()}`,
                accountId: owner.id,
                metadata: "{}",
                metadataVersion: 0,
                agentState: null,
                agentStateVersion: 0,
            },
            select: { id: true },
        });
        const machineId = `machine-${randomUUID()}`;
        await db.machine.create({ data: { id: machineId, accountId: owner.id, metadata: "{}" } });
        await db.accessKey.create({
            data: { accountId: owner.id, machineId, sessionId: session.id, data: "encrypted" },
        });
        const localId = `pending-${randomUUID()}`;
        await enqueuePendingMessage({
            actorUserId: owner.id,
            sessionId: session.id,
            localId,
            ciphertext: "ciphertext",
            requestedAction: { v: 1, kind: "enqueue" },
        });
        await db.sessionPendingMessage.update({
            where: { sessionId_localId: { sessionId: session.id, localId } },
            data: { deliveryState: "delivering", providerAction: "send" },
        });

        let nowMs = new Date("2026-07-19T10:00:00.000Z").getTime();
        const presence = createSessionPublisherPresence({ now: () => new Date(nowMs++) });
        const predecessorSocket = createFakeSocket({
            id: "predecessor-socket",
            data: {
                clientType: "session-scoped",
                sessionScopedBinding: {
                    sessionId: session.id,
                    machineId,
                    proof: "machine-access-key",
                },
            },
        });
        const successorSocket = createFakeSocket({ id: "successor-socket" });
        const binding = { accountId: owner.id, machineId, sessionId: session.id };
        const registered = await presence.registerPublisher({
            socket: predecessorSocket,
            binding,
            completeActivitySnapshot: { state: "idle", activeCount: 0 },
        });
        expect(registered.status).toBe("registered");

        let replacementBaseline: { status: string; deliveryState: string | null; deliveryBlockedReason: string | null } | null = null;
        const racingPresence = {
            resolveCurrentPublisher: presence.resolveCurrentPublisher,
            runAsCurrentPublisher: async <T>(params: Parameters<typeof presence.runAsCurrentPublisher<T>>[0]) => (
                await presence.runAsCurrentPublisher({
                    ...params,
                    action: async (publisher) => {
                        const replacement = await presence.registerPublisher({
                            socket: successorSocket,
                            binding,
                            completeActivitySnapshot: { state: "active", activeCount: 1 },
                        });
                        expect(replacement.status).toBe("registered");
                        replacementBaseline = await db.sessionPendingMessage.findUniqueOrThrow({
                            where: { sessionId_localId: { sessionId: session.id, localId } },
                            select: { status: true, deliveryState: true, deliveryBlockedReason: true },
                        });
                        return await params.action(publisher);
                    },
                })
            ),
        };
        const connection = {
            connectionType: "session-scoped",
            socket: predecessorSocket,
            userId: owner.id,
            sessionId: session.id,
        } as any;
        sessionUpdateHandler(owner.id, predecessorSocket as any, connection, {
            presence: racingPresence,
            binding,
        });
        const callback = vi.fn();

        await getSocketHandler(predecessorSocket, "pending-delivery-accepted-v1")({
            ...settlement,
            sessionId: session.id,
            localId,
        }, callback);

        expect(callback).toHaveBeenCalledWith({ ok: false, error: "forbidden" });
        expect(replacementBaseline).not.toBeNull();
        await expect(db.sessionPendingMessage.findUnique({
            where: { sessionId_localId: { sessionId: session.id, localId } },
            select: { status: true, deliveryState: true, deliveryBlockedReason: true },
        })).resolves.toEqual(replacementBaseline);
        await expect(db.sessionMessage.count({ where: { sessionId: session.id, localId } })).resolves.toBe(0);
    });

    it("materializes across a heartbeat and retires only the exact provider claim on terminal handoff", async () => {
        const owner = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}` },
            select: { id: true },
        });
        const session = await db.session.create({
            data: { tag: `session-${randomUUID()}`, accountId: owner.id, metadata: "{}" },
            select: { id: true },
        });
        const machineId = `machine-${randomUUID()}`;
        await db.machine.create({ data: { id: machineId, accountId: owner.id, metadata: "{}" } });
        await db.accessKey.create({
            data: { accountId: owner.id, machineId, sessionId: session.id, data: "encrypted" },
        });
        const held = `held-${randomUUID()}`;
        const claimed = `claimed-${randomUUID()}`;
        for (const localId of [held, claimed]) {
            await expect(enqueuePendingMessage({
                actorUserId: owner.id,
                sessionId: session.id,
                localId,
                ciphertext: "ciphertext",
                requestedAction: { v: 1, kind: localId === held ? "enqueue" : "send_now" },
            })).resolves.toMatchObject({ ok: true });
        }
        const presence = createSessionPublisherPresence();
        const socket = createFakeSocket({
            id: "terminal-handoff-socket",
            data: {
                clientType: "session-scoped",
                sessionScopedBinding: { sessionId: session.id, machineId, proof: "machine-access-key" },
            },
        });
        const binding = { accountId: owner.id, machineId, sessionId: session.id };
        await expect(presence.registerPublisher({
            socket,
            binding,
            completeActivitySnapshot: { state: "idle", activeCount: 0 },
        })).resolves.toMatchObject({ status: "registered" });
        const current = await presence.resolveCurrentPublisher({ socket, binding });
        if (current.status !== "current") throw new Error("expected current publisher");
        await expect(presence.touchPublisher({ socket })).resolves.toMatchObject({ status: "touched" });
        await expect(materializeNextPendingMessageForCurrentPublisher({
            actorUserId: owner.id,
            sessionId: session.id,
            deliveryTiming: "after_foreground_ready",
            foregroundState: "ready",
            trustedPublisherFence: { ...binding, publisherGeneration: current.publisherGeneration },
        })).resolves.toMatchObject({ ok: true, didMaterialize: true, message: { localId: claimed } });
        const connection = {
            connectionType: "session-scoped",
            socket: socket as unknown as Parameters<typeof sessionUpdateHandler>[1],
            userId: owner.id,
            sessionId: session.id,
        } as const;
        sessionUpdateHandler(owner.id, connection.socket, connection, { presence, binding });
        const handler = getSocketHandler(socket, "pending-delivery-accepted-v1");
        const settle = async (localId: string) => {
            const acknowledge = vi.fn();
            await handler({ v: 2, sessionId: session.id, localId, outcome: "handed_off" }, acknowledge);
            expect(acknowledge).toHaveBeenCalledTimes(1);
            return acknowledge.mock.calls[0]?.[0];
        };

        const before = await db.session.findUniqueOrThrow({
            where: { id: session.id },
            select: { seq: true, pendingVersion: true },
        });
        eventRouter.addConnection(owner.id, connection);
        try {
            await expect(settle(held)).resolves.toEqual({ ok: false, error: "not-materialized" });
            await db.sessionPendingMessage.update({
                where: { sessionId_localId: { sessionId: session.id, localId: held } },
                data: { deliveryState: "delivering" },
            });
            await expect(settle(held)).resolves.toEqual({ ok: false, error: "not-materialized" });
            await db.sessionPendingMessage.update({
                where: { sessionId_localId: { sessionId: session.id, localId: held } },
                data: { deliveryState: null },
            });

            const responses = await Promise.all([settle(claimed), settle(claimed)]);
            const finalState = { ok: true, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: before.pendingVersion + 1 };
            expect(responses).toEqual([
                { ...finalState, didResolve: true },
                { ...finalState, didResolve: false },
            ]);
            await expect(settle(claimed)).resolves.toEqual({ ...finalState, didResolve: false });
            expect(socket.emit.mock.calls.filter(([name]) => name === "update")).toEqual([[
                "update",
                expect.objectContaining({
                    body: expect.objectContaining({
                        t: "pending-changed",
                        sessionId: session.id,
                        pendingCount: finalState.pendingCount,
                        pendingVersion: finalState.pendingVersion,
                    }),
                }),
            ]]);
        } finally {
            eventRouter.removeConnection(owner.id, connection);
        }

        await expect(db.sessionPendingMessage.findMany({
            where: { sessionId: session.id },
            select: { localId: true, status: true },
        })).resolves.toEqual([{ localId: held, status: "queued" }]);
        await expect(db.sessionMessage.count({ where: { sessionId: session.id } })).resolves.toBe(0);
        await expect(db.session.findUniqueOrThrow({
            where: { id: session.id },
            select: { seq: true, pendingCount: true, pendingVersion: true, pendingActivationRequestId: true },
        })).resolves.toEqual({
            seq: before.seq,
            pendingCount: 1,
            pendingVersion: before.pendingVersion + 1,
            pendingActivationRequestId: null,
        });

        await expect(presence.closePublisher({ socket })).resolves.toMatchObject({ status: "closed" });
        await expect(materializeNextPendingMessageForCurrentPublisher({
            actorUserId: owner.id,
            sessionId: session.id,
            trustedPublisherFence: { ...binding, publisherGeneration: current.publisherGeneration },
            deliveryTiming: "after_foreground_ready",
            foregroundState: "ready",
        })).resolves.toEqual({ ok: false, error: "forbidden" });
    });

    it("uses current publisher acceptance to claim a second Send Now while the first settlement retries", async () => {
        harness.resetEnv({
            HAPPIER_DB_TX_MAX_RETRIES: "0",
            HAPPIER_DB_TX_MAX_WAIT_MS: "1000",
            HAPPIER_DB_TX_TIMEOUT_MS: "30000",
        });
        const owner = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}` },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                tag: `session-${randomUUID()}`,
                accountId: owner.id,
                metadata: "{}",
                metadataVersion: 0,
                agentState: null,
                agentStateVersion: 0,
            },
            select: { id: true },
        });
        const machineId = `machine-${randomUUID()}`;
        await db.machine.create({ data: { id: machineId, accountId: owner.id, metadata: "{}" } });
        await db.accessKey.create({
            data: { accountId: owner.id, machineId, sessionId: session.id, data: "encrypted" },
        });
        const localId = `pending-${randomUUID()}`;
        await enqueuePendingMessage({
            actorUserId: owner.id,
            sessionId: session.id,
            localId,
            ciphertext: "ciphertext",
            requestedAction: { v: 1, kind: "send_now" },
        });

        const presence = createSessionPublisherPresence();
        const socket = createFakeSocket({
            id: "transaction-unavailable-socket",
            data: {
                clientType: "session-scoped",
                sessionScopedBinding: {
                    sessionId: session.id,
                    machineId,
                    proof: "machine-access-key",
                },
            },
        });
        const binding = { accountId: owner.id, machineId, sessionId: session.id };
        await expect(presence.registerPublisher({
            socket,
            binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        })).resolves.toMatchObject({ status: "registered" });
        const current = await presence.resolveCurrentPublisher({ socket, binding });
        if (current.status !== "current") throw new Error("expected current publisher");
        const claimNext = () => materializeNextPendingMessageForCurrentPublisher({
            actorUserId: owner.id,
            sessionId: session.id,
            trustedPublisherFence: { ...binding, publisherGeneration: current.publisherGeneration },
            deliveryTiming: "after_foreground_ready",
            foregroundState: "active_steerable",
        });
        await expect(claimNext()).resolves.toMatchObject({
            ok: true, didMaterialize: true, message: { localId, providerAction: "interrupt_and_send" },
        });
        const connection = {
            connectionType: "session-scoped",
            socket,
            userId: owner.id,
            sessionId: session.id,
        } as any;
        await expect(authorizeSessionRelayPublish({
            socket: socket as any,
            connection,
            userId: owner.id,
            sessionId: session.id,
        })).resolves.toContain(owner.id);
        sessionUpdateHandler(owner.id, socket as any, connection, { presence, binding });
        const handler = getSocketHandler(socket, "pending-delivery-accepted-v1");
        const pendingBaseline = await db.sessionPendingMessage.findUniqueOrThrow({
            where: { sessionId_localId: { sessionId: session.id, localId } },
            select: { status: true, deliveryState: true },
        });

        let markHolderEntered!: () => void;
        const holderEntered = new Promise<void>((resolve) => { markHolderEntered = resolve; });
        let releaseHolder!: () => void;
        const holderRelease = new Promise<void>((resolve) => { releaseHolder = resolve; });
        const holder = inTx(async () => {
            markHolderEntered();
            await holderRelease;
        });
        await holderEntered;

        const overloadedAck = vi.fn();
        try {
            await expect(handler({ v: 1, sessionId: session.id, localId }, overloadedAck)).resolves.toBeUndefined();
            expect(overloadedAck).toHaveBeenCalledTimes(1);
            expect(overloadedAck).toHaveBeenCalledWith({
                ok: false,
                error: "transaction-unavailable",
                retryAfterMs: 1_000,
            });
        } finally {
            releaseHolder();
            await holder;
        }

        await expect(db.sessionPendingMessage.findUniqueOrThrow({
            where: { sessionId_localId: { sessionId: session.id, localId } },
            select: { status: true, deliveryState: true },
        })).resolves.toEqual(pendingBaseline);
        await expect(db.sessionMessage.count({ where: { sessionId: session.id, localId } })).resolves.toBe(0);

        const materialize = getSocketHandler(socket, "pending-materialize-next");
        const claimWithAcceptance = async (acceptedCustodyLocalIds: readonly string[], custodyLocalIds = [localId]) => {
            const ack = vi.fn();
            await materialize({
                sid: session.id, foregroundState: "active_steerable", deliveryState: "provider",
                deliveryTiming: "after_foreground_ready", custodyLocalIds, acceptedCustodyLocalIds,
            }, ack);
            expect(ack).toHaveBeenCalledTimes(1);
            return ack.mock.calls[0]?.[0];
        };
        const automaticLocalId = `automatic-${randomUUID()}`;
        await expect(enqueuePendingMessage({
            actorUserId: owner.id, sessionId: session.id, localId: automaticLocalId,
            ciphertext: "automatic-steer", requestedAction: { v: 1, kind: "steer_if_active" },
        })).resolves.toMatchObject({ ok: true });
        await expect(claimWithAcceptance([localId])).resolves.toMatchObject({
            ok: true, didMaterialize: false, deferredReason: "waiting_for_predecessor",
        });
        await expect(db.sessionPendingMessage.findUniqueOrThrow({
            where: { sessionId_localId: { sessionId: session.id, localId: automaticLocalId } },
        })).resolves.toMatchObject({ status: "queued", deliveryState: null });

        const secondLocalId = `pending-${randomUUID()}`;
        await expect(enqueuePendingMessage({
            actorUserId: owner.id,
            sessionId: session.id,
            localId: secondLocalId,
            ciphertext: "second-ciphertext",
            requestedAction: { v: 1, kind: "send_now" },
        })).resolves.toMatchObject({ ok: true });
        await expect(claimNext()).resolves.toMatchObject({
            ok: true, didMaterialize: true, message: { localId, providerAction: "interrupt_and_send" },
        });
        await expect(db.sessionPendingMessage.findUniqueOrThrow({
            where: { sessionId_localId: { sessionId: session.id, localId: secondLocalId } },
            select: { status: true, deliveryState: true },
        })).resolves.toEqual({ status: "queued", deliveryState: null });

        await expect(claimWithAcceptance(["unrelated-input"])).resolves.toEqual({
            ok: false, error: "invalid-params",
        });
        await expect(claimWithAcceptance(["unrelated-input"], [localId, "unrelated-input"])).resolves.toMatchObject({
            ok: true, didMaterialize: true, message: { localId },
            custodyDeliveryStatuses: [{ localId, deliveryStatus: { status: "delivering" } }],
        });
        await expect(claimWithAcceptance([localId])).resolves.toMatchObject({
            ok: true, didMaterialize: true, message: { localId: secondLocalId, providerAction: "interrupt_and_send" },
            custodyDeliveryStatuses: [{ localId, deliveryStatus: { status: "delivering" } }],
        });
        await expect(db.sessionMessage.count({ where: { sessionId: session.id, localId } })).resolves.toBe(0);

        const recoveredAck = vi.fn();
        await expect(handler({ v: 1, sessionId: session.id, localId }, recoveredAck)).resolves.toBeUndefined();
        expect(recoveredAck).toHaveBeenCalledTimes(1);
        expect(recoveredAck).toHaveBeenCalledWith(expect.objectContaining({ ok: true, didResolve: true }));
        await expect(db.sessionMessage.count({ where: { sessionId: session.id, localId } })).resolves.toBe(1);
        await expect(claimNext()).resolves.toMatchObject({
            ok: true, didMaterialize: true, message: { localId: secondLocalId, providerAction: "interrupt_and_send" },
        });
    });
});
