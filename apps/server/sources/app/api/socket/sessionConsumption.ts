import type { Socket } from "socket.io";
import { SessionConsumptionReplaceV1Schema, type SessionConsumptionReplaceAckV1 } from "@happier-dev/protocol";
import { resolveSessionAccessDecisionsForSessionsInTx, resolveSessionAccessForOperation } from "@/app/session/access/sessionAccess";
import { readSessionAccessAuthenticationFromSocket } from "@/app/session/access/sessionAccessAuthentication";
import type { SessionTranscriptPublicationFields } from "@/app/session/sessionTranscriptPublicationPolicy";
import { captureReadSnapshot } from "@/storage/captureReadSnapshot";
import type { Tx } from "@/storage/inTx";
import { log } from "@/utils/logging/log";
import { retireSessionBrowserLiveStreamsAfterAccessChange } from './machineLiveStreamRelayHandler';

interface SessionSocketConsumption {
    liveSessionIds: ReadonlySet<string>;
    durableSessionIds: ReadonlySet<string>;
    latestMessageSessionIds?: ReadonlySet<string>;
}

/** UI consumers receive live segments only through demand this owner admitted. */
export function isUiConsumptionSocket(data: Socket["data"]): boolean {
    return data.clientType === "user-scoped"
        && (data.clientPurpose === "sync" || data.clientPurpose === "concurrent-server-cache");
}

/**
 * Session personal events (activity notifications for the recipient) are presented only by the
 * app's sync socket, account-wide or embedded in one Session. Runner Session sockets, scoped RPC
 * carriers and server caches have no reader for them.
 */
export function consumesSessionPersonalEvents(data: Socket["data"]): boolean {
    return data.clientPurpose === "sync"
        && (data.clientType === "user-scoped" || data.clientType === "session-scoped");
}

/**
 * The app's sync socket applies a durable message revision as an append against the revision it
 * holds (and reads the full message when it does not). Other consumers receive full rows.
 */
export function appliesDurableMessageAppends(data: Socket["data"]): boolean {
    return data.clientType === "user-scoped" && data.clientPurpose === "sync";
}

// One ordered lane per socket: declarations and access-change retirement never
// interleave, so a declaration admitted before a revocation cannot outlive it.
const consumptionLanes = new WeakMap<Socket, Promise<void>>();

function enqueueConsumptionWork(socket: Socket, work: () => Promise<void>): Promise<void> {
    const next = (consumptionLanes.get(socket) ?? Promise.resolve()).then(work);
    consumptionLanes.set(socket, next.catch(() => {}));
    return next;
}

export type SessionPublicationAudience = Readonly<{
    publication: SessionTranscriptPublicationFields;
    recipientAccountIds: readonly string[];
}>;

// A held read stays the pending promise from its start, so a push that lands while
// it is in flight retires it and the next event reads the committed change.
type HeldPublicationAudience = Readonly<{ sessionId: string; audience: Promise<SessionPublicationAudience> }>;
const heldPublicationAudiences = new WeakMap<Socket, HeldPublicationAudience>();
const homePublisherAudienceRetirements = new Map<string, Set<() => void>>();
type LiveDeliveryDecision = {
    readonly accountId: string;
    readonly answer: Promise<boolean>;
    state: "pending" | "view-closed" | "settled";
};
type LiveDeliveryDecisions = {
    // Retain in-flight work and views that still declare this Session.
    bySession: Map<string, LiveDeliveryDecision>;
    // Broad consumers have no close event. One reusable answer avoids per-tick
    // reads for a continuing stream without keeping every historical Session.
    recent?: Readonly<{ sessionId: string; decision: LiveDeliveryDecision }>;
};

// Keyed by socket data, the one object a Socket and its fetched projection share.
const heldLiveDeliveryDecisions = new WeakMap<object, LiveDeliveryDecisions>();

