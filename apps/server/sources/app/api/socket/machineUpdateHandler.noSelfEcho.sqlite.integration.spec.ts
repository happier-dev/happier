import { randomUUID } from "node:crypto";
import type { Socket } from "socket.io";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { decodeBase64 } from "privacy-kit";
import {
    MACHINE_PLAIN_DATA_KEY_MARKER,
    encodePlainMachineStoredContent,
} from "@happier-dev/protocol/machines/machineStoredContent";
import {
    evaluateAccountStoredContentSocketCompatibility,
    writeAccountStoredContentCompatibilityForSocket,
} from "@/app/clientCompatibility/accountStoredContentCompatibility";
import { eventRouter, type ClientConnection } from "@/app/events/eventRouter";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createFakeSocket, getSocketHandler } from "../testkit/socketHarness";
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from "./machineSocketInstallationProof";
import { machineUpdateHandler } from "./machineUpdateHandler";

const machineUpdateHandlerOptions = {
    operationSocketBatchLimits: {
        ok: true as const,
        limits: { maxItems: 200, maxSerializedBytes: 524_288 },
    },
};

function make8KbDaemonState(tag: string): string {
    const entries: Record<string, string> = {};
    for (let i = 0; i < 64; i++) {
        entries[`provider_${i}`] = `${tag}_${"x".repeat(96)}_${i}`;
    }
    return encodePlainMachineStoredContent({
        status: "running",
        pid: 4242,
        httpPort: 3005,
        startedAt: 1_700_000_000_000,
        providerSettingsV1: entries,
    });
}

function make8KbMetadata(tag: string): string {
    const hostPad = `${tag}-${"m".repeat(5_800)}`;
    return encodePlainMachineStoredContent({
        host: hostPad,
        platform: "linux",
        happyCliVersion: "0.3.0",
        homeDir: "/home/perf-worker",
        happyHomeDir: "/home/perf-worker/.happier",
        displayName: `Perf Box ${tag}`,
    });
}

function wireJsonBytes(value: unknown): number {
    return Buffer.byteLength(JSON.stringify(value), "utf8");
}

