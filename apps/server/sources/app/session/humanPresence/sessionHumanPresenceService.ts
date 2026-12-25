import { isServerFeatureEnabledForHome } from "@/app/features/catalog/serverFeatureGate";
import { Server, type Socket } from "socket.io";
import { ClusterAdapter } from "socket.io-adapter";
import { z } from "zod/mini";
import { readLocalSocketRoom } from "@/app/api/socket/socketRoomDiscovery";
import { ArtifactHumanPresenceLocationV1Schema, SESSION_HUMAN_PRESENCE_SNAPSHOT_EVENT, type ArtifactHumanPresenceLocationV1, type ArtifactHumanPresenceSnapshotV1, type SessionHumanPresenceLocationV1, type SessionHumanPresencePendingMessageEditV1, type SessionHumanPresenceSnapshotV1, type SessionHumanPresenceTypingSetV1 } from '@happier-dev/protocol/sessions';
import { type SessionAccessAccountSummaryV1 } from '@happier-dev/protocol/sessions/access/sessionAccessPrincipalV1';
import { SessionIdSchema } from '@happier-dev/protocol/sessions/idsV1';
import { DiscussionIdSchema } from '@happier-dev/protocol/discussions/content';
import { db } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";
import { log } from "@/utils/logging/log";
import { ACCOUNT_DISPLAY_PROFILE_SELECT, projectAccountDisplayProfileV1, resolveAccountDisplayLabelV1 } from "@/app/account/profile/accountDisplayProfile";
import {
    isSessionDeliveryAccessBatchCurrentInTx,
    readSessionDeliveryAccessInTx,
    resolveSessionAccessDecisionsForSessionsInTx,
    resolveSessionAccessForOperation,
    SESSION_DELIVERY_ACCESS_ACCOUNT_BATCH_SIZE,
} from "@/app/session/access/sessionAccess";
import { buildSessionAccessWhere } from "@/app/session/access/sessionAccessWhere";
import { readSessionAccessAuthenticationFromSocket, type SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import { resolveDiscussionContextInTx, filterDiscussionsWithCurrentReadAccessInTx } from "@/app/discussions/access";
import { projectDiscussionCapabilitiesV1 } from "@/app/discussions/projection";
import { readDiscussionRowInTx } from "@/app/discussions/queries";
import { readArtifactPresenceViewersInTx } from "@/app/artifacts/artifactAccessService";
import {
    sessionHumanPresenceLocationFromRoom,
    sessionHumanPresenceLocationRoom,
    sessionHumanPresenceLocationsFromRooms,
    type HumanPresenceLocation,
} from "./sessionHumanPresenceRooms";
import {
    notifyHumanPresenceAccessChanged,
    publishSessionHumanPresenceAccessChanged,
    SESSION_HUMAN_PRESENCE_ACCESS_CHANGED_SERVER_EVENT,
    subscribeHumanPresenceAccessChanges,
} from "./sessionHumanPresenceAccessChanges";
export {
    registerSessionHumanPresenceAccessChangePublisher,
    SESSION_HUMAN_PRESENCE_ACCESS_CHANGED_SERVER_EVENT,
    type SessionHumanPresenceClusterPublisher,
} from "./sessionHumanPresenceAccessChanges";

export const SESSION_HUMAN_PRESENCE_TYPING_LEASE_MS = 6_000;
const PROJECTION_RETRY_MS = 5_000;
// Each query stays below the conservative SQLite 999-bind boundary, including
// the canonical access owner's repeated Account filters. This never truncates a set.
const QUERY_BATCH_SIZE = 100;
type PresenceLocation = HumanPresenceLocation;

function socketAccessDedupeKey(accountId: string, authentication: SessionAccessAuthentication): string {
    return JSON.stringify([
        accountId,
        authentication.authority,
        authentication.authenticationEvidence ?? null,
        authentication.sessionRuntimePrincipal ?? null,
        authentication.contentDisclosureSessionId ?? null,
        authentication.apiTokenGrant ?? null,
        authentication.callerInputConstraints ?? null,
    ]);
}

function sameLocation(left: PresenceLocation, right: PresenceLocation): boolean {
    return left.sessionId === right.sessionId && left.discussionId === right.discussionId && left.artifactId === right.artifactId;
}

type PresenceTypingSocketData = Pick<
    Socket['data'],
    'humanPresenceTypingSessionId' | 'humanPresenceTypingDiscussionId'
>;

function readTypingLocation(socket: Readonly<{ data: PresenceTypingSocketData }>): PresenceLocation | null {
    const sessionId = socket.data.humanPresenceTypingSessionId;
    const discussionId = socket.data.humanPresenceTypingDiscussionId;
    return discussionId ? { discussionId } : sessionId ? { sessionId } : null;
}

const SessionHumanPresenceAccessChangedServerEnvelopeSchema = z.union([
    z.strictObject({ v: z.literal(1), sessionId: z.unknown() }),
    z.strictObject({ v: z.literal(1), discussionId: z.unknown() }),
    z.strictObject({ v: z.literal(1), artifactId: z.unknown() }),
]);

function parseSessionHumanPresenceAccessChangedServerPayload(raw: unknown): PresenceLocation | null {
    const envelope = SessionHumanPresenceAccessChangedServerEnvelopeSchema.safeParse(raw);
    if (!envelope.success) return null;
    if ("artifactId" in envelope.data) {
        const location = ArtifactHumanPresenceLocationV1Schema.safeParse({ kind: 'artifact', artifactId: envelope.data.artifactId });
        return location.success ? { artifactId: location.data.artifactId } : null;
    }
    if ("discussionId" in envelope.data) {
        const discussionId = DiscussionIdSchema.safeParse(envelope.data.discussionId);
        return discussionId.success ? { discussionId: discussionId.data } : null;
    }
    const sessionId = SessionIdSchema.safeParse(envelope.data.sessionId);
    return sessionId.success ? { sessionId: sessionId.data } : null;
}

/**
 * Synchronous afterTx seam. Each live local Socket.IO owner queues its own
 * projection, and one cluster-enabled owner publishes the resource-location
 * transition to peer API nodes.
 *
 * Grant, Team, Group and Account-lifecycle transitions all reach this one entry
 * point through the shared resource access transition owners. The receiving service
 * re-resolves the capability of every live socket in that location's room itself,
 * so no affected Account list is trusted across the seam. Account lifecycle also
 * disconnects a restricted Account's sockets after commit; that is credential
 * revocation, while this transition is the canonical room-wide access recheck.
 */
export function notifySessionHumanPresenceAccessChanged(input: Readonly<{
    sessionId: string;
}>): void {
    notifyHumanPresenceAccessChanged(input);
}

/** Discussion grants schedule the same credential-qualified projection owner. */
export function notifyDiscussionHumanPresenceAccessChanged(input: Readonly<{ discussionId: string }>): void {
    notifyHumanPresenceAccessChanged(input);
}

export function createSessionHumanPresenceService(input: Readonly<{
    io: Server;
    clusterAccessChangePublicationEnabled?: boolean;
    /** This node's other live-access owner for the same committed Session transition. */
    onSessionAccessChanged?: (sessionId: string) => void;
}>) {
    const { io } = input;
    let closed = false;
    // Each location owns one coalescing projection drain. A slow adapter/database
    // read for one room must not stall unrelated rooms, while repeated transitions
    // for the same location still collapse into a present-tense replacement.
    const pendingRooms = new Set<string>();
    const activeRooms = new Set<string>();
    const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
    // Delivery belongs to the socket's actual node. A second node may
    // reproject the room after the same event, but cannot deliver twice to it.
    const artifactSnapshotsBySocket = new WeakMap<Socket, Map<string, string>>();
    // Some owner-level socket tests provide only the namespace methods needed
    // for their assertion. The real Socket.IO Server always has this adapter;
    // keep the lifecycle hook optional so presence does not make those callers
    // construct an unrelated transport fixture.
    const socketAdapter = io.sockets?.adapter;
    const isClusterAdapter = socketAdapter instanceof ClusterAdapter;
    const isSingleReplicaServer = io instanceof Server && !isClusterAdapter;

    function hasLocalRoom(room: string): boolean {
        const rooms = socketAdapter?.rooms;
        if (!rooms) return true;
        const members = rooms.get(room);
        return members !== undefined && members.size > 0;
    }

    function mayWatchArtifact(socket: Pick<Socket, 'data'>): boolean {
        return socket.data.clientType === 'user-scoped' && socket.data.authAuthority === 'present_user'
            && readSessionAccessAuthenticationFromSocket(socket).authority === 'present_user'
            && !socket.data.apiTokenPrincipal;
    }

    async function projectArtifact(artifactId: string, room: string): Promise<void> {
        if (!io.sockets.adapter.rooms.has(room)) return;
        const roomSockets = isSingleReplicaServer
            ? readLocalSocketRoom(io, room)
            : await io.in(room).fetchSockets();
        const fetchedSocketIds = new Set(roomSockets.map(socket => socket.id));
        const sockets = roomSockets.filter(socket => mayWatchArtifact(socket) && socket.data.userId);
        const accountIds = [...new Set(sockets.map(socket => socket.data.userId!))];
        const profileChunks: string[][] = [];
        for (let offset = 0; offset < accountIds.length; offset += QUERY_BATCH_SIZE) {
            profileChunks.push(accountIds.slice(offset, offset + QUERY_BATCH_SIZE));
        }
        const [profilePages, admitted] = await Promise.all([
            Promise.all(profileChunks.map(chunk => db.account.findMany({
                where: { id: { in: chunk } },
                select: ACCOUNT_DISPLAY_PROFILE_SELECT,
            }))),
            readArtifactPresenceViewersInTx(db, { artifactId, accountIds }),
        ]);
        const supporterEnabled = profilePages.some((rows) => rows.some((row) => row.supporterRing === true))
            && await isServerFeatureEnabledForHome("supporter");
        const profiles = new Map<string, SessionAccessAccountSummaryV1>();
        for (const rows of profilePages) {
            for (const row of rows) profiles.set(row.id, { kind: 'account', accountId: row.id, ...projectAccountDisplayProfileV1(row, supporterEnabled) });
        }
        if (closed || pendingRooms.has(room)) return;
        const viewers = [...profiles.values()].filter(account => admitted.has(account.accountId))
            .sort((left, right) => left.accountId.localeCompare(right.accountId))
            .map(account => ({ account, typing: false }));
        const observedAt = Date.now();
        const snapshot: ArtifactHumanPresenceSnapshotV1 = { v: 1, artifactId, state: 'active', viewers, observedAt };
        const signature = JSON.stringify(viewers);
        for (const socketId of [...(io.sockets.adapter.rooms.get(room) ?? [])]) {
            const socket = io.sockets.sockets.get(socketId);
            if (!socket) continue;
            if (!mayWatchArtifact(socket) || !admitted.has(socket.data.userId!) || !profiles.has(socket.data.userId!)) {
                // A socket joining during the room read belongs to the next
                // projection. It has not consumed this observation.
                if (!fetchedSocketIds.has(socketId)) continue;
                await socket.leave(room);
                socket.emit(SESSION_HUMAN_PRESENCE_SNAPSHOT_EVENT, {
                    v: 1, artifactId, state: 'withdrawn', viewers: [], observedAt,
                } satisfies ArtifactHumanPresenceSnapshotV1);
                if (closed || pendingRooms.has(room)) return;
                continue;
            }
            const previous = artifactSnapshotsBySocket.get(socket) ?? new Map<string, string>();
            if (previous.get(room) === signature) continue;
            previous.set(room, signature);
            artifactSnapshotsBySocket.set(socket, previous);
            socket.emit(SESSION_HUMAN_PRESENCE_SNAPSHOT_EVENT, snapshot);
        }
    }

    function clearTyping(socket: Socket, onlyLocation?: PresenceLocation): void {
        const previous = readTypingLocation(socket);
        if (onlyLocation !== undefined && (!previous || !sameLocation(previous, onlyLocation))) return;
        const timer = typingTimers.get(socket.id);
        if (timer) clearTimeout(timer);
        typingTimers.delete(socket.id);
        delete socket.data.humanPresenceTypingSessionId;
        delete socket.data.humanPresenceTypingDiscussionId;
        delete socket.data.humanPresenceTypingExpiresAt;
        if (previous) schedule([previous]);
    }

    async function project(location: PresenceLocation): Promise<void> {
        const { sessionId, discussionId } = location;
        const room = sessionHumanPresenceLocationRoom(location);
        if (location.artifactId !== undefined) return projectArtifact(location.artifactId, room);
        if (!isClusterAdapter && socketAdapter?.rooms && !hasLocalRoom(room)) return;
        const fetchedSockets = isSingleReplicaServer
            ? readLocalSocketRoom(io, room)
            : await io.in(room).fetchSockets();
        const sockets = fetchedSockets.filter(socket =>
            (socket.data.clientType === "user-scoped"
                || (sessionId !== undefined && socket.data.clientType === "session-scoped"
                    && socket.data.humanPresencePendingMessageEdits !== undefined))
            && typeof socket.data.userId === "string" && socket.data.userId.length > 0);
        if (closed || sockets.length === 0) return;
        const accountIds = [...new Set(sockets.map(socket => socket.data.userId!))];
        // Presence is a best-effort, present-tense projection with no writes or
        // after-commit effects. Use the canonical access owner directly against
        // the database client instead of holding one interactive transaction per
        // visible Session. A multi-Session declaration can otherwise exhaust the
        // SQLite transaction acquisition boundary and prevent every snapshot (and
        // shutdown) even though the Sessions have independent projection drains.
        // A committed access transition still schedules another replacement, so
        // this does not introduce a competing access or currentness decision.
        const canReadBySocketId = new Map<string, boolean>();
        const canTypeBySocketId = new Map<string, boolean>();
        const profileChunks: string[][] = [];
        for (let offset = 0; offset < accountIds.length; offset += QUERY_BATCH_SIZE) {
            profileChunks.push(accountIds.slice(offset, offset + QUERY_BATCH_SIZE));
        }
        const [discussion, sessionAccessRows, profilePages] = await Promise.all([
            discussionId === undefined
                ? Promise.resolve(null)
                : readDiscussionRowInTx(db, { discussionId }),
            sessionId === undefined
                ? Promise.resolve(undefined)
                : readSessionDeliveryAccessInTx(db, { sessionId, recipientAccountIds: accountIds, known: new Map() }),
            Promise.all(profileChunks.map(chunk => db.account.findMany({
                where: { id: { in: chunk } },
                select: ACCOUNT_DISPLAY_PROFILE_SELECT,
            }))),
        ]);
        const uniqueCredentials = new Map<string, Readonly<{ accountId: string; authentication: SessionAccessAuthentication }>>();
        const credentialKeyBySocketId = new Map<string, string>();
        for (const socket of sockets) {
            const accountId = socket.data.userId!;
            const authentication = readSessionAccessAuthenticationFromSocket(socket);
            const credentialKey = socketAccessDedupeKey(accountId, authentication);
            credentialKeyBySocketId.set(socket.id, credentialKey);
            if (!uniqueCredentials.has(credentialKey)) {
                uniqueCredentials.set(credentialKey, { accountId, authentication });
            }
        }
        const accessByCredentialKey = new Map<string, Readonly<{ canRead: boolean; canType: boolean }>>(
            await Promise.all([...uniqueCredentials.entries()].map(async ([credentialKey, { accountId, authentication }]) => {
                if (discussionId !== undefined) {
                    const context = discussion ? await resolveDiscussionContextInTx(db, {
                        accountId, discussionId, authentication,
                    }) : null;
                    return [credentialKey, {
                        canRead: context !== null,
                        canType: !!context && !!discussion && projectDiscussionCapabilitiesV1({
                            access: context.access,
                            keyReadiness: context.keyReadiness,
                            discussionArchived: discussion.archivedAt !== null,
                        }).postMessages,
                    }] as const;
                }
                const row = sessionAccessRows?.get(accountId);
                const decision = row && await resolveSessionAccessForOperation(db, {
                    accountId, sessionId: sessionId!, row, authentication,
                });
                return [credentialKey, {
                    canRead: decision?.status === "allowed" && decision.access.capabilities.readTranscript,
                    canType: decision?.status === "allowed" && decision.access.capabilities.submitAgentInput,
                }] as const;
            })),
        );
        for (const socket of sockets) {
            const resolved = accessByCredentialKey.get(credentialKeyBySocketId.get(socket.id)!)!;
            canReadBySocketId.set(socket.id, resolved.canRead);
            canTypeBySocketId.set(socket.id, resolved.canType);
        }
        const supporterEnabled = profilePages.some((rows) => rows.some((row) => row.supporterRing === true))
            && await isServerFeatureEnabledForHome("supporter");
        const profiles = new Map<string, SessionAccessAccountSummaryV1>();
        for (const rows of profilePages) {
            for (const row of rows) profiles.set(row.id, {
                kind: "account", accountId: row.id, ...projectAccountDisplayProfileV1(row, supporterEnabled),
            });
        }
        if (closed) return;
        const now = Date.now();
        const viewers = new Map<string, SessionHumanPresenceSnapshotV1["viewers"][number]>();
        const batchIndexByAccount = new Map(accountIds.map((id, index) =>
            [id, Math.floor(index / SESSION_DELIVERY_ACCESS_ACCOUNT_BATCH_SIZE)] as const));
        const deliveryByBatch = new Map<number, { recipients: string[]; editRecipients: string[] }>();
        const pendingMessageEditHoldIds = new Set<string>();
        for (const socket of sockets) {
            const accountId = socket.data.userId!;
            const account = profiles.get(accountId);
            if (!canReadBySocketId.get(socket.id) || !account) {
                await socket.leave(room);
                const localSocket = io.sockets.sockets.get(socket.id);
                if (localSocket) clearTyping(localSocket, location);
                continue;
            }
            const canType = canTypeBySocketId.get(socket.id) === true;
            if (!canType) {
                const localSocket = io.sockets.sockets.get(socket.id);
                if (localSocket) clearTyping(localSocket, location);
            }
            if (sessionId !== undefined && canType) {
                for (const edit of socket.data.humanPresencePendingMessageEdits ?? []) {
                    if (edit.sessionId === sessionId) pendingMessageEditHoldIds.add(edit.holdId);
                }
            }
            const batchIndex = sessionId === undefined ? 0 : batchIndexByAccount.get(accountId)!;
            let batch = deliveryByBatch.get(batchIndex);
            if (!batch) {
                batch = { recipients: [], editRecipients: [] };
                deliveryByBatch.set(batchIndex, batch);
            }
            if (sessionId !== undefined && socket.data.clientType === "session-scoped") {
                batch.editRecipients.push(socket.id);
            } else {
                batch.recipients.push(socket.id);
            }
            const visible = socket.data.clientType === "user-scoped" && (sessionId === undefined
                || socket.data.humanPresenceVisibleSessionIds === undefined
                || socket.data.humanPresenceVisibleSessionIds.includes(sessionId));
            if (!visible) continue;
            const target = readTypingLocation(socket);
            const typing = canType
                && target !== null
                && sameLocation(target, location)
                && (socket.data.humanPresenceTypingExpiresAt ?? 0) > now;
            const previous = viewers.get(accountId);
            viewers.set(accountId, { account, typing: typing || previous?.typing === true });
        }
        if (closed || deliveryByBatch.size === 0) return;
        const name = (account: SessionAccessAccountSummaryV1) =>
            resolveAccountDisplayLabelV1(account)?.toLowerCase() ?? "";
        const snapshot: SessionHumanPresenceSnapshotV1 = {
            v: 1, ...(discussionId === undefined ? { sessionId: sessionId! } : { discussionId }), observedAt: now,
            viewers: [...viewers.values()].sort((a, b) => name(a.account).localeCompare(name(b.account))
                || a.account.accountId.localeCompare(b.account.accountId)),
        };
        // Discussion deletion can commit while access/profile projection is in
        // flight. Reuse the canonical resource reader at the last asynchronous
        // boundary so an earlier live row cannot authorize a post-delete snapshot.
        // The deletion transition's queued projection performs ordinary room and
        // typing cleanup; this check owns only the outbound currentness decision.
        if (discussionId !== undefined && !await readDiscussionRowInTx(db, { discussionId })) return;
        const editSnapshot = { ...snapshot, pendingMessageEditHoldIds: [...pendingMessageEditHoldIds].sort() };
        for (const [batchIndex, { recipients, editRecipients }] of deliveryByBatch) {
            if (sessionId !== undefined) {
                const offset = batchIndex * SESSION_DELIVERY_ACCESS_ACCOUNT_BATCH_SIZE;
                const batch = accountIds.slice(offset, offset + SESSION_DELIVERY_ACCESS_ACCOUNT_BATCH_SIZE);
                const expected = sessionAccessRows?.get(batch[0]!);
                // Emit this batch immediately after its own recheck. Waiting
                // on another batch could outlive a revocation on another node.
                if (!expected || !await isSessionDeliveryAccessBatchCurrentInTx(db, {
                    sessionId, recipientAccountIds: batch, expected,
                })) {
                    schedule([location]);
                    return;
                }
                if (pendingRooms.has(room)) return;
            }
            if (closed) return;
            // Each recipient gets the complete replacement regardless of the
            // inbound transport's framing threshold.
            if (recipients.length > 0) io.to(recipients).emit(SESSION_HUMAN_PRESENCE_SNAPSHOT_EVENT, snapshot);
            if (editRecipients.length > 0) io.to(editRecipients).emit(SESSION_HUMAN_PRESENCE_SNAPSHOT_EVENT, editSnapshot);
        }
    }

    async function drainProjection(room: string): Promise<void> {
        if (closed || activeRooms.has(room)) return;
        const location = sessionHumanPresenceLocationFromRoom(room);
        if (!location) return;
        activeRooms.add(room);
        try {
            while (!closed && pendingRooms.has(room)) {
                pendingRooms.delete(room);
                try {
                    await project(location);
                } catch (error) {
                    if (closed) return;
                    log({ module: "session-human-presence", error }, "Human presence projection unavailable");
                    // Repair a present-tense observation after a transient outage without
                    // holding up other Sessions. A transition queued while this attempt
                    // was in flight is represented by the same eventual current snapshot,
                    // so coalesce it behind the new fence instead of retrying immediately.
                    pendingRooms.delete(room);
                    if (!retryTimers.has(room)) {
                        const retry = setTimeout(() => {
                            retryTimers.delete(room);
                            schedule([location]);
                        }, PROJECTION_RETRY_MS);
                        retry.unref();
                        retryTimers.set(room, retry);
                    }
                    return;
                }
            }
        } finally {
            activeRooms.delete(room);
            if (!closed && pendingRooms.has(room) && !retryTimers.has(room)) {
                void Promise.resolve().then(() => drainProjection(room));
            }
        }
    }

    function schedule(locations: readonly (string | PresenceLocation)[]): void {
        if (closed) return;
        for (const value of locations) {
            const location = typeof value === "string" ? { sessionId: value } : value;
            const room = sessionHumanPresenceLocationRoom(location);
            // A failed projection owns this Session's next attempt until its
            // backoff fires. Access and room transitions during the outage are
            // already represented by the eventual present-tense replacement;
            // letting each notification cancel the timer would turn the
            // no-throw transition seam into an unbounded Redis/database retry
            // loop.
            if (retryTimers.has(room)) continue;
            pendingRooms.add(room);
            if (!activeRooms.has(room)) {
                void Promise.resolve().then(() => drainProjection(room));
            }
        }
    }

    async function replaceVisible(
        socket: Socket,
        accountId: string,
        requestedSessionIds: readonly string[],
        requestedLocations: readonly SessionHumanPresenceLocationV1[] = [],
        requestedPendingMessageEdits?: readonly SessionHumanPresencePendingMessageEditV1[],
        requestedArtifactLocations?: readonly ArtifactHumanPresenceLocationV1[],
    ) {
        if (closed || !socket.connected) throw new Error("Human presence socket unavailable");
        // The socket handler constrains observers to their handshake-admitted
        // Session and releases them only after final socket currentness. Joining
        // that room needs no second database admission: project() authorizes the
        // outbound snapshot and owns recovery if its reads are unavailable.
        const replacement = socket.data.clientType === "session-scoped" ? {
            admittedSessionIds: [...requestedSessionIds],
            admittedLocations: [],
            admittedPendingMessageEdits: [],
            admittedArtifactLocations: [],
        } : await inReadSnapshot(async tx => {
            const authentication = readSessionAccessAuthenticationFromSocket(socket);
            const where = await buildSessionAccessWhere({
                tx,
                accountId,
                capability: "readTranscript",
                mode: "effective_access_v1",
                authentication,
            });
            const ids: string[] = [];
            for (let offset = 0; offset < requestedSessionIds.length; offset += QUERY_BATCH_SIZE) {
                const rows = await tx.session.findMany({
                    where: { AND: [{ id: { in: requestedSessionIds.slice(offset, offset + QUERY_BATCH_SIZE) } }, where] },
                    select: { id: true },
                });
                ids.push(...rows.map(row => row.id));
            }
            const admittedSessionIds = ids.sort();
            const discussionIds = [...new Set(requestedLocations.map(location => location.discussionId))];
            const admittedLocations: SessionHumanPresenceLocationV1[] = [];
            for (let offset = 0; offset < discussionIds.length; offset += QUERY_BATCH_SIZE) {
                const readable = (await filterDiscussionsWithCurrentReadAccessInTx(tx, {
                    discussionIds: discussionIds.slice(offset, offset + QUERY_BATCH_SIZE),
                    accountIds: [accountId], authentication,
                })).get(accountId);
                for (const discussionId of readable ?? []) admittedLocations.push({ discussionId });
            }
            admittedLocations.sort((left, right) => left.discussionId.localeCompare(right.discussionId));
            // An edit is admitted once through the existing input capability
            // owner. Its later liveness comes only from this socket, with no
            // metadata renewal or per-projection permission re-admission.
            const admittedPendingMessageEdits: SessionHumanPresencePendingMessageEditV1[] = [];
            const admittedHoldIdsBySession = new Map<string, Set<string>>();
            for (const edit of socket.data.humanPresencePendingMessageEdits ?? []) {
                const holdIds = admittedHoldIdsBySession.get(edit.sessionId) ?? new Set<string>();
                holdIds.add(edit.holdId);
                admittedHoldIdsBySession.set(edit.sessionId, holdIds);
            }
            const editsBySession = new Map<string, SessionHumanPresencePendingMessageEditV1[]>();
            for (const edit of requestedPendingMessageEdits ?? []) {
                const edits = editsBySession.get(edit.sessionId) ?? [];
                edits.push(edit);
                editsBySession.set(edit.sessionId, edits);
            }
            const sessionIdsNeedingEditAdmission: string[] = [];
            for (const [sessionId, edits] of editsBySession) {
                const admittedHoldIds = admittedHoldIdsBySession.get(sessionId);
                if (edits.some(edit => !admittedHoldIds?.has(edit.holdId))) {
                    sessionIdsNeedingEditAdmission.push(sessionId);
                }
            }
            const editDecisionsBySessionId = sessionIdsNeedingEditAdmission.length > 0
                ? await resolveSessionAccessDecisionsForSessionsInTx(tx, {
                    accountId,
                    sessionIds: sessionIdsNeedingEditAdmission,
                    authentication,
                    capability: "submitAgentInput",
                })
                : new Map();
            for (const [sessionId, edits] of editsBySession) {
                const admittedHoldIds = admittedHoldIdsBySession.get(sessionId);
                const decision = editDecisionsBySessionId.get(sessionId);
                const admitNewEdits = decision?.status === "allowed" && decision.access.capabilities.submitAgentInput;
                admittedPendingMessageEdits.push(...edits.filter(edit => admittedHoldIds?.has(edit.holdId) || admitNewEdits));
            }
            const admittedArtifactLocations: ArtifactHumanPresenceLocationV1[] = [];
            if (mayWatchArtifact(socket)) {
                // The request is the complete visible set, so existing room
                // members need no admission again until a real transition.
                for (const location of requestedArtifactLocations ?? []) {
                    if (socket.rooms.has(sessionHumanPresenceLocationRoom(location))
                        || (await readArtifactPresenceViewersInTx(tx, {
                            artifactId: location.artifactId, accountIds: [accountId],
                        })).has(accountId)) admittedArtifactLocations.push(location);
                }
            }
            return { admittedSessionIds, admittedLocations, admittedPendingMessageEdits, admittedArtifactLocations };
        });
        if (closed || !socket.connected) throw new Error("Human presence socket unavailable");
        const previous = sessionHumanPresenceLocationsFromRooms(socket.rooms);
        const visible = [
            ...replacement.admittedSessionIds.map(sessionId => ({ sessionId })),
            ...replacement.admittedLocations,
            ...replacement.admittedArtifactLocations,
        ];
        const next: PresenceLocation[] = [
            ...visible,
            ...replacement.admittedPendingMessageEdits.map(edit => ({ sessionId: edit.sessionId })),
        ];
        socket.data.humanPresenceVisibleSessionIds = socket.data.clientType === "user-scoped"
            ? replacement.admittedSessionIds : [];
        socket.data.humanPresencePendingMessageEdits = requestedPendingMessageEdits === undefined
            ? undefined : replacement.admittedPendingMessageEdits;
        const nextRooms = new Set(next.map(sessionHumanPresenceLocationRoom));
        const previousRooms = new Set(socket.rooms);
        const roomsToLeave = previous
            .map(sessionHumanPresenceLocationRoom)
            .filter(room => !nextRooms.has(room));
        if (roomsToLeave.length > 0) {
            await Promise.all(roomsToLeave.map(room => socket.leave(room)));
        }
        await socket.join([...nextRooms]);
        const typingLocation = readTypingLocation(socket);
        if (typingLocation && !visible.some(location => sameLocation(location, typingLocation))) clearTyping(socket);
        return { ...replacement, affectedLocations: [
            ...previous.filter(location => location.artifactId === undefined || !nextRooms.has(sessionHumanPresenceLocationRoom(location))),
            ...next.filter(location => location.artifactId === undefined || !previousRooms.has(sessionHumanPresenceLocationRoom(location))),
        ] };
    }

    async function setTyping(socket: Socket, accountId: string, value: SessionHumanPresenceTypingSetV1): Promise<void> {
        if (!value.typing) {
            clearTyping(socket, value);
            return;
        }
        const location: PresenceLocation = value.discussionId === undefined
            ? { sessionId: value.sessionId! }
            : { discussionId: value.discussionId };
        const room = sessionHumanPresenceLocationRoom(location);
        if (closed || !socket.connected || !socket.rooms.has(room)) return;
        if (socket.data.clientType !== "user-scoped" || (value.sessionId !== undefined
            && socket.data.humanPresenceVisibleSessionIds !== undefined
            && !socket.data.humanPresenceVisibleSessionIds.includes(value.sessionId))) return;
        const authentication = readSessionAccessAuthenticationFromSocket(socket);
        let allowed = false;
        if (value.discussionId === undefined) {
            const decision = await resolveSessionAccessForOperation(db, {
                accountId,
                sessionId: value.sessionId!,
                authentication,
                capability: "submitAgentInput",
            });
            allowed = decision.status === "allowed" && decision.access.capabilities.submitAgentInput;
        } else {
            const [context, discussion] = await Promise.all([
                resolveDiscussionContextInTx(db, { accountId, discussionId: value.discussionId, authentication }),
                readDiscussionRowInTx(db, { discussionId: value.discussionId }),
            ]);
            allowed = !!context && !!discussion && projectDiscussionCapabilitiesV1({
                access: context.access,
                keyReadiness: context.keyReadiness,
                discussionArchived: discussion.archivedAt !== null,
            }).postMessages;
        }
        if (closed || !socket.connected || !socket.rooms.has(room)) return;
        if (!allowed) {
            clearTyping(socket, location);
            schedule([location]);
            return;
        }
        const previousTypingLocation = readTypingLocation(socket);
        const unchanged = previousTypingLocation !== null && sameLocation(previousTypingLocation, location)
            && (socket.data.humanPresenceTypingExpiresAt ?? 0) > Date.now();
        if (previousTypingLocation === null || !sameLocation(previousTypingLocation, location)) clearTyping(socket);
        const timer = typingTimers.get(socket.id);
        if (timer) clearTimeout(timer);
        socket.data.humanPresenceTypingSessionId = value.sessionId;
        socket.data.humanPresenceTypingDiscussionId = value.discussionId;
        socket.data.humanPresenceTypingExpiresAt = Date.now() + SESSION_HUMAN_PRESENCE_TYPING_LEASE_MS;
        const expiry = setTimeout(() => clearTyping(socket), SESSION_HUMAN_PRESENCE_TYPING_LEASE_MS);
        expiry.unref();
        typingTimers.set(socket.id, expiry);
        if (!unchanged) schedule([location]);
    }

    const onClusterAccessChanged = (raw: unknown): void => {
        const location = parseSessionHumanPresenceAccessChangedServerPayload(raw);
        if (location === null) {
            log(
                { module: "session-human-presence" },
                "Ignored invalid clustered human presence access transition",
            );
            return;
        }
        // Always notify this node's other live-access owner for Session transitions.
        if (location.sessionId !== undefined) input.onSessionAccessChanged?.(location.sessionId);
        // Only pods holding local sockets in this room need to run cluster-wide
        // fetchSockets + DB recheck; skipping empty pods prevents an O(N^2)
        // multi-replica fan-out storm while every affected pod still reprojects.
        if (!hasLocalRoom(sessionHumanPresenceLocationRoom(location))) return;
        schedule([location]);
    };
    if (input.clusterAccessChangePublicationEnabled === true) {
        io.on(SESSION_HUMAN_PRESENCE_ACCESS_CHANGED_SERVER_EVENT, onClusterAccessChanged);
    }

    const unsubscribeAccessChanges = subscribeHumanPresenceAccessChanges({
        locationChanged: location => {
            if (location.sessionId !== undefined) input.onSessionAccessChanged?.(location.sessionId);
            // When cluster publication notifies peers, an originating pod with
            // zero local sockets in the room leaves projection to the pods that
            // actually hold sockets in it.
            if (input.clusterAccessChangePublicationEnabled === true
                && !hasLocalRoom(sessionHumanPresenceLocationRoom(location))) {
                return;
            }
            schedule([location]);
        },
        ...(input.clusterAccessChangePublicationEnabled === true ? {
            publishLocationChanged: (location: PresenceLocation) => {
                // Socket.IO server-side emission targets the other API nodes.
                // Local owners were scheduled above, and receivers schedule
                // directly rather than calling this listener, preventing echoes.
                publishSessionHumanPresenceAccessChanged(io, location);
            },
        } : {}),
    });

    // Remote socketsLeave and ordinary disconnect both reach this adapter event
    // on the socket's actual node, which owns its local typing timer/data.
    const onLeaveRoom = (room: string, socketId: string) => {
        const location = sessionHumanPresenceLocationFromRoom(room);
        const socket = io.sockets.sockets.get(socketId);
        if (socket && location?.artifactId !== undefined) artifactSnapshotsBySocket.get(socket)?.delete(room);
        if (socket && location) clearTyping(socket, location);
    };
    socketAdapter?.on("leave-room", onLeaveRoom);

    function publishVisibilityChanges(locations: readonly (string | PresenceLocation)[]): void {
        const ordinary: (string | PresenceLocation)[] = [];
        for (const location of locations) {
            if (typeof location !== 'string' && location.artifactId !== undefined) {
                notifyHumanPresenceAccessChanged(location);
            } else ordinary.push(location);
        }
        schedule(ordinary);
    }

    return {
        replaceVisible, setTyping, schedule: publishVisibilityChanges,
        reconcileArtifactRooms(): void {
            schedule(sessionHumanPresenceLocationsFromRooms(io.sockets.adapter.rooms.keys())
                .filter(location => location.artifactId !== undefined));
        },
        disconnected(socket: Socket, previousLocations: readonly PresenceLocation[]): void {
            clearTyping(socket);
            publishVisibilityChanges(previousLocations);
        },
        close(): void {
            closed = true;
            unsubscribeAccessChanges();
            if (input.clusterAccessChangePublicationEnabled === true) {
                io.off(SESSION_HUMAN_PRESENCE_ACCESS_CHANGED_SERVER_EVENT, onClusterAccessChanged);
            }
            socketAdapter?.off("leave-room", onLeaveRoom);
            for (const timer of typingTimers.values()) clearTimeout(timer);
            typingTimers.clear();
            for (const timer of retryTimers.values()) clearTimeout(timer);
            retryTimers.clear();
            pendingRooms.clear();
            activeRooms.clear();
        },
    };
}

export type SessionHumanPresenceService = ReturnType<typeof createSessionHumanPresenceService>;
