import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import type { Prisma, SessionPendingMessage } from '@prisma/client';
import { ManagedWakeTargetV1Schema, type ManagedWakeTargetV1 } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { areCurrentSessionInputMachineTargetsInTx, mayInputStartComputer, readStoredSessionMachineBinding } from '@/app/session/messages/sessionInputAdmission';
import { readPendingSessionInputAdmission } from '@/app/session/pending/pendingInputAdmission';
import { getDbProviderFromEnv } from '@/storage/db';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { Tx } from '@/storage/inTx';
import { sameManagedInput } from './managedRows';
import { hasManagedWakeAuthority, readManagedWakeTargetBindingsInTx } from './managedWakeBinding';

const sessionSelect = { id: true, accountId: true, archivedAt: true, runtimeMachineTarget: true,
    pendingActivationStatus: true, pendingActivationRequestId: true, pendingActivationRequestedAt: true,
    pendingActivationManagedTarget: true } as const;
export type ManagedWakeSession = Prisma.SessionGetPayload<{ select: typeof sessionSelect }>;

/** Both committed placement and accepted input require an AccessKey for the actual guest. */
export async function readManagedWakeSessionIdsForGuestsInTx(tx: Tx, guestIds: readonly string[], accountIds: readonly string[]) {
    const sessionIds = new Set<string>();
    // Share the portable bind budget between both IN sets and Prisma's offset.
    for (const guests of portableQueryChunks({ values: guestIds, bindingsPerValue: 2, fixedBindings: 1 })) {
        for (const accounts of portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: guests.length + 1 })) {
            const keys = await tx.accessKey.findMany({ where: { machineId: { in: [...guests] }, accountId: { in: [...accounts] } },
                select: { sessionId: true } });
            for (const key of keys) sessionIds.add(key.sessionId);
        }
    }
    return [...sessionIds];
}

/** Exact Session IDs use one Postgres array binding, independent of audience size. */
export async function readManagedWakeSessionsInTx(tx: Tx, sessionIds: readonly string[]): Promise<ManagedWakeSession[]> {
    const ids = [...new Set(sessionIds)];
    if (ids.length === 0) return [];
    if (resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) === 'postgres') return tx.$queryRawUnsafe<ManagedWakeSession[]>(
        `SELECT "id", "accountId", "archivedAt", "runtimeMachineTarget", "pendingActivationStatus",
         "pendingActivationRequestId", "pendingActivationRequestedAt", "pendingActivationManagedTarget"
         FROM "Session" WHERE "id" = ANY($1::text[])`, ids);
    const sessions: ManagedWakeSession[] = [];
    for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 1 })) {
        sessions.push(...await tx.session.findMany({ where: { id: { in: [...chunk] } }, select: withSessionContentSelect(sessionSelect) }).then(decodeSessionStoredContent));
    }
    return sessions;
}

const STORED_MANAGED_WAKE_TARGET_SCHEMA = createStoredReadSchema(ManagedWakeTargetV1Schema);

const PENDING_MANAGED_WAKE_SELECT = {
    sessionId: true,
    localId: true,
    status: true,
    messageRole: true,
    authorAccountId: true,
    deliveryState: true,
    providerAction: true,
    inputAdmissionReceipt: true,
} as const;

type PendingManagedWakeRow = Prisma.SessionPendingMessageGetPayload<{ select: typeof PENDING_MANAGED_WAKE_SELECT }>;

function pendingWakeKey(sessionId: string, localId: string): string {
    return `${sessionId.length}:${sessionId}\u0000${localId}`;
}

/** The retained pending origin must still name this exact accepted input. */
export function readStoredPendingManagedWakeTarget(session: Pick<ManagedWakeSession, 'id' | 'pendingActivationStatus'
    | 'pendingActivationManagedTarget' | 'pendingActivationRequestId' | 'pendingActivationRequestedAt'>): ManagedWakeTargetV1 | undefined {
    if (session.pendingActivationStatus !== 'waiting') return undefined;
    const stored = STORED_MANAGED_WAKE_TARGET_SCHEMA.safeParse(session.pendingActivationManagedTarget);
    if (!stored.success || stored.data.origin.kind !== 'session-input'
        || stored.data.origin.session.sessionId !== session.id
        || stored.data.origin.session.homeId !== stored.data.homeId
        || stored.data.origin.pendingRequestId !== session.pendingActivationRequestId
        || stored.data.origin.requestedAt !== session.pendingActivationRequestedAt?.getTime()
        || !session.pendingActivationRequestedAt) return undefined;
    return stored.data;
}

