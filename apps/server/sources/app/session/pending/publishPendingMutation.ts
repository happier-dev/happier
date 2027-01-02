import type { RemainingNativeRequestCountsV1 } from '@happier-dev/protocol/sessions/personal/viewer';
import type { PendingSessionRowChangeHintV1 } from '@happier-dev/protocol/sessions/board/changeHint';
import { reportSessionPublicationFailure } from '@/app/session/publishSessionAfterCommit';
import { buildPendingChangedUpdate, eventRouter } from '@/app/events/eventRouter';
import {
    SESSION_TRANSCRIPT_PUBLICATION_RECIPIENT_PROJECTION_SELECT,
    projectSessionTranscriptPublicationPendingProjection,
} from '@/app/session/sessionTranscriptPublicationPolicy';
import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { ExecutionRunIdSchema } from '@happier-dev/protocol/sessions/idsV1';
import { randomKeyNaked } from '@/utils/keys/randomKeyNaked';
import { log } from '@/utils/logging/log';
import { mapPendingActivationAuthorization, mapPendingActivationFailureDetails, readPendingActivationTargetsInTx, readWaitingGuestStartPublicationsInTx, type PendingActivationTarget, type ProvenMachineInstallation } from './pendingActivationAuthorization';
import { SESSION_ACCESS_SESSION_BATCH_SIZE } from '@/app/session/access/sessionAccess';
import type { ParticipantExecutionRunRecipientRoutingIdentityV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';
import { getDbProviderFromEnv } from '@/config/databaseProvider';
import { db } from '@/storage/db';
import { afterTx, inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { readPendingManagedWakeTargetInTx } from '@/app/machines/managed/managedWake';
import { PendingActivationRequestedEphemeralV1Schema, type SessionInputMachineTargetV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { isPendingTerminalTeamRefusal } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { ordinaryPendingMessageWhere, isPendingNextTurnFollow, primaryDeliveringInputWhere } from './pendingQueueVisibility';

export function buildPendingActivationRequestHint(
    activationTarget: PendingActivationTarget | undefined,
): Readonly<Required<Pick<PendingSessionRowChangeHintV1, 'pendingActivationRequestId'>>> | undefined {
    return activationTarget ? { pendingActivationRequestId: activationTarget.requestId } : undefined;
}

export async function loadPendingActivationPublication(sessionId: string) {
    return (await loadPendingActivationPublicationState(sessionId)).publication;
}

/** One snapshot decides both the published authorization and its current target. */
type PendingActivationPublicationState = Readonly<{
    publication: PendingActivationPublication | null;
    target: PendingActivationTarget | undefined;
    pendingVersion: number;
}>;

function readSnapshotIsolationLevel(): 'RepeatableRead' | 'Serializable' {
    return getDbProviderFromEnv(process.env, 'postgres') === 'postgres' ? 'RepeatableRead' : 'Serializable';
}

async function loadPendingActivationPublicationState(sessionId: string): Promise<PendingActivationPublicationState> {
    return inTx(async tx => {
        const reader = tx.session ? tx : db;
        return (await readPendingActivationPublicationStatesInTx(reader, [sessionId])).get(sessionId)
            ?? { publication: null, target: undefined, pendingVersion: 0 };
    }, { readOnly: true, isolationLevel: readSnapshotIsolationLevel() });
}

export async function loadPendingActivationPublicationInTx(tx: Tx, sessionId: string) {
    return (await loadPendingActivationPublicationsInTx(tx, [sessionId])).get(sessionId) ?? null;
}

type PendingActivationPublication = NonNullable<ReturnType<typeof mapPendingActivationAuthorization>>
    & { admittedTarget?: NonNullable<PendingActivationTarget['machinePublication']>['target'] };

export async function loadPendingActivationPublicationsInTx(tx: Tx, sessionIds: readonly string[]) {
    const states = await readPendingActivationPublicationStatesInTx(tx, sessionIds);
    return new Map([...states].flatMap(([id, state]) => state.publication ? [[id, state.publication] as const] : []));
}

async function readPendingActivationPublicationStatesInTx(tx: Tx, sessionIds: readonly string[]) {
    const result = new Map<string, PendingActivationPublicationState>();
    const ids = [...new Set(sessionIds)];
    for (let offset = 0; offset < ids.length; offset += SESSION_ACCESS_SESSION_BATCH_SIZE) {
        const rows = await tx.session.findMany({
            where: { id: { in: ids.slice(offset, offset + SESSION_ACCESS_SESSION_BATCH_SIZE) } },
            select: {
                id: true,
                lastActiveAt: true,
                pendingActivationRequestId: true,
                pendingActivationRequestedAt: true,
                pendingActivationStatus: true,
                pendingActivationFailureCode: true,
                pendingActivationManagedTarget: true,
                pendingVersion: true,
            },
        });
        const targets = await readPendingActivationTargetsInTx(tx, rows.filter(row => mapPendingActivationAuthorization(row)?.status === 'waiting').map(row => row.id));
        for (const row of rows) {
            const authorization = mapPendingActivationAuthorization(row);
            if (!authorization) continue;
            const target = targets.get(row.id);
            result.set(row.id, { target, pendingVersion: row.pendingVersion,
                publication: { ...authorization, ...(authorization.status === 'waiting' && target?.machinePublication
                    ? { admittedTarget: target.machinePublication.target } : {}) } });
        }
    }
    return result;
}

export type PendingResetStartWakeTarget = Readonly<{ machineId: string; custodianAccountId: string }>;

type PendingChangedPublication = {
    wakeQueuedPending?: false;
    remainingNativeRequestCountsV1?: RemainingNativeRequestCountsV1;
    sessionId: string;
    changedByAccountId: string;
    pendingCount: number;
    pendingBlockedCount?: number;
    recipient?: ParticipantExecutionRunRecipientRoutingIdentityV1;
    pendingVersion: number;
    meaningfulActivityAt?: Date;
    recipientCursors: Array<{ accountId: string; cursor: number }>;
    activationTarget?: PendingActivationTarget;
    resetStartWakeTarget?: PendingResetStartWakeTarget;
};

/** Publishes a committed Pending mutation without changing the writer's result. */
export function emitPendingChanged(params: PendingChangedPublication): Promise<void> {
    return publishPendingChanged(params).catch((error: unknown) =>
        reportSessionPublicationFailure(params.sessionId, 'Pending changed', error));
}

async function publishPendingChanged(params: PendingChangedPublication): Promise<void> {
    if (typeof params.sessionId !== 'string' || !params.sessionId) return;
    // Held reply waits re-read their input's committed Pending delivery, e.g. a block.
    eventRouter.announceSessionInputReplyChange({
        sessionId: params.sessionId,
        ...(params.wakeQueuedPending !== false && params.pendingCount > 0 ? { queuedPending: true } : {}),
    });
    if (params.recipientCursors.length === 0 && !params.activationTarget && !params.resetStartWakeTarget) return;
    // Capture publication facts, activation, primary delivery, and queued Execution Run targets in one
    // single-statement read without pinning a second interactive transaction on the common
    // non-waiting path. Only a waiting activation opens a repeatable read snapshot to pair
    // the Session row with its admitted target.
    const session = await inTx(tx => (tx.session ? tx : db).session.findUnique({
        where: { id: params.sessionId },
        select: withSessionContentSelect({
            ...SESSION_TRANSCRIPT_PUBLICATION_RECIPIENT_PROJECTION_SELECT,
            id: true,
            pendingVersion: true,
            pendingActivationRequestId: true,
            pendingActivationRequestedAt: true,
            pendingActivationStatus: true,
            pendingActivationFailureCode: true,
            pendingActivationManagedTarget: true,
            pendingMessages: {
                where: {
                    status: 'queued', AND: ordinaryPendingMessageWhere(),
                    OR: [{ targetExecutionRunId: { not: null } }, { authorAccountId: { not: null } }, primaryDeliveringInputWhere],
                },
                orderBy: [{ position: 'asc' }],
                select: {
                    targetExecutionRunId: true, authorAccountId: true, deliveryState: true, deliveryBlockedReason: true,
                    messageRole: true, updatedAt: true, inputAdmissionReceipt: true,
                },
            },
        }),
    }).then(decodeSessionStoredContent), {
        readOnly: true,
        singleStatementRead: true,
        isolationLevel: readSnapshotIsolationLevel(),
    });
    if (!session) return;
    const mappedActivation = mapPendingActivationAuthorization(session);
    const activationState: PendingActivationPublicationState = mappedActivation?.status === 'waiting'
        ? await loadPendingActivationPublicationState(params.sessionId)
        : { publication: mappedActivation ?? null, target: undefined, pendingVersion: params.pendingVersion };
    const pendingActivationAuthorization = activationState.publication;
    const pendingActivationFailureDetails = mapPendingActivationFailureDetails(session) ?? null;
    const seenRunIds = new Set<string>();
    const pendingExecutionRunIds: string[] = [];
    let pendingFromOthersCount = 0;
    let pendingDeliveringInputAt: number | null = null;
    const pendingVersionMatches = session.pendingVersion === params.pendingVersion;
    for (const row of session.pendingMessages ?? []) {
        if (pendingVersionMatches && row.targetExecutionRunId === primaryDeliveringInputWhere.targetExecutionRunId
            && row.deliveryState === primaryDeliveringInputWhere.deliveryState && row.messageRole === primaryDeliveringInputWhere.messageRole
            && !isPendingNextTurnFollow(row.inputAdmissionReceipt)) {
            pendingDeliveringInputAt = Math.max(pendingDeliveringInputAt ?? 0, row.updatedAt.getTime());
        }
        if (row.targetExecutionRunId === null && row.authorAccountId !== null && row.authorAccountId !== session.accountId
            && !isPendingTerminalTeamRefusal(row.deliveryState, row.deliveryBlockedReason)) pendingFromOthersCount += 1;
        const parsed = ExecutionRunIdSchema.safeParse(row.targetExecutionRunId);
        if (!parsed.success || seenRunIds.has(parsed.data)) continue;
        seenRunIds.add(parsed.data);
        pendingExecutionRunIds.push(parsed.data);
    }
    const rawProjection = {
        pendingCount: params.pendingCount,
        ...(pendingVersionMatches ? { pendingDeliveringInputAt } : {}),
        ...(typeof params.pendingBlockedCount === 'number' ? { pendingBlockedCount: params.pendingBlockedCount } : {}),
        ...(params.recipient ? { recipient: params.recipient } : {}),
        pendingVersion: params.pendingVersion,
        ...(params.remainingNativeRequestCountsV1 ? { remainingNativeRequestCountsV1: params.remainingNativeRequestCountsV1 } : {}),
        changedByAccountId: params.changedByAccountId,
        ...(params.meaningfulActivityAt ? { meaningfulActivityAt: params.meaningfulActivityAt } : {}),
        pendingActivationAuthorization,
        pendingActivationFailureDetails,
    };
    const results = await Promise.allSettled(params.recipientCursors.map(async ({ accountId, cursor }) => {
        const projection = projectSessionTranscriptPublicationPendingProjection(rawProjection, session, accountId);
        if (projection.kind === 'suppress') return;
        await eventRouter.emitUpdate({
            userId: accountId,
            payload: buildPendingChangedUpdate(
                { sessionId: params.sessionId, ...projection.value,
                    ...(accountId === session.accountId ? { pendingFromOthersCount } : {}),
                    ...(accountId === session.accountId && pendingExecutionRunIds.length > 0 ? { pendingExecutionRunIds } : {}) },
                cursor,
                randomKeyNaked(12),
            ),
            recipientFilter: { type: 'all-interested-in-session', sessionId: params.sessionId },
        });
    }));
    results.forEach((result, index) => {
        if (result.status === 'fulfilled') return;
        log(
            {
                module: 'session-pending-publication',
                level: 'warn',
                sessionId: params.sessionId,
                accountId: params.recipientCursors[index]?.accountId ?? 'unknown',
            },
            'failed to emit pending-changed update',
            result.reason,
        );
    });
    const resetTarget = params.resetStartWakeTarget;
    if (resetTarget) {
        try {
            // Machine reconciliation reads the committed row in requester scope. This wake does not advance an Account feed.
            await eventRouter.emitUpdate({
                userId: resetTarget.custodianAccountId,
                payload: buildPendingChangedUpdate({ sessionId: params.sessionId, pendingVersion: params.pendingVersion,
                    pendingCount: params.pendingCount, hasPendingResetStartDemand: true }, 0, randomKeyNaked(12)),
                recipientFilter: { type: 'machine-only', machineId: resetTarget.machineId },
            });
        } catch (error) {
            log({ module: 'session-pending-publication', level: 'warn', sessionId: params.sessionId },
                'failed to emit pending reset demand', error);
        }
    }
    if (params.activationTarget) {
        // The hint consumes this publication's own decision; it does not authorize the same target again.
        await publishPendingActivationHint({ ...params, activationTarget: params.activationTarget }, activationState);
    }
}

/** The single emitter for lossy machine-scoped activation hints. Durable Session authorization is authoritative. */
export async function emitPendingActivationHint(params: {
    sessionId: string;
    changedByAccountId: string;
    pendingCount: number;
    pendingBlockedCount?: number;
    pendingVersion: number;
    meaningfulActivityAt?: Date;
    recipientCursors: Array<{ accountId: string; cursor: number }>;
    activationTarget: PendingActivationTarget;
}): Promise<void> {
    await publishPendingActivationHint(params, await loadPendingActivationPublicationState(params.sessionId));
}

/** A Plain guest's retained start can be used under the new grant without an App sign-in renewal. */
export async function publishPlainGuestInputWakeForAccessChangeInTx(
    tx: Tx, computer: ProvenMachineInstallation, accountIds: readonly string[],
): Promise<void> {
    const sessions = new Set<string>();
    for (const chunk of portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 3 })) {
        const keys = await tx.accessKey.findMany({
            where: { machineId: computer.machineId, accountId: { in: [...chunk] },
                session: { encryptionMode: 'plain', active: false, pendingActivationStatus: 'waiting' } },
            select: { sessionId: true },
        });
        for (const key of keys) sessions.add(key.sessionId);
    }
    const starts = await readWaitingGuestStartPublicationsInTx(tx, computer, [...sessions]);
    const guests = new Set(accountIds);
    for (const { accountId, machinePublication, requestId, pendingVersion } of starts) {
        if (!guests.has(accountId)) continue;
        afterTx(tx, () => {
            void emitMachinePendingActivationHint(machinePublication, requestId, pendingVersion).catch(() => {
                log({ module: 'pending-activation', level: 'warn', machineId: computer.machineId,
                    sessionId: machinePublication.target.sessionId }, 'Could not wake waiting guest input after Computer access changed');
            });
        });
    }
}

/** An App renewed this stopped Session's sign-in. Wake only the installation its waiting input already selected. */
export async function wakePendingActivationAfterSignInRenewal(target: SessionInputMachineTargetV1): Promise<void> {
    const { publication, target: current, pendingVersion } = await loadPendingActivationPublicationState(target.sessionId);
    const machine = current?.machinePublication;
    if (publication?.status !== 'waiting' || !machine || current.requestId !== publication.requestId
        || machine.requestedAt !== publication.requestedAt || machine.target.machineId !== target.machineId
        || machine.target.installationId !== target.installationId || machine.target.accountId !== target.accountId
        || machine.target.homeId !== target.homeId) return;
    await emitMachinePendingActivationHint(machine, publication.requestId, pendingVersion);
}

async function emitMachinePendingActivationHint(
    publication: NonNullable<PendingActivationTarget['machinePublication']>,
    requestId: string,
    pendingVersion: number,
): Promise<void> {
    await eventRouter.emitEphemeral({
        userId: publication.custodianAccountId,
        payload: PendingActivationRequestedEphemeralV1Schema.parse({ type: 'pending-activation-requested',
            target: publication.target, requestId, requestedAt: publication.requestedAt, pendingVersion }),
        recipientFilter: { type: 'machine-only', machineId: publication.target.machineId },
    });
}

async function publishPendingActivationHint(
    params: Parameters<typeof emitPendingActivationHint>[0],
    state: PendingActivationPublicationState,
): Promise<void> {
    const authorization = state.publication;
    if (
        authorization?.status !== 'waiting'
        || authorization.requestId !== params.activationTarget.requestId
    ) return;
    const current = state.target;
    if (params.activationTarget.machinePublication) {
        const publication = current?.machinePublication;
        if (publication && current.requestId === params.activationTarget.requestId
            && publication.requestedAt === authorization.requestedAt) {
            await emitMachinePendingActivationHint(publication, current.requestId, params.pendingVersion);
        }
    } else {
        // The predecessor owner-only request has no retained selected installation.
        // It never becomes a foreign target or borrows another Account's cursor.
        const ownerCursor = params.recipientCursors.find(
            ({ accountId }) => accountId === params.activationTarget.accountId,
        )?.cursor;
        if (typeof ownerCursor === 'number') {
            const hint = buildPendingActivationRequestHint(params.activationTarget);
            eventRouter.emitUpdate({
                userId: params.activationTarget.accountId,
                payload: buildPendingChangedUpdate(
                    {
                        sessionId: params.sessionId,
                        pendingCount: params.pendingCount,
                        ...(typeof params.pendingBlockedCount === 'number'
                            ? { pendingBlockedCount: params.pendingBlockedCount }
                            : {}),
                        pendingVersion: params.pendingVersion,
                        changedByAccountId: params.changedByAccountId,
                        ...(params.meaningfulActivityAt ? { meaningfulActivityAt: params.meaningfulActivityAt } : {}),
                        pendingActivationAuthorization: authorization,
                        ...hint,
                    },
                    ownerCursor,
                    randomKeyNaked(12),
                ),
                recipientFilter: { type: 'user-machine-scoped-only' },
            });
        }
    }
    const controllerPublication = params.activationTarget.managedControllerPublication;
    if (!controllerPublication) return;
    const managedWakeTargetV1 = await inTx(
        tx => readPendingManagedWakeTargetInTx(tx.session ? tx : db, params.sessionId),
        { readOnly: true, isolationLevel: readSnapshotIsolationLevel() },
    );
    if (managedWakeTargetV1) eventRouter.emitUpdate({
        userId: controllerPublication.accountId,
        payload: buildPendingChangedUpdate({ sessionId: params.sessionId, pendingCount: params.pendingCount,
            pendingVersion: params.pendingVersion, managedWakeTargetV1 }, controllerPublication.cursor, randomKeyNaked(12)),
        recipientFilter: managedWakeTargetV1.controller
            ? { type: 'machine-only', machineId: managedWakeTargetV1.controller.machineId }
            : { type: 'user-machine-scoped-only' },
    });
}
