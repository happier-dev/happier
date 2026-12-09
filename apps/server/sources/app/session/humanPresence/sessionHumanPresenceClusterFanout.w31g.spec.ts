import { EventEmitter } from "node:events";
import type { Server, Socket } from "socket.io";
import { ClusterAdapter } from "socket.io-adapter";
import { describe, expect, it, vi } from "vitest";

import {
    createSessionHumanPresenceService,
    notifySessionHumanPresenceAccessChanged,
    SESSION_HUMAN_PRESENCE_ACCESS_CHANGED_SERVER_EVENT,
} from "./sessionHumanPresenceService";
import { sessionHumanPresenceRoom } from "./sessionHumanPresenceRooms";

class FakeClusterAdapter extends ClusterAdapter {
    public constructor(nsp: unknown) {
        super(nsp as never);
    }
    public override doPublish(): Promise<string> {
        return Promise.resolve("");
    }
    public override doPublishResponse(): Promise<void> {
        return Promise.resolve();
    }
    public override serverCount(): Promise<number> {
        return Promise.resolve(50);
    }
}

function createFakeClusterServer(params: Readonly<{ localRooms?: ReadonlyMap<string, Set<string>> }> = {}) {
    const emitter = new EventEmitter();
    const fetchSockets = vi.fn(async () => []);
    const serverSideEmit = vi.fn();
    const rooms = new Map<string, Set<string>>(params.localRooms ?? []);
    const fakeNsp = { name: "/", server: { opts: {} }, sockets: new Map<string, Socket>() };
    const adapter = new FakeClusterAdapter(fakeNsp as never);
    // Replace internal rooms map with controlled room state.
    for (const [room, ids] of rooms) {
        adapter.rooms.set(room, new Set(ids));
    }
    const io = Object.assign(emitter, {
        sockets: {
            adapter,
            sockets: fakeNsp.sockets,
        },
        in: vi.fn(() => ({ fetchSockets })),
        to: vi.fn(() => ({ emit: vi.fn() })),
        serverSideEmit,
    });
    return { io: io as unknown as Server, fetchSockets, serverSideEmit, adapter };
}

async function flushMicrotasks(): Promise<void> {
    for (let i = 0; i < 6; i += 1) {
        await Promise.resolve();
    }
}

describe("sessionHumanPresenceService multi-replica fan-out cost contracts (W31-G)", () => {
    it("skips cluster fetchSockets on pods with zero local sockets in the room when a cluster access change arrives", async () => {
        const sessionId = "sess-cluster-fanout-1";
        const room = sessionHumanPresenceRoom(sessionId);

        const emptyPodA = createFakeClusterServer();
        const emptyPodB = createFakeClusterServer();
        const localSocket = { id: "sock-viewer-1", data: { clientType: "user-scoped", userId: "acct-1" } } as unknown as Socket;
        const activePod = createFakeClusterServer({
            localRooms: new Map([[room, new Set([localSocket.id])]]),
        });
        activePod.io.sockets.sockets.set(localSocket.id, localSocket);

        const onEmptyPodAAccessChanged = vi.fn();
        const onEmptyPodBAccessChanged = vi.fn();
        const onActivePodAccessChanged = vi.fn();

        const serviceA = createSessionHumanPresenceService({
            io: emptyPodA.io,
            clusterAccessChangePublicationEnabled: true,
            onSessionAccessChanged: onEmptyPodAAccessChanged,
        });
        const serviceB = createSessionHumanPresenceService({
            io: emptyPodB.io,
            clusterAccessChangePublicationEnabled: true,
            onSessionAccessChanged: onEmptyPodBAccessChanged,
        });
        const serviceActive = createSessionHumanPresenceService({
            io: activePod.io,
            clusterAccessChangePublicationEnabled: true,
            onSessionAccessChanged: onActivePodAccessChanged,
        });

        try {
            // Simulate cluster-wide access change broadcast received by all pods.
            const payload = { v: 1, sessionId };
            emptyPodA.io.emit(SESSION_HUMAN_PRESENCE_ACCESS_CHANGED_SERVER_EVENT, payload);
            emptyPodB.io.emit(SESSION_HUMAN_PRESENCE_ACCESS_CHANGED_SERVER_EVENT, payload);
            activePod.io.emit(SESSION_HUMAN_PRESENCE_ACCESS_CHANGED_SERVER_EVENT, payload);

            await flushMicrotasks();

            // Local non-presence live-access owners still receive the transition on every pod.
            expect(onEmptyPodAAccessChanged).toHaveBeenCalledWith(sessionId);
            expect(onEmptyPodBAccessChanged).toHaveBeenCalledWith(sessionId);
            expect(onActivePodAccessChanged).toHaveBeenCalledWith(sessionId);

            // Empty pods MUST NOT trigger cluster-wide fetchSockets storms.
            expect(emptyPodA.fetchSockets).toHaveBeenCalledTimes(0);
            expect(emptyPodB.fetchSockets).toHaveBeenCalledTimes(0);

            // Only the pod holding local sockets in the room projects it.
            expect(activePod.fetchSockets).toHaveBeenCalledTimes(1);
        } finally {
            serviceA.close();
            serviceB.close();
            serviceActive.close();
        }
    });

    it("skips local fetchSockets on the publishing pod when it has zero local sockets and cluster publication notifies peers", async () => {
        const sessionId = "sess-cluster-origin-empty";
        const originPod = createFakeClusterServer();
        const onOriginAccessChanged = vi.fn();

        const service = createSessionHumanPresenceService({
            io: originPod.io,
            clusterAccessChangePublicationEnabled: true,
            onSessionAccessChanged: onOriginAccessChanged,
        });

        try {
            notifySessionHumanPresenceAccessChanged({ sessionId });
            await flushMicrotasks();

            expect(onOriginAccessChanged).toHaveBeenCalledWith(sessionId);
            expect(originPod.serverSideEmit).toHaveBeenCalledTimes(1);
            expect(originPod.fetchSockets).toHaveBeenCalledTimes(0);
        } finally {
            service.close();
        }
    });

    it("still triggers cluster fetchSockets when a local viewer disconnects from the last local socket so remote viewers update", async () => {
        const sessionId = "sess-cluster-disconnect-last";
        const podA = createFakeClusterServer();
        const service = createSessionHumanPresenceService({
            io: podA.io,
            clusterAccessChangePublicationEnabled: true,
        });

        try {
            const disconnectedSocket = {
                id: "sock-leaving-1",
                data: {},
            } as unknown as Socket;
            service.disconnected(disconnectedSocket, [{ sessionId }]);
            await flushMicrotasks();

            // Local room is now empty on podA, but remote pods may still have viewers.
            expect(podA.fetchSockets).toHaveBeenCalledTimes(1);
        } finally {
            service.close();
        }
    });
});