function hasDeclaredSessionDemand(demand: SessionSocketConsumption | undefined, sessionId: string): boolean {
    return demand?.liveSessionIds.has(sessionId) === true
        || demand?.durableSessionIds.has(sessionId) === true
        || demand?.latestMessageSessionIds?.has(sessionId) === true;
}

function retireLiveDeliveryDecision(
    data: Socket["data"],
    sessionId: string,
    ending: "access-retirement" | "view-close",
): void {
    const held = heldLiveDeliveryDecisions.get(data);
    if (!held) return;
    const decision = held.bySession.get(sessionId);
    if (ending === "view-close" && decision && decision.state !== "settled") {
        // Execution-run updates can still be consumed outside the view.
        decision.state = "view-closed";
    } else {
        held.bySession.delete(sessionId);
    }
    if (held.recent?.sessionId === sessionId) delete held.recent;
}

/**
 * One publisher socket's audience, read once and held until the committed access
 * change retires it or a new segment opens. The push is at-most-once across API
 * nodes, so `opensSegment` bounds a lost push to the rest of the current segment.
 * A failed read is not held, so that event delivers nothing.
 */
export function holdSessionPublicationAudience(
    socket: Socket,
    sessionId: string,
    opensSegment: boolean,
    read: () => Promise<SessionPublicationAudience>,
): Promise<SessionPublicationAudience> {
    const current = heldPublicationAudiences.get(socket);
    if (!opensSegment && current?.sessionId === sessionId) return current.audience;
    const held = { sessionId, audience: read() };
    heldPublicationAudiences.set(socket, held);
    held.audience.catch(() => {
        if (heldPublicationAudiences.get(socket) === held) heldPublicationAudiences.delete(socket);
    });
    return held.audience;
}

/** The Session index only retires decisions; the publisher holds its own receipt. */
export function createHomeSessionPublicationAudience(sessionId: string) {
    let held: Promise<SessionPublicationAudience> | undefined;
    const retire = () => {
        held = undefined;
        const publishers = homePublisherAudienceRetirements.get(sessionId);
        publishers?.delete(retire);
        if (publishers?.size === 0) homePublisherAudienceRetirements.delete(sessionId);
    };
    return {
        async read(opensSegment: boolean, readAudience: () => Promise<SessionPublicationAudience>) {
            if (opensSegment || !held) {
                let publishers = homePublisherAudienceRetirements.get(sessionId);
                if (!publishers) homePublisherAudienceRetirements.set(sessionId, publishers = new Set());
                publishers.add(retire);
                const pending = held = readAudience();
                void pending.catch(() => { if (held === pending) retire(); });
            }
            const pending = held;
            const audience = await pending;
            return pending === held ? audience : { publication: audience.publication, recipientAccountIds: [] };
        },
        retire,
    };
}

/**
 * Whether one socket may receive a publisher's live event. Declared UI demand already
 * decides live segments. Other events reuse the credential decision for an open
 * view or the most recent broad Session. Access change retires both a settled
 * decision and any read in flight for the Session.
 */
