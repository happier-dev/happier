import { createHash, randomUUID } from "node:crypto";

import { PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, PeerTcpTunnelRelayEnvelopeSchema, type PeerTcpTunnelRelayEnvelope } from '@happier-dev/protocol/machines/peer/mediation/tunnel/relay';
import type { Redis } from "ioredis";
import type { Server, Socket } from "socket.io";

import { getMachineSocketRoom, getSocketRooms } from "@/app/api/socketRooms";
import { readLocalSocketRoom, readSocketRoomSnapshot } from '@/app/api/socket/socketRoomDiscovery';
import type { MachineSocketOwnerSnapshot } from '@/app/api/socket/machineSocketOwnershipRegistry';

const ATTACH_EVENT = "happier:peer-tunnel:attach:v2";
const DETACH_EVENT = "happier:peer-tunnel:detach:v2";
const FRAME_EVENT = "happier:peer-tunnel:frame:v1";
const DISCONNECT_EVENT = "happier:peer-tunnel:disconnect:v2";
const RESPONSE_PREFIX = 'happier:peer-tunnel:response:';
const REDIS_GRANT_KEY_PREFIX = "peer-tunnel-relay-grant:v1:";
const FETCH_SOCKETS_TIMEOUT_MS = 5_000;
const REDIS_GRANT_ADMISSION_TIMEOUT_MS = 2_000;
const COMMIT_RELAY_GRANT_CLAIM_SCRIPT = [
    "if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end",
    "redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[3], 'XX')",
    "return 1",
].join(" ");
const RELEASE_RELAY_GRANT_CLAIM_SCRIPT =
    "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end";

type AttachRequest = Readonly<{
    attachmentId: string;
    ownerRouteId: string;
    accountId: string;
    tunnelKey: string;
    machineId: string;
    machineSocketId: string;
    expectedInstallationId?: string;
}>;

type AttachResponse =
    | Readonly<{ status: "attached" }>
    | Readonly<{ status: "not_local" | "rejected" }>;

type DetachRequest = Readonly<{
    attachmentId: string;
    ownerRouteId: string;
    targetRouteId?: string;
}>;

type FrameMessage = Readonly<{
    attachmentId: string;
    ownerRouteId: string;
    machineSocketId: string;
    envelope: PeerTcpTunnelRelayEnvelope;
}>;

type DisconnectMessage = Readonly<{
    attachmentId: string;
    ownerRouteId: string;
}>;

type OwnerAttachment = Readonly<{
    attachmentId: string;
    ownerRouteId: string;
    machineSocketId: string;
    local: boolean;
    machineRouteId?: string;
    onMachineEnvelope(envelope: PeerTcpTunnelRelayEnvelope, machineSocketId: string): void | Promise<void>;
    onMachineDisconnect(): void | Promise<void>;
}>;

type MachineAttachment = Readonly<{
    request: AttachRequest;
    socket: Socket;
}>;

type MachineSocketAttachmentMembership = Readonly<{
    attachmentIds: Set<string>;
    onDisconnect(): void;
}>;

type RedisProvisionalRelayGrantClaim = Readonly<{
    key: string;
    provisionalValue: string;
    expiresAt: number;
}>;

export type PeerTcpTunnelRelayCoordinatorConfig =
    | Readonly<{ mode: "memory" }>
    | Readonly<{
        mode: "redis";
        createRelayAdmissionRedis: () => Redis;
        readMachineSocketOwner(identity: Readonly<{ accountId: string; machineId: string }>): Promise<MachineSocketOwnerSnapshot | null>;
    }>;

export type PeerTcpTunnelRelayAdmissionResult =
    | Readonly<{ status: "attached" }>
    | Readonly<{
        status: "rejected";
        reason: "grant_already_consumed" | "machine_unavailable" | "cluster_unavailable";
    }>;

export type PeerTcpTunnelRelayMachineRouteResult =
    | "remote_forwarded"
    | "local_exact"
    | "rejected";

export type PeerTcpTunnelRelayCoordinator = Readonly<{
    admit(input: Readonly<{
        accountId: string;
        tunnelKey: string;
        grantId: string;
        grantExpiresAt: number;
        machineId: string;
        expectedInstallationId?: string;
        nowMs: number;
        onMachineEnvelope(envelope: PeerTcpTunnelRelayEnvelope, machineSocketId: string): void | Promise<void>;
        onMachineDisconnect(): void | Promise<void>;
    }>): Promise<PeerTcpTunnelRelayAdmissionResult>;
    routeMachineEnvelope(input: Readonly<{
        tunnelKey: string;
        machineSocketId: string;
        envelope: PeerTcpTunnelRelayEnvelope;
    }>): PeerTcpTunnelRelayMachineRouteResult;
    routeOwnerEnvelope(input: Readonly<{
        tunnelKey: string;
        envelope: PeerTcpTunnelRelayEnvelope;
    }>): boolean;
    release(tunnelKey: string): void;
    close(): Promise<void>;
}>;