type PendingManagedWakeInput = Pick<SessionPendingMessage,
    'status' | 'messageRole' | 'authorAccountId' | 'deliveryState' | 'providerAction' | 'inputAdmissionReceipt'>;

function readQueuedManagedWakeInputTarget(session: ManagedWakeSession, pending: PendingManagedWakeInput | undefined, target: ManagedWakeTargetV1) {
    if (session.archivedAt !== null
        || pending?.status !== 'queued' || pending.deliveryState !== null || pending.providerAction !== null) return undefined;
    const receipt = readPendingSessionInputAdmission({ sessionId: session.id, accountId: session.accountId, pending });
    return receipt?.admittedTarget?.machineId === target.enrolledMachineId
        ? receipt.admittedTarget : undefined;
}

/** Shared pending-origin proof for publication, recovery and the effect's currentness assertion. */
export function readPendingManagedWakeInputTarget(session: ManagedWakeSession,
    pending: PendingManagedWakeInput | undefined, target: ManagedWakeTargetV1) {
    const retained = readStoredPendingManagedWakeTarget(session);
    if (!retained || target.origin.kind !== 'session-input' || !sameManagedInput(
        { homeId: retained.homeId, managedId: retained.managedId,
            enrolledMachineId: retained.enrolledMachineId, origin: retained.origin },
        { homeId: target.homeId, managedId: target.managedId, enrolledMachineId: target.enrolledMachineId, origin: target.origin },
    )) return undefined;
    return readQueuedManagedWakeInputTarget(session, pending, target);
}

/** A newer origin can wake the same Session for other queued inputs at its exact admitted placement. */
export async function readManagedWakeForPendingReplayInTx(tx: Tx, session: ManagedWakeSession,
    pending: PendingManagedWakeInput & { localId: string }): Promise<ManagedWakeTargetV1 | undefined> {
    const retainedLocalId = session.pendingActivationRequestId;
    const target = readStoredPendingManagedWakeTarget(session);
    if (!retainedLocalId || !target) return undefined;
    const replayTarget = readQueuedManagedWakeInputTarget(session, pending, target);
    if (!replayTarget) return undefined;
    if (retainedLocalId === pending.localId) return target;

    const origin = await tx.sessionPendingMessage.findUnique({
        where: { sessionId_localId: { sessionId: session.id, localId: retainedLocalId } },
        select: { status: true, messageRole: true, authorAccountId: true, deliveryState: true, providerAction: true, inputAdmissionReceipt: true },
    });
    return sameManagedInput(replayTarget, readQueuedManagedWakeInputTarget(session, origin ?? undefined, target)) ? target : undefined;
}