export async function admitLiveSessionDelivery(
    socket: Pick<Socket, "data">,
    accountId: string,
    sessionId: string,
    delivery: "segment" | "execution-run",
): Promise<boolean> {
    if (delivery === "segment") {
        if (isUiConsumptionSocket(socket.data)) return true;
        if (!readSessionSocketConsumption(socket.data, sessionId).liveSegments) return false;
    }
    let authentication: ReturnType<typeof readSessionAccessAuthenticationFromSocket>;
    let decisions = heldLiveDeliveryDecisions.get(socket.data);
    const held = decisions?.bySession.get(sessionId)
        ?? (decisions?.recent?.sessionId === sessionId ? decisions.recent.decision : undefined);
    if (held?.accountId === accountId) return held.answer;
    try {
        authentication = readSessionAccessAuthenticationFromSocket(socket);
    } catch {
        // One malformed credential cannot suppress another socket's delivery.
        return false;
    }
    if (!decisions) {
        decisions = { bySession: new Map() };
        heldLiveDeliveryDecisions.set(socket.data, decisions);
    }
    const current = decisions;
    const settle = (allowed: boolean, retain: boolean) => {
        // A retirement during the read must neither restore the cached answer
        // nor let any waiter deliver under the retired access decision.
        if (current.bySession.get(sessionId) !== decision) return false;
        const canHold = retain && decision.state !== "view-closed";
        decision.state = "settled";
        if (canHold && hasDeclaredSessionDemand(socket.data.sessionConsumption, sessionId)) return allowed;
        current.bySession.delete(sessionId);
        if (canHold) current.recent = { sessionId, decision };
        return allowed;
    };
    const decision: LiveDeliveryDecision = { accountId, state: "pending", answer: captureReadSnapshot(async tx =>
        (await resolveSessionAccessForOperation(tx, {
            accountId, sessionId, capability: "readTranscript", authentication,
        })).status === "allowed",
    ).then(allowed => settle(allowed, true), () => settle(false, false)) };
    current.bySession.set(sessionId, decision);
    return decision.answer;
}

/**
 * A refused socket stops consuming this Session: its declared demand and held live
 * answer go together, so the next live event cannot reach it. Reads nothing, because
 * the caller has already decided. Credential-only withdrawals have no Session push;
 * the durable delivery that refuses the credential is their natural boundary.
 */
export function withdrawSessionConsumption(socket: Pick<Socket, "data">, sessionId: string): void {
    retireLiveDeliveryDecision(socket.data, sessionId, "access-retirement");
    const current: SessionSocketConsumption | undefined = socket.data.sessionConsumption;
    if (!current) return;
    socket.data.sessionConsumption = {
        liveSessionIds: new Set([...current.liveSessionIds].filter(id => id !== sessionId)),
        durableSessionIds: new Set([...current.durableSessionIds].filter(id => id !== sessionId)),
        ...(current.latestMessageSessionIds && {
            latestMessageSessionIds: new Set([...current.latestMessageSessionIds].filter(id => id !== sessionId)),
        }),
    } satisfies SessionSocketConsumption;
}

export function consumesSessionLatestMessage(data: Socket["data"], sessionId: string): boolean {
    return isUiConsumptionSocket(data) && data.sessionConsumption?.latestMessageSessionIds?.has(sessionId) === true;
}

/** Audience admission is separate: this only selects delivery for an admitted socket. */
export function readSessionSocketConsumption(data: Socket["data"], sessionId: string): {
    durableBodies: boolean;
    liveSegments: boolean;
} {
    // The pooled UI RPC carrier has no transcript consumer or declaration.
    if (data.clientType === "user-scoped" && data.clientPurpose === "scoped-rpc") {
        return { durableBodies: false, liveSegments: false };
    }
    if (!isUiConsumptionSocket(data)) return { durableBodies: true, liveSegments: true };
    const consumption: SessionSocketConsumption | undefined = data.sessionConsumption;
    const liveSegments = consumption?.liveSessionIds.has(sessionId) === true;
    return { liveSegments, durableBodies: liveSegments || consumption?.durableSessionIds.has(sessionId) === true };
}