describe("P2: Machine WebSocket no-self-echo, slim success ACK, and publish-once", () => {
    let harness: LightSqliteHarness;
    const activeConnections: Array<{ userId: string; connection: ClientConnection }> = [];

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "machine-update-p2-no-self-echo-",
            initAuth: false,
            initEncrypt: false,
        });
    }, 120_000);

    afterEach(() => {
        eventRouter.clearIo();
        for (const entry of activeConnections.splice(0)) {
            eventRouter.removeConnection(entry.userId, entry.connection);
        }
        vi.restoreAllMocks();
    });

    afterAll(async () => {
        await harness?.close();
    });

    function createTrackedSocket(params: {
        id: string;
        userId: string;
        clientType: "machine-scoped" | "user-scoped";
        machineId?: string;
        installationId?: string;
    }) {
        const emitted: Array<{ event: string; payload: unknown }> = [];
        const socket = createFakeSocket({
            id: params.id,
            data: {
                userId: params.userId,
                clientType: params.clientType,
                ...(params.machineId ? { machineId: params.machineId } : {}),
                ...(params.installationId
                    ? { [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: params.installationId }
                    : {}),
            },
        });
        socket.emit = vi.fn((event: string, payload: unknown) => {
            emitted.push({ event, payload });
            return true;
        }) as unknown as typeof socket.emit;
        writeAccountStoredContentCompatibilityForSocket(
            socket as unknown as Socket,
            evaluateAccountStoredContentSocketCompatibility({
                accountStoredContentCompatibility: { v: 1, protocolVersion: 4 },
            }),
        );
        const connection: ClientConnection = params.clientType === "machine-scoped"
            ? {
                connectionType: "machine-scoped",
                socket: socket as unknown as Socket,
                userId: params.userId,
                machineId: params.machineId!,
            }
            : {
                connectionType: "user-scoped",
                socket: socket as unknown as Socket,
                userId: params.userId,
            };
        eventRouter.addConnection(params.userId, connection);
        activeConnections.push({ userId: params.userId, connection });
        return { socket, connection, emitted };
    }

    async function seedPlainMachine() {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const installationId = randomUUID();
        const initialMetadata = make8KbMetadata("init");
        const initialState = make8KbDaemonState("init");
        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                active: true,
                installationId,
                metadata: initialMetadata,
                metadataVersion: 0,
                daemonState: initialState,
                daemonStateVersion: 0,
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            },
        });
        return { account, machine, installationId, initialMetadata, initialState };
    }

    it("eliminates sender self-echo and ACK payload echo on 8 KB machine-update-state while preserving observer delivery and version-mismatch recovery", async () => {
        const { account, machine, installationId } = await seedPlainMachine();
        const daemon = createTrackedSocket({
            id: `daemon-${machine.id}`,
            userId: account.id,
            clientType: "machine-scoped",
            machineId: machine.id,
            installationId,
        });
        const uiObserver = createTrackedSocket({
            id: `ui-${account.id}`,
            userId: account.id,
            clientType: "user-scoped",
        });

        machineUpdateHandler(account.id, daemon.socket as unknown as Socket, machineUpdateHandlerOptions);

        const nextState = make8KbDaemonState("v1");
        const request = {
            machineId: machine.id,
            daemonState: nextState,
            expectedVersion: 0,
            expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        };
        const ack = vi.fn();
        await getSocketHandler(daemon.socket, "machine-update-state")(request, ack);

        expect(ack).toHaveBeenCalledTimes(1);
        const ackPayload = ack.mock.calls[0]?.[0];
        const senderUpdateMachineFrames = daemon.emitted.filter(
            (frame) => frame.event === "update" && (frame.payload as { body?: { t?: string } })?.body?.t === "update-machine",
        );
        const observerUpdateMachineFrames = uiObserver.emitted.filter(
            (frame) => frame.event === "update" && (frame.payload as { body?: { t?: string } })?.body?.t === "update-machine",
        );

        const metrics = {
            event: "machine-update-state",
            payloadBytes: Buffer.byteLength(nextState, "utf8"),
            clientToServerBytes: wireJsonBytes(request),
            serverToSenderAckBytes: wireJsonBytes(ackPayload),
            serverToSenderEchoFrames: senderUpdateMachineFrames.length,
            serverToSenderEchoBytes: senderUpdateMachineFrames.reduce((sum, f) => sum + wireJsonBytes(f.payload), 0),
            serverToSenderTotalBytes: wireJsonBytes(ackPayload)
                + senderUpdateMachineFrames.reduce((sum, f) => sum + wireJsonBytes(f.payload), 0),
            serverToObserverFrames: observerUpdateMachineFrames.length,
            serverToObserverBytes: observerUpdateMachineFrames.reduce((sum, f) => sum + wireJsonBytes(f.payload), 0),
        };
        console.info("W60_P2_WIRE_METRICS", JSON.stringify(metrics));

        // 1. Sender receives 0 self-echo update-machine frames; UI observer still receives 1.
        expect(senderUpdateMachineFrames).toHaveLength(0);
        expect(observerUpdateMachineFrames).toHaveLength(1);
        expect((observerUpdateMachineFrames[0]!.payload as any).body).toMatchObject({
            t: "update-machine",
            machineId: machine.id,
            daemonState: { value: nextState, version: 1 },
        });

        // 2. Success ACK carries only { result: "success", version: 1 } with NO echoed daemonState.
        expect(ackPayload).toEqual({ result: "success", version: 1 });
        expect(ackPayload).not.toHaveProperty("daemonState");

        // 3. Re-publishing identical state is a no-op: 0 broadcasts, version stays 1, slim ACK.
        daemon.emitted.length = 0;
        uiObserver.emitted.length = 0;
        const noopAck = vi.fn();
        await getSocketHandler(daemon.socket, "machine-update-state")({
            machineId: machine.id,
            daemonState: nextState,
            expectedVersion: 1,
            expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        }, noopAck);
        expect(noopAck).toHaveBeenCalledWith({ result: "success", version: 1 });
        expect(daemon.emitted).toHaveLength(0);
        expect(uiObserver.emitted).toHaveLength(0);

        // 4. Stale expectedVersion still returns full authoritative daemonState for conflict recovery.
        const conflictAck = vi.fn();
        await getSocketHandler(daemon.socket, "machine-update-state")({
            machineId: machine.id,
            daemonState: make8KbDaemonState("stale"),
            expectedVersion: 0,
            expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        }, conflictAck);
        expect(conflictAck).toHaveBeenCalledWith({
            result: "version-mismatch",
            version: 1,
            daemonState: nextState,
        });
    });

    it("eliminates sender self-echo, ACK payload echo, and unchanged re-publish on 8 KB machine-update-metadata while preserving observer delivery and version-mismatch recovery", async () => {
        const { account, machine, installationId } = await seedPlainMachine();
        const daemon = createTrackedSocket({
            id: `daemon-meta-${machine.id}`,
            userId: account.id,
            clientType: "machine-scoped",
            machineId: machine.id,
            installationId,
        });
        const uiObserver = createTrackedSocket({
            id: `ui-meta-${account.id}`,
            userId: account.id,
            clientType: "user-scoped",
        });

        machineUpdateHandler(account.id, daemon.socket as unknown as Socket, machineUpdateHandlerOptions);

        const nextMetadata = make8KbMetadata("v1");
        const request = {
            machineId: machine.id,
            metadata: nextMetadata,
            expectedVersion: 0,
            expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        };
        const ack = vi.fn();
        await getSocketHandler(daemon.socket, "machine-update-metadata")(request, ack);

        expect(ack).toHaveBeenCalledTimes(1);
        const ackPayload = ack.mock.calls[0]?.[0];
        const senderUpdateMachineFrames = daemon.emitted.filter(
            (frame) => frame.event === "update" && (frame.payload as { body?: { t?: string } })?.body?.t === "update-machine",
        );
        const observerUpdateMachineFrames = uiObserver.emitted.filter(
            (frame) => frame.event === "update" && (frame.payload as { body?: { t?: string } })?.body?.t === "update-machine",
        );

        const metrics = {
            event: "machine-update-metadata",
            payloadBytes: Buffer.byteLength(nextMetadata, "utf8"),
            clientToServerBytes: wireJsonBytes(request),
            serverToSenderAckBytes: wireJsonBytes(ackPayload),
            serverToSenderEchoFrames: senderUpdateMachineFrames.length,
            serverToSenderEchoBytes: senderUpdateMachineFrames.reduce((sum, f) => sum + wireJsonBytes(f.payload), 0),
            serverToSenderTotalBytes: wireJsonBytes(ackPayload)
                + senderUpdateMachineFrames.reduce((sum, f) => sum + wireJsonBytes(f.payload), 0),
            serverToObserverFrames: observerUpdateMachineFrames.length,
            serverToObserverBytes: observerUpdateMachineFrames.reduce((sum, f) => sum + wireJsonBytes(f.payload), 0),
        };
        console.info("W60_P2_WIRE_METRICS", JSON.stringify(metrics));

        // 1. Sender receives 0 self-echo update-machine frames; UI observer still receives 1.
        expect(senderUpdateMachineFrames).toHaveLength(0);
        expect(observerUpdateMachineFrames).toHaveLength(1);
        expect((observerUpdateMachineFrames[0]!.payload as any).body).toMatchObject({
            t: "update-machine",
            machineId: machine.id,
            metadata: { value: nextMetadata, version: 1 },
        });

        // 2. Success ACK carries only { result: "success", version: 1 } with NO echoed metadata.
        expect(ackPayload).toEqual({ result: "success", version: 1 });
        expect(ackPayload).not.toHaveProperty("metadata");

        // 3. Re-publishing identical metadata (including reordered JSON keys) is a no-op: 0 broadcasts, version stays 1.
        const cursorAfterWrite = (await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { seq: true } })).seq;
        daemon.emitted.length = 0;
        uiObserver.emitted.length = 0;
        const reorderedEquivalentMetadata = encodePlainMachineStoredContent({
            displayName: `Perf Box v1`,
            happyHomeDir: "/home/perf-worker/.happier",
            homeDir: "/home/perf-worker",
            happyCliVersion: "0.3.0",
            platform: "linux",
            host: `v1-${"m".repeat(5_800)}`,
        });
        expect(reorderedEquivalentMetadata).not.toBe(nextMetadata);
        const noopAck = vi.fn();
        await getSocketHandler(daemon.socket, "machine-update-metadata")({
            machineId: machine.id,
            metadata: reorderedEquivalentMetadata,
            expectedVersion: 1,
            expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        }, noopAck);
        expect(noopAck).toHaveBeenCalledWith({ result: "success", version: 1 });
        expect(daemon.emitted).toHaveLength(0);
        expect(uiObserver.emitted).toHaveLength(0);
        expect((await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { seq: true } })).seq)
            .toBe(cursorAfterWrite);

        // 4. Stale expectedVersion still returns full authoritative metadata for conflict recovery.
        const conflictAck = vi.fn();
        await getSocketHandler(daemon.socket, "machine-update-metadata")({
            machineId: machine.id,
            metadata: make8KbMetadata("stale"),
            expectedVersion: 0,
            expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        }, conflictAck);
        expect(conflictAck).toHaveBeenCalledWith({
            result: "version-mismatch",
            version: 1,
            metadata: nextMetadata,
        });
    });

    it("delivers UI-initiated machine-update-metadata to the daemon and peer UIs without echoing back to the editing UI socket", async () => {
        const { account, machine, installationId } = await seedPlainMachine();
        const editingUi = createTrackedSocket({
            id: `ui-editor-${account.id}`,
            userId: account.id,
            clientType: "user-scoped",
        });
        const peerUi = createTrackedSocket({
            id: `ui-peer-${account.id}`,
            userId: account.id,
            clientType: "user-scoped",
        });
        const daemon = createTrackedSocket({
            id: `daemon-receiver-${machine.id}`,
            userId: account.id,
            clientType: "machine-scoped",
            machineId: machine.id,
            installationId,
        });

        machineUpdateHandler(account.id, editingUi.socket as unknown as Socket, machineUpdateHandlerOptions);

        const nextMetadata = make8KbMetadata("ui-edit");
        const ack = vi.fn();
        await getSocketHandler(editingUi.socket, "machine-update-metadata")({
            machineId: machine.id,
            metadata: nextMetadata,
            expectedVersion: 0,
            expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        }, ack);

        expect(ack).toHaveBeenCalledWith({ result: "success", version: 1 });
        const countUpdateMachine = (emitted: Array<{ event: string; payload: unknown }>) =>
            emitted.filter((f) => f.event === "update" && (f.payload as any)?.body?.t === "update-machine").length;
        expect(countUpdateMachine(editingUi.emitted)).toBe(0);
        expect(countUpdateMachine(peerUi.emitted)).toBe(1);
        expect(countUpdateMachine(daemon.emitted)).toBe(1);
    });

    it("delivers shared Machine state and metadata updates to a grantee without sender echo or outsider delivery", async () => {
        const { account: owner, machine, installationId } = await seedPlainMachine();
        const grantee = await db.account.create({ data: { encryptionMode: "plain" } });
        const outsider = await db.account.create({ data: { encryptionMode: "plain" } });
        // Shared content uses the published schema; private provider settings are not a grant fixture.
        await db.machine.update({ where: { id: machine.id }, data: {
            daemonState: encodePlainMachineStoredContent({ status: "running" }),
        } });
        await db.machineGrant.create({ data: {
            machineId: machine.id, principalKind: "account", accountId: grantee.id,
            accessLevel: "view", createdByAccountId: owner.id,
        } });
        const daemon = createTrackedSocket({ id: `shared-daemon-${machine.id}`, userId: owner.id,
            clientType: "machine-scoped", machineId: machine.id, installationId });
        const observer = createTrackedSocket({ id: `shared-observer-${grantee.id}`, userId: grantee.id,
            clientType: "user-scoped" });
        const unrelated = createTrackedSocket({ id: `unrelated-${outsider.id}`, userId: outsider.id,
            clientType: "user-scoped" });
        machineUpdateHandler(owner.id, daemon.socket as unknown as Socket, machineUpdateHandlerOptions);
        machineUpdateHandler(outsider.id, unrelated.socket as unknown as Socket, machineUpdateHandlerOptions);
        const machineUpdates = (frames: Array<{ event: string; payload: unknown }>) => frames.filter(
            frame => frame.event === "update"
                && (frame.payload as { body?: { t?: string } })?.body?.t === "update-machine",
        );
        const metadata = make8KbMetadata("shared-update");
        const refusedAck = vi.fn();
        await getSocketHandler(unrelated.socket, "machine-update-metadata")({ machineId: machine.id,
            metadata, expectedVersion: 0, expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER }, refusedAck);
        expect(refusedAck).toHaveBeenCalledWith({ result: "error", message: "Forbidden" });

        for (const update of [
            { event: "machine-update-state", field: "daemonState", value: encodePlainMachineStoredContent({ status: "running", pid: 4321 }) },
            { event: "machine-update-metadata", field: "metadata", value: metadata },
        ] as const) {
            daemon.emitted.length = 0;
            observer.emitted.length = 0;
            unrelated.emitted.length = 0;
            const ack = vi.fn();
            await getSocketHandler(daemon.socket, update.event)({ machineId: machine.id,
                [update.field]: update.value, expectedVersion: 0,
                expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER }, ack);
            expect(ack).toHaveBeenCalledWith({ result: "success", version: 1 });
            expect(machineUpdates(daemon.emitted)).toHaveLength(0);
            expect(machineUpdates(observer.emitted)).toHaveLength(1);
            expect(machineUpdates(observer.emitted)[0]!.payload).toMatchObject({ body: {
                t: "update-machine", machineId: machine.id, [update.field]: { value: update.value, version: 1 },
            } });
            expect(machineUpdates(unrelated.emitted)).toHaveLength(0);
        }
    });

    it("uses Socket.IO room except(senderSocket.id) in adapter/room fanout mode for both state and metadata updates", async () => {
        const { account, machine, installationId } = await seedPlainMachine();
        const daemon = createTrackedSocket({
            id: `room-sender-${machine.id}`,
            userId: account.id,
            clientType: "machine-scoped",
            machineId: machine.id,
            installationId,
        });

        const roomEmits: Array<{ rooms: string | string[]; excluded: string[]; event: string; payload: unknown }> = [];
        const makeOperator = (rooms: string | string[], excluded: string[] = []) => ({
            except(target: string | string[]) {
                const next = [...excluded, ...(Array.isArray(target) ? target : [target])];
                return makeOperator(rooms, next);
            },
            emit(event: string, payload: unknown) {
                roomEmits.push({ rooms, excluded, event, payload });
                return true;
            },
            disconnectSockets() {},
        });
        eventRouter.setIo({
            to(rooms: string | string[]) {
                return makeOperator(rooms);
            },
        } as any);

        machineUpdateHandler(account.id, daemon.socket as unknown as Socket, machineUpdateHandlerOptions);

        const stateAck = vi.fn();
        await getSocketHandler(daemon.socket, "machine-update-state")({
            machineId: machine.id,
            daemonState: make8KbDaemonState("room-v1"),
            expectedVersion: 0,
            expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        }, stateAck);
        expect(stateAck).toHaveBeenCalledWith({ result: "success", version: 1 });

        const metaAck = vi.fn();
        await getSocketHandler(daemon.socket, "machine-update-metadata")({
            machineId: machine.id,
            metadata: make8KbMetadata("room-v1"),
            expectedVersion: 0,
            expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        }, metaAck);
        expect(metaAck).toHaveBeenCalledWith({ result: "success", version: 1 });

        const updateMachineRoomEmits = roomEmits.filter(
            (call) => call.event === "update" && (call.payload as any)?.body?.t === "update-machine",
        );
        expect(updateMachineRoomEmits).toHaveLength(2);
        for (const call of updateMachineRoomEmits) {
            expect(call.excluded).toContain(daemon.socket.id);
        }
    });
});