function machineRoom(accountId: string, machineId: string): string {
    const rooms = getSocketRooms({
        userId: accountId,
        clientType: "machine-scoped",
        machineId,
    });
    return rooms.find((room) => room.startsWith(`machine:${machineId}:`))
        ?? `machine:${machineId}:${accountId}`;
}

function consumedGrantKey(grantId: string): string {
    const digest = createHash("sha256").update(grantId, "utf8").digest("hex");
    return `${REDIS_GRANT_KEY_PREFIX}${digest}`;
}

function isExactMachineSocket(socket: Socket, request: AttachRequest): boolean {
    return socket.connected === true
        && socket.id === request.machineSocketId
        && socket.data.userId === request.accountId
        && socket.data.clientType === "machine-scoped"
        && socket.data.machineId === request.machineId
        && (request.expectedInstallationId === undefined || socket.data.verifiedMachineInstallationId === request.expectedInstallationId)
        && socket.rooms.has(machineRoom(request.accountId, request.machineId));
}

export function createPeerTcpTunnelRelayCoordinator(input: Readonly<{
    io: Server;
    config: PeerTcpTunnelRelayCoordinatorConfig;
}>): PeerTcpTunnelRelayCoordinator {
    const relayAdmissionRedis = input.config.mode === "redis"
        ? input.config.createRelayAdmissionRedis()
        : null;
    const ignoreHandledRedisAdmissionError = (): void => {
        // Admission commands surface their failure through `consumeGrant`; avoid
        // ioredis' duplicate "unhandled error event" diagnostic for this client.
    };
    relayAdmissionRedis?.on("error", ignoreHandledRedisAdmissionError);
    const ownerRouteId = randomUUID();
    const consumedGrantExpById = new Map<string, number>();
    const memoryGrantExpiryHeap: Array<{ grantId: string; expiresAt: number }> = [];
    const ownerAttachmentsByTunnelKey = new Map<string, OwnerAttachment>();
    const ownerAttachmentById = new Map<string, OwnerAttachment>();
    const machineAttachmentsById = new Map<string, MachineAttachment>();
    const machineAttachmentIdByTunnelAndSocket = new Map<string, string>();
    const machineSocketAttachmentMemberships = new Map<Socket, MachineSocketAttachmentMembership>();
    const pendingAdmissions = new Set<Promise<PeerTcpTunnelRelayAdmissionResult>>();
    let closed = false;
    let closePromise: Promise<void> | null = null;

    function machineAttachmentLookupKey(tunnelKey: string, socketId: string): string {
        return `${tunnelKey}\u0000${socketId}`;
    }

    function readRecord(value: unknown): Record<string, unknown> | null {
        return typeof value === "object" && value !== null && !Array.isArray(value)
            ? value as Record<string, unknown>
            : null;
    }

    function readBoundedString(value: unknown): string | null {
        return typeof value === "string" && value.length > 0 && value.length <= 512 ? value : null;
    }

    function parseAttachRequest(value: unknown): AttachRequest | null {
        const record = readRecord(value);
        if (!record) return null;
        const attachmentId = readBoundedString(record.attachmentId);
        const requestOwnerRouteId = readBoundedString(record.ownerRouteId);
        const accountId = readBoundedString(record.accountId);
        const tunnelKey = readBoundedString(record.tunnelKey);
        const machineId = readBoundedString(record.machineId);
        const machineSocketId = readBoundedString(record.machineSocketId);
        const expectedInstallationId = record.expectedInstallationId === undefined ? undefined : readBoundedString(record.expectedInstallationId);
        if (
            !attachmentId
            || !requestOwnerRouteId
            || !accountId
            || !tunnelKey
            || !machineId
            || !machineSocketId
            || expectedInstallationId === null
        ) {
            return null;
        }
        return {
            attachmentId,
            ownerRouteId: requestOwnerRouteId,
            accountId,
            tunnelKey,
            machineId,
            machineSocketId,
            ...(expectedInstallationId !== undefined ? { expectedInstallationId } : {}),
        };
    }

    function parseDetachRequest(value: unknown): DetachRequest | null {
        const record = readRecord(value);
        if (!record) return null;
        const attachmentId = readBoundedString(record.attachmentId);
        const requestOwnerRouteId = readBoundedString(record.ownerRouteId);
        return attachmentId && requestOwnerRouteId
            ? { attachmentId, ownerRouteId: requestOwnerRouteId,
                ...(typeof record?.targetRouteId === 'string' ? { targetRouteId: record.targetRouteId } : {}) }
            : null;
    }

    function replyToPeer(value: unknown, request: DetachRequest, status: string): void {
        const replyEvent = readRecord(value)?.replyEvent;
        if (typeof replyEvent !== 'string' || !/^happier:peer-tunnel:response:[0-9a-f-]{36}$/.test(replyEvent)) return;
        input.io.serverSideEmit(replyEvent, { attachmentId: request.attachmentId,
            ownerRouteId: request.ownerRouteId, peerRouteId: ownerRouteId, status });
    }

    /** One exact peer reply replaces the adapter's all-peer ACK, with its existing 5s boundary. */
    async function requestExactPeer(event: string, request: DetachRequest): Promise<Readonly<{ status: string; peerRouteId: string }>> {
        const replyEvent = `${RESPONSE_PREFIX}${randomUUID()}`;
        let timeout: ReturnType<typeof setTimeout> | undefined;
        let onReply: ((value: unknown) => void) | undefined;
        try {
            return await new Promise((resolve, reject) => {
                onReply = value => {
                    const reply = readRecord(value);
                    if (reply?.attachmentId !== request.attachmentId || reply.ownerRouteId !== request.ownerRouteId
                        || typeof reply.peerRouteId !== 'string' || typeof reply.status !== 'string'
                        || (request.targetRouteId !== undefined && reply.peerRouteId !== request.targetRouteId)) return;
                    resolve({ status: reply.status, peerRouteId: reply.peerRouteId });
                };
                input.io.on(replyEvent, onReply);
                timeout = setTimeout(() => reject(new Error('Exact relay peer acknowledgement timed out')), FETCH_SOCKETS_TIMEOUT_MS);
                timeout.unref();
                input.io.serverSideEmit(event, { ...request, replyEvent });
            });
        } finally {
            if (timeout) clearTimeout(timeout);
            if (onReply) input.io.off(replyEvent, onReply);
        }
    }

    function pushMemoryGrantExpiry(grantId: string, expiresAt: number): void {
        let i = memoryGrantExpiryHeap.length;
        memoryGrantExpiryHeap.push({ grantId, expiresAt });
        while (i > 0) {
            const parent = (i - 1) >> 1;
            if (memoryGrantExpiryHeap[i]!.expiresAt >= memoryGrantExpiryHeap[parent]!.expiresAt) break;
            const tmp = memoryGrantExpiryHeap[parent]!;
            memoryGrantExpiryHeap[parent] = memoryGrantExpiryHeap[i]!;
            memoryGrantExpiryHeap[i] = tmp;
            i = parent;
        }
    }

    function popMemoryGrantExpiry(): { grantId: string; expiresAt: number } | undefined {
        const len = memoryGrantExpiryHeap.length;
        if (len === 0) return undefined;
        const top = memoryGrantExpiryHeap[0]!;
        const last = memoryGrantExpiryHeap.pop()!;
        if (len > 1) {
            memoryGrantExpiryHeap[0] = last;
            let i = 0;
            const nextLen = memoryGrantExpiryHeap.length;
            while (true) {
                const left = i * 2 + 1;
                const right = left + 1;
                let smallest = i;
                if (left < nextLen && memoryGrantExpiryHeap[left]!.expiresAt < memoryGrantExpiryHeap[smallest]!.expiresAt) {
                    smallest = left;
                }
                if (right < nextLen && memoryGrantExpiryHeap[right]!.expiresAt < memoryGrantExpiryHeap[smallest]!.expiresAt) {
                    smallest = right;
                }
                if (smallest === i) break;
                const tmp = memoryGrantExpiryHeap[smallest]!;
                memoryGrantExpiryHeap[smallest] = memoryGrantExpiryHeap[i]!;
                memoryGrantExpiryHeap[i] = tmp;
                i = smallest;
            }
        }
        return top;
    }

    function cleanupMemoryGrants(nowMs: number): void {
        while (memoryGrantExpiryHeap.length > 0 && memoryGrantExpiryHeap[0]!.expiresAt <= nowMs) {
            const expired = popMemoryGrantExpiry()!;
            const storedExpiresAt = consumedGrantExpById.get(expired.grantId);
            if (storedExpiresAt !== undefined && storedExpiresAt <= nowMs) {
                consumedGrantExpById.delete(expired.grantId);
            }
        }
    }

    async function waitForRelayAdmissionRedisReady(): Promise<boolean> {
        if (!relayAdmissionRedis || closed || relayAdmissionRedis.status === "end") return false;
        if (relayAdmissionRedis.status === "ready") return true;

        return await new Promise<boolean>((resolve) => {
            let settled = false;
            const finish = (ready: boolean): void => {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);
                relayAdmissionRedis.off("ready", onReady);
                relayAdmissionRedis.off("end", onEnd);
                resolve(ready);
            };
            const onReady = (): void => finish(true);
            const onEnd = (): void => finish(false);
            const timeout = setTimeout(
                () => finish(false),
                REDIS_GRANT_ADMISSION_TIMEOUT_MS,
            );
            timeout.unref();
            relayAdmissionRedis.once("ready", onReady);
            relayAdmissionRedis.once("end", onEnd);

            // Close the event-subscription race without queueing or retrying the
            // grant command itself.
            if (relayAdmissionRedis.status === "ready") finish(true);
            else if (closed || relayAdmissionRedis.status === "end") finish(false);
        });
    }

    async function reserveRedisGrant(params: Readonly<{
        grantId: string;
        expiresAt: number;
        nowMs: number;
    }>): Promise<
        | Readonly<{ status: "reserved"; claim: RedisProvisionalRelayGrantClaim }>
        | Readonly<{ status: "duplicate" | "unavailable" }>
    > {
        if (closed || params.expiresAt <= params.nowMs) return { status: "unavailable" };
        try {
            if (!await waitForRelayAdmissionRedisReady()) return { status: "unavailable" };
            if (closed) return { status: "unavailable" };
            const readyAtMs = Date.now();
            if (params.expiresAt <= readyAtMs) return { status: "unavailable" };
            const ttlMs = Math.max(1, Math.floor(params.expiresAt - readyAtMs));
            const claim: RedisProvisionalRelayGrantClaim = {
                key: consumedGrantKey(params.grantId),
                provisionalValue: `${ownerRouteId}:${randomUUID()}`,
                expiresAt: params.expiresAt,
            };
            const result = await relayAdmissionRedis!.set(
                claim.key,
                claim.provisionalValue,
                "PX",
                ttlMs,
                "NX",
            );
            return result === "OK"
                ? { status: "reserved", claim }
                : { status: "duplicate" };
        } catch {
            return { status: "unavailable" };
        }
    }

    async function commitRedisGrantClaim(
        claim: RedisProvisionalRelayGrantClaim,
    ): Promise<"committed" | "not_owner" | "unavailable"> {
        if (closed || claim.expiresAt <= Date.now() || relayAdmissionRedis?.status !== "ready") {
            return "unavailable";
        }
        try {
            const ttlMs = Math.max(1, Math.floor(claim.expiresAt - Date.now()));
            const result = await relayAdmissionRedis.eval(
                COMMIT_RELAY_GRANT_CLAIM_SCRIPT,
                1,
                claim.key,
                claim.provisionalValue,
                ownerRouteId,
                ttlMs.toString(),
            );
            return result === 1 ? "committed" : "not_owner";
        } catch {
            return "unavailable";
        }
    }

    async function releaseRedisGrantClaim(claim: RedisProvisionalRelayGrantClaim): Promise<void> {
        if (relayAdmissionRedis?.status !== "ready") return;
        try {
            await relayAdmissionRedis.eval(
                RELEASE_RELAY_GRANT_CLAIM_SCRIPT,
                1,
                claim.key,
                claim.provisionalValue,
            );
        } catch {
            // The provisional key still expires with the signed grant. A failed cleanup never
            // deletes a claim that belongs to another coordinator.
        }
    }

    async function consumeGrant(params: Readonly<{
        grantId: string;
        expiresAt: number;
        nowMs: number;
    }>): Promise<"consumed" | "duplicate" | "unavailable"> {
        if (closed || params.expiresAt <= params.nowMs) return "unavailable";
        if (input.config.mode === "memory") {
            cleanupMemoryGrants(params.nowMs);
            if (consumedGrantExpById.has(params.grantId)) return "duplicate";
            consumedGrantExpById.set(params.grantId, params.expiresAt);
            pushMemoryGrantExpiry(params.grantId, params.expiresAt);
            return "consumed";
        }
        const reservation = await reserveRedisGrant(params);
        if (reservation.status !== "reserved") return reservation.status;
        const committed = await commitRedisGrantClaim(reservation.claim);
        if (committed === "committed") return "consumed";
        await releaseRedisGrantClaim(reservation.claim);
        return committed === "not_owner" ? "duplicate" : "unavailable";
    }

    function relayAdmissionRejectionReason(
        result: "duplicate" | "not_owner" | "unavailable",
    ): PeerTcpTunnelRelayAdmissionResult {
        return {
            status: "rejected",
            reason: result === "duplicate" || result === "not_owner"
                ? "grant_already_consumed"
                : "cluster_unavailable",
        };
    }

    function removeMachineAttachment(attachmentId: string): void {
        const current = machineAttachmentsById.get(attachmentId);
        if (!current) return;
        machineAttachmentsById.delete(attachmentId);
        machineAttachmentIdByTunnelAndSocket.delete(machineAttachmentLookupKey(
            current.request.tunnelKey,
            current.request.machineSocketId,
        ));
        const membership = machineSocketAttachmentMemberships.get(current.socket);
        if (!membership) return;
        membership.attachmentIds.delete(attachmentId);
        if (membership.attachmentIds.size > 0) return;
        machineSocketAttachmentMemberships.delete(current.socket);
        current.socket.off("disconnect", membership.onDisconnect);
    }

    /**
     * The one owner-attachment teardown. Both an admission that loses the grant race and
     * an ordinary `release` unwind through here so a provisional attachment can never be
     * left half-registered on this replica or on the replica that owns the machine socket.
     */
    function detachOwnerAttachment(tunnelKey: string, attachmentId: string): void {
        const owner = ownerAttachmentById.get(attachmentId);
        if (ownerAttachmentsByTunnelKey.get(tunnelKey)?.attachmentId === attachmentId) {
            ownerAttachmentsByTunnelKey.delete(tunnelKey);
        }
        ownerAttachmentById.delete(attachmentId);
        if (owner?.local === true) {
            removeMachineAttachment(attachmentId);
            return;
        }
        if (input.config.mode !== "redis") return;
        input.io.serverSideEmit(DETACH_EVENT, {
            attachmentId,
            ownerRouteId: owner?.ownerRouteId ?? ownerRouteId,
            ...(owner?.machineRouteId ? { targetRouteId: owner.machineRouteId } : {}),
        } satisfies DetachRequest);
    }

    function publishDisconnect(request: AttachRequest): void {
        if (request.ownerRouteId === ownerRouteId) {
            const owner = ownerAttachmentsByTunnelKey.get(request.tunnelKey);
            if (owner?.attachmentId === request.attachmentId) {
                void owner.onMachineDisconnect();
            }
            return;
        }
        if (input.config.mode !== "redis") return;
        input.io.serverSideEmit(DISCONNECT_EVENT, {
            attachmentId: request.attachmentId,
            ownerRouteId: request.ownerRouteId,
        } satisfies DisconnectMessage);
    }

    function installLocalAttachment(request: AttachRequest): AttachResponse {
        if (closed) return { status: "rejected" };
        const socket = input.io.sockets.sockets.get(request.machineSocketId);
        if (!socket) return { status: "not_local" };
        if (!isExactMachineSocket(socket, request)) return { status: "rejected" };

        const lookupKey = machineAttachmentLookupKey(request.tunnelKey, request.machineSocketId);
        const existingId = machineAttachmentIdByTunnelAndSocket.get(lookupKey);
        if (existingId) {
            const existing = machineAttachmentsById.get(existingId);
            return existing?.request.attachmentId === request.attachmentId
                ? { status: "attached" }
                : { status: "rejected" };
        }

        machineAttachmentsById.set(request.attachmentId, {
            request,
            socket,
        });
        machineAttachmentIdByTunnelAndSocket.set(lookupKey, request.attachmentId);
        let membership = machineSocketAttachmentMemberships.get(socket);
        if (!membership) {
            const attachmentIds = new Set<string>();
            const onDisconnect = (): void => {
                const attachments = [...attachmentIds]
                    .map((attachmentId) => machineAttachmentsById.get(attachmentId))
                    .filter((attachment): attachment is MachineAttachment => attachment !== undefined);
                for (const attachment of attachments) {
                    removeMachineAttachment(attachment.request.attachmentId);
                    publishDisconnect(attachment.request);
                }
            };
            membership = { attachmentIds, onDisconnect };
            machineSocketAttachmentMemberships.set(socket, membership);
            socket.once("disconnect", onDisconnect);
        }
        membership.attachmentIds.add(request.attachmentId);
        return { status: "attached" };
    }

    function handleAttach(value: unknown): void {
        const record = readRecord(value);
        if (!record || typeof record.machineSocketId !== "string" || !input.io.sockets.sockets.has(record.machineSocketId)) {
            return;
        }
        const request = parseAttachRequest(record);
        if (!request) return;
        replyToPeer(record, request, installLocalAttachment(request).status);
    }

    function handleDetach(value: unknown): void {
        const record = readRecord(value);
        if (!record) return;
        if (record.targetRouteId !== undefined && record.targetRouteId !== ownerRouteId) return;
        if (record.targetRouteId === undefined
            && (typeof record.attachmentId !== "string" || !machineAttachmentsById.has(record.attachmentId))) {
            return;
        }
        const request = parseDetachRequest(record);
        if (!request) return;
        const current = machineAttachmentsById.get(request.attachmentId);
        if (!current || current.request.ownerRouteId !== request.ownerRouteId) {
            if (request.targetRouteId === ownerRouteId) replyToPeer(record, request, 'not_local');
            return;
        }
        removeMachineAttachment(request.attachmentId);
        replyToPeer(record, request, 'detached');
    }

    function handleFrame(value: unknown): void {
        // Fast-reject non-owner pods on route/attachment/socket identity BEFORE
        // running Zod validation over tunnel data frames.
        const record = readRecord(value);
        if (!record || record.ownerRouteId !== ownerRouteId) return;
        const attachmentId = readBoundedString(record.attachmentId);
        if (!attachmentId) return;
        const owner = ownerAttachmentById.get(attachmentId);
        if (!owner || record.machineSocketId !== owner.machineSocketId) return;
        const envelope = PeerTcpTunnelRelayEnvelopeSchema.safeParse(record.envelope);
        if (!envelope.success) return;
        void owner.onMachineEnvelope(envelope.data, owner.machineSocketId);
    }

    async function handleDisconnect(value: unknown): Promise<void> {
        const record = readRecord(value);
        if (!record || record.ownerRouteId !== ownerRouteId) return;
        const message = parseDetachRequest(record);
        if (!message) return;
        const owner = ownerAttachmentById.get(message.attachmentId);
        if (!owner) {
            replyToPeer(record, message, 'not_owner');
            return;
        }
        try {
            await owner.onMachineDisconnect();
            replyToPeer(record, message, 'delivered');
        } catch {
            replyToPeer(record, message, 'rejected');
        }
    }

    input.io.on(ATTACH_EVENT, handleAttach);
    input.io.on(DETACH_EVENT, handleDetach);
    input.io.on(FRAME_EVENT, handleFrame);
    input.io.on(DISCONNECT_EVENT, handleDisconnect);

    async function attachExactMachine(request: AttachRequest): Promise<Readonly<{
        status: "attached";
        local: boolean;
        machineRouteId: string;
    }> | Readonly<{ status: "rejected" | "unavailable" }>> {
        const local = installLocalAttachment(request);
        if (local.status === "attached") return { status: "attached", local: true, machineRouteId: ownerRouteId };
        if (local.status === "rejected") return { status: "rejected" };
        if (input.config.mode !== "redis") return { status: "rejected" };
        try {
            const response = await requestExactPeer(ATTACH_EVENT, request);
            return response.status === 'attached'
                ? { status: 'attached', local: false, machineRouteId: response.peerRouteId }
                : { status: 'rejected' };
        } catch {
            // Admission owns every unwind, including a reply arriving after this wait.
            return { status: "unavailable" };
        }
    }

    /**
     * Remote discovery reserves the grant with one Redis compare-and-commit claim. The
     * reservation prevents another replica from admitting the same grant while the Socket.IO
     * adapter locates and attaches the exact machine, but only the successful attachment makes
     * the single-use claim durable. Public OPEN still waits for that commit.
     */
    async function performAdmission(params: Parameters<PeerTcpTunnelRelayCoordinator["admit"]>[0]) {
        if (closed) {
            return { status: "rejected", reason: "cluster_unavailable" } as const;
        }

        let exactMachineSocketId: string;
        let provisionalRedisGrantClaim: RedisProvisionalRelayGrantClaim | null = null;
        let durableGrantClaimCommitted = false;
        let pendingAttachmentId: string | undefined;
        try {
            let expectedSocketId: string | undefined;
            if (input.config.mode === 'redis') {
                const reservation = await reserveRedisGrant({ grantId: params.grantId,
                    expiresAt: params.grantExpiresAt, nowMs: params.nowMs });
                if (reservation.status !== 'reserved') return relayAdmissionRejectionReason(reservation.status);
                provisionalRedisGrantClaim = reservation.claim;
                const machineOwner = await input.config.readMachineSocketOwner(params);
                if (!machineOwner) return { status: 'rejected', reason: 'machine_unavailable' } as const;
                expectedSocketId = machineOwner.socketId;
            }
            // The adapter's `local.fetchSockets()` still calls its Redis-backed
            // `serverCount()` in Socket.IO 0.3.1. Admission must reserve the
            // single-use grant while that adapter is recovering, so inspect the
            // canonical local socket map directly for this local-only branch.
            const localCandidates = expectedSocketId === undefined
                ? readLocalSocketRoom(input.io, getMachineSocketRoom(params.accountId, params.machineId))
                : [input.io.sockets.sockets.get(expectedSocketId)].filter((socket): socket is Socket => socket !== undefined);
            const localExactSockets = localCandidates.filter((socket) =>
                socket.connected === true
                && (expectedSocketId === undefined || socket.id === expectedSocketId)
                && socket.data.userId === params.accountId
                && socket.data.clientType === "machine-scoped"
                && socket.data.machineId === params.machineId
                && (params.expectedInstallationId === undefined || socket.data.verifiedMachineInstallationId === params.expectedInstallationId),
            );
            if (localExactSockets.length > 1) {
                return { status: "rejected", reason: "machine_unavailable" } as const;
            }
            if (localExactSockets.length === 1) {
                exactMachineSocketId = localExactSockets[0]!.id;
            } else {
                if (input.config.mode !== "redis") {
                    return { status: "rejected", reason: "machine_unavailable" } as const;
                }
                exactMachineSocketId = expectedSocketId!;
                const matches = (socket: { readonly data?: unknown; readonly id?: unknown }) => {
                    const data = readRecord(socket.data);
                    return socket.id === exactMachineSocketId && data?.userId === params.accountId
                        && data.clientType === 'machine-scoped' && data.machineId === params.machineId
                        && (params.expectedInstallationId === undefined || data.verifiedMachineInstallationId === params.expectedInstallationId);
                };
                const snapshot = await readSocketRoomSnapshot({ io: input.io,
                    room: exactMachineSocketId, timeoutMs: FETCH_SOCKETS_TIMEOUT_MS,
                    acceptPartial: async sockets => sockets.some(matches) });
                if (!snapshot.sockets.some(matches)) {
                    return { status: "rejected", reason: "machine_unavailable" } as const;
                }
            }
            // The user-socket replica is the one lifecycle owner for a tunnel. Once an
            // admission has reached exact-machine attachment, a concurrent OPEN for the
            // same tunnel cannot replace that owner or later unwind its attachment.
            if (ownerAttachmentsByTunnelKey.has(params.tunnelKey)) {
                return { status: "rejected", reason: "machine_unavailable" } as const;
            }

            const attachmentId = randomUUID();
            pendingAttachmentId = attachmentId;
            const ownerAttachment: OwnerAttachment = {
                attachmentId,
                ownerRouteId,
                machineSocketId: exactMachineSocketId,
                local: false,
                onMachineEnvelope: params.onMachineEnvelope,
                onMachineDisconnect: params.onMachineDisconnect,
            };
            ownerAttachmentsByTunnelKey.set(params.tunnelKey, ownerAttachment);
            ownerAttachmentById.set(attachmentId, ownerAttachment);
            const attached = await attachExactMachine({
                attachmentId,
                ownerRouteId,
                accountId: params.accountId,
                tunnelKey: params.tunnelKey,
                machineId: params.machineId,
                machineSocketId: exactMachineSocketId,
                ...(params.expectedInstallationId !== undefined ? { expectedInstallationId: params.expectedInstallationId } : {}),
            });
            if (attached.status !== "attached") {
                detachOwnerAttachment(params.tunnelKey, attachmentId);
                return {
                    status: "rejected",
                    reason: attached.status === "unavailable" ? "cluster_unavailable" : "machine_unavailable",
                } as const;
            }
            // Record the real locality before admission completes so every unwind path below —
            // and `close()` — tears the provisional attachment down through one owner.
            const attachedOwner = {
                ...ownerAttachment,
                local: attached.local,
                machineRouteId: attached.machineRouteId,
            };
            ownerAttachmentsByTunnelKey.set(params.tunnelKey, attachedOwner);
            ownerAttachmentById.set(attachmentId, attachedOwner);

            if (input.config.mode === 'redis' &&
                (await input.config.readMachineSocketOwner(params))?.socketId !== exactMachineSocketId) {
                detachOwnerAttachment(params.tunnelKey, attachmentId);
                return { status: 'rejected', reason: 'machine_unavailable' } as const;
            }

            if (provisionalRedisGrantClaim) {
                const committed = await commitRedisGrantClaim(provisionalRedisGrantClaim);
                if (committed !== "committed") {
                    detachOwnerAttachment(params.tunnelKey, attachmentId);
                    return relayAdmissionRejectionReason(committed);
                }
                durableGrantClaimCommitted = true;
            } else {
                const consumed = await consumeGrant({
                    grantId: params.grantId,
                    expiresAt: params.grantExpiresAt,
                    nowMs: params.nowMs,
                });
                if (consumed !== "consumed") {
                    detachOwnerAttachment(params.tunnelKey, attachmentId);
                    return relayAdmissionRejectionReason(consumed);
                }
            }
            // Grant commit yields to Redis. A lease withdrawn during that command cannot
            // authorize OPEN, even though the grant has now been spent.
            if (input.config.mode === 'redis' &&
                (await input.config.readMachineSocketOwner(params))?.socketId !== exactMachineSocketId) {
                detachOwnerAttachment(params.tunnelKey, attachmentId);
                return { status: 'rejected', reason: 'machine_unavailable' } as const;
            }
            if (closed) {
                // Shutdown raced an already-spent grant. `close()` joins pending admissions
                // before it drains the maps, so this attachment is torn down there.
                return {
                    status: "rejected",
                    reason: "cluster_unavailable",
                } as const;
            }
            return { status: "attached" } as const;
        } catch {
            if (pendingAttachmentId) detachOwnerAttachment(params.tunnelKey, pendingAttachmentId);
            return { status: "rejected", reason: "cluster_unavailable" } as const;
        } finally {
            if (provisionalRedisGrantClaim && !durableGrantClaimCommitted) {
                await releaseRedisGrantClaim(provisionalRedisGrantClaim);
            }
        }
    }

    function admit(
        params: Parameters<PeerTcpTunnelRelayCoordinator["admit"]>[0],
    ): Promise<PeerTcpTunnelRelayAdmissionResult> {
        const admission = performAdmission(params);
        pendingAdmissions.add(admission);
        void admission.finally(() => {
            pendingAdmissions.delete(admission);
        });
        return admission;
    }

    function routeMachineEnvelope(
        params: Parameters<PeerTcpTunnelRelayCoordinator["routeMachineEnvelope"]>[0],
    ): PeerTcpTunnelRelayMachineRouteResult {
        const attachmentId = machineAttachmentIdByTunnelAndSocket.get(machineAttachmentLookupKey(
            params.tunnelKey,
            params.machineSocketId,
        ));
        if (!attachmentId) return "rejected";
        const machineAttachment = machineAttachmentsById.get(attachmentId);
        if (!machineAttachment) return "rejected";
        const owner = ownerAttachmentsByTunnelKey.get(params.tunnelKey);
        if (
            machineAttachment.request.ownerRouteId === ownerRouteId
            && owner?.attachmentId === attachmentId
        ) {
            return "local_exact";
        }
        input.io.serverSideEmit(FRAME_EVENT, {
            attachmentId,
            ownerRouteId: machineAttachment.request.ownerRouteId,
            machineSocketId: params.machineSocketId,
            envelope: params.envelope,
        } satisfies FrameMessage);
        return "remote_forwarded";
    }

    function routeOwnerEnvelope(
        params: Parameters<NonNullable<PeerTcpTunnelRelayCoordinator["routeOwnerEnvelope"]>>[0],
    ): boolean {
        const owner = ownerAttachmentsByTunnelKey.get(params.tunnelKey);
        if (!owner) return false;
        input.io.to(owner.machineSocketId).emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, params.envelope);
        return true;
    }

    function release(tunnelKey: string): void {
        const owner = ownerAttachmentsByTunnelKey.get(tunnelKey);
        if (!owner) return;
        detachOwnerAttachment(tunnelKey, owner.attachmentId);
    }

    function close(): Promise<void> {
        if (closePromise) return closePromise;
        closed = true;
        closePromise = (async () => {
            await Promise.allSettled([...pendingAdmissions]);
            const remoteOwnerDisconnectRequests: DisconnectMessage[] = [];
            for (const [attachmentId, attachment] of machineAttachmentsById) {
                removeMachineAttachment(attachmentId);
                if (attachment.request.ownerRouteId !== ownerRouteId) {
                    remoteOwnerDisconnectRequests.push({
                        attachmentId,
                        ownerRouteId: attachment.request.ownerRouteId,
                    });
                }
            }
            const remoteDetachRequests: DetachRequest[] = [];
            for (const owner of ownerAttachmentsByTunnelKey.values()) {
                if (owner.local) {
                    removeMachineAttachment(owner.attachmentId);
                } else {
                    remoteDetachRequests.push({
                        attachmentId: owner.attachmentId,
                        ownerRouteId: owner.ownerRouteId,
                        targetRouteId: owner.machineRouteId,
                    });
                }
            }
            ownerAttachmentsByTunnelKey.clear();
            ownerAttachmentById.clear();
            await Promise.allSettled([
                ...remoteOwnerDisconnectRequests.map(async (request) => {
                    try {
                        await requestExactPeer(DISCONNECT_EVENT, { ...request, targetRouteId: request.ownerRouteId });
                    } catch {
                        // The existing bounded peer-acknowledgement timeout is the shutdown boundary.
                    }
                }),
                ...remoteDetachRequests.map(async (request) => {
                    try {
                        await requestExactPeer(DETACH_EVENT, request);
                    } catch {
                        // The existing bounded peer-acknowledgement timeout is the shutdown boundary.
                    }
                }),
            ]);
            consumedGrantExpById.clear();
            memoryGrantExpiryHeap.length = 0;
            input.io.off(ATTACH_EVENT, handleAttach);
            input.io.off(DETACH_EVENT, handleDetach);
            input.io.off(FRAME_EVENT, handleFrame);
            input.io.off(DISCONNECT_EVENT, handleDisconnect);
            relayAdmissionRedis?.off("error", ignoreHandledRedisAdmissionError);
            relayAdmissionRedis?.disconnect(false);
        })();
        return closePromise;
    }

    return {
        admit,
        routeMachineEnvelope,
        routeOwnerEnvelope,
        release,
        close,
    };
}