/** A replace belongs to this authenticated socket and expires with its transport. */
export function registerSessionConsumptionSocketEvent(socket: Socket, admission: Promise<boolean>): void {
    socket.on("session-consumption-replace", (input: unknown, acknowledge: unknown) => {
        const reply = (result: SessionConsumptionReplaceAckV1) => {
            if (typeof acknowledge === "function") acknowledge(result);
        };
        const parsed = SessionConsumptionReplaceV1Schema.safeParse(input);
        if (!parsed.success) { reply({ ok: false, error: "invalid_request" }); return; }
        // Preserve the socket's packet order across asynchronous access reads.
        void enqueueConsumptionWork(socket, async () => {
            if (!(await admission) || !socket.connected || !isUiConsumptionSocket(socket.data)) {
                reply({ ok: false, error: "not_allowed" });
                return;
            }
            const accountId = socket.data.userId;
            const requested = [...new Set([
                ...parsed.data.liveSessionIds, ...parsed.data.durableSessionIds, ...parsed.data.latestMessageSessionIds ?? [],
            ])];
            const decisions = await captureReadSnapshot(tx => resolveSessionAccessDecisionsForSessionsInTx(tx, {
                accountId, sessionIds: requested, capability: "readTranscript",
                authentication: readSessionAccessAuthenticationFromSocket(socket),
            }));
            const admitted = new Set<string>();
            for (const [sessionId, decision] of decisions) {
                if (decision.status === "allowed") admitted.add(sessionId);
            }
            if (!socket.connected || !isUiConsumptionSocket(socket.data) || socket.data.userId !== accountId) {
                reply({ ok: false, error: "not_allowed" });
                return;
            }
            const liveSessionIds = [...new Set(parsed.data.liveSessionIds)].filter(id => admitted.has(id));
            const durableSessionIds = [...new Set(parsed.data.durableSessionIds)].filter(id => admitted.has(id));
            const latestMessageSessionIds = parsed.data.latestMessageSessionIds === undefined ? undefined
                : [...new Set(parsed.data.latestMessageSessionIds)].filter(id => admitted.has(id));
            const previous: SessionSocketConsumption | undefined = socket.data.sessionConsumption;
            const next = {
                ...(latestMessageSessionIds && { latestMessageSessionIds: new Set(latestMessageSessionIds) }),
                liveSessionIds: new Set(liveSessionIds), durableSessionIds: new Set(durableSessionIds),
            } satisfies SessionSocketConsumption;
            socket.data.sessionConsumption = next;
            if (previous) {
                for (const sessionId of new Set([
                    ...previous.liveSessionIds, ...previous.durableSessionIds, ...previous.latestMessageSessionIds ?? [],
                ])) {
                    if (!hasDeclaredSessionDemand(next, sessionId)) retireLiveDeliveryDecision(socket.data, sessionId, "view-close");
                }
            }
            reply({ ok: true, v: 1, liveSessionIds, durableSessionIds, ...(latestMessageSessionIds && { latestMessageSessionIds }) });
        }).catch(error => {
            log({ module: "session-consumption", error }, "Session consumption declaration unavailable");
            reply({ ok: false, error: "unavailable" });
        });
    });
}

/**
 * A live stream is open-ended access, so the committed Session access-change
 * push closes it: publishers re-read their audience and undeclared sockets are
 * decided again on their next event, and each local UI consumer still declaring
 * this Session is re-admitted once, a refused credential losing that demand.
 * A consumer that cannot be re-admitted is disconnected. Reconnect re-admits it.
 */
export function retireSessionConsumptionAfterAccessChange(sockets: Iterable<Socket>, sessionId: string): void {
    retireSessionBrowserLiveStreamsAfterAccessChange(sessionId);
    for (const retire of homePublisherAudienceRetirements.get(sessionId) ?? []) retire();
    for (const socket of sockets) {
        if (heldPublicationAudiences.get(socket)?.sessionId === sessionId) heldPublicationAudiences.delete(socket);
        retireLiveDeliveryDecision(socket.data, sessionId, "access-retirement");
        if (!isUiConsumptionSocket(socket.data)) continue;
        void enqueueConsumptionWork(socket, async () => {
            if (!socket.connected || !hasDeclaredSessionDemand(socket.data.sessionConsumption, sessionId)) return;
            const decision = await captureReadSnapshot(tx => resolveSessionAccessForOperation(tx, {
                accountId: socket.data.userId, sessionId, capability: "readTranscript",
                authentication: readSessionAccessAuthenticationFromSocket(socket),
            }));
            if (decision.status !== "allowed") withdrawSessionConsumption(socket, sessionId);
        }).catch(error => {
            log({ module: "session-consumption", error }, "Session consumption retirement unavailable");
            socket.disconnect(true);
        });
    }
}
