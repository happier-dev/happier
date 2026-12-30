import { randomUUID } from 'node:crypto';
import { Server, type BroadcastOperator, type Socket } from 'socket.io';
import { ClusterAdapter } from 'socket.io-adapter';
import { z } from 'zod';

const QUERY_EVENT = 'happier:socket-room:query:v1';
const RESPONSE_PREFIX = 'happier:socket-room:response:';
const JOIN_EVENT = 'happier:socket-room:joined:v1';
const joinedSchema = z.object({ room: z.string().refine(room => room.startsWith('rpc:') || room.startsWith('machine:')) }).strict();
const roomJoinSubscribers = new WeakMap<object, Map<string, Set<() => void>>>();

/** Hints only: joining a room grants no new authority to its subscribers. */
export function subscribeToSocketRoomJoins(io: object, room: string, listener: () => void): () => void {
    let rooms = roomJoinSubscribers.get(io);
    if (!rooms) { rooms = new Map(); roomJoinSubscribers.set(io, rooms); }
    let listeners = rooms.get(room);
    if (!listeners) { listeners = new Set(); rooms.set(room, listeners); }
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
        if (listeners.size === 0) rooms.delete(room);
    };
}
const roomSelectionSchema = z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]);
const querySchema = z.object({
    room: roomSelectionSchema,
    responseEvent: z.string().regex(/^happier:socket-room:response:[0-9a-f-]{36}$/),
}).strict();
const answerSchema = z.object({
    room: roomSelectionSchema,
    sockets: z.array(z.object({ id: z.string().min(1), data: z.record(z.string(), z.unknown()) }).strict()),
}).strict();

export interface SocketRoomCarrier {
    readonly data?: unknown;
}

interface SocketRoomOperator {
    fetchSockets(): Promise<readonly SocketRoomCarrier[]>;
    timeout?(ms: number): SocketRoomOperator;
}

export interface SocketRoomDiscoveryServer {
    in(room: string | string[]): SocketRoomOperator;
}

export interface SocketRoomSnapshot {
    readonly sockets: readonly SocketRoomCarrier[];
    readonly complete: boolean;
    readonly error?: unknown;
}

export function hasLocalSocketRoom(io: Server, room: string | string[]): boolean {
    const rooms = io.sockets.adapter.rooms;
    if (typeof room === 'string') {
        const members = rooms.get(room);
        return members !== undefined && members.size > 0;
    }
    for (const selected of room) {
        const members = rooms.get(selected);
        if (members !== undefined && members.size > 0) return true;
    }
    return false;
}

export function readLocalSocketRoom(io: Server, room: string | string[]): Socket[] {
    const rooms = io.sockets.adapter.rooms;
    const sockets = io.sockets.sockets;
    if (typeof room === 'string') {
        const ids = rooms.get(room);
        if (!ids || ids.size === 0) return [];
        const result: Socket[] = [];
        for (const id of ids) {
            const socket = sockets.get(id);
            if (socket?.connected) result.push(socket);
        }
        return result;
    }
    if (room.length === 0) return [];
    const seen = new Set<string>();
    const result: Socket[] = [];
    for (const selected of room) {
        const ids = rooms.get(selected);
        if (!ids || ids.size === 0) continue;
        for (const id of ids) {
            if (seen.has(id)) continue;
            seen.add(id);
            const socket = sockets.get(id);
            if (socket?.connected) result.push(socket);
        }
    }
    return result;
}

function notifySocketRoomJoin(io: Server, room: string): void {
    for (const listener of roomJoinSubscribers.get(io)?.get(room) ?? []) listener();
}

export function publishSocketRoomJoin(io: Server, room: string): void {
    notifySocketRoomJoin(io, room);
    if (io.sockets.adapter instanceof ClusterAdapter) io.serverSideEmit(JOIN_EVENT, { room });
}

/** Positive replies supplement the adapter census; they never establish absence or uniqueness. */
export function registerSocketRoomDiscovery(io: Server): void {
    io.sockets.adapter.on('join-room', (room: string) => {
        // Machine rooms publish their hint once the daemon's connect is admitted.
        if (room.startsWith('rpc:')) publishSocketRoomJoin(io, room);
    });
    io.on(JOIN_EVENT, (raw: unknown) => {
        const subscribers = roomJoinSubscribers.get(io);
        if (!subscribers || subscribers.size === 0) return;
        const joined = joinedSchema.safeParse(raw);
        if (joined.success) notifySocketRoomJoin(io, joined.data.room);
    });
    io.on(QUERY_EVENT, (raw: unknown) => {
        // O(1) local room pre-check avoids Zod + regex parsing on the N-1 pods
        // that hold no local sockets in the queried room(s).
        if (typeof raw !== 'object' || raw === null) return;
        const rawRoom = (raw as { room?: unknown }).room;
        if (typeof rawRoom === 'string') {
            if (!hasLocalSocketRoom(io, rawRoom)) return;
        } else if (Array.isArray(rawRoom)) {
            let anyLocal = false;
            for (const selected of rawRoom) {
                if (typeof selected === 'string' && hasLocalSocketRoom(io, selected)) {
                    anyLocal = true;
                    break;
                }
            }
            if (!anyLocal) return;
        } else {
            return;
        }
        const query = querySchema.safeParse(raw);
        if (!query.success) return;
        const { room, responseEvent } = query.data;
        const sockets = readLocalSocketRoom(io, room).map(socket => ({ id: socket.id, data: socket.data }));
        // Empty peers add no positive evidence; the original census owns negative facts.
        if (sockets.length > 0) io.serverSideEmit(responseEvent, { room, sockets });
    });
}