/** Pending recovery and the census consume the same exact binding and receipt owners. */
export async function readPendingManagedWakeTargetsInTx(tx: Tx, sessions: readonly ManagedWakeSession[],
    options?: Readonly<{ onlyStartingByItself: boolean; takeoverAccountId?: string; takeoverManagedIds?: ReadonlySet<string> }>): Promise<ReadonlyMap<string, ManagedWakeTargetV1>> {
    const retained = sessions.flatMap(session => {
        const target = readStoredPendingManagedWakeTarget(session);
        return target && session.archivedAt === null ? [{ session, target }] : [];
    });
    if (retained.length === 0) return new Map();
    const bindings = await readManagedWakeTargetBindingsInTx(tx,
        retained.map(({ session, target }) => ({ actorAccountId: session.accountId, machineId: target.enrolledMachineId })));
    const pendingIds = retained.map(({ session }) => ({ sessionId: session.id, localId: session.pendingActivationRequestId! }));
    const pendingRows: PendingManagedWakeRow[] = [];
    if (resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) === 'postgres') pendingRows.push(...await tx.$queryRawUnsafe<PendingManagedWakeRow[]>(
        `SELECT p."sessionId", p."localId", p."status", p."messageRole", p."authorAccountId",
                p."deliveryState", p."providerAction", p."inputAdmissionReceipt"
         FROM "SessionPendingMessage" p
         JOIN jsonb_to_recordset($1::jsonb) AS requested("sessionId" text, "localId" text)
         ON p."sessionId" = requested."sessionId" AND p."localId" = requested."localId"`, JSON.stringify(pendingIds)));
    else for (const ids of portableQueryChunks({ values: pendingIds, bindingsPerValue: 2, fixedBindings: 0 })) {
        pendingRows.push(...await tx.sessionPendingMessage.findMany({
            where: { OR: [...ids] },
            select: PENDING_MANAGED_WAKE_SELECT,
        }));
    }
    const byPending = new Map(pendingRows.map(pending => [pendingWakeKey(pending.sessionId, pending.localId), pending]));
    const candidates = retained.flatMap(({ session, target }, index) => {
        const binding = bindings[index];
        if (!binding || !hasManagedWakeAuthority(binding.controllerRole, binding.wakeOnAcceptedMessage, 'session-input')) return [];
        const current = ManagedWakeTargetV1Schema.parse({ ...binding.binding, origin: target.origin });
        const pending = byPending.get(pendingWakeKey(session.id, session.pendingActivationRequestId!));
        const takeover = options?.takeoverManagedIds?.has(current.managedId);
        const receipt = pending && readPendingSessionInputAdmission({ sessionId: session.id, accountId: session.accountId, pending });
        if (takeover && (session.accountId !== options?.takeoverAccountId || !receipt || receipt.actorAccountId !== session.accountId
            || receipt.followDeliveryV1)) return [];
        if ((options?.onlyStartingByItself || takeover) && pending && !mayInputStartComputer(receipt, binding.owners)) return [];
        const admittedTarget = readPendingManagedWakeInputTarget(session, pending, current);
        return admittedTarget ? [{ sessionId: session.id, current, admittedTarget }] : [];
    });
    const currentness = await areCurrentSessionInputMachineTargetsInTx(tx, candidates.map(candidate => candidate.admittedTarget), {
        loadedSessions: new Map(sessions.map(session => [session.id, session])),
    });
    return new Map(candidates.flatMap((candidate, index) => currentness[index] ? [[candidate.sessionId, candidate.current] as const] : []));
}

type ContextWakePlacement = Readonly<{ accountId: string; homeId: string; machineId: string; acceptedManagedId?: string }>;
export type ContextWakePlacementScope = Readonly<{ homeId: string; managedIdByGuest: ReadonlyMap<string, string> }>;

/** Cold delivery follows committed placement, or an actual accepted input before the first commit. */
export async function readSessionContextWakePlacementsInTx(tx: Tx, sessions: readonly ManagedWakeSession[],
    scope?: ContextWakePlacementScope): Promise<ReadonlyMap<string, ContextWakePlacement>> {
    const selected = (homeId: string, machineId: string, managedId?: string) => {
        if (!scope) return true;
        const selectedId = scope.managedIdByGuest.get(machineId);
        return scope.homeId === homeId && selectedId !== undefined && (managedId === undefined || managedId === selectedId);
    };
    const committed = sessions.flatMap(session => {
        const target = readStoredSessionMachineBinding(session);
        return target && selected(target.homeId, target.machineId) ? [target] : [];
    });
    const currentness = await areCurrentSessionInputMachineTargetsInTx(tx, committed, {
        loadedSessions: new Map(sessions.map(session => [session.id, session])),
    });
    const placements = new Map<string, ContextWakePlacement>();
    for (const [index, target] of committed.entries()) {
        if (currentness[index]) placements.set(target.sessionId, target);
    }

    const pendingSessions = sessions.filter(session => {
        if (session.runtimeMachineTarget != null) return false;
        if (!scope) return true;
        const target = readStoredPendingManagedWakeTarget(session);
        return target !== undefined && selected(target.homeId, target.enrolledMachineId, target.managedId);
    });
    const pending = await readPendingManagedWakeTargetsInTx(tx, pendingSessions);
    for (const session of pendingSessions) {
        const accepted = pending.get(session.id);
        if (accepted) placements.set(session.id, { accountId: session.accountId, homeId: accepted.homeId,
            machineId: accepted.enrolledMachineId, acceptedManagedId: accepted.managedId });
    }
    return placements;
}