function remoteCarrier(io: Server, details: z.infer<typeof answerSchema>['sockets'][number]) {
    // Socket.IO declares BroadcastOperator publicly but does not export its constructor
    // at runtime. Obtain that same constructor from its public room operator, keeping
    // exact-socket ACK/cancellation semantics in Socket.IO rather than reimplementing them.
    const Operator = io.to(details.id).constructor as typeof BroadcastOperator;
    const operator = new Operator(io.sockets.adapter, new Set([details.id]), new Set(), { expectSingleResponse: true });
    return { ...details, timeout: operator.timeout.bind(operator) };
}

/**
 * The original fetch owns completion and its unchanged deadline, including replies from older
 * servers. Current peers additionally stream their room members, since ClusterAdapter discards
 * accumulated fetchSockets replies on timeout. No failed census can prove a negative fact.
 */
export async function readSocketRoomSnapshot(params: Readonly<{
    io: SocketRoomDiscoveryServer;
    room: string | string[];
    timeoutMs?: number;
    acceptPartial?: (sockets: readonly SocketRoomCarrier[]) => Promise<boolean>;
    /**
     * When true (and no `acceptPartial` predicate is provided), the caller can
     * only act on a complete adapter census and would discard any partial
     * streaming reply, so skip the redundant cluster-wide `QUERY_EVENT` broadcast.
     */
    requireComplete?: boolean;
    /**
     * When true, the caller already evaluated local room members before calling
     * `readSocketRoomSnapshot`, avoiding a duplicate initial `acceptPartial` pass.
     */
    skipInitialLocalAccept?: boolean;
}>): Promise<SocketRoomSnapshot> {
    const { io, room } = params;
    const query = io.in(room);
    const fetch = () => typeof params.timeoutMs === 'number' && params.timeoutMs > 0 && query.timeout
        ? query.timeout(params.timeoutMs).fetchSockets() : query.fetchSockets();
    // Minimal adapter consumers can still use the existing fetch contract. The product
    // Socket.IO Server installs the streaming responder at its composition root.
    if (!(io instanceof Server) || !(io.sockets.adapter instanceof ClusterAdapter)) {
        return { sockets: await fetch(), complete: true };
    }
    if (params.requireComplete === true && !params.acceptPartial) {
        try {
            return { sockets: await fetch(), complete: true };
        } catch (error) {
            return { sockets: [], complete: false, error };
        }
    }

    const sockets = new Map<string, SocketRoomCarrier>(readLocalSocketRoom(io, room).map(socket => [socket.id, socket]));
    if (params.acceptPartial && !params.skipInitialLocalAccept && sockets.size > 0) {
        const localSnapshot = [...sockets.values()];
        if (await params.acceptPartial(localSnapshot)) {
            return { sockets: localSnapshot, complete: false };
        }
    }
    const responseEvent = `${RESPONSE_PREFIX}${randomUUID()}`;
    let pending = Promise.resolve();
    let onAnswer: ((raw: unknown) => void) | undefined;
    try {
        return await new Promise<SocketRoomSnapshot>((resolve, reject) => {
            let settled = false;
            const finish = (snapshot: SocketRoomSnapshot) => {
                if (settled) return;
                settled = true;
                resolve(snapshot);
            };
            onAnswer = raw => {
                if (settled) return;
                const answer = answerSchema.safeParse(raw);
                if (!answer.success) return;
                const sameRooms = typeof room === 'string' ? answer.data.room === room
                    : Array.isArray(answer.data.room) && answer.data.room.length === room.length
                        && room.every((selected, index) => answer.data.room[index] === selected);
                if (!sameRooms) return;
                for (const details of answer.data.sockets) sockets.set(details.id, remoteCarrier(io, details));
                pending = pending.then(async () => {
                    if (!settled && params.acceptPartial) {
                        const currentSnapshot = [...sockets.values()];
                        if (await params.acceptPartial(currentSnapshot)) {
                            finish({ sockets: currentSnapshot, complete: false });
                        }
                    }
                }).catch(reject);
            };
            io.on(responseEvent, onAnswer);
            void fetch().then(
                result => pending.then(() => finish({ sockets: result, complete: true })),
                error => pending.then(() => finish({ sockets: [...sockets.values()], complete: false, error })),
            ).catch(reject);
            io.serverSideEmit(QUERY_EVENT, { room, responseEvent });
        });
    } finally {
        if (onAnswer) io.off(responseEvent, onAnswer);
    }
}
